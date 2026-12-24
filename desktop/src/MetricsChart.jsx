import React,{useEffect,useRef,useState} from 'react'
import {useT} from './i18n'

const quantiles={p50:'var(--hl-chart-p50)',p95:'var(--hl-chart-p95)',p99:'var(--hl-chart-p99)'}
const modes=[['trend','趋势'],['histogram','耗时分布'],['heatmap','延迟热力'],['top','HTTP / SQL Top N'],['outcomes','失败率']]
const number=value=>value==null?'—':Number(value).toLocaleString('zh-CN',{maximumFractionDigits:3})
const ms=value=>value==null?'—':number(value)+' ms'
const localTime=stamp=>stamp==null?'—':new Date(stamp/1000).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})
function brushRange(data,from,to){return [data.origin+Math.min(from,to)*data.width,data.origin+(Math.max(from,to)+1)*data.width]}

function TrendChart({data,apply}){
  const [hover,point]=useState(null)
  const [start,drag]=useState(null)
  const [hidden,toggle]=useState({})
  const bins=data.bins??[],groups=data.groups??[]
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
    apply({range:brushRange(data,start,end)})
  }
  const current=bins[hover]
  const groupsMax=Math.max(1,...groups.map(group=>group.p95??0))
  return <div className="metrics-panel">
    <div className="metrics-quantiles">{Object.entries(quantiles).map(([key,color])=><button key={key} aria-pressed={!hidden[key]} style={{color}} onClick={()=>toggle({...hidden,[key]:!hidden[key]})}>{key.toUpperCase()}</button>)}</div>
    {!bins.length?<p className="chart-empty">无可用时间桶；请检查时间范围或样本。</p>:<div className="metrics-body">
      <div className="metrics-trend">
        <svg aria-label="分位数趋势图" viewBox="0 0 600 130" preserveAspectRatio="none"
          onPointerMove={event=>point(index(event))} onPointerLeave={()=>point(null)} onPointerCancel={()=>drag(null)}
          onPointerDown={event=>{event.currentTarget.setPointerCapture(event.pointerId);drag(index(event));point(index(event))}} onPointerUp={finish}>
          {[0,.25,.5,.75,1].map(ratio=><g key={ratio} transform={'translate(0,'+height(max*ratio)+')'}>
            <text x="48" y="4" textAnchor="end" fill="var(--hl-chart-axis)">{number(max*ratio)}</text>
            <path d="M54 0H592" stroke="var(--hl-chart-grid)" strokeDasharray="3 4"/></g>)}
          {Object.entries(quantiles).map(([key,color])=>{
            if(hidden[key])return null
            const points=bins.flatMap((bin,pos)=>bin[key]==null?[]:[[left(pos+.5),height(bin[key])]])
            const line=points.map(([horizontal,vertical],pos)=>{
              if(!pos)return 'M'+horizontal+' '+vertical
              const [previous,prior]=points[pos-1],middle=(previous+horizontal)/2
              return 'C'+middle+' '+prior+' '+middle+' '+vertical+' '+horizontal+' '+vertical
            }).join(' ')
            return <g key={key}><path d={line} stroke={color} fill="none" strokeWidth="2"/>{points.map(([horizontal,vertical])=><circle key={horizontal} cx={horizontal} cy={vertical} r="2" fill={color}/>)}</g>
          })}
          {hover!=null&&<rect x={left(Math.min(start??hover,hover))} y="0" height="120" width={(Math.abs((start??hover)-hover)+1)*step} fill="var(--hl-chart-p95)" opacity=".18"/>}
        </svg>
        <small role="tooltip">{current?<><b>{new Date((data.origin+hover*data.width)/1000).toLocaleString('zh-CN')}</b> · {current.count} 条 · P50 {ms(current.p50)} · P95 {ms(current.p95)} · P99 {ms(current.p99)}</>:'拖动选择时间范围；柱桶来自当前查询，不重新查询'}</small>
      </div>
      <div className="metrics-top" aria-label="分组 Top N"><b>Top {groups.length} · {data.group_by||'service'} / P95</b>
        {groups.length===0&&<small>无可用分组样本</small>}
        {groups.map((row,pos)=><div key={row.label+'-'+pos} title={`均值 ${ms(row.avg)} · P99 ${ms(row.p99)} · ${row.count} 条`}><span>{row.label}</span><b>{ms(row.p95)}</b><i><em style={{width:100*(row.p95??0)/groupsMax+'%'}}/></i><small>{row.count} 条{row.approximate?' · 近似':''}</small></div>)}
      </div>
    </div>}
  </div>
}

