import QueryInput,{StatsTable,useValues} from './QueryInput'
import FieldPicker from './FieldPicker'
import MetricsChart,{useMetrics} from './MetricsChart'
import {IconAlertCircle,IconDatabase,IconBolt,IconHistory,IconChartLine,IconRefresh,IconCheck} from '@tabler/icons-react'
import React,{useEffect,useRef,useState} from 'react'
import {IconSearch,IconFilter,IconPin,IconFileSearch,IconArrowBackUp,IconChevronUp,IconChevronDown,IconX,IconChartHistogram,IconMinus,IconClock,IconPencil,IconArrowLeft} from '@tabler/icons-react'
import * as Popover from '@radix-ui/react-popover'
const invoke=window.__TAURI__.core.invoke
const keyword={text:'',field:'',regex:false,sensitive:false}
export const initial={...keyword,facet_fields:[],locate:null,within:[],expression:'',include:{},exclude:{},range:null,sort:'',manual:false,desc:false,second:'',second_desc:false}
function narrow(options){
  const {text,field,sensitive,regex,within,locate}=options
  return {...options,...locate,locate:null,within:text?[...within,{text,field,sensitive,regex}]:within}
}
const names={time:'时间',level:'级别',method:'请求方法',service:'服务',trace:'Trace ID',message:'消息',duration:'耗时',status:'状态码',kind:'类型 · kind',type:'类型 · type'}
const fmt=value=>value.toLocaleString('zh-CN')
import {day,clock,parseTime,useT} from './i18n'
export {day,clock}
const dateTime=value=>day(value)+' '+clock(value)
function normalizeSummary(value){
  const summary=value&&typeof value==='object'?value:{}
  const facets=Object.fromEntries(Object.entries(summary.facets&&typeof summary.facets==='object'?summary.facets:{}).map(([field,entries])=>[
    field,Array.isArray(entries)?entries.filter(entry=>Array.isArray(entry)&&entry.length>1):[]
  ]))
  return {...summary,facets,levels:summary.levels&&typeof summary.levels==='object'?summary.levels:Object.fromEntries(facets.level??[]),bins:Array.isArray(summary.bins)?summary.bins:[],errors:Array.isArray(summary.errors)?summary.errors:[]}
}
function normalizeProgress(value,previous,find){
  const progress=value&&typeof value==='object'?value:{}
  return {...progress,disk:progress.disk??previous?.disk,find}
}
function rangeConditions({httpClasses=[],minMs='',maxMs=''}){
  const conditions=[]
  if(httpClasses.length)conditions.push(['httpClasses',httpClasses.map(code=>'(status >= '+code*100+' AND status < '+(code+1)*100+')').join(' OR '),'HTTP '+httpClasses.map(code=>code+'xx').join(' / ')])
  if(minMs!=='')conditions.push(['minMs','duration >= '+Number(minMs)+'ms','耗时 ≥ '+minMs+' ms'])
  if(maxMs!=='')conditions.push(['maxMs','duration <= '+Number(maxMs)+'ms','耗时 ≤ '+maxMs+' ms'])
  return conditions
}
function appendConditions(manual,additions){
  if(!additions.length)return manual
  let quote='',split=manual.length
  for(let index=0;index<manual.length;index++){
    const character=manual[index]
    if(character==='\\'){index++;continue}
    if(quote){if(character===quote)quote='';continue}
    if(character==='"'||character==="'"){quote=character;continue}
    if(character==='|'){split=index;break}
  }
  const filter=manual.slice(0,split).trim()
  const clauses=[filter,...additions].filter(Boolean)
  return ((clauses.length===1?clauses[0]:clauses.map(clause=>'('+clause+')').join(' AND '))+' '+manual.slice(split)).trim()
}
function combined(options,manual=options.manualExpression??options.expression,quick=options.quick??''){
  const expression=appendConditions(manual,[quick,...rangeConditions(options).map(([,condition])=>condition)].filter(Boolean))
  return {...options,expression,manualExpression:manual,quick}
}
export function selectionFilter(options,text,exclude=false){
  if(exclude){
    const manual=options.manualExpression??options.expression
    return combined(options,appendConditions(manual,[`NOT (raw ICONTAINS ${JSON.stringify(text)})`]))
  }
  const term={...keyword,text}
  return options.text?{...options,within:[...options.within,term]}:{...options,...term}
}
function tagsFor(applied,submit,toggle){
  const chips=[]
  if(applied.after_lines)chips.push(['复现标记之后',()=>submit({...applied,after_lines:null})])
  if(applied.pins)chips.push([(applied.requestOnly?'请求快照 · ':applied.selectionOnly?'选中记录 · ':'书签 · ')+applied.pins.length,()=>submit({...applied,pins:null,selectionOnly:false})])
  for(const group of ['include','exclude'])for(const [field,values] of Object.entries(applied[group])){
    for(const value of values)chips.push([(group==='exclude'?'排除 ':'')+(names[field]||field)+' · '+value,()=>toggle(group,field,value)])
  }
  if(applied.range)chips.push([applied.rolling?'滚动最近 '+applied.rolling+' 分钟':applied.range.map(dateTime).join(' – '),()=>submit({...applied,range:null})])
  const label=term=>'筛选 '+(term.field?(names[term.field]||term.field)+' · ':'')+term.text
  applied.within.forEach((term,index)=>chips.push([label(term),()=>submit({...applied,within:applied.within.filter((_,pos)=>pos!==index)})]))
  if(applied.text)chips.push([label(applied),()=>submit({...applied,text:''})])
  const manual=applied.manualExpression??applied.expression
  if(manual)chips.push([manual,()=>submit(combined(applied,''))])
  if(applied.quick)chips.push([applied.quick,()=>submit(combined(applied,manual,''))])
  for(const [key,,title] of rangeConditions(applied))chips.push([title,()=>submit(combined({...applied,[key]:undefined}))])
  return chips
}
export function useSearch(files,revision,reset,warn,frozen){
  const [applied,setApplied]=useState(initial)
  const [edits,setEdits]=useState(null)
  const draft={...applied,...edits}
  const [history,setHistory]=useState([])
  const restore=useRef(null),pendingEdits=useRef(null)
  const [previous,setPrevious]=useState(null)
  const [result,setResult]=useState(null)
  const [choices,setChoices]=useState({})
  const [progress,setProgress]=useState(null)
  const [error,setError]=useState('')
  const [hit,setHit]=useState(0)
  const serial=useRef(0)
  const wake=useRef(null),ready=useRef(null)
  useEffect(()=>{
    const subscription=window.__TAURI__.event?.listen?.('happylog://query-ready',({payload})=>{
      if(payload!==serial.current)return
      ready.current=payload
      wake.current?.()
    })?.catch(()=>null)
    return ()=>{
      serial.current++
      wake.current?.()
      subscription?.then(unlisten=>unlisten?.()).catch(()=>{})
    }
  },[])
  const scope=files.map(file=>file.id).join(',')+'/'+revision
  const small=files.length&&files.every(file=>!file.live&&file.size<=2000000)&&files.length<=8
  const generation=files.filter(file=>file.live).map(file=>file.live.revision).join(',')
  const automatic=files.length>1&&small?'time':''
  const active=result?.scope===scope?result:null
  const lastFull=useRef(null)
  const hasFilters=options=>!!(options.after_lines||options.pins||options.text||options.within.length||options.locate||options.expression||options.range||Object.keys(options.include).length||Object.keys(options.exclude).length)
  const filtered=hasFilters(applied)
  useEffect(()=>{if(!filtered&&active?.lastStamp!=null)lastFull.current={scope,value:active.lastStamp}},[active,filtered,scope])
  const visible=files.reduce((total,file)=>total+(file.live?file.live.received-file.live.unseen:0),0)
  const scheduled=useRef(null)
  const composing=useRef(false)
  const running=useRef(null)
  const pendingScope=useRef(null)
  function unschedule(){
    clearTimeout(scheduled.current?.timer)
    scheduled.current=null
  }
  function update(patch,delay=0){
    if(!Object.keys(patch).length&&progress&&running.current===(edits??applied))return
    unschedule()
    const next={...draft,...patch}
    const options=['expression','httpClasses','minMs','maxMs'].some(key=>Object.hasOwn(patch,key))?combined(next,patch.expression):next
    setEdits(options)
    if(composing.current)return
    const request={}
    scheduled.current=request
    async function run(){
      const manual=options.manualExpression??options.expression
      if(manual&&manual!==(applied.manualExpression??applied.expression)){
        try{
          const validation=await invoke('validate_expression',{expression:manual})
          if(scheduled.current!==request||validation?.ok===false)return
        }catch(reason){
          if(scheduled.current===request)setError(String(reason))
          return
        }
      }
      if(scheduled.current===request)submit(options,true,false,options)
    }
    if(delay)request.timer=setTimeout(run,delay)
    else run()
  }
  function cancel(clear=false){
    unschedule()
    composing.current=false
    const token=serial.current++
    wake.current?.()
    invoke('cancel_query',{token:clear?0:token}).catch(reason=>warn(String(reason)))
    setProgress(null)
  }
  async function submit(options,remember=true,statsOnly=false,submittedEdits=edits){
    if(remember&&options.rolling&&options.rolling===applied.rolling&&options.range!==applied.range)options={...options,rolling:null}
    if(remember)unschedule()
    running.current=options
    const token=++serial.current
    wake.current?.()
    const query=options.locate?{...narrow(options),find:true}:options
    setProgress({find:query.find});setError('')
    try{
      await invoke('search',{token,query:{...query,ids:files.map(file=>file.id)}})
      let delay=4
      while(token===serial.current){
        const response=await invoke('poll_query',{token})
        if(token!==serial.current)return
        if(response?.summary){
          const summary=normalizeSummary(response.summary)
          if(pendingScope.current?.token===token){
            options={...options,field:pendingScope.current.field}
            submittedEdits=pendingScope.current.edits
          }
          if(remember){
            setEdits(current=>current===submittedEdits?null:current)
            setPrevious(applied)
            setHistory(old=>[options,...old.filter(entry=>JSON.stringify(entry)!==JSON.stringify(options))].slice(0,20))
          }
          setApplied(options);setProgress(null);setHit(0)
          if(remember)reset()
          setResult({...summary,token,scope,generation,visible,statsOnly,selectionToken:statsOnly?'unfiltered':token})
          setChoices(old=>Object.fromEntries(Object.entries(summary.facets).map(([field,entries])=>
            [field,Array.from(new Set([...entries.map(([value])=>value),...(old[field]||[])])).slice(0,25)])))
          if(summary.errors.length)warn(summary.errors.join('\n'))
          return token
        }
        setProgress(previous=>normalizeProgress(response?.progress,previous,query.find))
        if(ready.current!==token)await new Promise(resolve=>{
          const finish=()=>{
            clearTimeout(timer)
            if(wake.current===finish)wake.current=null
            resolve()
          }
          const timer=setTimeout(finish,delay)
          wake.current=finish
        })
        ready.current=null
        delay=Math.min(delay*2,80)
      }
    }catch(reason){
      if(token===serial.current){setError(String(reason));setProgress(null)}
    }
  }
  useEffect(()=>{
    setResult(null);setError('');setPrevious(null);setChoices({});setEdits(pendingEdits.current);pendingEdits.current=null
    const restored=restore.current
    restore.current=null
    const options=restored??(applied.manual?applied:{...applied,sort:automatic})
    if(!files.length)setApplied(initial)
    else {
      setApplied(options)
      if(small||hasFilters(options)||options.sort||restored&&!generation)submit(options,false)
    }
    return ()=>cancel(true)
  },[scope])
  useEffect(()=>{
    if(frozen||!generation||!active||generation===active.generation||progress||error)return
    let valid=true
    const refresh=setTimeout(async()=>{
      try{
        const update=await invoke('refresh_live_query',{token:active.token})
        if(!valid)return
        if(update?.incremental&&update.summary){
          const summary=normalizeSummary(update.summary)
          setResult({...active,...summary,generation,visible})
          setChoices(Object.fromEntries(Object.entries(summary.facets).map(([key,items])=>[key,items.map(([value])=>value)])))
          return
        }
      }catch{}
      if(valid)submit(applied,false)
    },applied.sort?1000:100)
    return ()=>{valid=false;clearTimeout(refresh)}
  },[!!generation&&generation!==active?.generation,active?.generation,active?.token,frozen,!!progress,!!error])
  function sort(field,shift){
    if(shift&&applied.sort&&field!==applied.sort){
      submit({...applied,manual:true,second:field,second_desc:field===applied.second?!applied.second_desc:false})
    }else if(field&&field===applied.sort&&applied.manual&&applied.desc!==(field==='duration')){
      submit({...applied,manual:false,sort:automatic,desc:false,second:'',second_desc:false})
    }else submit({...applied,manual:true,sort:field,desc:applied.sort===field?!applied.desc:field==='duration',second:'',second_desc:false})
  }
  function toggle(group,field,value){
    if(field==='method')value=value.toUpperCase()
    const options={...draft}
    for(const side of ['include','exclude']){
      const current=applied[side][field]||[]
      const next=group===side&&!current.includes(value)?[...current,value]:current.filter(item=>item!==value)
      options[side]={...applied[side]}
      if(next.length)options[side][field]=next
      else delete options[side][field]
    }
    submit(options)
  }
  function clearField(field){
    const include={...draft.include},exclude={...draft.exclude}
    delete include[field]
    delete exclude[field]
    update({include,exclude})
  }
  const clearLevels=()=>clearField('level')
  const chips=tagsFor(applied,submit,toggle)
  function changeScope(field){
    if(field===draft.field)return
    if(!draft.text&&progress&&!running.current?.text&&(!edits||edits===running.current||edits===pendingScope.current?.edits)){
      const next={...(edits??{}),field}
      pendingScope.current={token:serial.current,field,edits:next}
      setEdits(next)
    }else if(!draft.text&&!applied.text&&!edits)setApplied({...applied,field})
    else update({field})
  }
  return {applied,draft,scope,update,live:files.some(file=>file.live),changeScope,clearField,composition:{
    onCompositionStart:()=>{composing.current=true;unschedule()},
    onCompositionEnd:()=>{composing.current=false;update({},350)}
  },restoreTab:(rows,changes)=>{setHistory(rows);pendingEdits.current=changes},edits,setEdits,previous,history,clearHistory:()=>setHistory([]),restore:(options,clearHistory=true)=>{restore.current=options;if(clearHistory)setHistory([])},result:active,choices,progress,error,hit,setHit,submit,cancel,sort,toggle,clearLevels,chips,
    sourceLast:lastFull.current?.scope===scope?lastFull.current.value:null,filtered,unavailable:!active&&filtered,canGenerate:!small&&!active&&!filtered&&files.length>0,
    behind:active?Math.max(0,visible-active.visible):0,
    release:()=>{cancel(true);reset();setEdits(null);setPrevious(null);setApplied(initial);setChoices({});setResult(null);setError('')},
    clear:()=>{
      unschedule()
      const next={...initial,sort:automatic}
      if(small)return submit(next)
      cancel();reset();setPrevious(applied);setApplied(next);setResult(null);setError('')
    }}
}

