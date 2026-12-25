import {useT,parseTime} from './i18n'
import React,{useEffect,useLayoutEffect,useRef,useState} from 'react'
import {IconX,IconCopy,IconCheck,IconGripVertical,IconPin,IconPinnedFilled,IconMaximize,IconMinimize,IconZoomIn,IconZoomOut,IconRefresh} from '@tabler/icons-react'
import {FormattedPreview} from './FormattedPreview'
import {formatHint} from './previewModel'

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
export function Jump({files,count,close,locate,zone='local'}){
  const [kind,setKind]=useState('position')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  return <Panel title="跳转定位" close={close}><form onSubmit={async event=>{
    event.preventDefault()
    const fields=new FormData(event.target)
    const value=fields.get('value')
    if(kind==='position'&&Number(value)>count){setError('不在当前结果范围内');return}
    setBusy(true);setError('')
    const target=kind==='time'?{kind,stamp:parseTime(value)}:kind==='line'?{kind,id:Number(fields.get('file')),line:Number(value)}:{kind,position:Number(value)-1}
    try{await locate(target);close()}catch(reason){setError(String(reason))}
    finally{setBusy(false)}
  }}>
    <small>当前结果范围：{count?'1 – '+count.toLocaleString():'暂无记录'}</small>
    <select value={kind} aria-label="定位方式" onChange={event=>setKind(event.target.value)}>
      <option value="position">结果序号</option><option value="line">原文件行号</option><option value="time">{zone==='local'?'本地时间':zone}（含之后首条）</option>
    </select>
    {kind==='line'&&<select name="file">{files.map(file=><option key={file.id} value={file.id}>{file.name} · #{file.id}</option>)}</select>}
    {kind==='time'?<input required name="value" type="datetime-local" step=".001"/>:<input autoFocus required aria-label="定位数值" type="number" min="1" name="value"/>}
    {error&&<small className="error-text" role="alert">{error}</small>}<button className="btn primary" disabled={busy||!count}>{busy?'正在定位…':'跳转'}</button>
  </form></Panel>
}
export const defaults=['time','level','service','trace','message','duration']
export const labels={_origin:'来源',time:'时间',level:'级别',service:'服务',trace:'Trace ID',message:'消息',duration:'耗时',delta:'Δt',request:'请求',method:'请求方法',path:'请求路径',ip:'客户端 IP',status:'状态码',bytes:'大小',thread:'线程'}
function ColumnPresets({columns,layout,setLayout}){
  const [saved,save]=useState(()=>{
    try{
      const value=JSON.parse(localStorage.happylogColumnPresets)
      if(Array.isArray(value))return value
    }catch{}
    return []
  })
  const [name,rename]=useState('')
  const [editing,edit]=useState(false)
  const presets=[
    ['异常排查',['@timestamp','timestamp','time','level','message','msg','rootCauseType','exceptionType','sqlState','vendorCode','logger_name']],
    ['HTTP 请求',['@timestamp','timestamp','time','method','path','url','status','statusCode','duration','duration_ms','traceId','service']]
  ]
  function persist(next){
    localStorage.happylogColumnPresets=JSON.stringify(next)
    save(next)
  }
  return <div className="column-presets">
    {presets.map(([label,keys])=>{
      const order=keys.filter(key=>columns.includes(key))
      return <button key={label} disabled={!order.length} onClick={()=>setLayout({order,widths:{},hidden:[],pinned:[]})}>{label}</button>
    })}
    {!!saved.length&&<select value="" aria-label="自定义预设" onChange={event=>setLayout(saved[Number(event.target.value)].layout)}>
      <option disabled value="">自定义预设</option>{saved.map((item,index)=><option key={item.name} value={index}>{item.name}</option>)}
    </select>}
    <button onClick={()=>edit(!editing)}>{editing?'取消':'保存为预设'}</button>
    {editing&&<form onSubmit={event=>{
      event.preventDefault()
      if(!name.trim())return
      persist([{name:name.trim(),layout},...saved.filter(item=>item.name!==name.trim())])
      rename('');edit(false)
    }}>
      <input autoFocus aria-label="预设名称" placeholder="预设名称" value={name} maxLength={36} onChange={event=>rename(event.target.value)}/>
      <button disabled={!name.trim()}>{saved.some(item=>item.name===name.trim())?'覆盖同名预设':'保存'}</button>
    </form>}
  </div>
}
export function ColumnPanel({candidates,layout,setLayout,close,resetOrder=defaults,summary=false}){
  const {order,widths,hidden,pinned=[]}=layout
  const [term,setTerm]=useState('')
  const columns=[...new Set([...order,...(candidates??Object.keys(labels))])]
  const [filter,setFilter]=useState('全部')
  const dragging=useRef(null)
  const visible=order.filter(key=>!hidden.includes(key))
  const enabled=new Set(visible)
  const needle=term.trim().toLowerCase()
  const label=key=>Object.hasOwn(labels,key)?labels[key]:key
  const matches=columns.filter(key=>{
    if(filter==='已显示'&&!enabled.has(key)||filter==='未显示'&&enabled.has(key))return false
    return key.toLowerCase().includes(needle)||label(key).includes(needle)
  })
  function move(key,target){
    if(!enabled.has(key)||!enabled.has(target)||target===key)return
    const next=[...order]
    next.splice(order.indexOf(target),0,...next.splice(order.indexOf(key),1))
    setLayout({...layout,order:next})
  }
  return <Panel title={summary?'摘要字段':candidates?"JSON 字段设置":"表格列"} close={close} className="column-panel">
    {candidates&&!summary&&<ColumnPresets columns={columns} layout={layout} setLayout={setLayout}/>}
    {summary&&<small>时间、级别和消息始终显示。以下字段作为摘要标签。</small>}
    {candidates&&<div className="column-filter">
      <input type="search" placeholder="搜索字段名称" aria-label="搜索字段名称" value={term} onChange={event=>setTerm(event.target.value)}/>
      <div>{Object.entries({'全部':columns.length,'已显示':visible.length,'未显示':columns.length-visible.length}).map(([name,count])=>
        <button key={name} aria-pressed={filter===name} onClick={()=>setFilter(name)}>{name} {count}</button>)}</div>
    </div>}
    <div className="column-list">
      <div className="column-row column-heading"><span/>字段名称{!summary&&<><span>列宽 (px)</span><span>固定</span></>}</div>
      {!matches.length&&<p>{columns.length?'没有匹配的字段':'未发现 JSON 字段，请切换至通用或原文'}</p>}
      {matches.map(key=>{
        const shown=enabled.has(key),fixed=pinned.includes(key)
        return <div className="column-row" key={key} onDragOver={event=>{if(shown&&dragging.current)event.preventDefault()}}
          onDrop={event=>{event.preventDefault();move(dragging.current,key);dragging.current=null}}>
          {shown?<button className="column-grip" draggable title="拖动或按 ↑ ↓ 排序" aria-label={'移动 '+key}
            onDragStart={event=>{dragging.current=key;event.dataTransfer.setData('text/plain',key)}}
            onDragEnd={()=>{dragging.current=null}}
            onKeyDown={event=>{
              if(!['ArrowUp','ArrowDown'].includes(event.key))return
              event.preventDefault()
              move(key,visible[visible.indexOf(key)+(event.key==='ArrowUp'?-1:1)])
            }}><IconGripVertical/></button>:<span/>}
          <label title={key}><input type="checkbox" checked={shown} disabled={shown&&visible.length===1}
            onChange={()=>setLayout({...layout,order:order.includes(key)?order:[...order,key],hidden:shown?[...hidden,key]:hidden.filter(name=>name!==key)})}/><span>{label(key)}</span></label>
          {!summary&&(shown||!candidates)&&<>
            <input aria-label={key+' 宽度'} type="number" min="60" max="900" placeholder="自动" value={widths[key]??''} onChange={event=>setLayout({...layout,widths:{...widths,[key]:event.target.value}})}/>
            <button aria-pressed={fixed} title="固定列" aria-label={'固定列 '+key} onClick={()=>setLayout({...layout,pinned:fixed?pinned.filter(item=>item!==key):[...pinned,key]})}>{fixed?<IconPinnedFilled/>:<IconPin/>}</button>
          </>}
        </div>
      })}
    </div>
    <div className="column-actions">
      <button className="btn" onClick={()=>setLayout({order:resetOrder,widths:{},hidden:[],pinned:[]})}>恢复默认</button>
      <small className="push">已显示 {visible.length} 列</small>
      <button className="btn primary" onClick={close}>完成</button>
    </div>
  </Panel>
}
