import React,{useEffect,useRef,useState,useLayoutEffect} from 'react'
import {VIRTUAL_ROW_HEIGHT} from './tokens.js'
import {Panel,copyToClipboard} from './Tools'
import {FormattedPreview,formatHint,jsonPayload} from './FormattedPreview'
import {Stack} from './Decoder'
import {useT} from './i18n'
import {dateLabel} from './Ops'
import VirtualList,{invokeWindow} from './VirtualList'

const invoke=window.__TAURI__.core.invoke
let serial=Date.now()*100
const empty={start:0,rows:[],loading:false}
function Lane({lane,files,origins,anchor,pick,linked}){
  const [id,select]=useState(files[lane%files.length].id)
  const [fixed,pin]=useState(false)
  const [raw,mode]=useState(false)
  const [text,filter]=useState('')
  const [term,apply]=useState('')
  const [levels,setLevels]=useState([])
  const [regex,setRegex]=useState(false)
  const [query,result]=useState(null)
  const [message,warn]=useState('')
  const [page,show]=useState(empty)
  const request=useRef(0)
  const list=useRef(null)
  const current=useRef(null)
  const [selected,focus]=useState(null)
  const [busy,wait]=useState(false)
  const t=useT()
  function cancel(){
    if(current.current)invoke('cancel_query',{token:current.current}).catch(()=>{})
    current.current=null
    request.current++
    wait(false)
  }
  async function read(token,start,limit,position=null){
    const seq=++request.current
    show(old=>({...old,start,loading:true}))
    try{
      const data=await invokeWindow('query_window',{token,start,limit,hit:null})
      if(seq!==request.current||token!==current.current)return
      show({...data,start:data.start??start,loading:false,position})
      if(position!=null)focus(position)
    }catch(reason){if(seq===request.current){show(empty);warn(String(reason))}}
  }
  useEffect(()=>{
    const token=++serial
    current.current=token
    wait(true);show(empty);result(null);focus(null);warn('')
    async function search(){
      try{
        await invoke('search',{token,query:{lane,ids:[id],text:term,regex,include:levels.length?{level:levels}:{},sort:'time'}})
        while(current.current===token){
          const response=await invoke('poll_query',{token})
          if(current.current!==token)return
          if(response.summary){
            const summary=response.summary
            if(summary.errors?.length)throw Error(summary.errors.join(' · '))
            result({...summary,token});wait(false);warn('')
            await read(token,0,64)
            return
          }
          warn('正在查询 · '+(response.progress?.read||0))
          await new Promise(resolve=>setTimeout(resolve,80))
        }
      }catch(reason){if(token===current.current){warn(String(reason));wait(false)}}
    }
    search()
    return cancel
  },[id,term,levels,regex])
  useEffect(()=>{
    if(!linked||fixed||!query||query.firstStamp==null||anchor?.row.stamp==null||anchor.lane===lane)return
    const {token}=query
    let valid=true
    invoke('locate',{token,target:{kind:'time',stamp:anchor.row.stamp,lane}}).then(position=>{
      if(!valid)return
      warn('')
      read(token,Math.max(0,Math.min(position-8,query.count-64)),64,position)
    }).catch(reason=>{if(valid){focus(null);warn(String(reason))}})
    return ()=>{valid=false}
  },[query,anchor,linked,fixed,lane])
  useLayoutEffect(()=>{
    if(page.position!=null&&!page.loading)list.current?.children[page.position-page.start]?.scrollIntoView({block:'center'})
  },[page])
  const file=files.find(item=>item.id===id)
  return <section className="ops-lane" aria-label={t('阅读栏 {number}',{number:lane+1})}>
    <div className="ops-inline">
      <select value={id} aria-label={t('来源')} onChange={event=>select(Number(event.target.value))}>{files.map(item=><option key={item.id} value={item.id}>{origins[item.id]?.name||item.name}</option>)}</select>
      <button aria-pressed={fixed} onClick={()=>pin(!fixed)}>{t('固定')}</button>
      <button aria-pressed={raw} onClick={()=>mode(!raw)}>{t(raw?'原文':'摘要')}</button>
    </div>
    <form className="ops-inline" onSubmit={event=>{event.preventDefault();apply(text)}}>
      <input aria-label={t('筛选日志')} placeholder={t('筛选日志')} value={text} onChange={event=>filter(event.target.value)}/>
      <button type="button" title={t('正则')} aria-pressed={regex} onClick={()=>{apply(text);setRegex(!regex)}}>.*</button>
      {busy?<button type="button" onClick={cancel}>{t('取消')}</button>:<button>{t('应用')}</button>}
    </form>
    <div className="lane-levels" role="group" aria-label={t('级别')}>
      {['ERROR','WARN','INFO','DEBUG'].map(level=><button key={level} aria-pressed={levels.includes(level)} onClick={()=>{
        apply(text)
        setLevels(levels.includes(level)?levels.filter(value=>value!==level):[...levels,level])
      }}>{level}</button>)}
    </div>
    <small role="status">{message||(query?query.count+' 条'+(query.firstStamp==null?' · 无有效时间，不能联动':''):'')}</small>
    <VirtualList ref={list} {...page} count={query?.count||0} compact className="virtual-list list" onWindow={(start,size)=>read(query.token,start,size)} layoutKey={query?.token}>
      {page.rows.map((row,index)=><button type="button" key={row.line} data-key={row.id+'-'+row.line}
        aria-pressed={selected===page.start+index} className={'ops-record '+(anchor?.row.trace&&anchor.row.trace===row.trace?'common-id':'')}
        style={{height:VIRTUAL_ROW_HEIGHT.compact}} onClick={()=>{focus(page.start+index);pick({lane,row,file,name:origins[id]?.name||file?.name})}}>
        {!raw&&<time>{dateLabel(row.stamp).slice(11)} {row.level}</time>} {raw?row.raw:row.message||row.raw}
      </button>)}
    </VirtualList>
  </section>
}
function RecordDetail({row,name,file}){
  const translate=useT()
  const [message,notify]=useState('')
  const payload=React.useMemo(()=>jsonPayload(row.raw),[row.raw])
  return <details className="lane-detail" open>
    <summary>{translate('选中记录详情')} · {name} #{row.line}{row.end>row.line&&'–'+row.end}</summary>
    <div className="ops-inline">
      <time>{row.stamp==null?row.time||'—':dateLabel(row.stamp)}</time>
      <strong>{row.level}</strong><span>Trace ID · {row.trace||'—'}</span>
      <button className="btn push" onClick={async()=>notify(translate(await copyToClipboard(row.raw)?'已复制':'复制失败'))}>{translate('复制原文')}</button>
      {message&&<small role="status">{message}</small>}
    </div>
    <Stack text={row.raw} render={line=>line}>
      <FormattedPreview raw={row.raw} payload={payload} hint={formatHint(file)}/>
    </Stack>
  </details>
}
export default function Parallel({files,origins,close}){
  const [count,columns]=useState(2)
  const [linked,toggle]=useState(true)
  const [anchor,pick]=useState(null)
  const t=useT()
  return <Panel wide className="ops-parallel" title={t('并排阅读')} close={close}>
    <div className="ops-inline"><label><input type="checkbox" checked={linked} onChange={()=>toggle(!linked)}/> {t('时间联动')}</label>
      <button onClick={()=>columns(count===3?2:3)}>{t(count===3?'移除第三栏':'添加第三栏')}</button>
      <small>{t('点击记录定位到其他栏同一时刻或其后第一条 · 实时来源使用查询时快照')}</small>
    </div>
    <div className="ops-lanes">{files.length>0&&Array.from({length:count},(_,lane)=><Lane key={lane} {...{lane,files,origins,anchor,pick,linked}}/>)}</div>
    {anchor&&<RecordDetail key={anchor.row.id+'-'+anchor.row.line} {...anchor}/>}
  </Panel>
}
