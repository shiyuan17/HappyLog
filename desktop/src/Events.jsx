import React, {useEffect,useRef,useState} from 'react'
import {IconCopy,IconCheck,IconX,IconAlertTriangle,IconCirclePlus,IconCircleMinus,IconTablePlus,IconMaximize} from '@tabler/icons-react'
import {SourceContext,copyToClipboard} from './Tools'
import {Related} from './Analysis'
import {clock,day} from './Search'
import {ansiText,FormattedPreview,formatHint} from './FormattedPreview'
import JsonTree,{parseTree} from './JsonTree'
import Decoder,{Stack} from './Decoder'
import {Paint} from './Highlights'

export const keyOf = r=>r.id+'-'+r.line
const lines = r=>r.line===r.end?r.line:r.line+'–'+r.end
const time = r=>r.time.match(/\d\d:\d\d:\d\d(?:[.,]\d+)?/)?.[0]||r.time||'—'
function highlight(text){
  return text.split(/(\b(?:INFO|WARN|ERROR|FATAL|DEBUG|SELECT|UPDATE|INSERT|FROM|WHERE|JOIN|DELETE|GET|POST|PUT|PATCH)\b|\b\d+(?:\.\d+)?(?:ms|us|s)?\b)/g)
    .map((part,i)=>i%2?<b className={/^\d/.test(part)?'num':part} key={i}>{part}</b>:part)
}
function marked(text,marks,syntax=false){
  if(text.includes('\x1b['))return ansiText(text,marks)
  const render=part=><Paint text={part} render={syntax?highlight:undefined}/>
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
function snippet(text,marks,limit=2000){
  const clipped=text.length>limit
  const end=clipped&&/[\uD800-\uDBFF]/.test(text[limit-1])?limit-1:limit
  return <>{marked(text.slice(0,end),marks,limit===2000)}{clipped&&<small className="truncated" title="已截断，打开详情查看全文">…</small>}</>
}
export function cellValue(row,field){
  if(field==='duration')return row.ms
  return ['level','time','trace','message','service','delta'].includes(field)?row[field]:row.fields[field]
}
function deltaText(row){
  if(row.baseline)return '基准 0 ms'
  const value=row.delta
  if(value==null)return '—'
  return (value>0?'+':'')+(Math.abs(value)>=1000?Number((value/1000).toFixed(1))+' s':Number(value.toFixed(3))+' ms')
}
export function Row({r,mode,fields:visible,bookmarked,bookmarkNote,selected,onClick,onKeyDown,showDate,tabIndex,wrap,onContextMenu}) {
  const fields=Object.entries(r.fields)
  const multi=r.end>r.line && <small className="multi">{r.end-r.line+1} 行</small>
  return <div role="row" className={'event '+(mode===0?'table ':'stream ')+(selected?'selected':'')} data-key={keyOf(r)}
    data-baseline={r.baseline} data-match={r.matched} aria-selected={selected} tabIndex={tabIndex} style={wrap?{whiteSpace:'normal'}:undefined} onContextMenu={onContextMenu} onClick={event=>{
      const selection=window.getSelection()
      if(selection?.toString()&&selection.containsNode(event.currentTarget,true))return
      event.currentTarget.focus({preventScroll:true})
      onClick(event)
    }} onKeyDown={onKeyDown}>
    {bookmarked&&<i className="flag" role="img" aria-label="有书签" title={'书签'+(bookmarkNote?`：${bookmarkNote}`:'')}/>}
    {bookmarkNote&&<small className="bookmark-note" title={bookmarkNote}>{bookmarkNote}</small>}
    {mode===0 ? visible.map(([field,label,left])=>{
      const cell={'data-field':field,style:left!=null?{left,position:'sticky'}:undefined}
      if(field==='time')return <span key={field} {...cell} title={r.shift_ms?r.time+' · 偏移 '+(r.shift_ms>0?'+':'')+r.shift_ms+' ms':r.time}>{r.stamp==null?time(r):<>{showDate&&<small className="date">{day(r.stamp)}</small>}<Paint text={clock(r.stamp)}/></>}</span>
      if(field==='level')return <span key={field} {...cell}><b className={'level '+r.level}><Paint text={r.level||'—'}/></b></span>
      if(field==='message')return <span key={field} {...cell} className="msg">{r.issue && <IconAlertTriangle/>}{multi}{snippet(r.message,r.message===r.raw?r.marks:r.messageMarks)}</span>
      if(field==='duration')return <span key={field} {...cell} className={'duration '+(r.ms>=3000?'ERROR':r.ms>=1000?'WARN':'')}>{r.ms==null?'—':Number(r.ms.toPrecision(9))+' ms'}</span>
      if(field==='delta')return <span key={field} {...cell} className="delta">{deltaText(r)}</span>
      return <span key={field} {...cell} className={['service','trace'].includes(field)?field:'custom-field'}>{marked(String(cellValue(r,field)??'—'),r.fieldMarks?.[field])}</span>
    }) : <>
      <span className="line">{lines(r)}</span>
      <span className="msg">{r.issue && <IconAlertTriangle/>}
        {mode===1||!fields.length?snippet(r.raw,r.marks):fields.slice(0,40).map(([k,v])=>
          <span key={k} className="kv"><i>{k}=</i><b className={k==='level'?r.level:''}>{snippet(v,r.fieldMarks?.[k],500)}</b></span>)}
      </span>
    </>}
  </div>
}
export function useDetailSize(sidebar){
  const [viewport,setViewport]=useState({width:innerWidth,height:innerHeight})
  const [sizes,setSizes]=useState(()=>({width:Number(localStorage.detailsWidth),height:Number(localStorage.detailsHeight)}))
  useEffect(()=>{
    function resize(){setViewport({width:innerWidth,height:innerHeight})}
    window.addEventListener('resize',resize)
    return ()=>window.removeEventListener('resize',resize)
  },[])
  const vertical=viewport.width>=1090
  const axis=vertical?'width':'height'
  const min=vertical?320:160
  const max=Math.max(min,vertical?Math.min(800,viewport.width-sidebar-430):viewport.height-320)
  const standard=vertical?Math.min(480,Math.max(365,viewport.width*.31)):viewport.height*.39
  const clamp=value=>Math.round(Math.max(min,Math.min(max,value)))
  function update(value){
    const next=clamp(value)
    localStorage[vertical?'detailsWidth':'detailsHeight']=String(next)
    setSizes(old=>({...old,[axis]:next}))
  }
  return {vertical,min,max,value:clamp(sizes[axis]||standard),update,narrow:viewport.width<=710}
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

export function Detail({r,file,files,close,filter,addColumn,children,size,expand}) {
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
  return <section className="details" aria-label="事件详情">
    <Separator size={size}/>
    <header><h3 title={file.path}>{file.name}</h3><small>第 {lines(r)} 行 · {file.encoding}</small>
      <button onClick={()=>copyText(visible.raw,'raw')}>{feedback('raw')&&copy.success?<IconCheck/>:<IconCopy/>}{feedback('raw')||'复制原文'}</button>
      <button className="icon" title="关闭详情 (Esc)" onClick={close}><IconX/></button></header>
    <nav className="tabs">{r.trace&&<button title="同请求" aria-pressed={tab===3} onClick={()=>setTab(3)}>同请求</button>}{['完整原文','字段','上下文'].map((label,i)=>
      <button key={label} aria-pressed={tab===i} onClick={()=>setTab(i)}>{label}</button>)}</nav>
    {children}
    <div className="content" tabIndex={0} key={keyOf(r)+tab}>
      <button className="push reveal" aria-pressed={!!original} title="仅显示本条原值，可能包含敏感信息" onClick={toggleOriginal}>{original?'恢复脱敏':'显示原值'}</button>
      {original&&<strong>仅本条原文和字段已揭盲，请勿泄露敏感信息。</strong>}
      {revealError&&<p role="alert">{revealError}</p>}
      {visible.issue && <strong className="danger">{visible.issue}</strong>}
      {tab===0&&<RawDetail key={String(!!original)} row={r} visible={visible} original={!!original} file={file} filter={filter} formatMode={formatMode} setFormatMode={setFormatMode}/>}
      {tab===1 && (Object.keys(visible.fields).length?<dl>{Object.entries(visible.fields).map(([k,v])=>
        <div key={k} className="field-row"><dt><span className="field-name" title={k}>{k}</span><span className="field-actions">
          {fieldAction('复制字段 '+k,feedback('field:'+k)&&copy.success?<IconCheck/>:<IconCopy/>,()=>copyText(v,'field:'+k))}
          {!original&&fieldAction('包含 '+k,<IconCirclePlus/>,()=>filter('include',k,v))}
          {!original&&fieldAction('排除字段 '+k,<IconCircleMinus/>,()=>filter('exclude',k,v))}
          {fieldAction('加入表格 '+k,<IconTablePlus/>,()=>addColumn(k))}
        </span></dt><dd><Stack text={v} render={lineRender(visible.fieldMarks?.[k])}>{marked(v,visible.fieldMarks?.[k])}</Stack><Decoder value={v}/></dd></div>)}</dl>:'无可提取字段')}
      {tab===3&&r.trace&&<div className="analysis inline"><div className="lineup"><button className="btn" title="关闭分析" onClick={()=>setTab(0)}>返回详情</button><button className="btn" onClick={()=>expand(r.trace)}><IconMaximize/>放大查看</button></div><Related key={r.trace} files={files} trace={r.trace}/></div>}
      {tab===2&&<SourceContext row={r} files={files}/>}
    </div>
  </section>
}

function lineRender(marks){
  return (line,start,end)=>marked(line,marks?.filter(([from,to])=>from<end&&to>start)
    .map(([from,to])=>[Math.max(0,from-start),Math.min(end,to)-start]))
}
const suffix='… [超过 1 MiB，仅显示前缀]'
function RawDetail({row,visible,original,file,filter,formatMode,setFormatMode}){
  const [selected,setSelected]=useState('')
  const [more,setMore]=useState({text:'',next_start:8192,has_more:visible.raw.endsWith(suffix)})
  const [error,fail]=useState('')
  const [reading,setReading]=useState(false)
  const raw=more.text?visible.raw.slice(0,-suffix.length)+more.text:visible.raw
  const tree=React.useMemo(()=>parseTree(raw),[raw])
  async function readMore(){
    setReading(true);fail('')
    try{
      const result=await window.__TAURI__.core.invoke('read_raw_slice',{id:row.id,offset:row.offset,byteStart:more.next_start,byteLen:65536,reveal:original})
      setMore({...result,text:more.text+result.text})
    }catch(reason){fail(String(reason))}finally{setReading(false)}
  }
  function selection(event){
    const range=window.getSelection()
    setSelected(range&&event.currentTarget.contains(range.anchorNode)&&event.currentTarget.contains(range.focusNode)?range.toString():'')
  }
  return <>
    <div className="format-toggle" role="group" aria-label="原文格式">
      <button aria-pressed={formatMode==='auto'} onClick={()=>setFormatMode('auto')}>自动格式化</button>
      {tree&&<button aria-pressed={formatMode==='tree'} onClick={()=>setFormatMode('tree')}>树形视图</button>}
      <button aria-pressed={formatMode==='raw'} onClick={()=>setFormatMode('raw')}>原始文本</button>
    </div>
    <div onMouseUp={selection} onKeyUp={selection}>
      {formatMode==='tree'&&tree?<JsonTree value={tree} filter={original?null:filter}/>:
        <Stack text={raw} render={lineRender(visible.marks)}>
          <FormattedPreview raw={raw} plain={formatMode==='raw'} hint={formatHint(file)} marks={visible.marks}/>
        </Stack>}
    </div>
    <Decoder value={selected}/>
    {error&&<small role="alert">{error}</small>}
    {more.has_more&&<button className="btn" disabled={reading} onClick={readMore}>加载后续 64 KiB</button>}
  </>
}
