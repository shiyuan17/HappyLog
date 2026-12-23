import React,{useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {TRACE_COLORS,latencyBand} from './tokens.js'

const VIEWS=[['waterfall','瀑布'],['flame','真实时间轴'],['spans','Span 列表'],['coverage','服务覆盖']]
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
  const [sort,setSort]=useState({key:'start',direction:1})
  const value=(node,key)=>{
    if(key==='service')return nameOf(node)
    if(key==='action')return actionOf(node)
    if(key==='type')return recordType(node)
    return node[key]
  }
  const rows=useMemo(()=>{
    return [...indices].sort((left,right)=>{
      const a=value(tree[left],sort.key),b=value(tree[right],sort.key)
      if(a==null&&b==null)return left-right
      if(a==null)return 1
      if(b==null)return -1
      return (typeof a==='string'?a.localeCompare(b):a-b)*sort.direction||left-right
    })
  },[tree,indices,sort])
  function order(key){
    setSort(current=>({key,direction:current.key===key?-current.direction:1}))
  }
  const columns=[['service','服务'],['action','操作'],['type','类型'],['start','开始'],['ms','耗时'],['self_ms','自耗时'],['span','Span ID']]
  return <div className="span-table" role="table" aria-label="可排序 Span 列表">
    <div className="span-table-head" role="row">
      {columns.map(([key,label])=><button role="columnheader" aria-sort={sort.key===key?(sort.direction>0?'ascending':'descending'):'none'} key={key} onClick={()=>order(key)}>
        {label}<span aria-hidden="true">{sort.key===key?(sort.direction>0?' ↑':' ↓'):' ↕'}</span>
      </button>)}
    </div>
    <div className="span-table-body" role="rowgroup">
      {rows.map(index=>{
        const node=tree[index],issues=issuesOf(node)
        return <button role="row" key={index} className={selected===index?'selected':''} onClick={()=>select(index)}>
          <span role="cell" style={{color:serviceColor(nameOf(node))}}><i/>{nameOf(node)}</span>
          <span role="cell" title={node.message}>{actionOf(node)}</span>
          <span role="cell">{recordType(node)==='span'?'Span':recordType(node)==='annotation'?'注释':'事件'}</span>
          <span role="cell">{node.start==null?'—':number((node.start-from)/1000)}</span>
          <span role="cell" className={node.ms==null?'missing':'latency-'+latencyBand(node.ms)}>{duration(node.ms)}</span>
          <span role="cell">{duration(node.self_ms)}</span>
          <span role="cell" title={issues.map(issue=>issueLabels[issue]).join(' / ')}>{node.span||'—'}{issues.length>0&&<b title={issues.map(issue=>issueLabels[issue]).join(' / ')}> !</b>}</span>
        </button>
      })}
    </div>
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
function ServiceCoverage({rows,elapsed,from,until}){
  if(!rows.length)return <p className="chart-empty">没有可归属到服务的 Span 数据。事件与注释不参与覆盖率分母。</p>
  return <div className="coverage-view">
    <p>覆盖率按各服务 Span 区间的并集计算，除以 Trace 时间轴；并行 Span 不重复计时。累计耗时是各 Span 耗时之和，可与覆盖率不同。</p>
    <div className="coverage-grid">
      {rows.map(row=><article key={row.service}>
        <header><b>{row.service}</b><span>{row.coverage_pct==null?'—':number(row.coverage_pct)+'%'}</span></header>
        <div className="coverage-track" aria-label={row.service+' 覆盖率'}><i style={{width:Math.max(0,Math.min(100,row.coverage_pct||0))+'%'}}/></div>
        <small>{row.timed}/{row.spans} 个 Span 有耗时 · 并集 {duration(row.union_ms)} · Trace {duration(elapsed)}</small>
        <dl><div><dt>累计（可重叠）</dt><dd>{duration(row.total_ms)}</dd></div><div><dt>自身耗时累计</dt><dd>{duration(row.self_ms)}</dd></div><div><dt>缺失计时</dt><dd>{row.missing_timing||Math.max(0,row.spans-row.timed)}</dd></div></dl>
      </article>)}
    </div>
  </div>
}
export default function Waterfall({summary,files,rows,Proof}){
  const tree=summary.tree||[]
  const analysis=summary.trace_analysis||{}
  const quality=analysis.quality||{}
  const from=summary.from??0,until=summary.until??from+1
  const span=Math.max(until-from,1)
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
  const coverage=analysis.coverage||fallbackCoverage(tree,from,until)
  const elapsed=analysis.elapsed_ms??mergeUnion(tree.filter(node=>recordType(node)==='span').map(node=>[node.start,node.finish??node.end??node.stamp]))/1000
  const selectedNode=selected==null?null:tree[selected]
  const warningLabels=[
    [summary.tree_truncated||quality.truncated,'已截断'], [quality.orphan,'孤儿'], [quality.ambiguous_parent,'父级不唯一'],
    [quality.duplicate_span,'重复 ID'], [quality.cycle,'环路'], [quality.clock_skew,'时钟偏差'],
    [quality.missing_duration||quality.missing_end,'缺失时间'], [quality.inferred_start,'推断开始'],
  ].filter(([active])=>active)
  function pick(index){select(index===selected?null:index)}
  const scaled={width:zoom*100+'%',minWidth:(view==='flame'?560:540)+'px'}
  return <section className="waterfall" data-view={view}>
    <div className="trace-summary" aria-label="Trace 语义摘要">
      <span><small>Trace 时间轴</small><b>{duration(elapsed)}</b></span>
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
      <div className="lineup zoom-controls">
        <button onClick={()=>scale(Math.min(8,zoom*2))}>放大 +</button><button onClick={()=>scale(Math.max(.5,zoom/2))}>缩小 -</button>
        <button onClick={()=>scale(1)}>重置 100%</button><small>{zoom*100}%</small>
      </div>
      <label className="trace-search">搜索 Span <input type="search" value={query} placeholder="服务 / 操作 / ID" onChange={event=>search(event.target.value)}/></label>
      <label>慢 Span ≥ <input type="number" min="0" value={min} onChange={event=>slow(event.target.value)}/> ms</label>
    </div>
    <div className="service-key" aria-label="服务筛选">{services.map(name=><button key={name} aria-pressed={service===name} style={{'--trace-color':colorOf(name)}} onClick={()=>filterService(service===name?'':name)}><i/> {name}</button>)}</div>
    {view==='waterfall'&&<div className="water-scroll">
      <div style={scaled}>
        <div className="water-row water-head"><span>服务 / 操作</span><small>{[0,.25,.5,.75,1].map(step=><span key={step}>{number(+(step*span/1_000_000).toFixed(2))} s</span>)}</small><span>耗时 / 自耗时</span></div>
        {visible.map(index=>{
          const node=tree[index],name=nameOf(node),type=recordType(node),issues=issuesOf(node),collapsedHere=!!collapsed[index]
          let count=0
          if(collapsedHere){for(let next=index+1;next<tree.length&&tree[next].depth>node.depth;next++)count++}
          return <div key={index} data-depth={node.depth||0} data-record-type={type}>
            <div className={'water-row '+(selected===index?'selected':'')} style={{'--trace-color':colorOf(name)}}>
              <div style={{paddingLeft:Math.min(node.depth||0,8)*14}}>
                {node.has_children&&<button aria-expanded={!collapsedHere} aria-label={(collapsedHere?'展开':'折叠')+name} onClick={()=>fold({...collapsed,[index]:!collapsedHere})}>{collapsedHere?'▸ '+count:'▾'}</button>}
                <button onClick={()=>pick(index)} title={node.message}>{name} · {actionOf(node)}</button>
              </div>
              <button className="track" aria-label={name+' '+actionOf(node)+' 时间区间'} onClick={()=>pick(index)}>
                {type==='span'&&node.start!=null&&<i className={'latency-'+latencyBand(node.ms||0)} style={{left:(node.start-from)*100/span+'%',width:Math.max((node.ms||0)*100_000/span,.25)+'%'}}/>}
                {type==='event'&&node.stamp!=null&&<b className="event-point" style={{left:(node.stamp-from)*100/span+'%'}}/>}
              </button>
              <button onClick={()=>pick(index)}>
                {type==='span'?<>{duration(node.ms)} · 自耗时 {duration(node.self_ms)}</>:type==='annotation'?'注释 · 不计时':'事件 · 不计入区间'}
                {issues.map(issue=><strong key={issue}>{issueLabels[issue]}</strong>)}
              </button>
            </div>
            {selected===index&&<Evidence {...{node,files,rows,Proof}}/>}
          </div>
        })}
        {visible.length===0&&<p className="chart-empty">当前搜索或筛选下没有可显示的 Span。</p>}
      </div>
    </div>}
    {view==='flame'&&<div className="flame-scroll" tabIndex="0" aria-label="真实时间轴 Flame Chart">
      <div className="flame-canvas" style={{...scaled,height:(Math.max(0,...visible.map(index=>tree[index].depth||0))+2)*22+32+'px'}}>
        <div className="flame-axis" aria-hidden="true">{[0,.125,.25,.375,.5,.625,.75,.875,1].map(step=><span key={step} style={{left:step*100+'%'}}>{number(+(step*span/1_000_000).toFixed(2))}s</span>)}</div>
        {visible.filter(index=>recordType(tree[index])==='span'&&tree[index].start!=null).map(index=>{
          const node=tree[index],left=(node.start-from)*100/span,width=Math.max((node.ms||0)*100/span,.18)
          return <button key={index} className={'flame-node '+(selected===index?'selected':'')+' latency-'+latencyBand(node.ms||0)}
            style={{left:left+'%',width:width+'%',top:`calc(24px + ${(node.depth||0)*22}px)`,'--trace-color':colorOf(nameOf(node))}}
            title={`${nameOf(node)} · ${actionOf(node)} · ${duration(node.ms)} · 开始 +${duration((node.start-from)/1000)}`}
            aria-label={`${nameOf(node)} ${actionOf(node)} ${duration(node.ms)}`} onClick={()=>pick(index)}>
            <span>{nameOf(node)} · {actionOf(node)}</span>
          </button>
        })}
      </div>
      {selectedNode&&<Evidence {...{node:selectedNode,files,rows,Proof}}/>}
    </div>}
    {view==='spans'&&<>
      <TraceTable tree={tree} indices={visible} selected={selected} select={pick} serviceColor={colorOf} from={from}/>
      {selectedNode&&<Evidence {...{node:selectedNode,files,rows,Proof}}/>}
    </>}
    {view==='coverage'&&<ServiceCoverage rows={coverage} elapsed={elapsed} from={from} until={until}/>}
  </section>
}