function Facet({search,field,entries,counts,remove}){
  const t=useT()
  const {applied,result,toggle,progress}=search
  const [prefix,setPrefix]=useState('')
  const [expanded,setExpanded]=useState(false)
  const included=applied.include[field]??[],excluded=applied.exclude[field]??[]
  const selected=[...included,...excluded]
  const level=field==='level'
  const total=level?result?.levelTotal??result?.count:result?.count
  const remote=useValues(result?.token,prefix&&!level?field:null,prefix)
  const searchable=!!remove||entries.length>6||prefix
  entries=level?entries:[...new Set([...selected,...entries])]
  if(prefix){
    entries=remote?.map(([value])=>value)??entries.filter(value=>value.toLowerCase().includes(prefix.toLowerCase()))
    if(remote)counts=Object.fromEntries(remote)
  }
  const limit=Math.max(6,selected.length)
  const title=Object.hasOwn(names,field)?t(names[field]):field
  return <section className="facet">
    <details open>
      <summary title={field}><b>{title}</b>{selected.length>0&&<small>{selected.length}</small>}</summary>
      {searchable&&<input aria-label={t('搜索分面值')+' '+field} placeholder={t('搜索分面值')+'…'} value={prefix} onChange={event=>setPrefix(event.target.value)}/>}
      {level&&<button className="level-choice" aria-pressed={!selected.length} disabled={!!progress} onClick={search.clearLevels}>{t('全部')}{result&&<small className="level-count">{fmt(total)}</small>}</button>}
      {(expanded||prefix?entries:entries.slice(0,limit)).map(value=>{
        const count=Object.hasOwn(counts,value)?counts[value]:0
        return <div className="facet-row" key={value}>
          <button disabled={!!progress} title={value} aria-pressed={included.includes(value)} onClick={()=>toggle('include',field,value)}>
            {included.includes(value)&&<IconCheck/>}
            <span className={level?value:''} data-excluded={excluded.includes(value)}>{value}</span>
            {result&&<><i aria-hidden="true"><i style={{width:(total?Math.min(100,100*count/total):0)+'%'}}/></i><small>{fmt(count)}</small></>}
          </button>
          <button disabled={!!progress} aria-pressed={excluded.includes(value)} title={t('排除')+' '+value} onClick={()=>toggle('exclude',field,value)}><IconMinus/></button>
        </div>
      })}
      {!entries.length&&<small>{t('暂无匹配值')}</small>}
      {!prefix&&entries.length>limit&&<button className="facet-more" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?t('收起'):t('显示更多')}</button>}
    </details>
    <div className="facet-actions">
      {selected.length>0&&<button disabled={!!progress} aria-label={t('清空')+' '+title} onClick={()=>search.clearField(field)}>{t('清空')}</button>}
      {remove&&<button disabled={!!progress} aria-label={t('移除分面')+' '+field} onClick={remove}><IconX/></button>}
    </div>
  </section>
}

