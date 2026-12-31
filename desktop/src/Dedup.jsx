import React,{useEffect,useState} from 'react'
import {IconArrowRight,IconArrowLeft,IconChevronRight,IconInfoCircle,IconArrowUpRight,IconLayersSubtract,IconClock,IconChartHistogram,IconSearch,IconX} from '@tabler/icons-react'
import {useReport,AnalysisExport} from './Analysis'
import {Scope} from './Ops'
import {Panel,SourceContext} from './Tools'
import {useT,day,clock} from './i18n'
import {selectionFilter} from './Search'
import './dedup.css'

const invoke=window.__TAURI__.core.invoke
const fmt=value=>value.toLocaleString()
const stamp=value=>day(value)+' '+clock(value)
const percent=(part,total)=>total?(100*part/total).toFixed(1):'0.0'
const groupSize=32,memberSize=64

function usePage(command,args,warn){
  const [data,setData]=useState(null)
  const key=JSON.stringify(args)
  useEffect(()=>{
    if(!args)return
    let active=true
    invoke(command,args).then(result=>{if(active)setData({key,result})})
      .catch(reason=>{if(active)warn(String(reason))})
    return ()=>{active=false}
  },[command,key,warn])
  return data&&data.key===key?data.result:null
}

function Pager({start,total,size,move}){
  const translate=useT()
  if(total<=size)return null
  return <div className="dd-pager">
    <span>{fmt(start+1)}–{fmt(Math.min(total,start+size))} / {fmt(total)}</span>
    <button aria-label={translate('上一页')} disabled={!start} onClick={()=>move(start-size)}><IconArrowLeft/></button>
    <button aria-label={translate('下一页')} disabled={start+size>=total} onClick={()=>move(start+size)}><IconArrowRight/></button>
  </div>
}

function Trend({bins,choose}){
  const translate=useT()
  const max=Math.max(...bins.map(bin=>bin.count),1)
  return <div className="dd-trend">
    <div><IconChartHistogram/>{translate('出现趋势')}<small>{translate('点击柱形筛选时段')}</small></div>
    <div className="dd-bars">{bins.map(({count,from,until},index)=>{
      const valid=count>0&&Number.isSafeInteger(from)&&Number.isSafeInteger(until)&&until>from
      const title=valid?`${stamp(from)} – ${stamp(until-1)} · ${fmt(count)}`:undefined
      return <button key={index} title={title} aria-label={title} disabled={!valid} onClick={()=>choose([from,until])}>
        <span style={{height:`${count*100/max}%`}}/>
      </button>
    })}</div>
    <div>{[0,.25,.5,.75,1].map(fraction=>{
      const value=bins[Math.min(Math.floor(bins.length*fraction),bins.length-1)]
      const tick=fraction===1?value.until-1:value.from
      return <time key={fraction} title={stamp(tick)}>{clock(tick).slice(0,8)}</time>
    })}</div>
  </div>
}

function Identity({group}){
  const translate=useT()
  return <><span className={'level '+group.level}>{group.level||'—'}</span><span className="dd-service">{group.service||translate('未知服务')}</span></>
}

function Detail({group,total,token,files,choose,back,warn}){
  const translate=useT()
  const [offset,page]=useState(0)
  const [context,open]=useState(null)
  const bins=usePage('cluster_page',group.first==null?null:{token,start:0,group:group.id},warn)
  const result=usePage('query_page',{token,start:group.start+offset,hit:null},warn)
  const rows=result?.rows.slice(0,group.total-offset)
  return <section className="dd-detail">
    <button className="dd-back" onClick={back}><IconArrowLeft/>{translate('全部分组')}</button>
    <div className="dd-meta"><Identity group={group}/><small>{translate('{count} 次 · 占比 {share}% · {traces} 个请求',{count:fmt(group.total),share:percent(group.total,total),traces:fmt(group.traces)})}</small></div>
    <h3>{group.message.split('<*>').map((part,index)=><span key={index}>{index>0&&<b>{'<*>'}</b>}{part}</span>)}</h3>
    {group.first!=null&&<div className="dd-time"><IconClock/>{translate('首次')} {stamp(group.first)}<span/>{translate('末次')} {stamp(group.last)}</div>}
    {bins?.length>0&&group.first!==group.last&&<Trend bins={bins} choose={choose}/>}
    <div className="dd-subhead">{translate('原始记录')}<small>{fmt(group.total)}</small>
      <Pager start={offset} move={page} total={group.total} size={memberSize}/>
    </div>
    <div className="dd-row dd-head"><span/>{translate('时间')}<span>Trace ID</span><span>{translate('来源:行号')}</span><span>{translate('耗时')}</span></div>
    <div key={offset} className="dd-events">
      {!rows&&<p role="status">{translate('加载中…')}</p>}
      {rows?.map((row,index)=>{
        const source=(files.find(file=>file.id===row.id)?.name||row.id)+':'+row.line
        return <details key={row.id+'-'+row.line} open={index===0}>
          <summary className="dd-row" title={source}><IconChevronRight/>{row.stamp==null?'—':clock(row.stamp)}
            <span title={row.trace}>{row.trace||'—'}</span><span>{source}</span><span>{row.ms==null?'—':fmt(row.ms)+' ms'}</span>
          </summary>
          <div className="dd-original"><pre>{row.raw}</pre><button onClick={()=>open(row)}>{translate('查看原文与上下文')}<IconArrowUpRight/></button></div>
        </details>
      })}
    </div>
    {context&&<SourceContext row={context} files={files} close={()=>open(null)}/>}
  </section>
}