function Histogram({histogram,apply,data}){
  const [hover,setHover]=useState(null)
  if(histogram===null)return <p className="chart-empty">当前字段不是耗时字段，因此不提供耗时直方图。选择 duration 或 latency_ms 查看耗时分布。</p>
  const buckets=histogram?.buckets??[]
  const total=buckets.reduce((sum,bucket)=>sum+bucket.count,0)
  if(!buckets.length||!total)return <p className="chart-empty">没有有效耗时样本，无法绘制直方图。</p>
  const max=Math.max(1,histogram.max||0)
  const gap=8,width=560/buckets.length
  const color=bucket=>bucket.upper==null||bucket.upper>1000?'var(--hl-color-duration-critical)':bucket.upper>100?'var(--hl-color-duration-slow)':bucket.upper>25?'var(--hl-color-duration-normal)':'var(--hl-color-duration-fast)'
  const condition=(bucket,index)=>{
    const lower=Number(bucket.lower??0),parts=[index===0?`duration >= ${lower}ms`:`duration > ${lower}ms`]
    if(bucket.upper!=null)parts.push(`duration <= ${Number(bucket.upper)}ms`)
    return parts.join(' AND ')
  }
  const active=hover==null?null:buckets[hover]
  return <div className="histogram-view">
    <svg aria-label="耗时直方图" viewBox="0 0 600 176" role="img">
      {[0,.25,.5,.75,1].map(ratio=><g key={ratio} transform={`translate(0,${150-ratio*125})`}><path d="M34 0H588" stroke="var(--hl-chart-grid)" strokeDasharray="3 4"/><text x="28" y="4" textAnchor="end" fill="var(--hl-chart-axis)">{number(max*ratio)}</text></g>)}
      {buckets.map((bucket,index)=>{
        const bar=Math.max(bucket.count?2:0,bucket.count*125/max)
        const x=36+index*width
        return <rect key={bucket.label} tabIndex="0" role="button" aria-label={`${bucket.label}：${bucket.count} 条，点击按此耗时范围筛选`} x={x+gap/2} y={150-bar} width={Math.max(2,width-gap)} height={bar} rx="2" fill={color(bucket)} opacity={hover==null||hover===index?1:.45} onPointerEnter={()=>setHover(index)} onPointerLeave={()=>setHover(null)} onFocus={()=>setHover(index)} onBlur={()=>setHover(null)} onClick={()=>{
          if(bucket.count)apply({intersectExpression:condition(bucket,index)})
        }} onKeyDown={event=>{
          if(bucket.count&&(event.key==='Enter'||event.key===' ')){event.preventDefault();apply({intersectExpression:condition(bucket,index)})}
        }}/>
      })}
      {[0,3,6,9,12].map(index=><text key={index} x={36+index*width+width/2} y="166" textAnchor="middle" fill="var(--hl-chart-axis)" fontSize="10">{buckets[index]?.label??''}</text>)}
    </svg>
    <small role="status">{active?<><b>{active.label}</b> · {active.count} 条 · 占有效样本 {number(active.count*100/total)}% · 点击柱应用耗时范围</>:'横轴为耗时分桶，纵轴为样本数；空桶是真实零值。'}</small>
  </div>
}

