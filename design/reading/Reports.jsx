import {useState, useMemo, useRef, useEffect} from 'react'
import {IconX, IconChartHistogram, IconArrowRight} from '@tabler/icons-react'
import {clock, number, percentile, error, elapsed, display} from './sample'
import {Tool} from './Inspector'

export function Timeline({scope, matched, range, setRange, close}) {
  const [metric,setMetric]=useState(false)
  const [drag,setDrag]=useState(null)
  const from=scope[0]?.time||0
  const until=(scope.at(-1)?.time||0)+1
  const size=60
  const step=(until-from)/size
  const bars=useMemo(()=>{
    const groups=Array.from({length:size},()=>[])
    matched.forEach(row=>groups[Math.min(size-1,Math.floor((row.time-from)/step))].push(row))
    return groups.map(group=>({height:metric?(percentile(group.map(row=>row.ms),.95)||0):group.length,errors:group.filter(error).length}))
  },[from,matched,metric,step])
  const max=Math.max(1,...bars.map(bar=>bar.height))
  const indexOf=event=>{
    const box=event.currentTarget.getBoundingClientRect()
    return Math.max(0,Math.min(size-1,Math.floor((event.clientX-box.left)/box.width*size)))
  }
  const limits=drag?[from+Math.min(...drag)*step,from+(Math.max(...drag)+1)*step]:range
  return <section className="timeline">
    <div className="chart-tools"><IconChartHistogram/>
      <button aria-pressed={!metric} onClick={()=>setMetric(false)}>日志分布</button>
      <button aria-pressed={metric} onClick={()=>setMetric(true)}>P95 耗时</button>
      <div className="spacer"/><small>拖动选择时段</small>
      <Tool title="收起时间图" onClick={close}><IconX/></Tool>
    </div>
    <div className="histogram" onPointerDown={event=>{
      event.currentTarget.setPointerCapture(event.pointerId)
      setDrag([indexOf(event),indexOf(event)])
    }} onPointerMove={event=>{if(drag)setDrag([drag[0],indexOf(event)])}} onPointerUp={event=>{
      if(drag){const end=indexOf(event);setRange([Math.floor(from+Math.min(drag[0],end)*step),Math.ceil(from+(Math.max(drag[0],end)+1)*step)])}
      setDrag(null)
    }} onPointerCancel={()=>setDrag(null)}>
      {bars.map(({height,errors},index)=>{
        const start=from+index*step
        return <span key={index} className={limits&&(start>=limits[1]||start+step<=limits[0])?'outside':''} title={`${clock(start)} · ${height}${metric?' ms':` 条 · 错误 ${errors}`}`}>
          <i style={{height:(height/max)*100+'%'}}>{!metric&&errors>0&&<b style={{height:(errors/height)*100+'%'}}/>}</i>
        </span>
      })}
    </div>
    <div className="chart-ticks">{[0,.25,.5,.75,1].map(value=><span key={value}>{clock(from+(until-from)*value).slice(0,8)}</span>)}</div>
  </section>
}

function Summary({rows, clusters, filter, close}){
  const groups=new Map()
  const field=clusters?'message':'service'
  rows.forEach(row=>{
    if(clusters&&!error(row))return
    if(!groups.has(row[field]))groups.set(row[field],[])
    groups.get(row[field]).push(row)
  })
  return groups.size?<div className="breakdown">
    <div><span>{clusters?'异常消息':'服务'}</span><span>条数</span><span>占比</span><span>P95</span></div>
    {[...groups].sort((left,right)=>right[1].length-left[1].length).map(([name,items])=>
      <button key={name} onClick={()=>{filter(field,name);close()}}>
        <span>{name}</span><span>{number(items.length)}</span><span>{(items.length/rows.length*100).toFixed(1)}%</span><span>{elapsed(percentile(items.map(item=>item.ms),.95))}</span>
      </button>)}
  </div>:<p className="dim">{clusters?'当前结果没有错误级别的记录':'当前没有匹配的记录'}</p>
}
function Compare({rows}){
  const options=rows.slice().sort((first,second)=>second.ms-first.ms)
  const [first,setFirst]=useState(options[0])
  const [second,setSecond]=useState(options.find(row=>row.service===first?.service&&row!==first&&row.level==='INFO')||options[1])
  if(rows.length<2)return <p>请保留至少两条记录再对比。</p>
  return <div className="compare">
    {[first,second].map((current,index)=><select key={index} aria-label={'记录 '+(index+1)} value={current.id} onChange={event=>(index?setSecond:setFirst)(rows.find(row=>row.id===event.target.value))}>
      {options.map(row=><option key={row.id} value={row.id}>{clock(row.time)} · {row.service} · {elapsed(row.ms)}</option>)}
    </select>)}
    {['trace','request','level','status','ms','ip'].map(key=>[first,second].map((row,index)=><div key={key+index} className={display(first,key)!==display(second,key)?'different':''}>
      <small>{key}</small>{display(row,key)}
    </div>))}
  </div>
}
export function Report({report,title,rows,filter,close,jump}){
  const dialog=useRef(null)
  useEffect(()=>{dialog.current.showModal()},[])
  return <dialog ref={dialog} onCancel={close} onClick={event=>{if(event.target===dialog.current)close()}}>
    <div className="report">
      <div className="dialog-header"><strong>{title}</strong><span className="spacer"/><Tool title="关闭" onClick={close}><IconX/></Tool></div>
      <div className="report-content">
        <small>当前结果 · {number(rows.length)} 条记录</small>
        {report==='jump'?<form onSubmit={event=>{event.preventDefault();jump(rows[Number(event.currentTarget.elements.position.value)-1]);close()}}>
          <input aria-label="结果序号" name="position" type="number" placeholder="输入结果序号" min="1" max={rows.length} required autoFocus/>
          <button disabled={!rows.length}>定位<IconArrowRight/></button>
        </form>:report==='compare'?<Compare rows={rows}/>:<Summary {...{rows,filter,close,clusters:report==='clusters'}}/>}
      </div>
    </div>
  </dialog>
}
