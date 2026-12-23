import React,{useEffect,useRef,useState} from 'react'
import {IconSearch,IconArrowBackUp,IconChevronUp,IconChevronDown,IconX,IconChartHistogram,IconMinus,IconClock} from '@tabler/icons-react'
const invoke=window.__TAURI__.core.invoke
const initial={text:'',field:'',regex:false,sensitive:false,find:false,expression:'',include:{},exclude:{},range:null,sort:'',desc:false,second:'',second_desc:false}
const names={time:'时间',level:'级别',service:'服务',trace:'Trace ID',message:'消息',duration:'耗时',status:'状态码'}
const fmt=value=>value.toLocaleString('zh-CN')
const clock=value=>new Date(value/1000).toLocaleTimeString('zh-CN',{hour12:false,fractionalSecondDigits:3,hour:'2-digit',minute:'2-digit',second:'2-digit'})
export function useSearch(files,revision,reset,warn,frozen){
  const [applied,setApplied]=useState(initial)
  const [previous,setPrevious]=useState(null)
  const [result,setResult]=useState(null)
  const [choices,setChoices]=useState({})
  const [progress,setProgress]=useState(null)
  const [error,setError]=useState('')
  const [hit,setHit]=useState(0)
  const serial=useRef(0)
  const scope=files.map(file=>file.id).join(',')+'/'+revision
  const small=files.length&&files.every(file=>!file.live&&file.size<=2000000)&&files.length<=8
  const generation=files.filter(file=>file.live).map(file=>file.live.revision).join(',')
  const automatic=files.length>1&&small?'time':''
  const active=result?.scope===scope?result:null
  function cancel(clear=false){
    const token=serial.current++
    invoke('cancel_query',{token:clear?0:token}).catch(reason=>warn(String(reason)))
    setProgress(null)
  }
  async function submit(options,remember=true){
    const token=++serial.current
    setProgress({});setError('')
    try{
      await invoke('search',{token,query:{...options,ids:files.map(file=>file.id)}})
      while(token===serial.current){
        const response=await invoke('poll_query',{token})
        if(token!==serial.current)return
        if(response.summary){
          if(remember)setPrevious(applied)
          setApplied(options);setProgress(null);setHit(0)
          if(remember)reset()
          setResult({...response.summary,token,scope,generation})
          setChoices(old=>Object.fromEntries(Object.entries(response.summary.facets).map(([field,entries])=>
            [field,Array.from(new Set([...entries.map(([value])=>value),...(old[field]||[])])).slice(0,25)])))
          if(response.summary.errors.length)warn(response.summary.errors.join('\n'))
          return
        }
        setProgress({...response.progress,find:options.find})
        await new Promise(resolve=>setTimeout(resolve,80))
      }
    }catch(reason){
      if(token===serial.current){setError(String(reason));setProgress(null)}
    }
  }
  useEffect(()=>{
    setResult(null);setError('');setPrevious(null);setChoices({})
    const options={...applied,sort:applied.sort||automatic}
    if(!files.length)setApplied(initial)
    else if(small||JSON.stringify(applied)!==JSON.stringify(initial))submit(options,false)
    return ()=>cancel(true)
  },[scope])
  useEffect(()=>{
    if(!frozen&&generation&&active&&generation!==active.generation&&!progress&&!error&&!applied.sort)submit(applied,false)
  },[generation,active?.token,frozen])
  function sort(field,shift){
    if(shift&&applied.sort&&field!==applied.sort){
      submit({...applied,second:field,second_desc:field===applied.second?!applied.second_desc:false})
    }else submit({...applied,sort:field,desc:applied.sort===field?!applied.desc:field==='duration',second:'',second_desc:false})
  }
  function toggle(group,field,value){
    const options={...applied}
    for(const side of ['include','exclude']){
      const current=applied[side][field]||[]
      const next=group===side&&!current.includes(value)?[...current,value]:current.filter(item=>item!==value)
      options[side]={...applied[side]}
      if(next.length)options[side][field]=next
      else delete options[side][field]
    }
    submit(options)
  }
  return {applied,previous,result:active,choices,progress,error,hit,setHit,submit,cancel,sort,toggle,
    release:()=>{cancel(true);reset();setPrevious(null);setApplied(initial);setChoices({});setResult(null);setError('')},
    clear:()=>{cancel(true);reset();setPrevious(applied);setApplied({...initial,sort:automatic});setResult(null);setError('');if(small)submit({...initial,sort:automatic},false)}}
}