function Heatmap({heatmap,bins,data,apply}){
  const [hover,setHover]=useState(null)
  if(!heatmap?.cells?.length)return <p className="chart-empty">无时间桶或有效耗时样本，无法生成延迟热力图。</p>
  const bands=(heatmap.bands||[]).map((label,index)=>({label,index}))
  const max=Math.max(1,heatmap.max||0)
  const active=hover==null?null:heatmap.cells[hover.bin]?.[hover.band]??0
  const width=Math.max(1,100/heatmap.cells.length)
  return <div className="heatmap-view">
    <div className="heatmap-scroll">
      <div className="heatmap-grid" style={{gridTemplateColumns:`88px repeat(${heatmap.cells.length},minmax(5px,1fr))`}}>
        <span/>
        {heatmap.cells.map((_,index)=><small key={index}>{index===0||index===heatmap.cells.length-1||index%Math.max(1,Math.floor(heatmap.cells.length/5))===0?localTime(bins[index]?.stamp??data.origin+index*data.width).slice(-8):''}</small>)}
        {[...bands].reverse().map(band=><span className="heatmap-row" key={band.label}><b>{band.label}</b>
          {heatmap.cells.map((cells,index)=>{
            const count=cells[band.index]||0,strength=count/max
            const alpha=Math.round(14+strength*86)
            return <button key={index} aria-label={`${localTime(bins[index]?.stamp??data.origin+index*data.width)} ${band.label} ${count} 条`}
              title={`${localTime(bins[index]?.stamp??data.origin+index*data.width)} · ${band.label} · ${count} 条`}
              style={{background:count?`color-mix(in srgb,var(--hl-chart-heat-high) ${alpha}%,var(--hl-chart-heat-low))`:'transparent','--cell-width':width+'%'}}
              onPointerEnter={()=>setHover({bin:index,band:band.index})} onPointerLeave={()=>setHover(null)} onFocus={()=>setHover({bin:index,band:band.index})} onBlur={()=>setHover(null)}
              onClick={()=>apply({range:[data.origin+Math.min(index,index)*data.width,data.origin+(index+1)*data.width]})}/>
          })}
        </span>)}
      </div>
    </div>
    <div className="heatmap-scale"><small>低</small>{[18,36,54,72,90].map(value=><i key={value} style={{background:`color-mix(in srgb,var(--hl-chart-heat-high) ${value}%,var(--hl-chart-heat-low))`}}/>)}<small>高</small></div>
    <small role="status">{hover?<><b>{localTime(bins[hover.bin]?.stamp??data.origin+hover.bin*data.width)}</b> · {heatmap.bands[hover.band]} · {active} 条 · 点击选择该时段</>:'颜色表示每个时间桶内的样本数；耗时使用固定阈值，不是 CPU 占用。'}</small>
  </div>
}

function OperationRanking({title,rows,kind,apply}){
  const maximum=Math.max(1,...rows.map(row=>row.p95??0))
  return <article className="operation-ranking">
    <header><b>{title}</b><small>{rows.length?'按 P95 从高到低':'无样本'}</small></header>
    {rows.length===0?<p className="chart-empty">{kind==='http'?'当前结果中没有可数值化的 HTTP 路由。':'当前结果中没有可数值化的 SQL 语句。'}</p>:rows.map((row,index)=>
      <button key={row.label+index} title="按此操作筛选日志" onClick={()=>{
        const method=/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+/i.exec(row.label)
        const route=method?row.label.slice(method[0].length):row.label
        apply({include:{kind:[kind],...(kind==='http'?{route:[route]}:{sql:[row.label]})}})
      }}>
        <span><b>{index+1}</b>{row.label}</span>
        <small>P95 {ms(row.p95)} · {row.count} 条{row.approximate?' · 近似':''}</small>
        <i><em style={{width:100*(row.p95??0)/maximum+'%'}}/></i>
      </button>)}
  </article>
}