const commonLevels=['TRACE','DEBUG','INFO','WARN','ERROR','FATAL']
const commonMethods=['GET','POST','PUT','PATCH','DELETE']
const defaultFacets=['level','service','status','kind','type']
function FieldFacets({search,knownFields}){
  const t=useT()
  const [custom,setCustom]=useState('')
  const {draft,result,update,progress,choices}=search
  const fields=(draft.facet_fields??[]).filter(field=>!defaultFacets.includes(field))
  const available=knownFields.filter(field=>!defaultFacets.includes(field)&&!fields.includes(field))
  const name=custom.trim()
  function updateFields(list){
    update({facet_fields:list});setCustom('')
  }
  const counts=result?.levels??{}
  const chosen=draft.include.level??[]
  const excluded=draft.exclude.level??[]
  const levels=new Set([...Object.keys(counts),...chosen,...excluded])
  const options=result?[...commonLevels.filter(level=>levels.has(level)),...[...levels].filter(level=>!commonLevels.includes(level))]:commonLevels
  return <div className="filter-menu">
      <div className="facet-add">
        <FieldPicker label={t('添加自定义分面')} placeholder={t('添加自定义分面')} options={available} value={custom} live onChange={setCustom}/>
        <button disabled={!!progress||!name||fields.includes(name)||defaultFacets.includes(name)} onClick={()=>updateFields([name,...fields])}>{t('添加')}</button>
      </div>
      {[...fields,...defaultFacets].map(field=>{
        const entries=field==='level'?options:choices[field]??[]
        const remove=fields.includes(field)?()=>updateFields(fields.filter(item=>item!==field)):null
        return (entries.length>0||remove||draft.include[field]||draft.exclude[field])&&
          <Facet key={field} search={search} field={field} entries={entries} remove={remove}
            counts={field==='level'?counts:Object.fromEntries(result?.facets[field]??[])}/>
      })}
  </div>
}

function MatchOptions({term,update}){
  const t=useT()
  return [['sensitive','Aa','区分大小写'],['regex','.*','正则表达式']].map(([field,label,title])=>
    <button key={field} type="button" title={title} aria-pressed={term[field]} onClick={()=>update({[field]:!term[field]})}>{label}</button>)
}

