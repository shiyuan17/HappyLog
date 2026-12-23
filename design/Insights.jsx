import React,{useState} from 'react'
import {IconChartBar,IconChevronDown,IconChevronUp,IconX,IconArrowsDiff,IconArrowRight,IconCopy,IconBookmark,IconBookmarkFilled,IconClock,IconRoute,IconFileText,IconCircleCheck,IconArrowUpRight} from '@tabler/icons-react'
import {sources,steps,traces,total,clock,number,bucket,tick,raw,signature} from './example'
export function Histogram({rows,range,setRange,level,filter}){
  const [fold,setFold]=useState(false)
  const [hover,setHover]=useState(null)
  const [drag,setDrag]=useState(null)
  const bins=Array.from({length:120},()=>({INFO:0,WARN:0,ERROR:0,count:0}))
  const counts={INFO:0,WARN:0,ERROR:0}
  for(const row of rows){
    const bin=bins[bucket(row)]
    bin[row.level]++;bin.count++;counts[row.level]++
  }
  const ceiling=Math.ceil(Math.max(1,...bins.map(bin=>bin.count))/50)*50
  const bounds=drag==null?range:[Math.min(hover,drag),Math.max(hover,drag)]
  function position(event){
    const rect=event.currentTarget.getBoundingClientRect()
    return Math.max(0,Math.min(119,Math.floor((event.clientX-rect.left)/rect.width*120)))
  }
  return <section className="chart">
    <div className="bar">
      <button onClick={()=>setFold(!fold)}><IconChartBar/>日志分布</button>
      {Object.entries(counts).map(([label,count])=><button className="legend" key={label} aria-pressed={level===label} onClick={()=>filter(level===label?'':label)}><i className={label}/>{label}<span>{number(count)}</span></button>)}
      <small className="push">30 秒 / 柱</small>
      <button className="ico" title={fold?'展开分布':'收起分布'} onClick={()=>setFold(!fold)}>{fold?<IconChevronDown/>:<IconChevronUp/>}</button>
    </div>
    {!fold&&<div className="plot">
      <div className="scale"><small>{ceiling}</small><small>{ceiling/2}</small><small>0</small></div>
      <div className="bins" onPointerMove={event=>setHover(position(event))} onPointerLeave={()=>setHover(null)}
        onPointerDown={event=>{event.currentTarget.setPointerCapture(event.pointerId);setDrag(position(event));setHover(position(event))}}
        onPointerUp={event=>{if(drag!=null){const end=position(event);setRange([Math.min(drag,end),Math.max(drag,end)]);setDrag(null);setHover(null)}}}
        onPointerCancel={()=>setDrag(null)}>
        {bins.map((bin,index)=><div className={'column '+(bounds&&(index<bounds[0]||index>bounds[1])?'fade':'')} key={index}>
          {['ERROR','WARN','INFO'].map(type=><i key={type} className={type} style={{height:bin[type]/ceiling*100+'%'}}/>)}
        </div>)}
        {hover!=null&&<div className="hint" style={{left:'clamp(74px,'+(hover+.5)/1.2+'%, 100% - 74px)'}}>{tick(hover)} · {bins[hover].count} 条<br/><span className="ERROR">错误 {bins[hover].ERROR}</span>　<span className="WARN">警告 {bins[hover].WARN}</span></div>}
      </div>
      <div className="ticks">{Array.from({length:13},(_,index)=><small key={index}>{tick(index*10).slice(0,5)}</small>)}</div>
    </div>}
  </section>
}
export function Detail({row,rows,close,marked,bookmark,focus,compare,copy,anchor,setAnchor,showRaw}){
  const [view,setView]=useState(showRaw?'原始日志':'同请求')
  const siblings=rows.filter(item=>item.trace===row.trace).reverse()
  const matches=rows.filter(item=>signature(item)===signature(row)).reverse()
  const request=traces.find(item=>item.trace===row.trace)
  const sections=['同请求','原始日志','相似事件']
  const first=siblings[0].time
  const span=Math.max(1,siblings.at(-1).time-first)
  const tab=siblings.length===1&&view==='同请求'?'原始日志':view
  return <>
    <div className="bar panelHead"><IconFileText/><h2>事件详情</h2><button className="ico push" title="收藏此记录" onClick={()=>bookmark(row)}>{marked?<IconBookmarkFilled className="WARN"/>:<IconBookmark/>}</button><button className="ico" title="关闭详情" onClick={close}><IconX/></button></div>
    <div className="intro"><div className="bar"><b className={'badge '+row.level}>{row.level}</b><code>{clock(row.time)}</code><span>{row.service}</span>{row.cost!=null&&<b className={'push '+row.level}>{number(row.cost)} ms</b>}</div>
      <h3>{row.msg}</h3>
      <small>{sources[row.source]}　·　第 {number(row.line)} 行</small>
      <div className="bar traceID"><small>Trace ID</small><code>{row.trace}</code><button title="复制 Trace ID" className="ico" onClick={()=>copy(row.trace)}><IconCopy/></button>
        <button className="push" onClick={()=>setAnchor(anchor===row?null:row)}><IconClock/>{anchor===row?'取消时间基准':'设为时间基准'}</button>
      </div>
    </div>
    <div className="bar tabs">{sections.filter(section=>section!=='同请求'||siblings.length>1).map(section=><button key={section} aria-pressed={tab===section} onClick={()=>setView(section)}>{section}{section==='同请求'?' '+siblings.length:''}</button>)}</div>
    <div className="inner">
      {tab==='同请求'&&<>
        <div className="bar"><strong><IconRoute/>请求时间线</strong><small className="push">总跨度 {number(span)} ms</small></div>
        <div className="timeline">{siblings.map(item=><button key={item.id} className={'segment '+(item===row?'chosen':'')} onClick={()=>focus(item)}>
          <span className="bar"><code>{clock(item.time)}</code><span>{item.service}</span><span className={'push '+item.level}>{item.cost==null?'开始':number(item.cost)+' ms'}</span></span>
          <span className="track"><i className={item.level} style={{left:Math.max(0,(item.time-first-(item.cost||0))*100/span)+'%',width:Math.min(100,(item.cost||0)*100/span)+'%'}}/></span>
          <span className="ellipsis">{item.msg}</span>
        </button>)}</div>
      </>}
      {tab==='原始日志'&&<><div className="bar"><strong>完整原文</strong><button className="push" onClick={()=>copy(raw(row))}><IconCopy/>复制</button></div><pre>{raw(row)}</pre>
        <strong>同一文件的前后记录</strong>{rows.filter(item=>item.source===row.source&&Math.abs(item.line-row.line)<=2).reverse().map(item=><button className={'context '+(item===row?'chosen':'')} key={item.id} onClick={()=>focus(item)}><code>{item.line}</code>{item.msg}</button>)}</>}
      {tab==='相似事件'&&<><strong>相同消息模板 · {number(matches.length)} 条</strong><pre>{signature(row)}</pre>
        <div className="bar"><small>首次出现</small><button onClick={()=>focus(matches[0])}>{clock(matches[0].time)}<IconArrowUpRight/></button></div>
        <p>最近 {Math.min(matches.length,20)} 条</p>{matches.slice(-20).reverse().map(item=><button className="context" key={item.id} onClick={()=>focus(item)}><code>{clock(item.time)}</code>{item.msg}</button>)}</>}
    </div>
    <div className="bar bottom"><button className="btn" onClick={()=>copy(raw(row))}><IconCopy/>复制原文</button>{request&&<button className="btn main push" onClick={()=>compare(request)}><IconArrowsDiff/>对比请求</button>}</div>
  </>
}
export function Compare({initial,back,open}){
  const [left,setLeft]=useState(initial===traces[1]?traces[0]:traces[1])
  const [right,setRight]=useState(initial||traces[0])
  const delta=total(right)-total(left)
  const biggest=right.costs.map((value,index)=>value==null||left.costs[index]==null?null:value-left.costs[index])
  const largest=Math.max(...biggest.map(value=>Math.abs(value)))
  function duration(value){return value===null?'未完成':number(value)+' ms'}
  return <>
    <div className="bar panelHead"><IconArrowsDiff/><h2>请求对比</h2><button className="ico push" title="关闭对比" onClick={back}><IconX/></button></div>
    <div className="compareBody inner">
      <div className="bar"><code className="INFO">GET</code><code>/api/v1/reports</code><small className="push">相同路由</small></div>
      <div className="requests">{[left,right].map((item,index)=><section key={index}>
        <small>{index?'对比请求':'基准请求'}</small>
        <select aria-label={index?'对比请求':'基准请求'} value={item.trace} onChange={event=>(index?setRight:setLeft)(traces.find(req=>req.trace===event.target.value))}>
          {traces.map(request=><option key={request.trace} disabled={request===(index?left:right)} value={request.trace}>{request.trace}</option>)}
        </select>
        <div className="bar"><h1>{number(total(item))} <small>ms</small></h1><b className={'push badge '+(item.status===504?'ERROR':'INFO')}>HTTP {item.status}</b></div>
        <button onClick={()=>open(item.trace)}>{item.order}<IconArrowUpRight/></button>
      </section>)}</div>
      <div className="bar summary">{delta>0?'耗时增加':'耗时减少'} <b className={delta>0?'ERROR':'INFO'}>{duration(Math.abs(delta))}</b><span className="push">差异最大　{steps[biggest.findIndex(value=>Math.abs(value)===largest)]}</span></div>
      <div className="bar compareTitle"><strong>分阶段耗时</strong><small className="push">以较慢请求的总耗时为刻度</small></div>
      {steps.map((label,index)=><div className={'stage '+(Math.abs(biggest[index])===largest?'hot':'')} key={label}>
        <div className="bar"><strong>{label}</strong><b className={'push '+(biggest[index]>0?'ERROR':'INFO')}>{biggest[index]===null?'—':(biggest[index]>0?'+':'')+duration(biggest[index])}</b></div>
        {[left,right].map((request,position)=><div className="bar" key={request.trace}><small>{position?'对比':'基准'}</small><span className="track"><i className={position?'accent':'INFO'} style={{width:request.costs[index]/Math.max(total(left),total(right))*100+'%'}}/></span><code>{duration(request.costs[index])}</code></div>)}
      </div>)}
    </div>
    <div className="bar bottom"><button className="btn" onClick={back}>返回</button><button className="btn main push" onClick={()=>open(right.trace,true)}>定位 SQL 原文<IconArrowRight/></button></div>
  </>
}
