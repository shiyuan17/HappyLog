import React,{useRef,useState,useContext,useEffect} from 'react'
import {Ops,InstancePicker} from './Ops'
import {useDialog} from './Tools'
import {day,clock,parseTime} from './i18n'
const modes={sources:'来源对比',ranges:'时段对比',traces:'Trace 对比'}
const labels={new:'新增 NEW',surge:'激增 SURGE',drop:'减少 DROP',same:'稳定'}
const fmt=value=>value?.toLocaleString('zh-CN',{maximumFractionDigits:2})??'—'
const delta=value=>value==null?'不可比较':(value>0?'+':'')+fmt(value)
const percent=value=>value==null?'—':fmt(value*100)+'%'
let nextCompare=0
const distribution=[['平均','avg_ms'],['P50','p50_ms'],['P95','p95_ms'],['P99','p99_ms'],['最大','max_ms']]
function nearestEvent(events,time){
  let low=0,high=events.length
  while(low<high){
    const mid=(low+high)>>1
    if((events[mid].rel_ms??Infinity)<time)low=mid+1
    else high=mid
  }
  const next=events[low]?.rel_ms
  if(next==null)return low-1
  return low>0&&time-events[low-1].rel_ms<=next-time?low-1:low
}
function DifferenceChart({data}){
  const rows=distribution.flatMap(([label,key])=>{
    const left=data.left?.[key],right=data.right?.[key]
    return Number.isFinite(left)&&Number.isFinite(right)?[{label,left,right,difference:right-left}]:[]
  })
  if(!rows.length)return null
  const maximum=Math.max(1,...rows.map(row=>Math.abs(row.difference)))
  return <section className="difference-chart" aria-label="A/B 耗时差异图">
    <h3>A/B 耗时差异图</h3>
    <div className="difference-legend"><span><i className="slower"/>B 比 A 慢</span><span><i className="faster"/>B 比 A 快</span><small>每行以同一中心为 0，长度按本组最大差归一化</small></div>
    {rows.map(row=><div className="difference-row" key={row.label}>
      <b>{row.label}</b>
      <small>A {fmt(row.left)}</small>
      <div className="difference-track" title={`${row.label} ${delta(row.difference)} ms`}>
        <i className={row.difference>=0?'slower':'faster'} style={{width:Math.abs(row.difference)*48/maximum+'%',[row.difference>=0?'left':'right']:'50%'}}/>
      </div>
      <strong className={row.difference>0?'slower':row.difference<0?'faster':''}>{delta(row.difference)} ms</strong>
      <small>B {fmt(row.right)}</small>
    </div>)}
  </section>
}
function local(stamp){
  if(stamp==null)return ''
  return day(stamp)+'T'+clock(stamp)
}
function SourcePicker({files,params,busy,update}){
  const [term,setTerm]=useState('')
  const matched=React.useMemo(()=>files.filter(file=>file.name.toLowerCase().includes(term.toLowerCase()))
    .sort((first,last)=>first.name.localeCompare(last.name,undefined,{numeric:true})),[files,term])
  const groups=[['left_ids','基准 A'],['right_ids','对比 B']]
  function toggle(key,ids,checked){
    const next=new Set(params[key])
    for(const id of ids)checked?next.add(id):next.delete(id)
    update({[key]:[...next]})
  }
  return <fieldset className="source-picker-grid" disabled={busy}>
    <input type="search" placeholder="搜索日志来源…" aria-label="搜索日志来源" value={term} onChange={event=>setTerm(event.target.value)}/>
    <div className="source-matrix">
      <div className="matrix-head"><span>来源名称 · {matched.length}</span>
        {groups.map(([key,label])=><label key={key}><input type="checkbox" aria-label={'全选 '+label} disabled={!matched.length}
          checked={!!matched.length&&matched.every(file=>params[key].includes(file.id))}
          onChange={event=>toggle(key,matched.map(file=>file.id),event.target.checked)}/>{label}</label>)}</div>
      {matched.map(file=><div key={file.id}>
        <span title={file.path||file.name}>{file.name}</span>
        {groups.map(([key,label])=><label key={key}><input type="checkbox" aria-label={label+' '+file.name}
          checked={params[key].includes(file.id)} onChange={event=>toggle(key,[file.id],event.target.checked)}/></label>)}
      </div>)}
      {!matched.length&&<p>没有匹配的来源</p>}
    </div>
    <div className="inline">基准 A · {params.left_ids.length}
      <button onClick={()=>update({left_ids:params.right_ids,right_ids:params.left_ids})}>⇄ 交换</button>
      对比 B · {params.right_ids.length}
      <button className="push" onClick={()=>update({left_ids:[],right_ids:[]})}>清空选择</button>
    </div>
  </fieldset>
}
export default function Compare({files,ids,result,close,locate}){
  const {environments,zone,parseRules}=useContext(Ops)
  const [busy,wait]=useState(false)
  const job=useRef(null)
  const [read,progress]=useState(0)
  useEffect(()=>{
    if(!busy)return
    progress(0)
    const timer=setInterval(()=>{const token=job.current
      if(token!=null)window.__TAURI__.core.invoke('stop_compare',{job:token,inspect:true}).then(count=>{if(token===job.current)progress(count??0)}).catch(()=>{})
    },350)
    return ()=>clearInterval(timer)
  },[busy])
  function cancel(){
    if(job.current!=null)window.__TAURI__.core.invoke('stop_compare',{job:job.current}).catch(()=>{})
    job.current=null
  }
  useEffect(()=>cancel,[])
  const dialog=useDialog(close)
  const [mode,select]=useState('sources')
  const first=result?.firstStamp,last=result?.lastStamp
  const middle=first==null?null:(first+last)/2
  const [params,update]=useState({left_ids:[files[0].id],right_ids:[files.at(-1).id],left_trace:'',right_trace:'',
    left_range:[local(first),local(middle)],right_range:[local(middle),local(last==null?null:last+1000)]})
  const [data,set]=useState(null)
  const [editing,setEditing]=useState(true)

  const [error,warn]=useState('')
  const [only,changes]=useState(false)
  const [sync,toggle]=useState(true)
  const lanes=useRef([])
  const syncing=useRef(null)
  function change(key,value){set(null);const next={...params,[key]:value};if(key.endsWith('_trace'))delete next[key.replace('_trace','_instance')];update(next)}
  async function compare(override={}){
    const token=++nextCompare
    job.current=token
    wait(true);warn('')
    const range=values=>values.map(value=>parseTime(value)||0)
    try{
      const response=await window.__TAURI__.core.invoke('compare_logs',{job:token,request:{...params,left_instance:{environments,...params.left_instance},right_instance:{environments,...params.right_instance},...override,mode,ids,left_range:range(params.left_range),right_range:range(params.right_range)}})
      if(job.current!==token)return
      if(!response?.left)throw Error('当前版本不支持对比')
      set(response);setEditing(false)
    }catch(reason){if(job.current===token)warn(String(reason))}finally{if(job.current===token){job.current=null;wait(false)}}
  }
  function scroll(index){
    if(!sync)return
    const current=lanes.current[index],other=lanes.current[1-index]
    if(!current||!other)return
    if(syncing.current?.lane===current&&syncing.current.top===current.scrollTop){
      syncing.current=null
      return
    }
    const buttons=current.children
    let pos=0
    while(pos+1<buttons.length&&buttons[pos+1].offsetTop<=current.scrollTop)pos++
    const time=data.timeline[sides[index]].events[pos]?.rel_ms
    if(time==null)return
    const targetPos=nearestEvent(data.timeline[sides[1-index]].events,time)
    const target=other.children[targetPos]
    if(!target)return
    other.scrollTop=target.offsetTop
    syncing.current={lane:other,top:other.scrollTop}
  }
  const sides=['left','right']
  const same=params.left_ids.length===params.right_ids.length&&params.left_ids.every(id=>params.right_ids.includes(id))
  const invalid=mode==='sources'?!params.left_ids.length||!params.right_ids.length:mode==='ranges'?sides.some(side=>{
    const [from,to]=params[side+'_range']
    return !(parseTime(from)<parseTime(to))
  }):!params.left_trace.trim()||!params.right_trace.trim()
  const stages=data?.stages??[]
  const maximum=stages.reduce((max,stage)=>Math.max(max,stage.left_ms,stage.right_ms),1)
  return <dialog {...dialog} className="compare" aria-label="日志对比">
    <header><h2>⇄　日志对比</h2><button className="push" aria-label="关闭对比" onClick={close}>×</button></header>
    <section>
      <nav>{Object.entries(modes).map(([key,label])=><button key={key} disabled={busy} aria-pressed={mode===key} onClick={()=>{select(key);set(null);setEditing(true);warn('')}}>{label}</button>)}</nav>
      {mode==='sources'&&(editing?<>
        <SourcePicker {...{files,params,busy}} update={patch=>{update({...params,...patch});set(null);warn('')}}/>
        {invalid?<p>请为 A、B 各选择至少一个来源</p>:same&&<p className="WARN">{files.length===1?'只有一个来源，建议使用时段对比':'两组来源相同，请确认选择'}</p>}
      </>:<button className="btn" onClick={()=>setEditing(true)}>调整来源 · A {params.left_ids.length} / B {params.right_ids.length}</button>)}
      <small>按所选范围独立计算 · 不沿用列表筛选 · {zone==='local'?'本地时间':zone}</small>
      {busy&&<button onClick={()=>{cancel();wait(false)}}>取消计算 · 已处理 {fmt(read)} 条</button>}
      {mode!=='sources'&&<p>当前来源 · {files.filter(file=>ids.includes(file.id)).map(file=>file.name).join('、')}</p>}
      {(mode!=='sources'||data)&&<div className="compare-grid">{sides.map((side,index)=>{
        const name=index?'对比 B':'基准 A',stats=data?.[side]
        return <article key={side}>
          <small>{name}</small>
          {mode==='sources'?<p>{files.filter(file=>params[side+'_ids'].includes(file.id)).map(file=>file.name).join('、')}</p>:
            mode==='traces'?<input disabled={busy} placeholder="Trace ID" aria-label={name+' Trace'} value={params[side+'_trace']} onChange={event=>change(side+'_trace',event.target.value)}/>:
            params[side+'_range'].map((stamp,pos)=><input key={pos} disabled={busy} aria-label={name+(pos?' 结束':' 开始')} type="datetime-local" step=".001" value={stamp} onChange={event=>change(side+'_range',params[side+'_range'].map((value,item)=>item===pos?event.target.value:value))}/>)}
          {stats&&<>
            {mode==='traces'&&<InstancePicker data={stats} change={choice=>{
              const patch={[side+'_instance']:{...choice,environments}}
              update({...params,...patch});compare(patch)
            }}/>}
            <h3>{mode!=='traces'?'累计耗时 '+fmt(stats.total_ms):stats.request_ms!=null?'请求耗时 '+fmt(stats.request_ms):'覆盖时长 '+fmt(stats.coverage_ms)} ms</h3>
            {mode==='traces'&&<small>{stats.request_ms==null?'无可信根调用 · 非请求耗时 · ':''}覆盖 {fmt(stats.coverage_ms)} ms · 累计 {fmt(stats.total_ms)} ms</small>}
            <p>错误事件占比 {stats.errors}/{stats.total} · {percent(stats.error_rate)}</p>
            {stats.http&&<><p>HTTP 请求失败率 {stats.http.failed}/{stats.http.known} · {percent(stats.http.rate)}</p>
            <small>4xx {stats.http.client} · 5xx {stats.http.server} · 超时 {stats.http.timeouts} · 未知 {stats.http.unknown}</small>
            <p>有效 {stats.valid} · 缺失 {stats.missing} · 异常 {stats.invalid} {(stats.missing+stats.invalid>0)&&parseRules&&<button onClick={()=>{close();parseRules()}}>调整解析规则</button>}</p></>}
            <p>均值 {fmt(stats.avg_ms)} · P95 {fmt(stats.p95_ms)} ms</p>
            <small>P50 {fmt(stats.p50_ms)} · P99 {fmt(stats.p99_ms)} · Max {fmt(stats.max_ms)}</small></>}
        </article>
      })}</div>}
      {(mode!=='sources'||editing)&&<button className="btn primary" disabled={busy||invalid} onClick={()=>compare()}>{busy?'计算中…':'开始对比'}</button>}
      {error&&<p role="alert">{error}</p>}
      {data&&<>
        <details><summary>统计说明</summary>HTTP 失败率只计算结果已知的请求，超时、5xx 或明确失败计一次。错误事件占比包含 ERROR、FATAL、4xx、5xx，同一事件不重复计数。累计耗时可能包含并行调用。无有效样本时不比较。</details>
        <div className="delta">{mode==='traces'?'请求耗时':'累计耗时'} <b>{delta(mode==='traces'?data.deltas.request_ms:data.deltas.total_ms)} ms</b>　P95 {delta(data.deltas.p95_ms)} ms　错误占比 {data.deltas.error_rate==null?'不可比较':delta(data.deltas.error_rate*100)+' 个百分点'}</div>
        <DifferenceChart data={data}/>
        <h3>分阶段耗时对比</h3>
        {stages.map((stage,index)=><div key={index} className={'stage '+(stage.bottleneck?'bottleneck':'')}>
          <b>{stage.label} · {delta(stage.delta_ms)} ms {stage.bottleneck?'累计耗时增幅最大':''}</b>
          {sides.map((side,pos)=><button key={side} title="定位原文" disabled={!stage[side+'_row']} onClick={()=>locate(stage[side+'_row'])}>
            {pos?'对比':'基准'}<span><i style={{width:stage[side+'_ms']*100/maximum+'%'}}/></span>{fmt(stage[side+'_ms'])} ms · {fmt(stage[side+'_count'])} 次 · 均值 {fmt(stage[side+'_avg'])} ms</button>)}
        </div>)}
        <h3>消息模式增量 Diff</h3>
        <label><input type="checkbox" checked={only} onChange={()=>changes(!only)}/> 只看新增 / 激增</label>
        <div className="diff">{data.pattern_diff.filter(row=>!only||['surge','new'].includes(row.status)).map((row,index)=><button key={index} onClick={()=>locate(row.right_row??row.left_row)}>
          <b className={row.status}>{labels[row.status]}</b><span>{row.label}</span>{row.left} → {row.right}</button>)}</div>
        <h3>双栏同步时间轴</h3>
        <label><input type="checkbox" checked={sync} onChange={()=>toggle(!sync)}/> 同步滚动</label>
        <div className="compare-grid">{sides.map((side,index)=>{
          const {events,bins}=data.timeline[side]
          return <div key={side}>
            <div className="relative-bins">{bins.map((count,pos)=><i key={pos} title={count+' 条'} style={{height:count*100/Math.max(...bins,1)+'%'}}/>)}</div>
            <div className="compare-lane" ref={element=>lanes.current[index]=element} onScroll={()=>scroll(index)}>
              {events.map((row,pos)=><button key={pos} title="定位原文" onClick={()=>locate(row)}>
                <small>+{fmt(row.rel_ms)} ms · {row.level} · {row.service}</small>{row.message}<small>定位原文 ↗</small></button>)}
            </div></div>
        })}</div>
      </>}
    </section>
  </dialog>
}