function preserveNewFocus(event){
  if(document.activeElement.closest('.search,.advanced,.time-panel')&&!event.target.contains(document.activeElement))event.preventDefault()
}
function Advanced({search,close,pin,toggleQuick,knownFields}){
  const [facets,setFacets]=useState(false)
  const t=useT()
  const {include,exclude}=search.draft
  const filterCount=[...Object.values(include),...Object.values(exclude)].flat().length
  return <Popover.Content onCloseAutoFocus={preserveNewFocus} className="advanced" aria-label={t('筛选')} align="end" sideOffset={6} collisionPadding={10}>
    <div className="advanced-head">
      <strong>{t('筛选')}</strong>
      <button aria-pressed={!facets} onClick={()=>setFacets(false)}>{t('条件编辑')}</button>
      <button className="facets-toggle" aria-pressed={facets} onClick={()=>setFacets(true)}>{t('字段分面')}{filterCount>0&&<small>{filterCount}</small>}</button>
      {facets&&<button disabled={!filterCount||!!search.progress} onClick={()=>search.update({include:{},exclude:{}})}>{t('清空字段')}</button>}
      <button className="push" title={t('关闭筛选')} onClick={close}><IconX/></button>
    </div>
    {!facets&&<QuickFilters active={search.applied.quick} apply={toggleQuick} pin={pin}/>}
    {facets&&<FieldFacets search={search} knownFields={knownFields}/>}
    <div hidden={facets}>
      <ConditionEditor search={search} knownFields={knownFields}/>
    </div>
  </Popover.Content>
}
function ConditionEditor({search,knownFields}){
  const t=useT()
  const {result,draft,choices,update,error,progress,composition}=search
  const {include,exclude,httpClasses=[],minMs='',maxMs=''}=draft
  const requestKeys=['requestId','request_id','request.id','requestID']
  const requestField=requestKeys.find(key=>include[key])??requestKeys.find(key=>knownFields.includes(key))
  const [invalidBounds,setInvalidBounds]=useState(null)
  function changeBound(key,value){
    const bounds={minMs,maxMs,...invalidBounds,[key]:value}
    const valid=Object.values(bounds).every(item=>Number.isFinite(+item)&&+item>=0)&&
      (!bounds.minMs||!bounds.maxMs||+bounds.minMs<=+bounds.maxMs)
    setInvalidBounds(valid?null:bounds)
    if(valid)update(bounds,350)
  }
  const expression=draft.manualExpression??draft.expression
  function change(key,values,delay=0){
    const next={...include},excluded={...exclude}
    if(values.length)next[key]=values
    else delete next[key]
    if(exclude[key]){
      excluded[key]=exclude[key].filter(value=>!values.includes(value))
      if(!excluded[key].length)delete excluded[key]
    }
    update({include:next,exclude:excluded},delay)
  }
  function reset(){
    setInvalidBounds(null)
    update({expression:'',include:{},exclude:{},httpClasses:[],minMs:'',maxMs:''})
  }
  return <form className="conditions" aria-label={t('高级筛选条件')} {...composition} onSubmit={event=>event.preventDefault()}
    onKeyDown={event=>{
      if(event.key==='Enter'&&event.target.tagName==='INPUT'&&!event.defaultPrevented&&!event.nativeEvent.isComposing){
        event.preventDefault();update({})
      }
    }}>
    {[['level','日志级别',commonLevels],['method','请求方法',commonMethods]].map(([key,label,defaults])=>{
      const values=include[key]||[]
      const options=key==='method'?defaults:[...new Set([...defaults,...choices[key]||[],...values])]
      return <div key={key} className="advanced-levels" role="group" aria-label={label}>{label}<div className="level-options">
        {options.map(value=>{
          const selected=values.includes(value)
          return <button type="button" className={key==='level'?value:undefined} key={value} aria-pressed={selected}
            onClick={()=>change(key,selected?values.filter(item=>item!==value):[...values,value])}>{value}</button>
        })}
      </div></div>
    })}
    <div className="advanced-levels" role="group" aria-label={t('状态码')}>{t('状态码')}<div className="level-options">
      {[2,3,4,5].map(code=>{
        const selected=httpClasses.includes(code)
        return <button key={code} type="button" aria-pressed={selected}
          onClick={()=>update({httpClasses:selected?httpClasses.filter(item=>item!==code):[...httpClasses,code]})}>{code}xx</button>
      })}
    </div></div>
    <div className="advanced-levels" role="group" aria-label={t('耗时')}>{t('耗时')}
      <div className="duration-bounds">
        <input type="number" min="0" step="any" aria-label={t('最小耗时')} placeholder={t('最小值')} aria-invalid={!!invalidBounds}
          value={invalidBounds?.minMs??minMs} onChange={event=>changeBound('minMs',event.target.value)}/>
        –
        <input type="number" min="0" step="any" aria-label={t('最大耗时')} placeholder={t('最大值')} aria-invalid={!!invalidBounds}
          value={invalidBounds?.maxMs??maxMs} onChange={event=>changeBound('maxMs',event.target.value)}/> ms
      </div>
    </div>
    {invalidBounds&&<small role="alert">{t('耗时需满足 0 ≤ 最小值 ≤ 最大值')}</small>}
    {['service','trace',requestField].filter(Boolean).map(key=><label key={key} title={key}>{key===requestField?'Request ID':t(names[key])}
      {include[key]?.length>1?<div className="level-options">{include[key].map(value=>
        <button type="button" key={value} onClick={()=>change(key,include[key].filter(item=>item!==value))}>{value}<IconX/></button>
      )}</div>:key==='service'?<FieldPicker label={names[key]} placeholder="全部服务" live value={include[key]?.[0]||''} options={choices.service??[]}
        onChange={(value,immediate)=>change(key,value?[value]:[],immediate?0:350)}/>:
        <input placeholder={key==='trace'?'输入完整 Trace ID':'输入完整 Request ID'} value={include[key]?.[0]||''}
          onChange={event=>change(key,event.target.value?[event.target.value]:[],350)}/>}
    </label>)}
    <details open={!!expression}><summary>{t('自定义条件表达式')}</summary>
      <QueryInput value={expression} change={value=>update({expression:value},400)} choices={choices} result={result} knownFields={knownFields} settled={!search.edits&&!progress&&!error}/>
    </details>
    {error&&<small>{error}</small>}
    <div><button type="button" onClick={reset}>{t('重置')}</button>
      <span className="push" role="status">{progress?t('查询中…'):!search.edits&&result&&t('匹配')+' '+fmt(result.count)}</span>
    </div>
  </form>
}

