import React, {useEffect,useRef,useState} from 'react'
import {IconCopy,IconCheck,IconX,IconAlertTriangle,IconCirclePlus,IconCircleMinus,IconTablePlus,IconMaximize} from '@tabler/icons-react'
import {Panel} from './Tools'
import {Related} from './Analysis'
import {clock,day} from './Search'
import {ansiText,FormattedPreview,formatHint} from './FormattedPreview'

export const keyOf = r=>r.id+'-'+r.line
const lines = r=>r.line===r.end?r.line:r.line+'–'+r.end
const time = r=>r.time.match(/\d\d:\d\d:\d\d(?:[.,]\d+)?/)?.[0]||r.time||'—'
function highlight(text){
  return text.slice(0,2000).split(/(\b(?:INFO|WARN|ERROR|FATAL|DEBUG|SELECT|UPDATE|INSERT|FROM|WHERE|JOIN|DELETE|GET|POST|PUT|PATCH)\b|\b\d+(?:\.\d+)?(?:ms|us|s)?\b)/g)
    .map((part,i)=>i%2?<b className={/^\d/.test(part)?'num':part} key={i}>{part}</b>:part)
}
function marked(text,marks,syntax=false){
  if(text.includes('\x1b['))return ansiText(text,marks)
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
export function Row({r,mode,fields:visible,bookmarked,selected,onClick,onKeyDown,showDate,tabIndex}) {
  const fields=Object.entries(r.fields)
  const multi=r.end>r.line && <small className="multi">{r.end-r.line+1} 行</small>
  return <button className={'event '+(mode===0?'table ':'stream ')+(selected?'selected':'')} data-key={keyOf(r)}
    data-match={r.matched} aria-pressed={selected} tabIndex={tabIndex} onClick={onClick} onKeyDown={onKeyDown}>
    {bookmarked&&<i className="flag" aria-label="有书签"/>}
    {mode===0 ? visible.map(([field])=>{
      if(field==='time')return <span key={field} title={r.time}>{r.stamp==null?time(r):<>{showDate&&<small className="date">{day(r.stamp)}</small>}{clock(r.stamp)}</>}</span>
      if(field==='level')return <span key={field}><b className={'level '+r.level}>{r.level||'—'}</b></span>
      if(field==='message')return <span key={field} className="msg">{r.issue && <IconAlertTriangle/>}{multi}{marked(r.message.slice(0,2000),r.message===r.raw?r.marks:r.messageMarks,true)}</span>
      if(field==='duration')return <span key={field} className={'duration '+(r.ms>=3000?'ERROR':r.ms>=1000?'WARN':'')}>{r.ms==null?'—':Number(r.ms.toPrecision(9))+' ms'}</span>
      return <span key={field} className={field==='trace'?'trace':'service'}>{(['service','trace'].includes(field)?r[field]:r.fields[field])??'—'}</span>
    }) : <>
      <span className="line">{lines(r)}</span>
      <span className="msg">{r.issue && <IconAlertTriangle/>}
        {mode===1||!fields.length?marked(r.raw.slice(0,2000),r.marks,true):fields.slice(0,40).map(([k,v])=>
          <span key={k} className="kv"><i>{k}=</i><b className={k==='level'?r.level:''}>{marked(v.slice(0,500),r.fieldMarks?.[k])}</b></span>)}
      </span>
    </>}
  </button>
}
export function Detail({r,file,files,close,filter,addColumn,children}) {
  const [original,reveal]=useState(null)
  const [revealError,fail]=useState('')
  const visible=original||r
  async function toggleOriginal(){
    if(original){reveal(null);return}
    try{
      fail('')
      reveal(await window.__TAURI__.core.invoke('reveal_event',{id:r.id,line:r.line}))
    }catch(reason){fail(String(reason))}
  }
  const [tab,setTab]=useState(0)
  const [radius,setRadius]=useState(3)
  const [expanded,setExpanded]=useState(false)
  const anchor=useRef(null)
  const [context,setContext]=useState([])
  const [error,setError]=useState('')
  const [copy,setCopy]=useState('')
  useEffect(()=>{
    let stale=false
    setCopy('');setContext([]);setError('')
    if(tab===2) window.__TAURI__.core.invoke('context',{id:r.id,line:r.line,radius})
      .then(rows=>{if(!stale)setContext(rows)}).catch(e=>{if(!stale)setError(String(e))})
    return ()=>{stale=true}
  },[r.id,r.line,tab,radius])
  useEffect(()=>{
    if(expanded)anchor.current?.scrollIntoView({block:'center'})
  },[expanded,context])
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
  useEffect(()=>{
    if(tab!==3)return
    function back(event){
      if(event.key==='Escape'&&!document.querySelector('dialog[open]')){
        event.stopPropagation();setTab(0)
        document.querySelector('.details button[title="同请求"]')?.focus({preventScroll:true})
      }
    }
    document.addEventListener('keydown',back,true)
    return ()=>document.removeEventListener('keydown',back,true)
  },[tab])
  const feedback=target=>copy.target===target&&(copy.success?'已复制':'请手动复制')
  const fieldAction=(label,icon,action)=><button className="field-action icon" title={label} aria-label={label} onClick={action}>{icon}</button>
  function contextView(fullscreen){
    return <>
      <div className="context-toolbar">
        <select aria-label="上下文范围" value={radius} onChange={event=>setRadius(+event.target.value)}>
          {[3,10,20,50,100].map(value=><option key={value} value={value}>前后各 {value} 条</option>)}
        </select>
        <button className="push" disabled={!context.length} onClick={()=>copyText(context.map(item=>item.raw).join('\n'),'context')}>
          {feedback('context')&&copy.success?<IconCheck/>:<IconCopy/>}{feedback('context')||'复制上下文'}
        </button>
        {!fullscreen&&<button className="icon" title="全屏查看上下文" aria-label="全屏查看上下文" onClick={()=>setExpanded(true)}><IconMaximize/></button>}
      </div>
      <div className="context-evidence">{error?<p role="alert">{error}</p>:context.map(entry=>
        <div key={entry.line} className={'near '+(r.line===entry.line?'selected':'')} ref={fullscreen&&r.line===entry.line?anchor:null}>
          <small>{lines(entry)}</small><FormattedPreview raw={entry.raw} hint={formatHint(file)}/>
        </div>)}</div>
    </>
  }
  return <section className="details" aria-label="事件详情">
    <header><h3 title={file.path}>{file.name}</h3><small>第 {lines(r)} 行 · {file.encoding}</small>
      <button className="push reveal" aria-pressed={!!original} title="仅显示本条原值，可能包含敏感信息" onClick={toggleOriginal}>{original?'恢复脱敏':'显示原值'}</button>
      <button onClick={()=>copyText(visible.raw,'raw')}>{feedback('raw')&&copy.success?<IconCheck/>:<IconCopy/>}{feedback('raw')||'复制原文'}</button>
      <button className="icon" title="关闭详情 (Esc)" onClick={close}><IconX/></button></header>
    <nav className="tabs">{r.trace&&<button title="同请求" aria-pressed={tab===3} onClick={()=>setTab(3)}>同请求</button>}{['完整原文','字段','上下文'].map((label,i)=>
      <button key={label} aria-pressed={tab===i} onClick={()=>setTab(i)}>{label}</button>)}</nav>
    {children}
    <div className="content" tabIndex={0} key={keyOf(r)+tab}>
      {original&&<strong>仅本条原文和字段已揭盲，请勿泄露敏感信息。</strong>}
      {revealError&&<p role="alert">{revealError}</p>}
      {r.issue && <strong>{r.issue}</strong>}
      {tab===0 && <FormattedPreview raw={visible.raw} hint={formatHint(file)} marks={visible.marks}/>}
      {tab===1 && (Object.keys(visible.fields).length?<dl>{Object.entries(visible.fields).map(([k,v])=>
        <div key={k} className="field-row"><dt><span className="field-name" title={k}>{k}</span><span className="field-actions">
          {fieldAction('复制字段 '+k,feedback('field:'+k)&&copy.success?<IconCheck/>:<IconCopy/>,()=>copyText(v,'field:'+k))}
          {!original&&fieldAction('包含 '+k,<IconCirclePlus/>,()=>filter('include',k,v))}
          {!original&&fieldAction('排除字段 '+k,<IconCircleMinus/>,()=>filter('exclude',k,v))}
          {fieldAction('加入表格 '+k,<IconTablePlus/>,()=>addColumn(k))}
        </span></dt><dd>{marked(v,visible.fieldMarks?.[k])}</dd></div>)}</dl>:'无可提取字段')}
      {tab===3&&r.trace&&<div className="analysis inline"><button className="btn" title="关闭分析" onClick={()=>setTab(0)}>返回详情</button><Related key={r.trace} files={files} trace={r.trace}/></div>}
      {tab===2&&contextView(false)}
    </div>
    {expanded&&<Panel wide className="context-dialog" title={'上下文 · '+file.name+' · 第 '+lines(r)+' 行'} close={()=>setExpanded(false)}>
      {contextView(true)}
    </Panel>}
  </section>
}
