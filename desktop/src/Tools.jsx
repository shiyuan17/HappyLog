import {useT} from './i18n'
import React,{useEffect,useLayoutEffect,useRef,useState} from 'react'
import {IconX,IconCopy,IconCheck,IconChevronUp,IconChevronDown,IconMaximize,IconMinimize,IconZoomIn,IconZoomOut,IconRefresh} from '@tabler/icons-react'
import {FormattedPreview,formatHint} from './FormattedPreview'

export function useDialog(close){
  const ref=useRef(null)
  useLayoutEffect(()=>{
    const dialog=ref.current
    const trigger=document.activeElement
    dialog.showModal()
    return ()=>{dialog.close();trigger?.focus({preventScroll:true})}
  },[])
  return {ref,onCancel:event=>{event.preventDefault();event.stopPropagation();close()},onClick:event=>{
    if(event.target!==event.currentTarget)return
    const box=ref.current.getBoundingClientRect()
    if(event.clientX<box.left||event.clientX>=box.right||event.clientY<box.top||event.clientY>=box.bottom)close()
  }}
}

export function Panel({title,close,children,wide=false,className=''}){
  const t=useT()
  const dialog=useDialog(close)
  return <dialog {...dialog} aria-label={title} className={'tools'+(wide?' wide-panel':'')+(className?' '+className:'')}>
    <header><h2>{title}</h2><button className="push icon" title={t('关闭')} onClick={close}><IconX/></button></header>
    {children}
  </dialog>
}
export async function copyToClipboard(text){
  const trigger=document.activeElement
  try{
    await navigator.clipboard.writeText(text)
    return true
  }catch{
    const input=document.createElement('textarea')
    input.value=text
    input.readOnly=true
    input.style.cssText='position:fixed;top:0;left:0;opacity:0;pointer-events:none'
    try{
      const container=trigger?.closest('dialog[open]')??document.body
      container.appendChild(input)
      input.focus({preventScroll:true})
      input.select()
      return document.execCommand('copy')
    }catch{return false}
    finally{
      input.remove()
      trigger?.focus({preventScroll:true})
    }
  }
}

