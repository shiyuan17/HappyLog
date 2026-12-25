import React,{useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {LATENCY_COLORS,TRACE_COLORS,TRACE_LANE_HEIGHT,TRACE_ROW_HEIGHT,latencyBand} from './tokens.js'

const VIEWS=[['waterfall','瀑布'],['flame','真实时间轴'],['spans','Span 列表'],['coverage','服务覆盖']]
const WATER_HEAD=30
const TABLE_HEAD=32
const OVERSCAN=4
const AXIS_HEIGHT=24
const MAX_FLAME_DEPTH=63
const issueLabels={
  missing_duration:'无耗时',invalid_duration:'耗时无效',missing_end:'结束未知',
  orphan:'父调用缺失',ambiguous_parent:'父调用不唯一',multiple_parents:'父调用不唯一',
  duplicate_span:'Span ID 重复',cycle:'环路',clock_skew:'时钟倒挂',
  inferred_start:'推断开始',unidentified_span:'Span ID 缺失',timing_conflict:'耗时冲突',
}
const number=value=>value==null?'—':Number(value).toLocaleString('zh-CN',{maximumFractionDigits:2})
const duration=value=>value==null?'—':number(value)+' ms'
function colorOf(name){
  const hash=Array.from(name||'未知').reduce((sum,char)=>(sum*31+char.codePointAt(0))>>>0,0)
  return TRACE_COLORS[hash%TRACE_COLORS.length]
}
function nameOf(node){return node.service||'未知'}
function actionOf(node){return node.kind||node.message||node.span||'未命名'}
function recordType(node){
  if(node.record_type)return node.record_type
  return node.ms!=null?'span':'event'
}
function issuesOf(node){
  const issues=[]
  if(node.cycle)issues.push('cycle')
  else if(node.orphan)issues.push('orphan')
  else if(node.multiple_parents||node.parents>1)issues.push('ambiguous_parent')
  if(node.clock_skew)issues.push('clock_skew')
  if(node.duplicate_span)issues.push('duplicate_span')
  if(node.start_source==='inferred')issues.push('inferred_start')
  if(node.missing_duration||node.ms==null&&recordType(node)==='span')issues.push('missing_duration')
  return issues
}
function visibleIndices(tree,collapsed){
  const result=[]
  let hiddenDepth=null
  for(let index=0;index<tree.length;index++){
    const depth=tree[index].depth||0
    if(hiddenDepth!=null){
      if(depth>hiddenDepth)continue
      hiddenDepth=null
    }
    result.push(index)
    if(collapsed[index]&&tree[index].has_children)hiddenDepth=depth
  }
  return result
}
function useVirtualRows(ref,count,rowHeight,header,active){
  const [range,setRange]=useState({start:0,end:60})
  const update=useCallback(()=>{
    const element=ref.current
    if(!element)return
    const first=Math.max(0,Math.floor(Math.max(0,element.scrollTop-header)/rowHeight)-OVERSCAN)
    const last=Math.min(count,Math.ceil((element.scrollTop+element.clientHeight-header)/rowHeight)+OVERSCAN)
    setRange(current=>current.start===first&&current.end===last?current:{start:first,end:last})
  },[count,header,ref,rowHeight])
  useLayoutEffect(()=>{
    if(!active)return
    update()
    const element=ref.current
    if(!element)return
    const observer=new ResizeObserver(update)
    observer.observe(element)
    return()=>observer.disconnect()
  },[active,ref,update])
  return [range,update]
}
function Evidence({node,files,Proof,rows}){
  const [record,set]=useState(()=>rows.find(row=>row.id===node.id&&row.line===node.line))
  useEffect(()=>{
    if(record)return
    let active=true
    window.__TAURI__.core.invoke('context',{id:node.id,line:node.line,radius:2})
      .then(records=>{if(active)set(records?.find(row=>row.line===node.line))})
      .catch(()=>{})
    return ()=>{active=false}
  },[node.id,node.line,record,rows])
  return <Proof event={record??{...node,raw:node.message||node.span||'',fields:{}}} files={files}/>
}
function TraceTable({tree,indices,selected,select,serviceColor,from}){
  const table=useRef(null)
  const [sort,setSort]=useState({key:'start',direction:1})
  const value=(node,key)=>{
    if(key==='service')return nameOf(node)
    if(key==='action')return actionOf(node)
    if(key==='type')return recordType(node)
    return node[key]
  }
  const rows=useMemo(()=>[...indices].sort((left,right)=>{
    const a=value(tree[left],sort.key),b=value(tree[right],sort.key)
    if(a==null&&b==null)return left-right
    if(a==null)return 1
    if(b==null)return -1
    return (typeof a==='string'?a.localeCompare(b):a-b)*sort.direction||left-right
  }),[tree,indices,sort])
  const [{start,end},onScroll]=useVirtualRows(table,rows.length,TRACE_ROW_HEIGHT,TABLE_HEAD,true)
  const first=Math.min(start,Math.max(0,rows.length-1)),last=Math.min(rows.length,Math.max(end,first+1))
  function order(key){setSort(current=>({key,direction:current.key===key?-current.direction:1}))}
  const columns=[['service','服务'],['action','操作'],['type','类型'],['start','开始'],['ms','耗时'],['self_ms','自耗时'],['span','Span ID']]
  return <div className="span-table" role="table" aria-label="可排序 Span 列表" ref={table} onScroll={onScroll}>
    <div className="span-table-head" role="row">
      {columns.map(([key,label])=><button role="columnheader" aria-sort={sort.key===key?(sort.direction>0?'ascending':'descending'):'none'} key={key} onClick={()=>order(key)}>
        {label}<span aria-hidden="true">{sort.key===key?(sort.direction>0?' ↑':' ↓'):' ↕'}</span>
      </button>)}
    </div>
    <div className="span-table-body" role="rowgroup" style={{height:rows.length*TRACE_ROW_HEIGHT+'px'}}>
      {rows.slice(first,last).map((index,offset)=>{
        const node=tree[index],issues=issuesOf(node),position=first+offset
        return <button role="row" key={index} className={selected===index?'selected':''} style={{top:position*TRACE_ROW_HEIGHT+'px',height:TRACE_ROW_HEIGHT+'px'}} onClick={()=>select(index)}>
          <span role="cell" style={{color:serviceColor(nameOf(node))}}><i/>{nameOf(node)}</span>
          <span role="cell" title={node.message}>{actionOf(node)}</span>
          <span role="cell">{recordType(node)==='span'?'Span':recordType(node)==='annotation'?'注释':'事件'}</span>
          <span role="cell">{node.start==null?'—':number((node.start-from)/1000)}</span>
          <span role="cell" className={node.ms==null?'missing':'latency-'+latencyBand(node.ms)}>{duration(node.ms)}</span>
          <span role="cell">{duration(node.self_ms)}</span>
          <span role="cell" title={issues.map(issue=>issueLabels[issue]).join(' / ')}>{node.span||'—'}{issues.length>0&&<b title={issues.map(issue=>issueLabels[issue]).join(' / ')}> !</b>}</span>
        </button>
      })}
      {rows.length===0&&<p className="chart-empty table-empty">当前搜索或筛选下没有可显示的记录。</p>}
    </div>
  </div>
}
function tokenColor(element,value){
  let current=value||'var(--hl-color-text-muted)',steps=0
  while(current.startsWith('var(')&&steps++<8){
    const end=current.lastIndexOf(')'),fallback=current.slice(4,end).split(',')[0].trim()
    current=getComputedStyle(element).getPropertyValue(fallback).trim()
  }
  return current.startsWith('var(')||!current?'transparent':current
}
function translucent(color,alpha){
  const value=color.trim()
  if(/^#[0-9a-f]{6}$/i.test(value))return value+Math.round(Math.max(0,Math.min(1,alpha))*255).toString(16).padStart(2,'0')
  if(/^#[0-9a-f]{3}$/i.test(value))return '#'+[...value.slice(1)].map(char=>char+char).join('')+Math.round(Math.max(0,Math.min(1,alpha))*255).toString(16).padStart(2,'0')
  return value
}
function FlameChart({tree,visible,from,span,zoom,selected,select}){
  const canvas=useRef(null),hits=useRef([]),drawRef=useRef(()=>{})
  const [hover,setHover]=useState(null)
  const nodes=useMemo(()=>visible.flatMap(position=>{
    const node=tree[position],type=recordType(node)
    if(type==='span'&&node.start!=null&&Number.isFinite(Number(node.start)))return [{position,node,type,start:Number(node.start),ms:node.ms==null?null:Number(node.ms),depth:Math.min(MAX_FLAME_DEPTH,Math.max(0,node.depth||0))}]
    if(type!=='span'&&node.stamp!=null&&Number.isFinite(Number(node.stamp)))return [{position,node,type,start:Number(node.stamp),ms:null,depth:0}]
    return []
  }),[tree,visible])
  const spans=useMemo(()=>nodes.filter(item=>item.type==='span'),[nodes])
  const points=useMemo(()=>nodes.filter(item=>item.type!=='span'),[nodes])
  const maxDepth=Math.max(0,...spans.map(item=>item.depth))
  const pointLane=points.length>0?maxDepth+1:0
  const laneCount=maxDepth+1+(points.length>0?1:0)
  const height=AXIS_HEIGHT+laneCount*TRACE_LANE_HEIGHT+10
  const draw=useCallback(()=>{
    const element=canvas.current
    if(!element)return
    const rect=element.getBoundingClientRect()
    if(rect.width<1||rect.height<1)return
    const ratio=Math.max(1,Math.min(2,window.devicePixelRatio||1))
    const pixelWidth=Math.max(1,Math.round(rect.width*ratio)),pixelHeight=Math.max(1,Math.round(rect.height*ratio))
    if(element.width!==pixelWidth||element.height!==pixelHeight){element.width=pixelWidth;element.height=pixelHeight}
    const context=element.getContext('2d')
    context.setTransform(pixelWidth/rect.width,0,0,pixelHeight/rect.height,0,0)
    const styles=getComputedStyle(element)
    const panel=tokenColor(element,styles.getPropertyValue('--hl-color-panel'))
    const side=tokenColor(element,styles.getPropertyValue('--hl-color-side'))
    const grid=tokenColor(element,styles.getPropertyValue('--hl-chart-grid'))
    const axis=tokenColor(element,styles.getPropertyValue('--hl-chart-axis'))
    const text=tokenColor(element,styles.getPropertyValue('--hl-color-text'))
    const focus=tokenColor(element,styles.getPropertyValue('--hl-color-focus'))
    const info=tokenColor(element,styles.getPropertyValue('--hl-color-info'))
    const annotation=tokenColor(element,styles.getPropertyValue('--hl-color-violet'))
    const tracePalette=new Map(TRACE_COLORS.map(color=>{
      const resolved=tokenColor(element,color)
      return [color,{fill:translucent(resolved,.28),stroke:translucent(resolved,.8)}]
    }))
    const latencyPalette=Object.fromEntries(Object.entries(LATENCY_COLORS).map(([key,color])=>[key,tokenColor(element,color)]))
    context.clearRect(0,0,rect.width,rect.height)
    context.fillStyle=panel
    context.fillRect(0,0,rect.width,rect.height)
    context.lineWidth=1
    for(let tick=0;tick<=8;tick++){
      const x=Math.round(tick*rect.width/8)+.5
      context.strokeStyle=grid
      context.beginPath();context.moveTo(x,AXIS_HEIGHT);context.lineTo(x,rect.height);context.stroke()
    }
    context.fillStyle=side
    context.fillRect(0,0,rect.width,AXIS_HEIGHT)
    context.strokeStyle=grid
    context.beginPath();context.moveTo(0,AXIS_HEIGHT-.5);context.lineTo(rect.width,AXIS_HEIGHT-.5);context.stroke()
    context.fillStyle=axis
    context.font=`10px ${tokenColor(element,styles.getPropertyValue('--hl-font-mono'))}`
    context.textBaseline='middle'
    for(let tick=0;tick<=8;tick++){
      const label=number(+(tick*span/8/1_000_000).toFixed(2))+' s'
      const x=tick*rect.width/8
      context.textAlign=tick===0?'left':tick===8?'right':'center'
      context.fillText(label,tick===0?4:tick===8?rect.width-4:x,12)
    }
    const nextHits=[]
    for(const item of spans){
      const trace=tracePalette.get(colorOf(nameOf(item.node)))
      const latency=latencyPalette[latencyBand(item.ms??0)]
      const left=Math.max(0,Math.min(rect.width-2,(item.start-from)*rect.width/span))
      const right=Math.min(rect.width,Math.max(left+2,left+(item.ms??0)*rect.width/span))
      const top=AXIS_HEIGHT+item.depth*TRACE_LANE_HEIGHT+1,barHeight=TRACE_LANE_HEIGHT-3
      context.fillStyle=trace.fill
      context.fillRect(left,top,right-left,barHeight)
      context.strokeStyle=trace.stroke
      context.lineWidth=1
      if(item.ms==null)context.setLineDash([2,2])
      context.strokeRect(left+.5,top+.5,Math.max(1,right-left-1),barHeight-1)
      if(item.ms==null)context.setLineDash([])
      context.fillStyle=latency
      context.fillRect(left,top,Math.min(3,right-left),barHeight)
      if(selected===item.position){
        context.strokeStyle=focus
        context.lineWidth=2
        context.strokeRect(left-1,top-1,Math.max(3,right-left+2),barHeight+2)
      }
      nextHits.push({left,right,top,bottom:top+barHeight,position:item.position,item,x:(left+right)/2})
    }
    context.font=`10px ${tokenColor(element,styles.getPropertyValue('--hl-font-sans'))}`
    context.fillStyle=text
    context.textAlign='left'
    const labelEnd=new Map()
    for(const item of nextHits){
      if(item.right-item.left<34||item.left<(labelEnd.get(item.top)??0))continue
      labelEnd.set(item.top,item.right)
      const label=`${nameOf(item.item.node)} · ${actionOf(item.item.node)}`
      const capacity=Math.max(1,Math.floor((item.right-item.left-10)/6.2))
      context.save()
      context.beginPath();context.rect(item.left+6,item.top,item.right-item.left-10,item.bottom-item.top);context.clip()
      context.fillText(label.length>capacity?label.slice(0,Math.max(1,capacity-1))+'…':label,item.left+6,item.top+(item.bottom-item.top)/2)
      context.restore()
    }
    for(const item of points){
      const x=Math.max(4,Math.min(rect.width-4,(item.start-from)*rect.width/span))
      const y=AXIS_HEIGHT+pointLane*TRACE_LANE_HEIGHT+TRACE_LANE_HEIGHT/2
      context.beginPath()
      if(item.type==='annotation'){
        context.arc(x,y,3.5,0,Math.PI*2);context.strokeStyle=annotation;context.lineWidth=1.5;context.stroke()
      }else{
        context.moveTo(x,y-4);context.lineTo(x+4,y);context.lineTo(x,y+4);context.lineTo(x-4,y);context.closePath();context.fillStyle=info;context.fill()
      }
      if(selected===item.position){context.beginPath();context.arc(x,y,6,0,Math.PI*2);context.strokeStyle=focus;context.lineWidth=2;context.stroke()}
      nextHits.push({left:x-6,right:x+6,top:y-7,bottom:y+7,position:item.position,item,x})
    }
    hits.current=nextHits
  },[from,nodes,points,selected,span,spans,zoom])
  drawRef.current=draw
  useLayoutEffect(()=>{draw()},[draw])
  useEffect(()=>{
    const element=canvas.current
    if(!element)return
    const redraw=()=>drawRef.current()
    const observer=new ResizeObserver(([entry])=>{
      const ratio=Math.max(1,Math.min(2,window.devicePixelRatio||1))
      const {width,height}=entry.contentRect
      if(element.width!==Math.round(width*ratio)||element.height!==Math.round(height*ratio))redraw()
    })
    observer.observe(element)
    const app=document.querySelector('.app'),theme=new MutationObserver(redraw)
    if(app)theme.observe(app,{attributes:true,attributeFilter:['class']})
    window.addEventListener('resize',redraw)
    return()=>{observer.disconnect();theme.disconnect();window.removeEventListener('resize',redraw)}
  },[])
  function locate(event){
    const rect=canvas.current.getBoundingClientRect(),x=event.clientX-rect.left,y=event.clientY-rect.top
    for(let index=hits.current.length-1;index>=0;index--){
      const hit=hits.current[index]
      if(x>=hit.left&&x<=hit.right&&y>=hit.top&&y<=hit.bottom)return {...hit,canvasWidth:rect.width}
    }
    return null
  }
  function move(event){
    const hit=locate(event)
    setHover(current=>{
      if(!hit)return current===null?current:null
      if(current?.position===hit.position)return current
      return {position:hit.position,index:hit.item.node.id,left:Math.max(8,Math.min(hit.canvasWidth-230,hit.x-92)),top:Math.max(30,hit.top-30)}
    })
  }
  function key(event){
    if(!nodes.length||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key))return
    event.preventDefault()
    const ordered=[...nodes].sort((left,right)=>left.start-right.start||left.depth-right.depth)
    const current=ordered.findIndex(item=>item.position===selected)
    const next=event.key==='Home'?0:event.key==='End'?ordered.length-1:event.key==='ArrowLeft'||event.key==='ArrowUp'?Math.max(0,current-1):Math.min(ordered.length-1,(current<0?-1:current)+1)
    select(ordered[next].position)
  }
  const hiddenDepth=spans.some(item=>item.depth===MAX_FLAME_DEPTH)
  return <div className="flame-stage">
    <canvas ref={canvas} className="flame-canvas" style={{height:height+'px'}} tabIndex="0" role="img"
      aria-label={`真实时间轴 Flame Chart，${spans.length} 个 Span，${points.length} 个事件或注释。方向键选择节点。`}
      data-span-count={spans.length} data-point-count={points.length} data-hover-index={hover?.position??''}
      onPointerMove={move} onPointerLeave={()=>setHover(null)} onClick={event=>{const hit=locate(event);if(hit)select(hit.position)}} onKeyDown={key}/>
    {hover&&<div className="flame-tooltip" role="tooltip" style={{left:hover.left+'px',top:hover.top+'px'}}>
      <b>{nameOf(hits.current.find(hit=>hit.position===hover.position)?.item.node||{})}</b>
      <span>{actionOf(hits.current.find(hit=>hit.position===hover.position)?.item.node||{})}</span>
      <small>{hits.current.find(hit=>hit.position===hover.position)?.item.type==='span'?duration(hits.current.find(hit=>hit.position===hover.position)?.item.ms):hits.current.find(hit=>hit.position===hover.position)?.item.type==='annotation'?'注释 · 不计时':'事件 · 不计入区间'}</small>
    </div>}
    <small className="flame-note">按 Trace 真实时间绘制，不是 CPU Flame Graph。菱形为事件，空心圆为注释。{hiddenDepth&&` 深度超过 ${MAX_FLAME_DEPTH+1} 层的 Span 叠放在末行；列表仍保留完整层级。`}</small>
  </div>
}
function mergeUnion(intervals){
  const sorted=intervals.filter(item=>Number.isFinite(item[0])&&Number.isFinite(item[1])&&item[1]>item[0]).sort((a,b)=>a[0]-b[0]||a[1]-b[1])
  let covered=0,end=-Infinity
  for(const [left,right] of sorted){
    if(right>Math.max(left,end)){covered+=right-Math.max(left,end);end=right}
  }
  return covered
}
function fallbackCoverage(tree,from,until){
  const groups=new Map(),all=[]
  for(const node of tree){
    if(recordType(node)!=='span')continue
    const start=node.start??node.stamp,finish=node.finish??node.end??node.stamp
    const valid=Number.isFinite(start)&&Number.isFinite(finish)&&finish>=start
    const name=nameOf(node),group=groups.get(name)||{service:name,spans:0,timed:0,events:0,annotations:0,total_ms:0,self_ms:0,intervals:[],missing_timing:0}
    group.spans++
    if(valid){group.timed++;group.total_ms+=(finish-start)/1000||0;group.self_ms+=node.self_ms||0;group.intervals.push([start,finish]);all.push([start,finish])}
    else group.missing_timing++
    groups.set(name,group)
  }
  const elapsed=mergeUnion(all),total=elapsed||Math.max(1,(until??0)-(from??0))
  return [...groups.values()].map(({intervals,...group})=>{
    const union_ms=mergeUnion(intervals)/1000
    return {...group,union_ms,coverage_pct:total?union_ms*100/(total/1000):null}
  }).sort((a,b)=>b.union_ms-a.union_ms)
}
function ServiceCoverage({rows,elapsed}){
  const [expanded,open]=useState(false)
  if(!rows.length)return <p className="chart-empty">没有可归属到服务的 Span 数据。事件与注释不参与覆盖率分母。</p>
  const shown=expanded||rows.length<=48?rows:rows.slice(0,48)
  return <div className="coverage-view">
    <p>覆盖率按各服务 Span 区间的并集计算，除以 Trace 时间轴；并行 Span 不重复计时。累计耗时是各 Span 耗时之和，可与覆盖率不同。</p>
    <div className="coverage-grid">
      {shown.map(row=><article key={row.service}>
        <header><b>{row.service}</b><span>{row.coverage_pct==null?'—':number(row.coverage_pct)+'%'}</span></header>
        <div className="coverage-track" aria-label={row.service+' 覆盖率'}><i style={{width:Math.max(0,Math.min(100,row.coverage_pct||0))+'%'}}/></div>
        <small>{row.timed}/{row.spans} 个 Span 有耗时 · 并集 {duration(row.union_ms)} · Trace {duration(elapsed)}</small>
        <dl><div><dt>累计（可重叠）</dt><dd>{duration(row.total_ms)}</dd></div><div><dt>自身耗时累计</dt><dd>{duration(row.self_ms)}</dd></div><div><dt>缺失计时</dt><dd>{row.missing_timing||Math.max(0,row.spans-row.timed)}</dd></div></dl>
      </article>)}
    </div>
    {rows.length>48&&<button className="coverage-more" aria-expanded={expanded} onClick={()=>open(!expanded)}>{expanded?'收起':'显示全部 '+rows.length+' 个服务'}</button>}
  </div>
}
export default function Waterfall({summary,files,rows,Proof,compact=false,expand}){
  const tree=summary.tree||[]
  const analysis=summary.trace_analysis||{}
  const quality=analysis.quality||{}
  const from=summary.from??0,until=summary.until??from+1
  const span=Math.max(until-from,1)
  const water=useRef(null)
  const [view,setView]=useState('waterfall')
  const [zoom,scale]=useState(1)
  const [selected,select]=useState(null)
  const [service,filterService]=useState('')
  const [min,slow]=useState('')
  const [query,search]=useState('')
  const [collapsed,fold]=useState({})
  const services=useMemo(()=>[...new Set(tree.map(nameOf))],[tree])
  const opened=useMemo(()=>visibleIndices(tree,collapsed),[tree,collapsed])
  const minimum=min===''?null:Math.max(0,Number(min)||0)
  const needle=query.trim().toLocaleLowerCase()
  const visible=useMemo(()=>opened.filter(index=>{
    const node=tree[index]
    if(service&&nameOf(node)!==service)return false
    if(minimum!=null&&(node.ms==null||node.ms<minimum))return false
    if(needle&&![nameOf(node),actionOf(node),node.span,node.message,node.level].some(value=>(value||'').toLocaleLowerCase().includes(needle)))return false
    return true
  }),[tree,opened,service,minimum,needle])
  const rowHeight=compact?54:TRACE_ROW_HEIGHT
  const activeView=compact?'waterfall':view
  const [{start,end},onWaterScroll]=useVirtualRows(water,visible.length,rowHeight,WATER_HEAD,activeView==='waterfall')
  const coverage=analysis.coverage||fallbackCoverage(tree,from,until)
  const elapsed=analysis.elapsed_ms??mergeUnion(tree.filter(node=>recordType(node)==='span').map(node=>[node.start,node.finish??node.end??node.stamp]))/1000
  const selectedNode=selected==null?null:tree[selected]
  const warningLabels=[
    [summary.tree_truncated||quality.truncated,'已截断'], [quality.orphan,'孤儿'], [quality.ambiguous_parent,'父级不唯一'],
    [quality.duplicate_span,'重复 ID'], [quality.cycle,'环路'], [quality.clock_skew,'时钟偏差'],
    [quality.missing_duration||quality.missing_end,'缺失时间'], [quality.inferred_start,'推断开始'],
  ].filter(([active])=>active)
  function pick(index){select(index===selected?null:index)}
  const scaled={width:compact?'100%':zoom*100+'%',minWidth:compact?0:(view==='flame'?560:540)}
  const first=Math.min(start,Math.max(0,visible.length-1)),last=Math.min(visible.length,Math.max(end,first+1))
  return <section className={compact?'waterfall compact-trace':'waterfall'} data-view={activeView}>
    {compact&&<button className="trace-expand" onClick={expand}>展开 Trace 视图</button>}
    <div className="trace-summary" aria-label="Trace 语义摘要">
      <span><small>{analysis.request_ms!=null?'请求耗时':Object.hasOwn(analysis,'request_ms')?'覆盖时长（无可信根）':compact?'总耗时':'Trace 时间轴'}</small><b>{duration(analysis.request_ms??(analysis.elapsed_ms===null?null:elapsed))}</b></span>
      <span><small>Span</small><b>{quality.timed??tree.filter(node=>recordType(node)==='span').length}</b></span>
      <span><small>事件 / 注释</small><b>{quality.events??0} / {quality.annotations??0}</b></span>
      <span><small>服务</small><b>{services.length}</b></span>
      <span className="trace-explanation">区间并集计时 · 非 CPU 占用 · 自身耗时 = 区间耗时 − 直接子 Span 并集</span>
    </div>
    {warningLabels.length>0&&<div className="quality-line" role="status">{warningLabels.map(([,label])=><span key={label}>{label}</span>)}</div>}
    <div className="trace-toolbar">
      <div className="trace-views" role="tablist" aria-label="Trace 视图">
        {VIEWS.map(([key,label])=><button role="tab" key={key} aria-selected={view===key} aria-pressed={view===key} onClick={()=>setView(key)}>{label}</button>)}
      </div>
      <div className="zoom-controls">
        <button onClick={()=>scale(Math.min(8,zoom*2))}>放大 +</button><button onClick={()=>scale(Math.max(.5,zoom/2))}>缩小 -</button>
        <button onClick={()=>scale(1)} title="重置缩放">{zoom*100}%</button>
      </div>
      <label className="trace-search">搜索 Span <input type="search" value={query} placeholder="服务 / 操作 / ID" onChange={event=>search(event.target.value)}/></label>
      <label>慢 Span ≥ <input type="number" min="0" value={min} onChange={event=>slow(event.target.value)}/> ms</label>
    </div>
    {services.length>1&&<div className="service-key" aria-label="服务筛选">
      {services.slice(0,24).map(name=><button key={name} aria-pressed={service===name} style={{'--trace-color':colorOf(name)}} onClick={()=>filterService(service===name?'':name)}><i/> {name}</button>)}
      {services.length>24&&<select aria-label="更多服务" value={services.slice(24).includes(service)?service:''} onChange={event=>filterService(event.target.value)}><option value="">更多服务…</option>{services.slice(24).map(name=><option key={name}>{name}</option>)}</select>}
    </div>}
    {activeView==='waterfall'&&<div className="water-scroll" ref={water} onScroll={onWaterScroll}>
      <div className="water-stage" style={{...scaled,height:WATER_HEAD+Math.max(1,visible.length)*rowHeight+'px'}}>
        <div className="water-row water-head"><span>服务 / 操作</span><small>{(compact?[0,.5,1]:[0,.25,.5,.75,1]).map(step=><span key={step}>{number(+(step*span/1_000_000).toFixed(2))} s</span>)}</small><span>耗时 / 自耗时</span></div>
        {visible.slice(first,last).map((index,offset)=>{
          const node=tree[index],name=nameOf(node),type=recordType(node),issues=issuesOf(node),collapsedHere=!!collapsed[index],position=first+offset
          let count=0
          if(collapsedHere){for(let next=index+1;next<tree.length&&tree[next].depth>node.depth;next++)count++}
          return <div key={index} className="water-item" data-depth={node.depth||0} data-record-type={type} aria-current={selected===index} style={{top:WATER_HEAD+position*rowHeight+'px',height:rowHeight+'px'}}>
            <div className={'water-row '+(selected===index?'selected':'')} style={{'--trace-color':colorOf(name)}}>
              <div style={{paddingLeft:Math.min(node.depth||0,compact?4:8)*(compact?8:14)}}>
                {node.has_children&&<button aria-expanded={!collapsedHere} aria-label={(collapsedHere?'展开':'折叠')+name} onClick={()=>fold({...collapsed,[index]:!collapsedHere})}>{collapsedHere?'▸ '+count:'▾'}</button>}
                <button onClick={()=>pick(index)} title={node.message}>{name} · {actionOf(node)}</button>
              </div>
              <button className="track" aria-label={name+' '+actionOf(node)+' 时间区间'} onClick={()=>pick(index)}>
                {type==='span'&&node.start!=null&&<i className={'latency-'+latencyBand(node.ms||0)} style={{left:(node.start-from)*100/span+'%',width:Math.max((node.ms||0)*100_000/span,.25)+'%'}}/>}
                {type==='event'&&node.stamp!=null&&<b className="event-point" style={{left:(node.stamp-from)*100/span+'%'}}/>}
              </button>
              <button onClick={()=>pick(index)} title={type==='span'?'自耗时 '+duration(node.self_ms):undefined}>
                {type==='span'?<>{duration(node.ms)}{!compact&&' · 自耗时 '+duration(node.self_ms)}</>:type==='annotation'?'注释 · 不计时':'事件 · 不计入区间'}
                {!compact&&issues.map(issue=><strong key={issue}>{issueLabels[issue]}</strong>)}
              </button>
            </div>
          </div>
        })}
        {visible.length===0&&<p className="chart-empty water-empty">当前搜索或筛选下没有可显示的 Span。</p>}
      </div>
    </div>}
    {activeView==='flame'&&<div className="flame-scroll" aria-label="Flame Chart 滚动区域">
      <div className="flame-width" style={scaled}><FlameChart {...{tree,visible,from,span,zoom,selected,select:pick}}/></div>
    </div>}
    {activeView==='spans'&&<TraceTable tree={tree} indices={visible} selected={selected} select={pick} serviceColor={colorOf} from={from}/>}
    {activeView==='coverage'&&<ServiceCoverage rows={coverage} elapsed={elapsed}/>}
    {selectedNode&&<div className="trace-evidence"><Evidence key={selected} {...{node:selectedNode,files,rows,Proof}}/></div>}
  </section>
}