const quickTitles={errors:'错误与异常',sql:'慢 SQL',http:'慢接口'}
const quickOptions={...quickTitles,server:'HTTP 5xx'}
function readQuickPins(){
  const keys=(localStorage.quickPin||'').split(',')
  return [...new Set(keys.filter(key=>Object.hasOwn(quickOptions,key)))]
}
const quickDefaults={
  errors:{levels:['ERROR','FATAL']},
  sql:{operator:'>=',value:500,unit:'ms'},
  http:{operator:'>=',value:1,unit:'s'}
}
function readQuickFilters(){
  try{
    const saved=JSON.parse(localStorage.getItem('quickFilters'))
    return {...quickDefaults,...saved}
  }catch{return quickDefaults}
}
function quickExpression(key,filters=readQuickFilters()){
  if(key==='server')return '_http_status >= 500 AND _http_status < 600'
  const {levels,operator,value,unit}=filters[key]
  return levels?'level IN ('+levels.join(', ')+')':'kind = '+key+' AND duration '+operator+' '+value+unit
}
function applyQuick(search,expression){
  search.submit(combined(search.draft,undefined,search.applied.quick===expression?'':expression))
}
export function QuickLinks({search,close,history,variant}){
  const t=useT()
  const icons={errors:IconAlertCircle,sql:IconDatabase,http:IconBolt}
  const inline=variant==='inline'
  return <div className={(inline?'reader-quick-links ':'navitems ')+'quick-links'} role="group" aria-label={t('快捷筛选')}>
    {!inline&&<small>{t('快捷筛选')}</small>}
    {Object.entries(quickTitles).map(([key,title])=>{
      const Icon=icons[key]
      return <button key={key} className={key} aria-pressed={!!search.applied.quick&&search.applied.quick===quickExpression(key)}
        onClick={()=>{close?.();applyQuick(search,quickExpression(key))}}><Icon/><span>{t(title)}</span></button>
    })}
    {history&&<button onClick={history}><IconHistory/>{t('已存查询')}</button>}
  </div>
}
function QuickFilters({active,apply,pin}){
  const t=useT()
  const [filters,setFilters]=useState(readQuickFilters)
  const [editing,setEditing]=useState('')
  const [draft,setDraft]=useState(null)
  if(!editing)return <div className="quick-options">
    <small>{t('快捷条件 · 点击立即生效')}</small>
    {Object.entries(quickOptions).map(([key,title])=>{
      const {levels,operator,value,unit}=filters[key]||{}
      const expression=quickExpression(key,filters)
      const pinned=pin.keys.includes(key)
      const action=t(pinned?'取消固定快捷条件':'固定快捷条件')
      const hint=key==='server'?'500–599':levels?levels.join(' / '):(operator==='>='?'≥':'>')+' '+value+' '+unit
      return <div key={key} className="quick-row">
        <button type="button" aria-pressed={active===expression} onClick={()=>apply(expression)}>
          <span>{t(title)}</span><small className="push" title={hint}>{hint}</small>
        </button>
        {key!=='server'&&<button type="button" title={'编辑'+title} aria-label={'编辑'+title} onClick={()=>{setEditing(key);setDraft(filters[key])}}><IconPencil/></button>}
        <button type="button" className="pin-filter" title={action} aria-label={action+' · '+t(title)} aria-pressed={pinned} onClick={()=>pin.change(key)}><IconPin/></button>
      </div>
    })}
  </div>
  const {levels,operator,value,unit}=draft
  const valid=levels?levels.length>0:Number.isFinite(+value)&&+value>0
  function save(){
    if(!valid)return
    const next={...filters,[editing]:levels?draft:{...draft,value:+value}}
    localStorage.setItem('quickFilters',JSON.stringify(next))
    pin.refresh();setFilters(next);setEditing('')
  }
  function convert(nextUnit){
    const converted=value===''?'':Number((nextUnit==='s'?value/1000:value*1000).toPrecision(15))
    setDraft({...draft,unit:nextUnit,value:converted})
  }
  return <div className="quick-options quick-editor">
    <div className="inline">
      <button type="button" title="返回快捷筛选" onClick={()=>setEditing('')}><IconArrowLeft/></button>
      <strong>编辑{quickTitles[editing]}</strong>
    </div>
    <div>{levels?'日志级别':'耗时阈值'}</div>
    {levels?<div className="quick-levels">{commonLevels.map(level=>{
      const selected=levels.includes(level)
      return <button type="button" key={level} aria-pressed={selected} onClick={()=>
        setDraft({levels:commonLevels.filter(item=>item===level?!selected:levels.includes(item))})}>{level}</button>
    })}</div>:<div className="quick-duration">
      <FieldPicker label="比较符" value={operator} editable={false} options={[['>=','≥'],['>','>']]} onChange={operator=>setDraft({...draft,operator})}/>
      <input autoFocus type="number" step="any" aria-label="耗时阈值" value={value} aria-invalid={!valid}
        onChange={event=>setDraft({...draft,value:event.target.value})}
        onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();save()}}}/>
      <FieldPicker label="时间单位" value={unit} editable={false} options={['ms','s']} onChange={convert}/>
    </div>}
    {!valid&&<small role="alert">{levels?'请至少选择一个日志级别':'耗时必须大于 0'}</small>}
    <div className="inline panel-actions">
      <button type="button" onClick={()=>setDraft(quickDefaults[editing])}>{t('恢复默认')}</button>
      <button type="button" className="push" onClick={()=>setEditing('')}>{t('取消')}</button>
      <button type="button" className="primary" disabled={!valid} onClick={save}>{t('保存')}</button>
    </div>
  </div>
}
const structuredFields=['level','time','status','duration','ms','method','kind','type']
function SearchScope({field,knownFields,open,onOpenChange,change}){
  const t=useT()
  const [text,setText]=useState('')
  const [index,select]=useState(0)
  const id=React.useId()
  const path=text.trim()
  const label=key=>!key?t('全部原文'):Object.hasOwn(names,key)?t(names[key]):key
  const keys=new Set(['','message',...knownFields.filter(key=>key!=='raw'&&!structuredFields.includes(key)),field])
  const matches=[...keys].filter(key=>(label(key)+' '+(key||'raw')).toLowerCase().includes(path.toLowerCase()))
  const custom=path&&path!=='raw'&&!keys.has(path)&&!matches.some(key=>label(key)===path)
  if(custom)matches.push(path)
  const active=Math.min(index,matches.length-1)
  function choose(key){
    change(key==='raw'?'':key)
    onOpenChange(false)
  }
  function navigate(event){
    if(event.nativeEvent.isComposing)return
    if(event.key==='Enter'){
      event.preventDefault()
      choose(matches[active])
    }else if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      event.preventDefault()
      const next=Math.max(0,Math.min(active+(event.key==='ArrowDown'?1:-1),matches.length-1))
      select(next)
      document.getElementById(id+'-'+next)?.scrollIntoView({block:'nearest'})
    }
  }
  return <Popover.Root open={open} onOpenChange={next=>{setText('');select(0);onOpenChange(next)}}>
    <Popover.Trigger type="button" className="scope" aria-label={t('搜索范围')} title={t('搜索范围')+' · '+label(field)} aria-pressed={!!field}>
      <span>{label(field)}</span><IconChevronDown/>
    </Popover.Trigger>
    <Popover.Portal container={document.querySelector('.app')}>
      <Popover.Content className="field-options scope-options" align="start" sideOffset={6} collisionPadding={8} onCloseAutoFocus={preserveNewFocus}>
        <input role="combobox" aria-label={t('搜索字段或输入路径')} placeholder={t('搜索字段或输入路径')} aria-expanded="true" aria-controls={id}
          aria-activedescendant={id+'-'+active} value={text} onChange={event=>{setText(event.target.value);select(0)}} onKeyDown={navigate}/>
        <div id={id} role="listbox" aria-label={t('字段路径')}>
          {matches.map((key,position)=><button key={key} id={id+'-'+position} type="button" tabIndex={-1} role="option" aria-selected={key===field}
            aria-label={label(key)} data-highlighted={active===position} onClick={()=>choose(key)}>
            {custom&&key===path?t('使用路径')+' · '+path:label(key)}
            {key!==label(key)&&<small>{key||'raw'}</small>}
            {key===field&&<IconCheck/>}
          </button>)}
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
}
export function useChart(search,focused,chart,setChart){
  const [requested,setRequested]=useState(null)
  const {result,progress}=search
  const hasBins=!!result?.bins?.length
  const deferred=search.canGenerate||result?.statsOnly
  const showChart=!focused&&(deferred?!!chart&&requested===search.scope:chart??(hasBins||!!(search.filtered&&result?.count===0)))
  const generate=()=>search.submit(search.applied,false,true)
  function toggleChart(){
    setChart(!showChart)
    if(!showChart&&deferred){
      setRequested(search.scope)
      if(search.canGenerate&&!progress)generate()
    }
  }
  useEffect(()=>{if(!deferred)setRequested(null)},[deferred])
  return {showChart,toggleChart,generate,setChart,hasBins}
}

