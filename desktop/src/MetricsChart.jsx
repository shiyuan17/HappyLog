import React,{useEffect,useState} from 'react'
const colors={p50:'var(--mint)',p95:'var(--blue)',p99:'var(--amber)'}
const number=value=>value?.toLocaleString('zh-CN',{maximumFractionDigits:3})??'—'
export default function MetricsChart({result,apply}){
  const [field,metric]=useState('duration')
  const [group,groupBy]=useState('service')
  const [data,set]=useState(null)
  const [hidden,toggle]=useState({})
  const [hover,point]=useState(null)
  const [start,drag]=useState(null)
  useEffect(()=>{
    let active=true
    set(null);point(null)
    const load=setTimeout(async()=>{
      try{
        const response=await window.__TAURI__.core.invoke('query_metrics',{token:result.token,field,groupBy:group,topN:10})
        if(active)set(response??{})
      }catch{if(active)set({})}
    },120)
    return ()=>{active=false;clearTimeout(load)}
  },[result.token,result.count,field,group])
  const bins=data?.bins??[],groups=data?.groups??[]
  const options=[...new Set(['duration','bytes','rows','latency_ms','service','level','status',...result.knownFields??[]])]
  const max=Math.max(1,...bins.map(bin=>bin.p99??0))
  const step=536/(bins.length||1)
  const left=index=>54+index*step
  const height=value=>118-value*104/max
  function index(event){
    const box=event.currentTarget.getBoundingClientRect()
    return Math.max(0,Math.min(bins.length-1,Math.floor(((event.clientX-box.left)*600/box.width-54)/step)))
  }
  function finish(event){
    if(start==null)return
    const end=index(event)
    drag(null)
    apply({range:[data.origin+Math.min(start,end)*data.width,data.origin+(Math.max(start,end)+1)*data.width]})
  }
  const current=bins[hover]
  return <section className="metrics-chart">
    <div className="chart-switch">
      <label>数值字段 <input value={field} list="metrics-fields" onChange={event=>metric(event.target.value)}/></label>
      <label>分组字段 <input value={group} list="metrics-fields" onChange={event=>groupBy(event.target.value)}/></label>
      <datalist id="metrics-fields">{options.map(option=><option key={option}>{option}</option>)}</datalist>
      {Object.entries(colors).map(([key,color])=><button key={key} aria-pressed={!hidden[key]} style={{color}} onClick={()=>toggle({...hidden,[key]:!hidden[key]})}>{key.toUpperCase()}</button>)}
    </div>
    {!bins.length?<small>{data?'无可用时间数据':'正在计算…'}</small>:<div className="metrics-body">
      <div>
        <svg aria-label="分位数趋势图" viewBox="0 0 600 130" preserveAspectRatio="none"
          onPointerMove={event=>point(index(event))} onPointerLeave={()=>point(null)} onPointerCancel={()=>drag(null)}
          onPointerDown={event=>{event.currentTarget.setPointerCapture(event.pointerId);drag(index(event));point(index(event))}} onPointerUp={finish}>
          {[0,.25,.5,.75,1].map(ratio=><g key={ratio} transform={'translate(0,'+height(max*ratio)+')'}>
            <text x="48" y="4" textAnchor="end" fill="var(--muted)">{number(max*ratio)}</text>
            <path d="M54 0H590" stroke="var(--border)" strokeDasharray="3 4"/></g>)}
          {Object.entries(colors).map(([key,color])=>{
            if(hidden[key])return null
            const points=bins.flatMap((bin,pos)=>bin[key]==null?[]:[[left(pos+.5),height(bin[key])]])
            const line=points.map(([horizontal,vertical],pos)=>{
              if(!pos)return 'M'+horizontal+' '+vertical
              const [previous,prior]=points[pos-1]
              const middle=(previous+horizontal)/2
              return 'C'+middle+' '+prior+' '+middle+' '+vertical+' '+horizontal+' '+vertical
            }).join(' ')
            return <g key={key}><path d={line} stroke={color} fill="none" strokeWidth="2"/>{points.map(([horizontal,vertical])=><circle key={horizontal} cx={horizontal} cy={vertical} r="2" fill={color}/>)}</g>
          })}
          {hover!=null&&<rect x={left(Math.min(start??hover,hover))} y="0" height="120" width={(Math.abs((start??hover)-hover)+1)*step} fill="var(--mint)" opacity=".2"/>}
        </svg>
        <small>{current?<span role="tooltip">{new Date((data.origin+hover*data.width)/1000).toISOString()} · {current.count} 条 · P50 {current.p50} · P95 {current.p95} · P99 {current.p99}</span>:'拖动选择时间范围'}</small>
      </div>
      <div className="metrics-top"><b>Top {groups.length} · {group} / P95</b>{groups.map((row,pos)=><div key={pos} title={'均值 '+number(row.avg)+' · '+row.count+' 条'}>{row.label} · {number(row.p95)}<i style={{width:100*row.p95/Math.max(...groups.map(item=>item.p95),1)+'%'}}/></div>)}</div>
    </div>}
  </section>
}
