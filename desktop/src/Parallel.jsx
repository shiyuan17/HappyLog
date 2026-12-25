import React,{useEffect,useRef,useState,useLayoutEffect} from 'react'
import {VIRTUAL_ROW_HEIGHT} from './tokens.js'
import {Panel} from './Tools'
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
        await invoke('search',{token,query:{lane,ids:[id],text:term,sort:'time'}})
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
  },[id,term])
  useEffect(()=>{
    if(!linked||fixed||!query||query.firstStamp==null||anchor?.stamp==null||anchor.lane===lane)return
    const {token}=query
    let valid=true
    invoke('locate',{token,target:{kind:'time',stamp:anchor.stamp,lane}}).then(position=>{
      if(!valid)return
      warn('')
      read(token,Math.max(0,Math.min(position-8,query.count-64)),64,position)
    }).catch(reason=>{if(valid){focus(null);warn(String(reason))}})
    return ()=>{valid=false}
  },[query,anchor,linked,fixed,lane])
  useLayoutEffect(()=>{
    if(page.position!=null&&!page.loading)list.current?.children[page.position-page.start]?.scrollIntoView({block:'center'})
  },[page])
  return <section className="ops-lane" aria-label={'阅读栏 '+(lane+1)}>
    <div className="ops-inline">
      <select value={id} aria-label={t('来源')} onChange={event=>select(Number(event.target.value))}>{files.map(item=><option key={item.id} value={item.id}>{origins[item.id]?.name||item.name}</option>)}</select>
      <button aria-pressed={fixed} onClick={()=>pin(!fixed)}>{t('固定')}</button>
      <button aria-pressed={raw} onClick={()=>mode(!raw)}>{t(raw?'原文':'摘要')}</button>
    </div>
    <form className="ops-inline" onSubmit={event=>{event.preventDefault();apply(text)}}>
      <input aria-label={t('筛选日志')} placeholder={t('筛选日志')} value={text} onChange={event=>filter(event.target.value)}/>
      {busy?<button type="button" onClick={cancel}>{t('取消')}</button>:<button>{t('应用')}</button>}
    </form>
    <small role="status">{message||(query?query.count+' 条'+(query.firstStamp==null?' · 无有效时间，不能联动':''):'')}</small>
    <VirtualList ref={list} {...page} count={query?.count||0} compact className="virtual-list list" onWindow={(start,size)=>read(query.token,start,size)} layoutKey={query?.token}>
      {page.rows.map((row,index)=><button type="button" key={row.line} data-key={row.id+'-'+row.line}
        aria-pressed={selected===page.start+index} className={'ops-record '+(anchor?.trace&&anchor.trace===row.trace?'common-id':'')}
        style={{height:VIRTUAL_ROW_HEIGHT.compact}} title={row.raw} onClick={()=>{focus(page.start+index);pick({lane,stamp:row.stamp,trace:row.trace})}}>
        {!raw&&<time>{dateLabel(row.stamp).slice(11)} {row.level}</time>} {raw?row.raw:row.message||row.raw}
      </button>)}
    </VirtualList>
  </section>
}
export default function Parallel({files,origins,close}){
  const [count,columns]=useState(2)
  const [linked,toggle]=useState(true)
  const [anchor,pick]=useState(null)
  const t=useT()
  return <Panel wide className="ops-parallel" title={t('并排阅读')} close={close}>
    <div className="ops-inline"><label><input type="checkbox" checked={linked} onChange={()=>toggle(!linked)}/> 时间联动</label>
      <button onClick={()=>columns(count===3?2:3)}>{count===3?'移除第三栏':'添加第三栏'}</button>
      <small>点击记录定位到其他栏同一时刻或其后第一条 · 实时来源使用查询时快照</small>
      {anchor&&<strong>{dateLabel(anchor.stamp)}　{anchor.trace}</strong>}
    </div>
    <div className="ops-lanes">{files.length>0&&Array.from({length:count},(_,lane)=><Lane key={lane} {...{lane,files,origins,anchor,pick,linked}}/>)}</div>
  </Panel>
}