function FilterStrip({search,knownFields,http}){
  const translate=useT()
  const {result,applied,progress,draft,choices}=search
  const levels=[...new Set([...commonLevels,...choices.level??[],...Object.keys(result?.levels??{}),...applied.include.level??[],...applied.exclude.level??[]])]
  const methods=http||knownFields.includes('method')||applied.include.method||applied.exclude.method
  const classes=draft.httpClasses??[]
  const status=methods||knownFields.includes('status')||knownFields.includes('StatusCode')||classes.length
  return <div className="filter-strip">
    <div className="legend" role="group" aria-label={translate('日志级别')}>
      <strong>{translate('日志级别')}</strong>
      <button disabled={!!progress} aria-pressed={!applied.include.level&&!applied.exclude.level} onClick={search.clearLevels}>{translate('全部')}</button>
      {levels.map(level=><button disabled={!!progress} key={level} aria-pressed={!!applied.include.level?.includes(level)}
        onClick={()=>search.toggle('include','level',level)}><i className={level}/>{level}{result?.levels[level]!=null&&<small>{fmt(result.levels[level])}</small>}</button>)}
    </div>
    {methods&&<div role="group" aria-label={translate('请求方法')}><strong>{translate('请求方法')}</strong>
      {[...new Set([...commonMethods,...choices.method??[],...applied.include.method??[]])].map(method=><button key={method} disabled={!!progress}
        aria-pressed={!!applied.include.method?.includes(method)} onClick={()=>search.toggle('include','method',method)}>{method}</button>)}
    </div>}
    {!!status&&<div role="group" aria-label={translate('状态码')}><strong>{translate('状态码')}</strong>
      {[2,3,4,5].map(code=><button key={code} disabled={!!progress} aria-pressed={classes.includes(code)}
        onClick={()=>search.update({httpClasses:classes.includes(code)?classes.filter(value=>value!==code):[...classes,code]})}>{code}xx</button>)}
    </div>}
  </div>
}