export function Facets({search}){
  const {applied,result,toggle}=search
  if(!result)return null
  return Object.entries(search.choices).map(([field,entries])=>entries.length>0&&
    <section className="facet" key={field}>
      <h3>{names[field]}</h3>
      {entries.map(value=><div key={value}>
        <button aria-pressed={!!applied.include[field]?.includes(value)} onClick={()=>toggle('include',field,value)}>
          <span className={field==='level'?value:''}>{value}</span><small className="push">{fmt(result.facets[field].find(([name])=>name===value)?.[1]??0)}</small>
        </button>
        <button title={'排除 '+value} onClick={()=>toggle('exclude',field,value)}><IconMinus/></button>
      </div>)}
    </section>)
}

export function SearchBar({search,jump}){
  const {applied,result,progress,error,previous,hit,submit,cancel,toggle,clear}=search
  const [draft,setDraft]=useState(applied)
  const [kind,setKind]=useState('filter')
  const [chart,setChart]=useState(true)
  const [timeOpen,setTimeOpen]=useState(false)
  useEffect(()=>{setDraft(applied);setKind(applied.find?'find':applied.expression?'expression':'filter')},[applied])
  const update=patch=>setDraft({...draft,...patch})
  const chips=[]
  for(const group of ['include','exclude'])for(const [field,values] of Object.entries(applied[group])){
    for(const value of values)chips.push([ (group==='exclude'?'排除 ':'')+names[field]+' · '+value,()=>toggle(group,field,value)])
  }
  if(applied.range)chips.push([applied.range.map(clock).join(' – '),()=>submit({...applied,range:null})])
  if(applied.text)chips.push([(applied.find?'查找 ':'筛选 ')+applied.text,()=>submit({...applied,text:'',find:false})])
  if(applied.expression)chips.push([applied.expression,()=>submit({...applied,expression:''})])
  const expression=kind==='expression'
  const submitDraft=event=>{
    event.preventDefault()
    submit({...applied,text:draft.text,expression:draft.expression,find:expression?applied.find:kind==='find',field:draft.field,regex:draft.regex,sensitive:draft.sensitive})
  }
  return <>
    <form className="search" onSubmit={submitDraft}>
      <select aria-label="查询方式" value={kind} onChange={event=>setKind(event.target.value)}>
        <option value="filter">筛选</option><option value="find">查找</option><option value="expression">条件</option>
      </select>
      {!expression&&<input className="target" placeholder="原文" aria-label="查询字段" title="留空查原文，或输入字段路径" value={draft.field} onChange={event=>update({field:event.target.value})}/>}
      <input type="search" aria-label="查询内容" placeholder={expression?'service = report AND level IN (WARN, ERROR)':'输入关键词，按回车执行'} value={expression?draft.expression:draft.text} onChange={event=>update({[expression?'expression':'text']:event.target.value})}/>
      {!expression&&[['sensitive','Aa','区分大小写'],['regex','.*','正则表达式']].map(([field,label,title])=>
        <button key={field} type="button" title={title} aria-pressed={draft[field]} onClick={()=>update({[field]:!draft[field]})}>{label}</button>)}
      <button type="submit" title="执行查询"><IconSearch/></button>
      <button title="时间范围" type="button" aria-pressed={timeOpen} onClick={()=>setTimeOpen(!timeOpen)}><IconClock/></button>
      <button title="时间分布" type="button" aria-pressed={chart} onClick={()=>setChart(!chart)}><IconChartHistogram/></button>
    </form>
    {timeOpen&&<TimeRange apply={range=>{setTimeOpen(false);submit({...applied,range})}}/>}
    {error&&<div className="query-error" role="alert">{error}</div>}
    {progress&&<div className="query-state">
      {progress.sorting?'正在排序和汇总':progress.total?'扫描 '+Math.floor(progress.read/progress.total*100)+'%':'准备查询'}
      <span>{(progress.find?progress.hits:progress.count)?'已发现 '+fmt(progress.find?progress.hits:progress.count):'暂未命中'} · 当前列表保留上次结果</span>
      {progress.leaders?.length>0&&<span title="文件编号 / 起始行">暂定最慢 {progress.leaders.map(([ms,id,line])=>ms+' ms (#'+id+'/'+line+')').join(' · ')}</span>}
      <button className="push" onClick={()=>cancel()}>取消查询</button>
    </div>}
    {(chips.length>0||previous||result?.errors.length>0)&&<div className="query-tags">
      {applied.find&&result?.hits===0&&<small>0 个命中</small>}
      {result?.errors.length>0&&<strong>部分来源未完成</strong>}
      {applied.find&&result?.hits>0&&<>
        <small>{hit+1}/{fmt(result.hits)}</small>
        <button title="上个命中" onClick={()=>jump(-1)}><IconChevronUp/></button>
        <button title="下个命中" onClick={()=>jump(1)}><IconChevronDown/></button>
      </>}
      {chips.map(([label,remove])=><button className="tag" key={label} onClick={remove}>{label}<IconX/></button>)}
      {previous&&<button className="push" title="撤销" onClick={()=>submit(previous)}><IconArrowBackUp/></button>}
      <button onClick={clear}>清空</button>
    </div>}
    {chart&&result&&<Timeline result={result} apply={range=>submit({...applied,range})}/>}
  </>
}