function TopView({data,apply}){
  const operations=data.operations||{}
  const slowest=data.slowest||[]
  return <div className="metrics-top-view">
    <div className="operation-grid">
      <OperationRanking title="HTTP 路由 Top N" rows={operations.http||[]} kind="http" apply={apply}/>
      <OperationRanking title="SQL 语句 Top N" rows={operations.sql||[]} kind="sql" apply={apply}/>
    </div>
    <article className="slowest-ranking">
      <header><b>最慢样本排行</b><small>独立有界堆 · 不依赖按数量截断的分组 Top N</small></header>
      {slowest.length===0?<p className="chart-empty">没有可排序的慢样本。</p>:<div>
        {slowest.map((row,index)=><button key={row.id+'-'+row.line} onClick={()=>{
          if(row.trace)apply({include:{trace:[row.trace]}})
          else if(row.stamp!=null)apply({range:[row.stamp,row.stamp+1]})
        }} title="在日志列表定位该 Trace 或时间点">
          <b>{index+1}</b><span>{row.service||'未知'} · {row.kind||'操作'} {row.status??''}</span><strong>{ms(row.value)}</strong><small>{row.trace||localTime(row.stamp)}</small>
        </button>)}
      </div>}
    </article>
  </div>
}

function OutcomeChart({data,apply}){
  const bins=data.outcomes?.bins??[]
  const known=bins.reduce((sum,bin)=>sum+bin.known,0)
  if(!bins.length||!known)return <p className="chart-empty">没有已知结果的时间桶；失败率不会把未知结果当作成功。</p>
  const points=bins.flatMap((bin,index)=>bin.failure_rate==null?[]:[[54+(index+.5)*(536/bins.length),130-bin.failure_rate*105]])
  const path=points.map(([x,y],index)=>`${index?'L':'M'}${x} ${y}`).join(' ')
  return <div className="outcome-view">
    <svg aria-label="失败率趋势图" viewBox="0 0 600 160" preserveAspectRatio="none">
      {[0,.25,.5,.75,1].map(rate=><g key={rate} transform={`translate(0,${130-rate*105})`}><path d="M54 0H592" stroke="var(--hl-chart-grid)" strokeDasharray="3 4"/><text x="48" y="4" textAnchor="end" fill="var(--hl-chart-axis)">{Math.round(rate*100)}%</text></g>)}
      {bins.map((bin,index)=>bin.failed>0&&<rect key={index} x={54+index*536/bins.length+1} y={153-Math.max(2,bin.failed*22/Math.max(1,...bins.map(row=>row.failed)))} width={Math.max(2,536/bins.length-2)} height={Math.max(2,bin.failed*22/Math.max(1,...bins.map(row=>row.failed)))} fill="var(--hl-color-diff-removed)" opacity=".38" onClick={()=>apply({range:[data.origin+index*data.width,data.origin+(index+1)*data.width]})}/>)}
      <path d={path} stroke="var(--hl-color-diff-removed)" fill="none" strokeWidth="2"/>
      {points.map(([x,y],index)=><circle key={index} cx={x} cy={y} r="2.5" fill="var(--hl-color-diff-removed)"/>)}
    </svg>
    <div className="outcome-legend"><span><i className="failed"/>失败率 {number(data.outcomes.total.failed*100/Math.max(1,data.outcomes.total.known))}%</span><span>错误级别 {data.outcomes.total.errors}</span><span>4xx {data.outcomes.total.client}</span><span>5xx {data.outcomes.total.server}</span>{data.outcomes.untimed>0&&<strong>{data.outcomes.untimed} 条无时间样本未进入趋势</strong>}</div>
    <small>失败口径：5xx、ERROR/FATAL 或显式 failure；分母仅包含已知结果。点击底部红柱可选择对应时段。</small>
  </div>
}

