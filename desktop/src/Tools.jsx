import React,{useEffect,useRef,useState} from 'react'
import {IconX,IconChevronUp,IconChevronDown,IconMaximize,IconMinimize,IconZoomIn,IconZoomOut,IconRefresh} from '@tabler/icons-react'
import {FormattedPreview,formatHint} from './FormattedPreview'

export function Panel({title,close,children,wide=false,className=''}){
  const ref=useRef()
  useEffect(()=>{
    const dialog=ref.current
    const trigger=document.activeElement
    dialog.showModal()
    return ()=>{dialog.close();trigger?.focus({preventScroll:true})}
  },[])
  return <dialog ref={ref} className={'tools'+(wide?' wide-panel':'')+(className?' '+className:'')} onCancel={event=>{event.stopPropagation();close()}} onClick={event=>{if(event.target===event.currentTarget)close()}}>
    <header><h2>{title}</h2><button className="push icon" title="关闭" onClick={close}><IconX/></button></header>
    {children}
  </dialog>
}
export function SourceContext({row,files,close}){
  const [radius,setRadius]=useState(10)
  const [zoom,setZoom]=useState(1)
  const [maximized,setMaximized]=useState(false)
  const [rows,setRows]=useState([])
  const [error,setError]=useState('')
  const anchor=useRef(null)
  useEffect(()=>{
    let active=true
    setError('')
    window.__TAURI__.core.invoke('context',{id:row.id,line:row.line,radius})
      .then(entries=>{if(active)setRows(entries)})
      .catch(reason=>{if(active)setError(String(reason))})
    return ()=>{active=false}
  },[row.id,row.line,radius])
  useEffect(()=>{anchor.current?.scrollIntoView({block:'center'})},[rows])
  const file=files.find(item=>item.id===row.id)
  return <Panel wide className={'context-panel'+(maximized?' maximized':'')} title="原文与上下文" close={close}>
    <div className="lineup context-toolbar">{file?.name} · 第 {row.line} 行
      <select className="push" aria-label="原文范围" value={radius} onChange={event=>setRadius(Number(event.target.value))}>
        {[3,10,20,50,100].map(value=><option key={value} value={value}>前后各 {value} 条</option>)}
      </select>
      <button className="icon" title="缩小预览" aria-label="缩小预览" onClick={()=>setZoom(value=>Math.max(.75,Number((value-.1).toFixed(2))))}><IconZoomOut/></button>
      <output aria-label="预览缩放">{Math.round(zoom*100)}%</output>
      <button className="icon" title="放大预览" aria-label="放大预览" onClick={()=>setZoom(value=>Math.min(2,Number((value+.1).toFixed(2))))}><IconZoomIn/></button>
      <button className="icon" title="恢复预览大小" aria-label="恢复预览大小" onClick={()=>setZoom(1)}><IconRefresh/></button>
      <button className="icon" title={maximized?'退出全屏':'全屏显示'} aria-label={maximized?'退出全屏':'全屏显示'} onClick={()=>setMaximized(value=>!value)}>{maximized?<IconMinimize/>:<IconMaximize/>}</button>
      <button className="btn" onClick={close}>返回</button>
    </div>
    <div className="evidence" style={{'--preview-scale':zoom}}>{error?<p role="alert">{error}</p>:rows.map(entry=>
      <div key={entry.line} className={'near '+(entry.line===row.line?'selected':'')} ref={entry.line===row.line?anchor:null}>
        <small>{entry.line}</small><FormattedPreview raw={entry.raw} hint={formatHint(file)}/>
      </div>)}</div>
  </Panel>
}
export function Jump({files,close,locate}){
  const [kind,setKind]=useState('position')
  return <Panel title="跳转定位" close={close}><form onSubmit={event=>{
    event.preventDefault()
    const fields=new FormData(event.target)
    const value=fields.get('value')
    close()
    locate(kind==='time'?{kind,stamp:new Date(value).getTime()*1000}:kind==='line'?{kind,id:Number(fields.get('file')),line:Number(value)}:{kind,position:Number(value)-1})
  }}>
    <select value={kind} aria-label="定位方式" onChange={event=>setKind(event.target.value)}>
      <option value="position">结果序号</option><option value="line">原文件行号</option><option value="time">本地时间（含之后首条）</option>
    </select>
    {kind==='line'&&<select name="file">{files.map(file=><option key={file.id} value={file.id}>{file.name} · #{file.id}</option>)}</select>}
    {kind==='time'?<input required name="value" type="datetime-local" step=".001"/>:<input autoFocus required aria-label="定位数值" type="number" min="1" name="value"/>}
    <button className="btn primary">跳转</button>
  </form></Panel>
}
export const defaults=['time','level','service','trace','message','duration']
export const labels={time:'时间',level:'级别',service:'服务',trace:'Trace ID',message:'消息',duration:'耗时'}
export function ColumnPanel({layout,setLayout,close}){
  const {order,widths,hidden}=layout
  function move(index,delta){
    const next=[...order]
    next.splice(index+delta,0,...next.splice(index,1))
    setLayout({...layout,order:next})
  }
  return <Panel title="表格列" close={close}>
    {order.map((key,index)=><div key={key} className="lineup">
      <label><input type="checkbox" checked={!hidden.includes(key)} disabled={key==='message'} onChange={()=>setLayout({...layout,hidden:hidden.includes(key)?hidden.filter(name=>name!==key):[...hidden,key]})}/>{Object.hasOwn(labels,key)?labels[key]:key}</label>
      <input className="push" aria-label={key+' 宽度'} type="number" min="60" max="900" placeholder="自动" value={widths[key]??''} onChange={event=>setLayout({...layout,widths:{...widths,[key]:event.target.value}})}/>
      <button disabled={!index} title="上移" onClick={()=>move(index,-1)}><IconChevronUp/></button>
      <button disabled={index===order.length-1} title="下移" onClick={()=>move(index,1)}><IconChevronDown/></button>
    </div>)}
    <button className="btn" onClick={()=>setLayout({order:defaults,widths:{},hidden:[]})}>恢复默认</button>
  </Panel>
}