export function SearchBar({search,jump,findRef,saved,historyPanel,focused,mode,setMode,chart,view,zone,openRules,sampleFields,http}){
  const t=useT()
  const [metrics,setMetrics]=useState(false)
  const [expanded,setExpanded]=useState(false)
  const {applied,result,progress,error,previous,hit,submit,cancel,chips,clear}=search
  const {edits,setEdits,draft,update,composition}=search
  const knownFields=[...new Set([...sampleFields,...result?.knownFields??[],...Object.keys(search.choices).filter(key=>search.choices[key].length),...draft.facet_fields??[]])]
  if(result?.columns?.trace&&!knownFields.includes('trace'))knownFields.push('trace')
  const [pinned,setPinned]=useState(readQuickPins)
  const [,refresh]=React.useReducer(value=>value+1,0)
  const pin={keys:pinned,refresh,change:key=>{
    const next=pinned.includes(key)?pinned.filter(item=>item!==key):[...pinned,key]
    localStorage.quickPin=next.join(',')
    setPinned(next)
  }}
  React.useImperativeHandle(findRef,()=>openFind)
  const [panel,setPanel]=useState('')
  const [find,setFind]=useState(null)
  const wrap=useRef(null)
  const main=useRef(null)
  const finder=useRef(null)
  const term=find??applied.locate
  const ready=!!applied.locate&&!find&&!progress&&!!result
  function openFind(text){
    setPanel('')
    if(typeof text==='string'){
      setFind(null)
      submit({...applied,locate:{...keyword,text}})
      return
    }
    if(finder.current){finder.current.focus();finder.current.select()}
    else setFind(keyword)
  }
  function closeFind(){
    if(progress?.find)cancel()
    setFind(null)
    if(applied.locate)submit({...applied,locate:null},false)
    main.current.focus()
  }
  useEffect(()=>{
    function key(event){
      if(event.isComposing||document.querySelector('dialog[open],.view-menu [role=menu],.field-options')||event.target.closest?.('.query-editor')?.querySelector('[role=listbox]'))return
      if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='f'){
        event.preventDefault();openFind()
      }else if(event.key==='Escape'&&(panel||term)){
        event.preventDefault();event.stopPropagation()
        if(panel)setPanel('')
        else closeFind()
      }
    }
    function outside(event){
      if(panel==='options'&&!event.target.closest('.search-box'))setPanel('')
      if(panel==='tags'&&!event.target.closest('.query-tags'))setPanel('')
    }
    document.addEventListener('keydown',key,true)
    document.addEventListener('pointerdown',outside)
    return ()=>{
      document.removeEventListener('keydown',key,true)
      document.removeEventListener('pointerdown',outside)
    }
  })
  useEffect(()=>{if(applied===initial){setPanel('');setEdits(null);setFind(null)}},[applied])
  async function apply(incoming){
    const {intersectExpression,...patch}=incoming
    const next={...draft,...patch}
    let manual=patch.expression
    if(intersectExpression)manual=appendConditions(next.manualExpression??next.expression??'',[intersectExpression])
    if(await submit(manual!=null?combined(next,manual):next))setPanel('')
  }
  async function locate(direction){
    if(!term.text||progress)return
    if(ready){if(result.hits)jump(direction);return}
    if(await submit({...applied,locate:term}))setFind(current=>current===term?null:current)
  }
  const advanced=panel==='advanced'
  const toggleQuick=expression=>{
    setPanel('')
    applyQuick(search,expression)
  }
  const pinnedFilters=pinned.length?readQuickFilters():null
  const {showChart,hasBins,generate,setChart}=chart
  const trends=metrics&&hasBins
  const analysis=useMetrics(result,showChart&&trends)
  const timeOpen=panel==='time'
  const changePanel=name=>open=>setPanel(current=>open?name:current===name?'':current)
  function changeTimePanel(open){
    changePanel('time')(open)
    if(open&&search.canGenerate&&!search.live&&!progress)generate()
  }
  const rangeLabel=applied.range?.map(day)
  const period=!rangeLabel?t('全时段'):rangeLabel[0]===rangeLabel[1]?applied.range.map(value=>clock(value).slice(0,8)).join(' – '):rangeLabel.map(value=>value.slice(5)).join(' – ')
  return <>
    <div className="search-wrap" ref={wrap}>
      <div className="search">
        <form className="search-box" onSubmit={event=>{event.preventDefault();if(!event.nativeEvent.isComposing){setPanel('');if(edits||!result||error)update({})}}}>
        <button type="submit" title={t('执行查询 (Enter) · 聚焦搜索 (Ctrl/⌘ + K)')}><IconSearch/></button>
        <SearchScope field={draft.field} knownFields={knownFields} open={panel==='scope'} onOpenChange={changePanel('scope')} change={search.changeScope}/>
        <input ref={main} onFocus={()=>setPanel('options')} onClick={()=>setPanel('options')} type="search" aria-label={t('查询内容')} placeholder={t('筛选日志…')} {...composition} value={draft.text} onChange={event=>update({text:event.target.value},350)}/>
        {!edits&&<kbd>{navigator.platform.includes('Mac')?'⌘':'Ctrl'} K</kbd>}
        <button type="button" title={t('搜索选项')} aria-expanded={panel==='options'} onClick={()=>setPanel(panel==='options'?'':'options')}><IconChevronDown/></button>
        {panel==='options'&&<div className="reading-menu options">
          <div><MatchOptions term={draft} update={update}/><button type="button" title="按字面分块搜索超长记录，可能较慢" disabled={!!draft.regex||!!draft.field} aria-pressed={!!draft.full_text&&!draft.regex&&!draft.field} onClick={()=>update({full_text:!draft.full_text})}>搜索完整原文</button><button type="button" onClick={()=>{setPanel('');historyPanel()}}>{t('已存查询与历史')}</button>
          {previous&&!chips.length&&<button type="button" title={t('撤销')} onClick={()=>{setPanel('');submit(previous)}}><IconArrowBackUp/></button>}</div>
          {[...saved.slice(0,4),...search.history.slice(0,4).map(query=>({query,name:query.text||query.expression||Object.values(query.include).flat().join(', ')||t('全部日志')}))].map(({name,query},index)=>
            <button key={index} type="button" onClick={()=>{setPanel('');submit(query)}}>{name}</button>)}
        </div>}
        </form>
        <QuickLinks variant="inline" search={search}/>
        {pinned.length>0&&<div className="quick-pins" role="group" aria-label={t('快捷筛选')}>
          {pinned.map(key=>{
            const expression=quickExpression(key,pinnedFilters)
            return <button key={key} className="quick-pin" type="button" aria-pressed={applied.quick===expression} onClick={()=>toggleQuick(expression)}>{t(quickOptions[key])}</button>
          })}
        </div>}
        <Popover.Root open={advanced} onOpenChange={changePanel('advanced')}>
          <Popover.Trigger className="filter-toggle" title={t('筛选')} aria-label={t('筛选')}><IconFilter/><span>{t('筛选')}</span>{chips.length>0&&<b>{chips.length}</b>}</Popover.Trigger>
          <Popover.Portal container={wrap.current}><Advanced {...{pin,toggleQuick,knownFields}} search={search} close={()=>setPanel('')}/></Popover.Portal>
        </Popover.Root>
        <Popover.Root open={timeOpen} onOpenChange={changeTimePanel}>
          <Popover.Trigger className="time-toggle" title={t('时间范围')} aria-label={t('时间范围')} aria-pressed={!!applied.range}><IconClock/><span>{period}</span><IconChevronDown/></Popover.Trigger>
          <Popover.Portal container={wrap.current}><TimeRange live={search.live} filtered={search.filtered} sourceLast={search.sourceLast} zone={zone} applied={applied.range} result={result} pending={!!progress&&!result} apply={range=>{setPanel('');submit({...draft,range,rolling:null})}} close={()=>setPanel('')}/></Popover.Portal>
        </Popover.Root>
        <div className="reading-tabs">
          {['表格','原文','键值'].map((name,index)=><button key={name} type="button" aria-pressed={mode===index} onClick={()=>setMode(index)}>{t(name)}</button>)}
        </div>
        {view}
      </div>
        {(chips.length>0||result?.errors.length>0||Object.keys(result?.truncations??{}).length>0)&&<div className="query-tags">
          {Object.keys(result?.truncations??{}).length>0&&<small title={applied.full_text&&!applied.field&&!applied.regex?'已搜索完整原文，结果仍显示前缀':'默认仅搜索前缀，可在关键词选项中开启「搜索完整原文」'}>超长日志 {Object.values(result.truncations).reduce((sum,item)=>sum+item.total,0)}</small>}
          {result?.errors.length>0&&<strong className="danger" title={t('部分来源未完成')}>!</strong>}
          {chips.length>0&&<div className="tag-list" data-open={panel==='tags'}>
            {chips.map(([label,remove],index)=><button type="button" className="tag" title={label} key={index} onClick={()=>{setPanel('');remove()}}><span>{label}</span><IconX/></button>)}
          </div>}
          {chips.length>0&&<button type="button" className="tag-more" aria-label={t('已选条件')} aria-expanded={panel==='tags'} onClick={()=>setPanel(panel==='tags'?'':'tags')}>
            {chips.length>2&&<span className="wide-count">+{chips.length-2}</span>}
            {chips.length>1&&<span className="medium-count">+{chips.length-1}</span>}
            <span className="narrow-count">{t('已选条件')} · {chips.length}</span>
          </button>}
          {previous&&<button type="button" title={t('撤销')} onClick={()=>{setPanel('');submit(previous)}}><IconArrowBackUp/></button>}
          {chips.length>0&&<button type="button" className="clear-query" aria-label={t('清空')} title={t('清空')} onClick={()=>{setEdits(null);setFind(null);setPanel('');clear()}}><span>{t('清空')}</span><IconX/></button>}
        </div>}

      {progress&&<div className="query-state">
        <progress aria-label={t('查询进度')} value={progress.total?progress.read/progress.total:undefined}/>
        <div>
          {progress.sorting?'正在排序和汇总':progress.total?'扫描 '+Math.floor(progress.read/progress.total*100)+'%':'准备查询'}
          <span>{(progress.find?progress.hits:progress.count)?'已发现 '+fmt(progress.find?progress.hits:progress.count):'暂未命中'}{result&&' · 当前列表保留上次结果'}</span>
          {!!progress.estimate&&<span>临时库 {Math.ceil(progress.disk/1048576)||0} MiB · 粗估 {Math.ceil(progress.estimate/1048576)} MiB</span>}
          {progress.quota&&progress.estimate>progress.quota&&<span>预计超过单库配额 {Math.ceil(progress.quota/1048576)} MiB，可缩小来源范围</span>}
          {progress.leaders?.length>0&&<span title="文件编号 / 起始行">暂定最慢 {progress.leaders.map(([ms,id,line])=>ms+' ms (#'+id+'/'+line+')').join(' · ')}</span>}
          <button className="push" onClick={()=>cancel()}>{t('取消查询')}</button>
        </div>
      </div>}
      {term&&<form className="finder" aria-label={t('在结果中查找')} onSubmit={event=>{event.preventDefault();locate(1)}}>
        <input autoFocus ref={finder} aria-label={t('查找内容')} placeholder={t('在当前结果中查找')} value={term.text}
          onChange={event=>setFind({...term,text:event.target.value})}
          onKeyDown={event=>{
            if(event.key==='Enter'&&!event.nativeEvent.isComposing){
              event.preventDefault();locate(event.shiftKey?-1:1)
            }
          }}/>
        <MatchOptions term={term} update={patch=>setFind({...term,...patch})}/>
        {ready&&<small aria-live="polite">{result.hits?(hit+1)+' / '+fmt(result.hits):'0 个命中'}</small>}
        <button type="button" title={t('上个命中')} disabled={!ready||!result.hits} onClick={()=>jump(-1)}><IconChevronUp/></button>
        <button type="submit" title={t('下个命中')} disabled={!term.text||!!progress||(ready&&!result.hits)}><IconChevronDown/></button>
        <button type="button" title={t('仅显示命中项')} disabled={!ready||!result.hits} onClick={()=>apply(narrow(applied))}><IconFilter/></button>
        <button type="button" title={t('关闭查找')} onClick={closeFind}><IconX/></button>
      </form>}
    </div>
    {error&&<details className="query-error" role="alert"><summary>{error.includes('regex')?'正则表达式无效，请检查括号及转义':/[\u4e00-\u9fff]/.test(error)?error:'查询失败，请检查条件和可用空间'} · 查看详情</summary><pre>{error}</pre></details>}
    {result?.statsTable&&<StatsTable key={'stats-'+result.token} table={result.statsTable}/>}
    {showChart&&<div className="chart-switch">
      <div className="chart-segments" role="group" aria-label={t('图表')}>
        <button aria-pressed={!trends} onClick={()=>setMetrics(false)}><IconChartHistogram/>{t('日志分布')}</button>
        <button disabled={!hasBins} aria-pressed={trends} onClick={()=>setMetrics(true)}>
          <IconChartLine/>{t('指标趋势')}
          {analysis.status==='loading'&&<i className="metric-spinner" aria-hidden="true"/>}
          {!trends&&analysis.status==='ready'&&<IconCheck className="metric-ready" aria-hidden="true"/>}
        </button>
      </div>
      {analysis.status==='loading'&&<button className="cancel-metric" onClick={analysis.cancel}>{t('取消计算')}</button>}
      {trends&&analysis.status==='ready'&&<button title={t('刷新指标')} onClick={analysis.load}><IconRefresh/></button>}
      {!trends&&hasBins&&<div className="chart-hints">
        {result.missing>0&&<span>{fmt(result.missing)} {t('条无时间戳未绘制')}</span>}
        <span>{zone==='local'?t('本地时间'):zone}</span><span>{t('拖选时段')}</span>
      </div>}
      {!trends&&hasBins&&<button className="push" title={t(expanded?'紧凑显示':'展开分布')} onClick={()=>setExpanded(!expanded)}>{expanded?<IconChevronUp/>:<IconChevronDown/>}</button>}
      <button className={trends||!hasBins?'push':''} title={t('收起图表')} onClick={()=>setChart(false)}><IconX/></button>
    </div>}
    {showChart&&trends&&<MetricsChart result={result} apply={apply} metrics={analysis}/>}
    {showChart&&!trends&&<Timeline {...{search,result,expanded,openRules,generate}} key={result?.token} apply={range=>apply({range,rolling:null})}/>}
    {!focused&&<FilterStrip {...{search,knownFields,http}}/>}

  </>
}