let nextTask=Date.now()
export function useMetrics(result,visible){
  const [field,metric]=useState('duration')
  const [group,groupBy]=useState('service')
  const [mode,setMode]=useState('trend')
  const [cache,setCache]=useState(new Map())
  const [job,setJob]=useState(null)
  const pending=useRef(null)
  const token=result?.token
  const key=JSON.stringify([result?.scope,token,result?.generation,result?.count,field||'duration',group||'service',10])
  const data=cache.get(key)
  const status=job?.key===key?job.status:data?'ready':'idle'
  function stop(){
    const task=pending.current
    if(!task)return
    pending.current=null
    clearTimeout(task.timer)
    if(task.started)window.__TAURI__.core.invoke('cancel_metrics',{taskId:task.id}).catch(()=>{})
  }
  function load(){
    if(pending.current)return
    const task={id:++nextTask}
    pending.current=task
    setJob({key,status:'loading'})
    task.timer=setTimeout(async()=>{
      task.started=true
      try{
        const response=await window.__TAURI__.core.invoke('query_metrics',{token,field,groupBy:group,topN:10,taskId:task.id})
        if(pending.current!==task)return
        if(!response)throw new Error('指标结果不可用')
        setCache(previous=>{
          const next=new Map(previous)
          next.delete(key)
          next.set(key,response)
          if(next.size>5)next.delete(next.keys().next().value)
          return next
        })
        setJob(null)
      }catch(reason){
        if(pending.current===task)setJob({key,status:'failed',error:String(reason)})
      }finally{
        if(pending.current===task)pending.current=null
      }
    },150)
  }
  useEffect(()=>{
    setJob(null)
    return stop
  },[key])
  useEffect(()=>{
    if(visible&&status==='idle')load()
  },[key,visible,status])
  function cancel(){
    stop()
    setJob({key,status:'cancelled'})
  }
  return {field,metric,group,groupBy,mode,setMode,data,status,error:job?.error,cancel,load}
}

export default function MetricsChart({result,apply,metrics}){
  const translate=useT()
  const {field,metric,group,groupBy,mode,setMode,data,status,error,load}=metrics
  const options=[...new Set(['duration','bytes','rows','latency_ms','service','level','status',...result.knownFields??[]])]
  const sample=data?.sample
  const incomplete=sample?.incomplete||sample?.missing>0||sample?.invalid>0||sample?.approximate||data?.groups_truncated||data?.operations?.truncated
  return <section className="metrics-chart">
    <div className="chart-switch metrics-fields">
      <label>数值字段 <input value={field} list="metrics-fields" onChange={event=>metric(event.target.value)}/></label>
      <label>分组字段 <input value={group} list="metrics-fields" onChange={event=>groupBy(event.target.value)}/></label>
      <datalist id="metrics-fields">{options.map(option=><option key={option}>{option}</option>)}</datalist>
    </div>
    <div className="metrics-modes" role="tablist" aria-label="指标图表">
      {modes.map(([key,label])=><button role="tab" aria-selected={mode===key} aria-pressed={mode===key} key={key} onClick={()=>setMode(key)}>{label}</button>)}
    </div>
    {status==='ready'&&sample&&<div className={'metrics-sample '+(incomplete?'incomplete':'complete')} role="status">
      {sample.valid===0?'无有效数值样本':incomplete?'不完整样本':'完整样本'} · 有效 {number(sample.valid)} / {number(sample.matched)}
      {sample.missing>0&&` · 缺失 ${number(sample.missing)}`}{sample.invalid>0&&` · 无效 ${number(sample.invalid)}`}
      {sample.approximate&&` · 分位数近似（每桶最多 ${number(sample.sample_limit)} 样本）`}
      {(data.groups_truncated||data.operations?.truncated)&&' · 分组或操作超出上限'}
    </div>}
    {status==='failed'||status==='cancelled'?<div className="chart-empty" role="status">
      {status==='failed'?translate('指标计算失败')+'：'+error:translate('已取消')}
      <button className="btn" onClick={load}>{translate('重新计算')}</button>
    </div>:status!=='ready'?<div className="chart-empty metric-loading" role="status">
      <progress aria-label={translate('正在计算指标')}/>{translate('正在计算指标，可切回日志分布继续查看')}
    </div>:<>
      {mode==='trend'&&<TrendChart data={data} apply={apply}/>}
      {mode==='histogram'&&<Histogram histogram={data.histogram??null} data={data} apply={apply}/>}
      {mode==='heatmap'&&<Heatmap heatmap={data.heatmap} bins={data.bins??[]} data={data} apply={apply}/>}
      {mode==='top'&&<TopView data={data} apply={apply}/>}
      {mode==='outcomes'&&<OutcomeChart data={data} apply={apply}/>}
    </>}
  </section>
}
