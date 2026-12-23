import React,{useRef,useState} from 'react'
import {useDialog} from './Tools'
const modes={sources:'来源对比',ranges:'时段对比',traces:'Trace 对比'}
const labels={new:'新增 NEW',surge:'激增 SURGE',drop:'减少 DROP',same:'稳定'}
const fmt=value=>value?.toLocaleString('zh-CN',{maximumFractionDigits:2})??'—'
const delta=value=>(value>0?'+':'')+fmt(value)
const distribution=[['平均','avg_ms'],['P50','p50_ms'],['P95','p95_ms'],['P99','p99_ms'],['最大','max_ms']]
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
  const time=new Date(stamp/1000)
  return new Date(time.getTime()-time.getTimezoneOffset()*60000).toISOString().slice(0,23)
}
export default function Compare({files,ids,result,close,locate}){
  const dialog=useDialog(close)
  const [mode,select]=useState('sources')
  const first=result?.firstStamp,last=result?.lastStamp
  const middle=first==null?null:(first+last)/2
  const [params,update]=useState({left_ids:[files[0].id],right_ids:[files.at(-1).id],left_trace:'',right_trace:'',
    left_range:[local(first),local(middle)],right_range:[local(middle),local(last==null?null:last+1000)]})
  const [data,set]=useState(null)
  const [busy,wait]=useState(false)
  const [error,warn]=useState('')
  const [only,changes]=useState(false)
  const [sync,toggle]=useState(true)
  const lanes=useRef([])
  function change(key,value){set(null);update({...params,[key]:value})}
  async function compare(){
    wait(true);warn('')
    const range=values=>values.map(value=>Date.parse(value)*1000||0)
    try{
      const response=await window.__TAURI__.core.invoke('compare_logs',{request:{...params,mode,ids,left_range:range(params.left_range),right_range:range(params.right_range)}})
      if(!response?.left)throw Error('当前版本不支持对比')
      set(response)
    }catch(reason){warn(String(reason))}finally{wait(false)}
  }
  function scroll(index){
    if(!sync)return
    const current=lanes.current[index],other=lanes.current[1-index]
    const next=current.scrollTop/Math.max(1,current.scrollHeight-current.clientHeight)*(other.scrollHeight-other.clientHeight)
    if(Math.abs(other.scrollTop-next)>1)other.scrollTop=next
  }
  const sides=['left','right']
  const stages=data?.stages??[]
  const maximum=stages.reduce((max,stage)=>Math.max(max,stage.left_ms,stage.right_ms),1)
  return <dialog {...dialog} className="compare" aria-label="日志对比">
    <header><h2>⇄　日志对比</h2><button className="push" aria-label="关闭对比" onClick={close}>×</button></header>
    <section>
      <nav>{Object.entries(modes).map(([key,label])=><button key={key} disabled={busy} aria-pressed={mode===key} onClick={()=>{select(key);set(null);warn('')}}>{label}</button>)}</nav>
      {mode!=='sources'&&<p>当前来源 · {files.filter(file=>ids.includes(file.id)).map(file=>file.name).join('、')}</p>}
      <div className="compare-grid">{sides.map((side,index)=>{
        const name=index?'对比 B':'基准 A',stats=data?.[side]
        return <article key={side}>
          <small>{name}</small>
          {mode==='sources'?<select multiple disabled={busy} aria-label={name+' 来源'} value={params[side+'_ids']} onChange={event=>change(side+'_ids',Array.from(event.target.selectedOptions,option=>+option.value))}>{files.map(file=><option key={file.id} value={file.id}>{file.name}</option>)}</select>:
            mode==='traces'?<input disabled={busy} placeholder="Trace ID" aria-label={name+' Trace'} value={params[side+'_trace']} onChange={event=>change(side+'_trace',event.target.value)}/>:
            params[side+'_range'].map((stamp,pos)=><input key={pos} disabled={busy} aria-label={name+(pos?' 结束':' 开始')} type="datetime-local" step=".001" value={stamp} onChange={event=>change(side+'_range',params[side+'_range'].map((value,item)=>item===pos?event.target.value:value))}/>)}
          {stats&&<><h3>{fmt(stats.total_ms)} ms <small>{stats.status}</small></h3>
            <p>{fmt(stats.total)} 条 · 错误 {fmt(stats.errors)} ({fmt(stats.error_rate*100)}%)</p>
            <p>均值 {fmt(stats.avg_ms)} · P95 {fmt(stats.p95_ms)} ms</p>
            <small>P50 {fmt(stats.p50_ms)} · P99 {fmt(stats.p99_ms)} · Max {fmt(stats.max_ms)}</small></>}
        </article>
      })}</div>
      <button className="btn primary" disabled={busy} onClick={compare}>{busy?'计算中…':'开始对比'}</button>
      {error&&<p role="alert">{error}</p>}
      {data&&<>
        <div className="delta">耗时 <b>{delta(data.deltas.total_ms)} ms</b>　P95 {delta(data.deltas.p95_ms)} ms　错误率 {delta(data.deltas.error_rate*100)} 个百分点</div>
        <DifferenceChart data={data}/>
        <h3>分阶段耗时对比</h3>
        {stages.map((stage,index)=><div key={index} className={'stage '+(stage.bottleneck?'bottleneck':'')}>
          <b>{stage.label} · {delta(stage.delta_ms)} ms {stage.bottleneck?'最大瓶颈':''}</b>
          {sides.map((side,pos)=><button key={side} title="定位原文" disabled={!stage[side+'_row']} onClick={()=>locate(stage[side+'_row'])}>
            {pos?'对比':'基准'}<span><i style={{width:stage[side+'_ms']*100/maximum+'%'}}/></span>{fmt(stage[side+'_ms'])} ms</button>)}
        </div>)}
        <h3>异常模式增量 Diff</h3>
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