function TimeRange({live,sourceLast,filtered,apply,applied,result,pending,close,zone}){
  const t=useT()
  const [error,setError]=useState('')
  const origin=result?.bins?.length?result.origin:null
  const latest=result?.lastStamp??(origin!=null?origin+result.bins.length*result.width-1:null)
  const [basis,choose]=useState(live?'now':filtered?'match':'log')
  const logEnd=filtered?sourceLast:latest
  const ends={log:logEnd,match:filtered?latest:null,now:Date.now()*1000}
  const until=latest==null?null:Math.ceil((latest+1)/1000)*1000
  const local=value=>value==null?'':day(value)+'T'+clock(value)
  const initialFrom=local(applied?.[0]??result?.firstStamp??origin)
  const initialTo=local(applied?Math.ceil(applied[1]/1000)*1000:until)
  function submit(event){
    event.preventDefault()
    const fields=new FormData(event.currentTarget)
    const range=['from','to'].map((name,index)=>{
      const value=parseTime(fields.get(name))
      return applied&&value===parseTime(index?initialTo:initialFrom)?applied[index]:value
    })
    if(range[0]<range[1])apply(range)
    else setError('结束时间须晚于开始时间')
  }
  return <Popover.Content onCloseAutoFocus={preserveNewFocus} align="end" collisionPadding={10} sideOffset={6} aria-label={t('时间范围')} className="time-panel">
    <form className="range" onSubmit={submit}>
    <div className="inline"><strong>{t('时间范围')}</strong><small className="push">{zone==='local'?t('本地时间'):zone}</small></div>
    {result?.firstStamp!=null&&latest!=null&&<small>{filtered?'当前匹配首末时间':t('日志首末时间')}<br/>{dateTime(result.firstStamp)} – {dateTime(latest)}</small>}
    <label>{t('时间基准')}<select value={basis} onChange={event=>choose(event.target.value)}>
      <option value="log" disabled={logEnd==null}>{t('日志末尾')}</option>
      {filtered&&<option value="match" disabled={latest==null}>{t('当前匹配末尾')}</option>}
      <option value="now">{t('当前时间')}</option>
    </select></label>
    <small role="status">{ends[basis]!=null?t('截至')+' '+dateTime(ends[basis]):pending?t('正在统计…'):t('暂无时间统计，请选择当前时间或手动填写')}</small>
    <div className="presets">
    {[5,15,30,60].map(minutes=><button key={minutes} type="button" disabled={ends[basis]==null} onClick={()=>{
      const end=basis==='now'?Date.now()*1000:ends[basis]+1
      apply([end-minutes*60000000,end])
    }}>{minutes} {t('分钟')}</button>)}
    </div>
    <label>{t('起点')} <input type="datetime-local" name="from" step="0.001" defaultValue={initialFrom} required/></label>
    <label>{t('终点（不含）')} <input type="datetime-local" name="to" step="0.001" defaultValue={initialTo} required/></label>
    {error&&<strong role="alert" className="danger">{error}</strong>}
    <div className="inline panel-actions"><button type="button" onClick={()=>apply(null)}>{t('全时段')}</button>
      <button type="button" className="push" onClick={close}>{t('关闭')}</button>
      <button className="btn primary" type="submit">{t('应用')}</button></div>
  </form></Popover.Content>
}

function Timeline({result,apply,search,expanded,openRules,generate}){
  const t=useT()
  const {origin,width,bins=[]}=result??{}
  const [drag,setDrag]=useState(null)
  const [hover,setHover]=useState(null)

  const peak=Math.max(1,...bins.map(bin=>Object.values(bin).reduce((sum,count)=>sum+count,0)))
  const end=(origin||0)+bins.length*(width||0)
  const sameDay=day(origin||0)===day(end)
  const tick=stamp=>{
    const label=dateTime(stamp)
    const short=width>=60000000?5:width>=1000000?8:12
    return <time title={label}>{sameDay?clock(stamp).slice(0,short):label.slice(5,11+short)}</time>
  }
  function index(event){
    const box=event.currentTarget.getBoundingClientRect()
    return Math.min(bins.length-1,Math.max(0,Math.floor((event.clientX-box.left)*bins.length/box.width)))
  }
  return <section className={'timeline'+(expanded?' expanded':'')}>
    {!bins.length?<div className="bars empty-chart">
      {!result?(search.progress?<span role="status">{t('正在统计…')}</span>:<button onClick={generate}>{t('重新统计')}</button>):result.count?<span>无可用时间 {openRules&&<button onClick={openRules}>{t('解析规则')}</button>}</span>:'没有匹配记录'}
    </div>:<div className="bars" onPointerDown={event=>{
      event.currentTarget.setPointerCapture(event.pointerId)
      setHover(null)
      setDrag([index(event),index(event)])
    }} onPointerMove={event=>drag?setDrag([drag[0],index(event)]):setHover(index(event))}
      onPointerLeave={()=>setHover(null)}
      onPointerCancel={()=>setDrag(null)} onPointerUp={event=>{
        if(!drag)return
        const end=index(event)
        apply([origin+Math.min(drag[0],end)*width,origin+(Math.max(drag[0],end)+1)*width]);setDrag(null)
      }}>
      {bins.map((bin,position)=><div key={position} className={drag&&position>=Math.min(...drag)&&position<=Math.max(...drag)?'brushed':''}>
        {Object.entries(bin).map(([level,count])=><i key={level} className={level} style={{height:count/peak*100+'%'}}/>)}
      </div>)}
      {hover!=null&&<section role="tooltip" className={hover>=bins.length/2?'before':''} style={{'--anchor':(hover+.5)/bins.length*100+'%'}}>
        {dateTime(origin+width*hover)}
        {Object.entries(bins[hover]).map(([level,count])=><p key={level}><span className={level}>{level||'未知'}</span>{fmt(count)}</p>)}
        <p>合计 <b>{fmt(Object.values(bins[hover]).reduce((sum,count)=>sum+count,0))}</b></p>
      </section>}
    </div>}
    <small style={{visibility:bins.length?undefined:'hidden'}}>{tick(origin||0)}
      {[.25,.5,.75].map(fraction=><span key={fraction}>{tick((origin||0)+Math.floor(bins.length*(width||0)*fraction))}</span>)}
      {tick(end)}</small>
  </section>
}