function TimeRange({apply}){
  const [error,setError]=useState('')
  function submit(event){
    event.preventDefault()
    const fields=new FormData(event.currentTarget)
    const range=['from','to'].map(name=>new Date(fields.get(name)).getTime()*1000)
    if(range[0]<range[1])apply(range)
    else setError('结束时间须晚于开始时间')
  }
  return <form className="range" onSubmit={submit}>
    <label>本地起点 <input type="datetime-local" name="from" step="0.001" required/></label>
    <label>终点（不含） <input type="datetime-local" name="to" step="0.001" required/></label>
    <button className="btn" type="submit">应用</button>
    {[15,60].map(minutes=><button key={minutes} type="button" onClick={()=>{
      const now=Date.now()*1000
      apply([now-minutes*60000000,now])
    }}>最近 {minutes} 分钟</button>)}
    <strong>{error}</strong>
  </form>
}

function Timeline({result,apply}){
  const {origin,width,bins,missing}=result
  const [drag,setDrag]=useState(null)
  if(!bins.length)return <small className="time-note">{missing?'无可用时间':'没有匹配记录'}</small>
  const peak=Math.max(...bins.map(bin=>Object.values(bin).reduce((sum,count)=>sum+count,0)))
  function index(event){
    const box=event.currentTarget.getBoundingClientRect()
    return Math.min(bins.length-1,Math.max(0,Math.floor((event.clientX-box.left)*bins.length/box.width)))
  }
  return <section className="timeline">
    <div className="bars" onPointerDown={event=>{
      event.currentTarget.setPointerCapture(event.pointerId)
      setDrag([index(event),index(event)])
    }} onPointerMove={event=>drag&&setDrag([drag[0],index(event)])}
      onPointerCancel={()=>setDrag(null)} onPointerUp={event=>{
        if(!drag)return
        const end=index(event)
        apply([origin+Math.min(drag[0],end)*width,origin+(Math.max(drag[0],end)+1)*width]);setDrag(null)
      }}>
      {bins.map((bin,position)=><div key={position} className={drag&&position>=Math.min(...drag)&&position<=Math.max(...drag)?'brushed':''}
        title={clock(origin+width*position)+'  '+Object.entries(bin).map(([level,count])=>(level||'未知')+' '+count).join(' · ')}>
        {Object.entries(bin).map(([level,count])=><i key={level} className={level} style={{height:count/peak*100+'%'}}/>)}
      </div>)}
    </div>
    <small>{clock(origin)}<span>拖选时段{missing>0?' · 排除无时间 '+fmt(missing)+' 条':''}</span>{clock(origin+bins.length*width)}</small>
  </section>
}