function Results({query,files,choose,retry}){
  const translate=useT()
  const {token,summary,message,error}=useReport(query,files)
  const [failure,warn]=useState('')
  const [selected,select]=useState(null)
  const [start,page]=useState(0)
  const [repeatOnly,toggle]=useState(false)
  const groups=usePage('cluster_page',summary&&{token,start},warn)
  function move(next){select(null);page(next)}
  if(error||failure)return <div className="cluster-error">
    <div className="lineup"><strong role="alert">{translate('去重数据加载失败')}</strong><button className="btn" onClick={retry}>{translate('重新加载')}</button></div>
    <details><summary>{translate('查看错误详情')}</summary>{error||failure}</details>
  </div>
  if(!summary)return message
  const total=summary.count, folded=total-summary.groups
  const count=repeatOnly?summary.repeated:summary.groups
  const visible=groups?.slice(0,count-start)
  const current=visible?.find(group=>group.id===selected)||visible?.[0]
  return <>{message}
    <div className="dd-summary" role="status">
      <IconLayersSubtract/><span>{translate('原始日志')} <strong>{fmt(total)}</strong> {translate('条')}</span><IconArrowRight/>
      <span>{translate('去重后')} <strong>{fmt(summary.groups)}</strong> {translate('组')}</span>
      <span>{translate('已折叠 {count} 条',{count:fmt(folded)})} <b>{percent(folded,total)}%</b></span>
    </div>
    <div className={'dd-panels'+(selected!=null?' dd-selected':'')}>
      <section className="dd-list">
        <div className="dd-subhead">{translate('消息分组')}<small>{fmt(count)} {translate('组')}</small>
          <label><input type="checkbox" checked={repeatOnly} onChange={()=>{toggle(!repeatOnly);move(0)}}/>{translate('仅看重复')}</label>
        </div>
        <div className="dd-items" key={start}>
          {visible?.map(group=><button key={group.id} aria-pressed={group===current} onClick={()=>select(group.id)}>
            <div><Identity group={group}/><strong>{fmt(group.total)} {translate('次')}</strong></div>
            <div><span title={group.message}>{group.message}</span><small>{percent(group.total,total)}%</small></div>
          </button>)}
          {!groups?<p role="status">{translate('加载中…')}</p>:!current&&<div className="dd-empty">{translate(repeatOnly?'没有重复的消息':'当前筛选没有日志')}</div>}
        </div>
        <Pager start={start} move={move} total={count} size={groupSize}/>
      </section>
      {current&&<Detail key={current.id} group={current} {...{total,token,files,choose,warn}} back={()=>select(null)}/>}
    </div>
    <div className="dd-export"><small>{translate('导出全部分组摘要')}</small><AnalysisExport token={token}/></div>
  </>
}

export default function Dedup({query,files,close}){
  const translate=useT()
  const [mode,change]=useState('template')
  const [rules,explain]=useState(false)
  const [range,choose]=useState(null)
  const [draft,edit]=useState('')
  const [term,search]=useState('')
  const [attempt,retry]=useState(0)
  const request={...(term?selectionFilter(query,term):query),ids:files.map(file=>file.id),cluster:{dedup:mode},range:range??query.range}
  return <Panel wide title={translate('日志去重')} close={close} className="dedup-panel">
    <Scope/>
    <div className="dd">
      <div className="dd-tools">
        <div>{[['template','按模板去重'],['message','消息完全相同']].map(([key,name])=>
          <button key={key} aria-pressed={mode===key} onClick={()=>change(key)}>{translate(name)}</button>)}</div>
        <button aria-expanded={rules} aria-label={translate('去重规则')} onClick={()=>explain(!rules)}><IconInfoCircle/><span>{translate('去重规则')}</span></button>
        <form onSubmit={event=>{event.preventDefault();search(draft.trim())}}>
          <input aria-label={translate('在当前结果中搜索')} placeholder={translate('在当前结果中搜索')} value={draft} onChange={event=>edit(event.target.value)}/>
          {(draft||term)&&<button type="button" aria-label={translate('清空搜索')} onClick={()=>{edit('');search('')}}><IconX/></button>}
          <button aria-label={translate('搜索日志')}><IconSearch/></button>
        </form>
      </div>
      {rules&&<small>{translate(mode==='template'?'忽略行首时间、链路 ID 和耗时，保留服务、级别和诊断字段。':'比较解析后的消息、服务、级别和诊断字段，不比较整行原文。')}</small>}
      {range&&<div className="trend-caption"><small>{stamp(range[0])} – {stamp(range[1]-1)}</small><button onClick={()=>choose(null)}>{translate('清除时段')}</button></div>}
      <Results key={JSON.stringify([request,attempt])} query={request} files={files} choose={choose} retry={()=>retry(attempt+1)}/>
    </div>
  </Panel>
}
