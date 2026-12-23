import React, {useEffect,useState} from 'react'
import {IconCopy,IconCheck,IconX,IconAlertTriangle} from '@tabler/icons-react'
import {clock,day} from './Search'

export const keyOf = r=>r.id+'-'+r.line
const lines = r=>r.line===r.end?r.line:r.line+'–'+r.end
const time = r=>r.time.match(/\d\d:\d\d:\d\d(?:[.,]\d+)?/)?.[0]||r.time||'—'
function highlight(text){
  return text.slice(0,2000).split(/(\b(?:INFO|WARN|ERROR|FATAL|DEBUG|SELECT|UPDATE|INSERT|FROM|WHERE|JOIN|DELETE|GET|POST|PUT|PATCH)\b|\b\d+(?:\.\d+)?(?:ms|us|s)?\b)/g)
    .map((part,i)=>i%2?<b className={/^\d/.test(part)?'num':part} key={i}>{part}</b>:part)
}
function marked(text,marks,syntax=false){
  const render=part=>syntax?highlight(part):part
  if(!marks?.length)return render(text)
  const bytes=new TextEncoder().encode(text)
  const decoder=new TextDecoder()
  const parts=[]
  let previous=0
  for(const [start,end] of marks){
    if(start>=bytes.length)break
    parts.push(render(decoder.decode(bytes.subarray(previous,start))),<mark key={start}>{decoder.decode(bytes.subarray(start,end))}</mark>)
    previous=end
  }
  return [...parts,render(decoder.decode(bytes.subarray(previous)))]
}
export function Row({r,mode,columns,selected,onClick,onKeyDown,showDate,tabIndex}) {
  const fields=Object.entries(r.fields)
  const multi=r.end>r.line && <small className="multi">{r.end-r.line+1} 行</small>
  return <button className={'event '+(mode===0?'table ':'stream ')+(selected?'selected':'')} data-key={keyOf(r)}
    data-match={r.matched} aria-pressed={selected} tabIndex={tabIndex} onClick={onClick} onKeyDown={onKeyDown}>
    {mode===0 ? <>
      <span title={r.time}>{r.stamp==null?time(r):<>{showDate&&<small className="date">{day(r.stamp)}</small>}{clock(r.stamp)}</>}</span><span><b className={'level '+r.level}>{r.level||'—'}</b></span>
      {columns.service&&<span className="service">{r.service||'—'}</span>}
      {columns.trace&&<span className="trace">{r.trace||'—'}</span>}
      <span className="msg">{r.issue && <IconAlertTriangle/>}{multi}{marked(r.message.slice(0,2000),r.message===r.raw?r.marks:r.messageMarks,true)}</span>
      {columns.duration&&<span className="duration">{r.ms==null?'—':Number(r.ms.toPrecision(9))+' ms'}</span>}
    </> : <>
      <span className="line">{lines(r)}</span>
      <span className="msg">{r.issue && <IconAlertTriangle/>}
        {mode===1||!fields.length?marked(r.raw.slice(0,2000),r.marks,true):fields.slice(0,40).map(([k,v])=>
          <span key={k} className="kv"><i>{k}=</i><b className={k==='level'?r.level:''}>{marked(v.slice(0,500),r.fieldMarks?.[k])}</b></span>)}
      </span>
    </>}
  </button>
}
export function Detail({r,file,close,related}) {
  const [tab,setTab]=useState(0)
  const [context,setContext]=useState([])
  const [error,setError]=useState('')
  const [copy,setCopy]=useState('')
  useEffect(()=>{
    let stale=false
    setCopy('');setContext([]);setError('')
    if(tab===2) window.__TAURI__.core.invoke('context',{id:r.id,line:r.line})
      .then(rows=>{if(!stale)setContext(rows)}).catch(e=>{if(!stale)setError(String(e))})
    return ()=>{stale=true}
  },[r.id,r.line,tab])
  useEffect(()=>{
    if(!copy)return
    const timer=setTimeout(()=>setCopy(''),1500)
    return ()=>clearTimeout(timer)
  },[copy])
  async function copyText(text,target){
    let success=true
    try {await navigator.clipboard.writeText(text)}
    catch{
      const el=document.createElement('textarea')
      el.value=text;document.body.appendChild(el);el.select()
      success=document.execCommand('copy');el.remove()
    }
    setCopy({target,success})
  }
  const feedback=target=>copy.target===target&&(copy.success?'已复制':'请手动复制')
  return <section className="details" aria-label="事件详情">
    <header><h3 title={file.path}>{file.name}</h3><small>第 {lines(r)} 行 · {file.encoding}</small>
      <button className="push" onClick={()=>copyText(r.raw,'raw')}>{feedback('raw')&&copy.success?<IconCheck/>:<IconCopy/>}{feedback('raw')||'复制原文'}</button>
      <button className="icon" title="关闭详情 (Esc)" onClick={close}><IconX/></button></header>
    <nav className="tabs">{r.trace&&<button title="同请求" onClick={()=>related(r.trace)}>同请求</button>}{['完整原文','字段','上下文'].map((label,i)=>
      <button key={label} aria-pressed={tab===i} onClick={()=>setTab(i)}>{label}</button>)}</nav>
    <div className="content" tabIndex={0} key={keyOf(r)+tab}>
      {r.issue && <strong>{r.issue}</strong>}
      {tab===0 && <pre>{marked(r.raw,r.marks)}</pre>}
      {tab===1 && (Object.keys(r.fields).length?<dl>{Object.entries(r.fields).map(([k,v])=>
        <div key={k}><dt>{k} <button title={'复制字段 '+k} onClick={()=>copyText(v,'field:'+k)}>{feedback('field:'+k)||<IconCopy/>}</button></dt><dd>{marked(v,r.fieldMarks?.[k])}</dd></div>)}</dl>:'无可提取字段')}
      {tab===2&&context.length>0&&<button onClick={()=>copyText(context.map(item=>item.raw).join('\n'),'context')}>{feedback('context')||'复制上下文'}</button>}
      {tab===2 && (error||context.map(e=><div key={e.line} className={'near '+(r.line===e.line?'selected':'')}>
        <small>{lines(e)}</small><pre>{e.raw}</pre></div>))}
    </div>
  </section>
}