export function SourceContext({row,files,close,query}){
  const inline=!close
  const [radius,setRadius]=useState(inline?3:10)
  const [zoom,setZoom]=useState(100)
  const [maximized,setMaximized]=useState(false)
  const [rows,setRows]=useState(null)
  const [error,setError]=useState('')
  const [copy,setCopy]=useState('')
  const anchor=useRef(null)
  const expand=useRef(null)
  const wasMaximized=useRef(false)
  useLayoutEffect(()=>{
    if(inline&&wasMaximized.current&&!maximized)expand.current?.focus({preventScroll:true})
    wasMaximized.current=maximized
  },[inline,maximized])
  const file=files.find(item=>item.id===row.id)
  useEffect(()=>{
    let active=true
    setRows(null);setError('');setCopy('')
    window.__TAURI__.core.invoke('context',{id:row.id,line:row.line,radius,query})
      .then(entries=>{if(active)setRows(entries)})
      .catch(reason=>{if(active)setError(String(reason))})
    return ()=>{active=false}
  },[row.id,row.line,radius,query])
  useEffect(()=>{anchor.current?.scrollIntoView({block:'center'})},[rows,maximized])
  useEffect(()=>{
    if(!copy)return
    const timer=setTimeout(()=>setCopy(''),1600)
    return ()=>clearTimeout(timer)
  },[copy])
  async function copyContext(){
    const success=await copyToClipboard(rows.map(item=>item.raw).join('\n'))
    setCopy(success?'已复制':'请手动复制')
  }
  const expandTitle=maximized?'退出全屏':inline?'全屏查看上下文':'全屏显示'
  const content=<>
    <div className="lineup context-toolbar">
      <select aria-label={inline?'上下文范围':'原文范围'} value={radius} onChange={event=>setRadius(Number(event.target.value))}>
        {[3,10,20,50,100].map(value=><option key={value} value={value}>前后各 {value} 条</option>)}
      </select>
      <button className="push" disabled={!rows?.length} onClick={copyContext}>{copy==='已复制'?<IconCheck/>:<IconCopy/>}{copy||'复制上下文'}</button>
      <button ref={expand} className="icon" title={expandTitle} aria-label={expandTitle} onClick={()=>setMaximized(!maximized)}>{maximized?<IconMinimize/>:<IconMaximize/>}</button>
      {!inline&&<button className="btn" onClick={close}>返回</button>}
    </div>
    <div className="context-zoom">
      <button title="缩小预览" disabled={zoom<=75} onClick={()=>setZoom(Math.max(75,zoom-10))}><IconZoomOut/></button>
      <output aria-label="预览缩放">{zoom}%</output>
      <button title="放大预览" disabled={zoom>=200} onClick={()=>setZoom(Math.min(200,zoom+10))}><IconZoomIn/></button>
      <button title="恢复预览大小" onClick={()=>setZoom(100)}><IconRefresh/>重置</button>
    </div>
    <div className="evidence context-evidence" style={{'--preview-scale':zoom/100}}>
      {error?<p role="alert">{error}</p>:!rows?<p role="status">加载中…</p>:!rows.length?'暂无上下文':rows.map(entry=>
        <div key={entry.line} className={'near '+(entry.line===row.line?'selected':entry.excluded?'excluded':'')} ref={entry.line===row.line?anchor:null}>
          <small title={entry.excluded?'列表已排除':undefined}>{entry.excluded?'○ ':''}{entry.line}{entry.end>entry.line&&'–'+entry.end}</small><FormattedPreview raw={entry.raw} hint={formatHint(file)}/>
        </div>)}
    </div>
  </>
  const title=(inline?'上下文':'原文与上下文')+' · '+file?.name+' · 第 '+row.line+' 行'
  if(!inline)return <Panel wide className={'context-panel'+(maximized?' maximized':'')} title={title} close={close}>{content}</Panel>
  return <>
    <div className="inline-context">{!maximized&&content}</div>
    {maximized&&<Panel wide className="context-dialog context-panel maximized" title={title} close={()=>setMaximized(false)}>{content}</Panel>}
  </>
}
export function Jump({files,count,close,locate}){
  const [kind,setKind]=useState('position')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  return <Panel title="跳转定位" close={close}><form onSubmit={async event=>{
    event.preventDefault()
    const fields=new FormData(event.target)
    const value=fields.get('value')
    if(kind==='position'&&Number(value)>count){setError('不在当前结果范围内');return}
    setBusy(true);setError('')
    const target=kind==='time'?{kind,stamp:new Date(value).getTime()*1000}:kind==='line'?{kind,id:Number(fields.get('file')),line:Number(value)}:{kind,position:Number(value)-1}
    try{await locate(target);close()}catch(reason){setError(String(reason))}
    finally{setBusy(false)}
  }}>
    <small>当前结果范围：{count?'1 – '+count.toLocaleString():'暂无记录'}</small>
    <select value={kind} aria-label="定位方式" onChange={event=>setKind(event.target.value)}>
      <option value="position">结果序号</option><option value="line">原文件行号</option><option value="time">本地时间（含之后首条）</option>
    </select>
    {kind==='line'&&<select name="file">{files.map(file=><option key={file.id} value={file.id}>{file.name} · #{file.id}</option>)}</select>}
    {kind==='time'?<input required name="value" type="datetime-local" step=".001"/>:<input autoFocus required aria-label="定位数值" type="number" min="1" name="value"/>}
    {error&&<small className="error-text" role="alert">{error}</small>}<button className="btn primary" disabled={busy||!count}>{busy?'正在定位…':'跳转'}</button>
  </form></Panel>
}
export const defaults=['time','level','service','trace','message','duration']
export const labels={time:'时间',level:'级别',service:'服务',trace:'Trace ID',message:'消息',duration:'耗时',delta:'Δt',request:'请求',method:'请求方法',path:'请求路径',ip:'客户端 IP',status:'状态码',bytes:'大小',thread:'线程'}
export function ColumnPanel({candidates,layout,setLayout,close,resetOrder=defaults}){
  const {order,widths,hidden,pinned=[]}=layout
  const [term,setTerm]=useState('')
  const columns=[...new Set([...order,...(candidates??Object.keys(labels))])]
  const visibleCount=order.filter(key=>!hidden.includes(key)).length
  function move(index,delta){
    const next=[...order]
    next.splice(index+delta,0,...next.splice(index,1))
    setLayout({...layout,order:next})
  }
  return <Panel title={candidates?"JSON 字段设置":"表格列"} close={close}>
    {candidates&&<>
      <input type="search" placeholder="搜索字段名称" aria-label="搜索字段名称" value={term} onChange={event=>setTerm(event.target.value)}/>
      <small>{columns.length?'已显示 '+visibleCount+' 列 · 可在表头拖动排序':'未发现 JSON 字段，请切换至通用或原文'}</small>
    </>}
    {columns.map((key,index)=>key.toLowerCase().includes(term.toLowerCase())&&<div key={key} className="lineup">
      <label><input type="checkbox" checked={order.includes(key)&&!hidden.includes(key)} disabled={order.includes(key)&&!hidden.includes(key)&&visibleCount===1} onChange={()=>setLayout({...layout,order:columns.filter(name=>name===key||order.includes(name)),hidden:!order.includes(key)||hidden.includes(key)?hidden.filter(name=>name!==key):[...hidden,key]})}/>{Object.hasOwn(labels,key)?labels[key]:key}</label>
      <input className="push" aria-label={key+' 宽度'} type="number" min="60" max="900" placeholder="自动" value={widths[key]??''} onChange={event=>setLayout({...layout,widths:{...widths,[key]:event.target.value}})}/>
      <button aria-pressed={pinned.includes(key)} title="固定列" onClick={()=>setLayout({...layout,pinned:pinned.includes(key)?pinned.filter(item=>item!==key):[...pinned,key]})}>固定</button>
      {index<order.length&&<><button disabled={!index} title="上移" onClick={()=>move(index,-1)}><IconChevronUp/></button>
      <button disabled={index===order.length-1} title="下移" onClick={()=>move(index,1)}><IconChevronDown/></button></>}
    </div>)}
    <button className="btn" onClick={()=>setLayout({order:resetOrder,widths:{},hidden:[],pinned:[]})}>恢复默认</button>
    {candidates&&<button className="btn primary" onClick={close}>完成</button>}
  </Panel>
}
