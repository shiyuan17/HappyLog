import {jsonCell} from './jsonColumns'
import JsonSummary,{fieldTone,jsonTokens} from './JsonDisplay'
import React, {useEffect,useRef,useState} from 'react'
import {IconCopy,IconCheck,IconX,IconAlertTriangle,IconCirclePlus,IconCircleMinus,IconTablePlus,IconMaximize,IconMinimize,IconBookmark,IconBookmarkFilled} from '@tabler/icons-react'
import {SourceContext,copyToClipboard} from './Tools'
import {Related} from './Analysis'
import {clock,day} from './Search'
import {ansiText,FormattedPreview} from './FormattedPreview'
import {formatHint,formattedPayload,treeThreshold} from './previewModel'
import {usePreview} from './usePreview'
import JsonTree from './JsonTree'
import Decoder,{Stack} from './Decoder'
import {useT} from './i18n'
import {SourceDirectory} from './Ops'
import {Paint} from './Highlights'

export const keyOf = r=>r.id+'-'+r.line
const lines = r=>r.line===r.end?r.line:r.line+'–'+r.end
const time = r=>r.time.match(/\d\d:\d\d:\d\d(?:[.,]\d+)?/)?.[0]||r.time||'—'
function highlight(text){
  const token=/(\b(?:(?:\d{4}[-/]\d\d[-/]\d\d[T ])?\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)?|INFO|WARN|ERROR|FATAL|DEBUG|TRACE|SELECT|UPDATE|INSERT|FROM|WHERE|JOIN|DELETE|GET|POST|PUT|PATCH|HEAD|OPTIONS|null)\b|(?:https?:\/\/|(?<!\w)\/)[^\s"'<>]*|\b(?:\d{1,3}\.){3}\d{1,3}\b|(?<=\bid[=:]|\b(?:trace|request|span)[_-]?id[=:])[\w-]+|\b[a-f0-9]{12,}\b|\b\d+(?:\.\d+)?\b)/gi
  return text.split(token).map((part,index)=>{
    if(index%2===0)return part
    const upper=part.toUpperCase()
    const className=/^(https?:)?\//i.test(part)?'log-path':part.includes(':')?'log-time':
      /^(GET|POST|PUT|PATCH|HEAD|OPTIONS|DELETE)$/.test(upper)?'log-method':
      /^(INFO|WARN|ERROR|FATAL|DEBUG|TRACE|SELECT|UPDATE|INSERT|FROM|WHERE|JOIN)$/.test(upper)?upper:
      upper==='NULL'?'json-null':fieldTone('status',part)||'json-id'
    return <b className={className} key={index}>{part}</b>
  })
}
function marked(text,marks,syntax=false){
  if(text.includes('\x1b['))return ansiText(text,marks)
  const render=part=><Paint text={part} render={syntax==='json'?jsonTokens:syntax?highlight:undefined}/>
  if(!marks?.length)return render(text)
  const bytes=new TextEncoder().encode(text)
  const decoder=new TextDecoder()
  const parts=[]
  let previous=0
  for(const [start,end] of marks){
    if(start>=bytes.length)break
    parts.push(render(decoder.decode(bytes.subarray(previous,start))),<mark key={start}>{render(decoder.decode(bytes.subarray(start,end)))}</mark>)
    previous=end
  }
  return [...parts,render(decoder.decode(bytes.subarray(previous)))]
}
function snippet(text,marks,limit=2000,syntax=limit===2000){
  const clipped=text.length>limit
  const end=clipped&&/[\uD800-\uDBFF]/.test(text[limit-1])?limit-1:limit
  return <>{marked(text.slice(0,end),marks,/^\s*[{[]/.test(text)?'json':syntax)}{clipped&&<small className="truncated" title="已截断，打开详情查看全文">…</small>}</>
}
export function cellValue(row,field){
  if(field==='duration')return row.ms
  if(field==='status')return row.fields.status??row.fields.StatusCode
  return ['level','time','trace','message','service','delta','_origin'].includes(field)?row[field]:row.fields[field]
}
function deltaText(row){
  if(row.baseline)return '基准 0 ms'
  const value=row.delta
  if(value==null)return '—'
  return (value>0?'+':'')+(Math.abs(value)>=1000?Number((value/1000).toFixed(1))+' s':Number(value.toFixed(3))+' ms')
}
const bookmarkIcon=<IconBookmark/>
const markedIcon=<IconBookmarkFilled/>

const TextCell=React.memo(function TextCell({field,left,value,marks}){
  const style=left==null?undefined:{left,position:'sticky'}
  if(field==='level')return <span data-field={field} style={style}><b className={'level '+value}><Paint text={value||'—'}/></b></span>
  if(field==='status')return <span data-field={field} style={style}><b className={'code '+fieldTone(field,value)}>{marked(String(value??'—'),marks)}</b></span>
  const className=(field==='service'||field==='trace'?field:'custom-field')+' '+fieldTone(field,value)
  return <span data-field={field} style={style} className={className}>{marked(String(value??'—'),marks)}</span>
})

export function Row({originAction,marker,r,json,mode,fields:visible,summaryLayout,toggleBookmark,bookmarked,bookmarkNote,selected,onClick,onKeyDown,showDate,tabIndex,wrap,onContextMenu}) {
  return <div role="row" className={'event '+(mode===0?'table ':'stream ')+(selected?'selected':'')} data-key={keyOf(r)}
    data-marker={marker||undefined} data-baseline={r.baseline} data-match={r.matched} aria-selected={selected} tabIndex={tabIndex} style={wrap?{whiteSpace:'normal'}:undefined} onContextMenu={onContextMenu} onClick={event=>{
      const selection=window.getSelection()
      if(event.shiftKey||event.ctrlKey||event.metaKey)selection?.removeAllRanges()
      else if(selection?.toString()&&selection.containsNode(event.currentTarget,true))return
      event.currentTarget.focus({preventScroll:true})
      onClick(event)
    }} onKeyDown={onKeyDown}>
    {bookmarked&&mode!==0&&<i className="flag" role="img" aria-label="有书签" title={'书签'+(bookmarkNote?`：${bookmarkNote}`:'')}/>}
    {bookmarkNote&&<small className="bookmark-note" title={bookmarkNote}>{bookmarkNote}</small>}
    {mode===0&&<button className={bookmarked?'line-number has-mark':'line-number'} title={bookmarkNote?`书签：${bookmarkNote}`:'切换书签'} aria-label={bookmarked?'有书签':'切换书签'} aria-pressed={bookmarked}
      onClick={event=>{event.stopPropagation();toggleBookmark()}} onKeyDown={event=>event.stopPropagation()}>
      <span>{r.line}</span>{bookmarked?markedIcon:bookmarkIcon}
    </button>}
    <RowCells originAction={originAction} row={r} json={json} mode={mode} visible={visible} showDate={showDate} summaryLayout={summaryLayout}/>
  </div>
}

function LiveOrigin({row,action}){
  const origin=row.liveSource
  const badge=origin.showFolders&&origin.badge
  return <>
    {badge&&<button className="folder-badge" data-category={origin.category} title={origin.path}
      onKeyDown={event=>event.stopPropagation()} onClick={event=>action(event,row.id)} onContextMenu={event=>action(event,row.id,true)}>{badge}</button>}
    {(!badge||origin.sourceStyle!=='folder')&&<small className="monitor-origin" title={origin.path}>{origin.alias}</small>}
  </>
}

const RowCells=React.memo(function RowCells({originAction,row:r,json,mode,visible,showDate,summaryLayout}){
  if(mode===3)return <><span className="line">{lines(r)}</span><JsonSummary row={r} render={snippet} layout={summaryLayout}/></>
  const multi=r.end>r.line && <small className="multi">{r.end-r.line+1} 行</small>
  return mode===0 ? visible.map(([field,label,left])=>{
      const cell={'data-field':field,style:left!=null?{left,position:'sticky'}:undefined}
      if(json){
        const value=jsonCell(r,field)
        return <span key={field} {...cell} className={value==null||value==='null'?'json-empty':'custom-field '+fieldTone(field,value)}>{snippet(String(value??'—'),r.fieldMarks?.[field],2000,false)}</span>
      }
      if(field==='_origin')return <span key={field} {...cell} title={r._origin}>{r.liveSource?<LiveOrigin row={r} action={originAction}/>:r._origin}</span>
      if(field==='time')return <span key={field} {...cell} title={r.shift_ms?r.time+' · 偏移 '+(r.shift_ms>0?'+':'')+r.shift_ms+' ms':r.time}>{r.stamp==null?time(r):<>{showDate&&<small className="date">{day(r.stamp)}</small>}<Paint text={clock(r.stamp)}/></>}</span>
      if(field==='message')return <span key={field} {...cell} className="msg">{r.issue && <IconAlertTriangle/>}{multi}{snippet(r.message,r.message===r.raw?r.marks:r.messageMarks)}</span>
      if(field==='request')return <span key={field} data-column="request" data-field={r.fields.path?'path':'message'} className="request-cell" style={cell.style}>
        {r.fields.path?<><b data-field="method" className="log-method">{marked(r.fields.method||'—',r.fieldMarks?.method)}</b><span className="log-path">{snippet(r.fields.path,r.fieldMarks?.path,2000,false)}</span></>:snippet(r.message,r.messageMarks)}
      </span>
      if(field==='duration')return <span key={field} {...cell} className={'duration '+(r.ms>=3000?'ERROR':r.ms>=1000?'WARN':'')}>{r.ms!=null&&<i style={{width:Math.min(100,r.ms/15)+'%'}}/>}{r.ms==null?'—':Number(r.ms.toPrecision(9))+' ms'}</span>
      if(field==='delta')return <span key={field} {...cell} className="delta">{deltaText(r)}</span>
      return <TextCell key={field} field={field} left={left} value={cellValue(r,field)} marks={r.fieldMarks?.[field]}/>
    }) : <>
      <span className="line">{lines(r)}</span>
      <span className={mode===2?'msg kv-line':'msg'}>{r.issue && <IconAlertTriangle/>}
        {r.liveSource&&<LiveOrigin row={r} action={originAction}/>}
        {mode===1?snippet(r.raw,r.marks):<KeyValues row={r}/>}
      </span>
    </>
},(before,after)=>(!after.row.liveSource||before.originAction===after.originAction)&&before.row===after.row&&before.json===after.json&&before.mode===after.mode
  &&before.showDate===after.showDate&&before.summaryLayout===after.summaryLayout&&before.visible.length===after.visible.length
  &&before.visible.every(([field,,left],index)=>field===after.visible[index][0]&&left===after.visible[index][2]))
const priorities=['ts timestamp @timestamp time datetime','level severity loglevel','method requestmethod','path url uri route','status statuscode httpstatus','duration durationms ms elapsedms latencyms','trace traceid requestid spanid id','message msg info'].map(group=>group.split(' '))
function KeyValues({row}){
  const translate=useT()
  const groups=new Map()
  const items=[]
  for(const [key,value] of Object.entries(row.fields)){
    const marks=row.fieldMarks?.[key]
    const nested=/^([^.[\]]+)(\[\d+\]|\.[^.[\]]+)/.exec(key)
    if(nested&&!marks){
      const [,name,child]=nested
      if(!groups.has(name))groups.set(name,new Set())
      groups.get(name).add(child)
      continue
    }
    const name=key.toLowerCase().replace(/[_-]/g,'')
    const rank=priorities.findIndex(group=>group.includes(name))
    const empty=value==null||value===''||value==='null'
    items.push({key,value,marks,rank:marks?-1:empty?10:rank<0?9:rank})
  }
  const summaries=row.kvGroups??Array.from(groups,([key,set])=>[key,set.size,[...set][0].startsWith('[')])
  if(!items.length&&!summaries.length)return snippet(row.raw,row.marks)
  for(const [key,value,rank] of [['time',row.time,0],['level',row.level,1],['trace',row.trace,6],['message',row.message,7]]){
    if(!value||value===row.raw||items.some(item=>item.key===key||item.value===value||item.rank===rank))continue
    items.push({key,value,rank,marks:key==='message'?row.messageMarks:null})
  }
  const seen=new Set()
  const sorted=items.sort((left,right)=>left.rank-right.rank).filter(({rank,value})=>{
    if(rank<0||rank>=9)return true
    const id=rank+':'+value
    if(seen.has(id))return false
    seen.add(id)
    return true
  })
  const more=(row.kvMore??0)+Math.max(0,sorted.length-10)+Math.max(0,summaries.length-3)
  return <>
    {sorted.slice(0,10).map(({key,value,marks})=><span key={key} className="kv" data-field={key}>
      <i>{key}=</i><b className={fieldTone(key,value)}>{snippet(String(value??'null'),marks,500)}</b>
    </span>)}
    {summaries.slice(0,3).map(([key,count,array])=><small className="kv-group" key={key}>{key} {array?'[':'{'}{count}{array?']':'}'}</small>)}
    {more>0&&<small className="kv-more">+{more} {translate('个字段')}</small>}
  </>
}
export function useDetailSize(sidebar,reading,patchReading,active,compact){
  const [viewport,setViewport]=useState({width:innerWidth,height:innerHeight})
  const [available,setAvailable]=useState(innerHeight)
  React.useLayoutEffect(()=>{
    const body=document.querySelector('.reading-body')
    if(!body)return
    const observer=new ResizeObserver(()=>setAvailable(body.clientHeight))
    observer.observe(body)
    return ()=>observer.disconnect()
  },[active])
  useEffect(()=>{
    function resize(){setViewport({width:innerWidth,height:innerHeight})}
    window.addEventListener('resize',resize)
    return ()=>window.removeEventListener('resize',resize)
  },[])
  const width=viewport.width-(viewport.width>920?sidebar:0)
  const vertical=width>=1020
  const axis=vertical?'detailWidth':'detailHeight'
  const min=vertical?320:160
  const max=Math.max(min,vertical?Math.min(800,width-430):Math.min(1600,available-36-5*(compact?32:42)))
  const standard=vertical?Math.min(430,Math.max(360,width*.31)):viewport.height*.39
  const clamp=value=>Math.round(Math.max(min,Math.min(max,value)))
  function update(value){
    const next=clamp(value)
    localStorage[vertical?"detailsWidth":"detailsHeight"]=String(next)
    patchReading({[axis]:next})
  }
  return {vertical,min,max,value:clamp(reading[axis]||Number(localStorage[vertical?"detailsWidth":"detailsHeight"])||standard),update,narrow:width<=760,viewportWidth:viewport.width,
    overlay:width<=520||(!vertical&&(viewport.height<=640||available<196+5*(compact?32:42)))}
}

function Separator({size}){
  const {vertical,min,max,value,update}=size
  const drag=useRef(null)
  const coordinate=event=>vertical?event.clientX:event.clientY
  return <div className={'details-resizer '+(vertical?'vertical':'horizontal')} role="separator" tabIndex={0}
    aria-label={vertical?'调整详情宽度':'调整详情高度'} aria-orientation={vertical?'vertical':'horizontal'}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={value}
    onPointerDown={event=>{
      if(event.button!==0)return
      drag.current=value+coordinate(event)
      event.currentTarget.setPointerCapture(event.pointerId)
    }}
    onPointerMove={event=>{if(drag.current!=null)update(drag.current-coordinate(event))}}
    onLostPointerCapture={()=>{drag.current=null}}
    onKeyDown={event=>{
      const keys=vertical?['ArrowLeft','ArrowRight']:['ArrowUp','ArrowDown']
      if(!keys.includes(event.key))return
      event.preventDefault()
      update(value+(event.key===keys[0]?10:-10))
    }}/>
}

function FieldTree({fields,render}){
  const root=new Map()
  for(const [path,value] of Object.entries(fields)){
    let branch=root
    const parts=path.match(/[^.[\]]+|\[\d+\]/g)||[path]
    for(const part of parts.slice(0,32)){
      if(!branch.has(part))branch.set(part,new Map())
      branch=branch.get(part)
    }
    branch.leaves??=[]
    branch.leaves.push([path,value])
  }
  function children(branch){
    return Array.from(branch,([name,node])=><React.Fragment key={name}>
      {node.leaves?.map(([path,value])=>render(path,value,name))}
      {node.size>0&&<details open={!node.keys().next().value.startsWith('[')}><summary>{name} · {node.size}</summary>{children(node)}</details>}
    </React.Fragment>)
  }
  return <dl>{children(root)}</dl>
}
export function Detail({size,expanded,...props}) {
  return <section className="details" aria-label="事件详情" aria-busy={!!props.r.partial}>
    {!expanded&&!size.overlay&&<Separator size={size}/>}
    <DetailContent key={keyOf(props.r)} expanded={expanded} {...props}/>
  </section>
}

function DetailContent({maskReading,r,file,origin,onSourceMenu,files,close,filter,addColumn,children,expanded,setExpanded,actions,tab:preferred,setTab,query,onSelectionMenu}) {
  const translate=useT()
  const structured=Object.keys(r.fields).length>0
  const labels={raw:'原文',fields:'字段',context:'上下文',trace:'同请求'}
  const tabs=['raw','fields','context',...(r.trace?['trace']:[])]
  const tab=tabs.includes(preferred)&&(preferred!=='fields'||structured)?preferred:'raw'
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
  const [copy,setCopy]=useState('')
  const [formatMode,setFormatMode]=useState('auto')
  useEffect(()=>{
    if(!copy)return
    const timer=setTimeout(()=>setCopy(''),1500)
    return ()=>clearTimeout(timer)
  },[copy])
  async function copyText(text,target){
    const success=await copyToClipboard(String(text??''))
    setCopy({target,success})
  }
  const feedback=target=>copy.target===target&&(copy.success?'已复制':'请手动复制')
  const fieldAction=(label,icon,action)=><button className="field-action icon" title={label} aria-label={label} onClick={action}>{icon}</button>
  return <>
    <header><h3 title={file.path} onContextMenu={onSourceMenu}>{file.name}</h3><small title={file.encoding}>第 {lines(r)} 行</small>
      {actions}<button disabled={r.partial} title={translate('复制原文')} aria-label={feedback('raw')||translate('复制原文')} onClick={()=>copyText(visible.raw,'raw')}>{feedback('raw')&&copy.success?<IconCheck/>:<IconCopy/>}</button>
      <button title={translate(expanded?'还原':'放大查看')} onClick={()=>setExpanded(!expanded)}>{expanded?<IconMinimize/>:<IconMaximize/>}</button>
      <button className="icon" title={translate('关闭详情 (Esc)')} onClick={close}><IconX/></button></header>
    <SourceDirectory origin={origin} path={file.path} onContextMenu={onSourceMenu}/>
    <nav className="tabs">{tabs.map(key=><button key={key} title={key==='trace'?translate('同请求'):undefined} aria-pressed={tab===key} onClick={()=>setTab(key)}>{translate(labels[key])}</button>)}</nav>
    {children}
    {r.partial?<p className="empty" role="status">{translate('读取中…')}</p>:<div className="content" tabIndex={0} key={keyOf(r)+tab}>
      {maskReading&&(tab==='raw'||tab==='fields')&&<button className="push reveal" aria-pressed={!!original} title="仅显示本条原值，可能包含敏感信息" onClick={toggleOriginal}>{original?'恢复脱敏':'显示原值'}</button>}
      {original&&<strong>仅本条原文和字段已揭盲，请勿泄露敏感信息。</strong>}
      {revealError&&<p role="alert">{revealError}</p>}
      {visible.issue && <strong className="danger">{visible.issue}</strong>}
      {tab==='raw'&&<RawDetail key={String(!!original)} row={r} visible={visible} original={!!original} file={file} filter={filter} addColumn={addColumn} formatMode={formatMode} setFormatMode={setFormatMode} onSelectionMenu={onSelectionMenu}/>}
      {tab==='fields' && (Object.keys(visible.fields).length?<><h4>{visible.message}</h4><FieldTree fields={visible.fields} render={(k,v,name)=>
        <div key={k} className="field-row"><dt><span className="field-name" title={k}>{name}</span><span className="field-actions">
          {fieldAction('复制字段 '+k,feedback('field:'+k)&&copy.success?<IconCheck/>:<IconCopy/>,()=>copyText(v,'field:'+k))}
          {!original&&fieldAction('包含 '+k,<IconCirclePlus/>,()=>filter('include',k,v))}
          {!original&&fieldAction('排除字段 '+k,<IconCircleMinus/>,()=>filter('exclude',k,v))}
          {fieldAction('加入表格 '+k,<IconTablePlus/>,()=>addColumn(k))}
        </span></dt><dd><Stack text={v} render={lineRender(visible.fieldMarks?.[k])}>{marked(v,visible.fieldMarks?.[k])}</Stack><Decoder value={v}/></dd></div>}/></>:'无可提取字段')}
      {tab==='trace'&&r.trace&&<div className="analysis inline"><h4>{r.fields.method} {r.fields.path||r.message}</h4><Related key={keyOf(r)} anchor={[r.id,r.line]} files={files} trace={r.trace} compact={!expanded} expand={()=>setExpanded(true)}/></div>}
      {tab==='context'&&<SourceContext query={query} row={r} files={files}/>}
    </div>}
  </>
}

function lineRender(marks){
  return (line,start,end)=>marked(line,marks?.filter(([from,to])=>from<end&&to>start)
    .map(([from,to])=>[Math.max(0,from-start),Math.min(end,to)-start]))
}
const suffix='… [超过 1 MiB，仅显示前缀]'
function RawDetail({row,visible,original,file,filter,addColumn,formatMode,setFormatMode,onSelectionMenu}){
  const [selected,setSelected]=useState('')
  const [more,setMore]=useState({text:'',next_start:8192,has_more:visible.raw.endsWith(suffix)})
  const [error,fail]=useState('')
  const [reading,setReading]=useState(false)
  const raw=more.text?visible.raw.slice(0,-suffix.length)+more.text:visible.raw
  const preview=usePreview(raw,formatHint(file))
  const {payload,tree,kind}=preview??{}
  const [copied,setCopied]=useState(null)
  const large=payload&&raw.length>treeThreshold
  const showTree=tree&&(formatMode==='tree'||(formatMode==='auto'&&large&&!visible.marks?.length))
  async function readMore(){
    setReading(true);fail('')
    try{
      const result=await window.__TAURI__.core.invoke('read_raw_slice',{id:row.id,offset:row.offset,byteStart:more.next_start,byteLen:65536,reveal:original})
      setMore({...result,text:more.text+result.text})
    }catch(reason){fail(String(reason))}finally{setReading(false)}
  }
  function selectedText(event){
    const range=window.getSelection()
    return range&&event.currentTarget.contains(range.anchorNode)&&event.currentTarget.contains(range.focusNode)?range.toString():''
  }
  function selection(event){setSelected(selectedText(event))}
  function contextMenu(event){
    const text=selectedText(event).trim()
    if(!text||!onSelectionMenu)return
    event.preventDefault()
    onSelectionMenu(event,text)
  }
  return <>
    <div className="format-toggle" role="group" aria-label="原文格式">
      <button aria-pressed={formatMode==='auto'} onClick={()=>setFormatMode('auto')}>自动格式化</button>
      {tree&&<button aria-pressed={formatMode==='tree'} onClick={()=>setFormatMode('tree')}>树形视图</button>}
      <button aria-pressed={formatMode==='raw'} onClick={()=>setFormatMode('raw')}>原始文本</button>
      {(payload||kind==='xml'||kind==='sql')&&<button title={original?'复制格式化原值':'复制当前显示版本的格式化内容'}
        onClick={async()=>setCopied(await copyToClipboard(payload?formattedPayload(payload):preview.display))}>
        {copied==null?'复制格式化内容':copied?'已复制':'复制失败'}</button>}
    </div>
    <div onMouseUp={selection} onKeyUp={selection} onContextMenu={contextMenu}>
      {showTree?<>{payload?.header&&<div className="payload-header">{payload.header}</div>}
        <JsonTree value={tree} filter={original?null:filter} addColumn={addColumn} fields={payload?.header?visible.fields:null}/></>:
        <Stack text={raw} render={lineRender(visible.marks)}>
          <FormattedPreview raw={raw} model={preview} issue={visible.issue} plain={!preview||formatMode==='raw'||!!large} marks={visible.marks}/>
        </Stack>}
    </div>
    <Decoder value={selected}/>
    {error&&<small role="alert">{error}</small>}
    {more.has_more&&<button className="btn" disabled={reading} onClick={readMore}>加载后续 64 KiB</button>}
  </>
}
