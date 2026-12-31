import Waterfall from './Waterfall'
import {Ops,Scope,InstancePicker,dateLabel,OutcomeSummary} from './Ops'
import React,{useEffect,useRef,useState} from 'react'
import {IconX,IconArrowLeft,IconChevronLeft,IconChevronRight,IconCopy,IconCheck} from '@tabler/icons-react'
import './analysis.css'
import {SourceContext,copyToClipboard} from './Tools'

const invoke=window.__TAURI__.core.invoke
const number=value=>value==null?'—':value.toLocaleString('zh-CN',{maximumFractionDigits:6})
const duration=value=>value==null?'—':number(value)+' ms'
const ratio=(part,total)=>total?(100*part/total).toFixed(1)+'%':'—'
const titles={sql:'SQL',http:'HTTP 接口',errors:'错误与异常'}
let serial=Date.now()

function LongRecord({row,files,open}){
  const [tail,setTail]=useState(null)
  const file=files.find(item=>item.id===row.id)
  async function preview(){
    if(tail!=null){setTail(null);return}
    try{
      const data=await invoke('read_raw_slice',{id:row.id,offset:row.offset,byteStart:Math.max(0,row.bytes-2048),byteLen:2048,reveal:false})
      setTail(data.text)
    }catch{setTail('无法读取，请重新载入来源')}
  }
  return <div>
    <div className="lineup">
      <span title={file?.path}>{file?.name||'#'+row.id} · 第 {row.line} 行 · {(row.bytes/1048576).toFixed(2)} MiB · {row.selected?'已纳入':'未纳入'}</span>
      <button className="btn" onClick={()=>open(row)}>查看原文与上下文</button>
      <button className="btn" onClick={preview}>{tail==null?'预览末尾':'收起末尾'}</button>
    </div>
    {tail!=null&&<pre>{tail}</pre>}
  </div>
}

function ScanNotices({summary,files}){
  const [context,open]=useState(null)
  const sources=Object.values(summary.truncations??{})
  const total=sources.reduce((sum,item)=>sum+item.total,0)
  const selected=sources.reduce((sum,item)=>sum+item.selected,0)
  return <>
    {summary.errors.length>0&&<details className="scan-notice danger"><summary>部分来源未完成 · {summary.errors.length} 项</summary>
      {summary.errors.map((reason,index)=><div key={index}>{reason}</div>)}</details>}
    {total>0&&<details className={'scan-notice'+(selected?' affected':'')}>
      <summary>{sources.length} 个文件包含 {total} 条超长日志 · {selected?selected+' 条已纳入筛选，仅分析前缀':'均未纳入当前结果'} · 查看详情</summary>
      <p>超过 1 MiB 的记录仅保留前缀，原文件未修改。每个文件最多列出 12 条。</p>
      {sources.flatMap(source=>source.examples.map(row=><LongRecord key={row.id+'-'+row.line} {...{row,files,open}}/>))}
    </details>}
    {context&&<SourceContext row={context} files={files} close={()=>open(null)}/>}
  </>
}

export function useReport(query,files=[]){
  const [report,setReport]=useState({})
  const [page,setPage]=useState(0)
  const [rows,setRows]=useState(null)
  const [error,setError]=useState('')
  useEffect(()=>{
    const token=++serial
    let active=true
    setPage(0);setRows(null);setReport({});setError('')
    async function run(){
      await invoke('search',{token,query})
      while(active){
        const response=await invoke('poll_query',{token})
        if(!active)return
        const summary=response?.summary&&typeof response.summary==='object'?{
          ...response.summary,
          errors:Array.isArray(response.summary.errors)?response.summary.errors:[]
        }:null
        setReport({...response,summary,token})
        if(summary)return
        await new Promise(resolve=>setTimeout(resolve,120))
      }
    }
    run().catch(reason=>{if(active)setError(String(reason))})
    return ()=>{active=false;invoke('cancel_query',{token})}
  },[JSON.stringify(query)])
  useEffect(()=>{
    if(!report.summary||query.cluster!=null)return
    let active=true
    setRows(null);setError('')
    invoke('query_page',{token:report.token,start:page*64,hit:null})
      .then(data=>{if(active)setRows(data.rows)})
      .catch(reason=>{if(active)setError(String(reason))})
    return ()=>{active=false}
  },[report.token,report.summary,page])
  const {progress,summary}=report
  const message=error?<strong role="alert">{error}</strong>:!summary?
    <p role="status">{progress?.sorting?'正在配对和汇总':'正在扫描'} {progress?.total?Math.floor(progress.read/progress.total*100)+'%':''} · 已处理 {number(progress?.count||0)} 条</p>:
    <ScanNotices key={report.token} summary={summary} files={files}/>
  const pager=summary?.count>64&&<div className="pages">
    <button title="上一页" disabled={!page} onClick={()=>setPage(page-1)}><IconChevronLeft/></button>
    {page+1} / {Math.ceil(summary.count/64)}
    <button title="下一页" disabled={(page+1)*64>=summary.count} onClick={()=>setPage(page+1)}><IconChevronRight/></button>
  </div>
  return {summary,error,rows:rows??[],message:<>{message}{summary&&query.cluster==null&&!rows&&!error&&<p role="status">加载中…</p>}</>,pager,page,token:report.token}
}

function Proof({event,files,related}){
  const [context,open]=useState(false)
  const source=id=>files.find(file=>file.id===id)?.name||'#'+id
  const {call,fields}=event
  const start=call?.start
  const sql=fields.sql||fields.statement||start&&call.label
  return <div className="proof">
    <div className="lineup">{source(event.id)} · 第 {event.line} 行 {event.time}
      {related&&event.trace&&<button className="btn push" onClick={()=>related({trace:event.trace,anchor:[event.id,event.line]})}>同请求 · {event.trace}</button>}</div>
    {sql&&<pre className="statement">{sql.replace(/\s+(FROM|WHERE|GROUP BY|ORDER BY|JOIN|LIMIT)\s+/gi,'\n$1 ')}</pre>}
    {(fields.params||fields.parameters)&&<p>参数 · ••••••</p>}
    {call&&<p>显式 {duration(call.explicit)}　起止计算 {duration(call.measured)}　{call.database} {call.reason}</p>}
    {start&&<details><summary>起始证据 · {source(start.id)} 第 {start.line} 行 {!start.inScope&&'（筛选范围外）'}</summary><pre>{start.raw}</pre></details>}
    <details><summary>查看完整原文（可能包含参数）</summary><pre>{event.raw}</pre></details>
    <button className="btn" onClick={()=>open(true)}>查看原文与上下文</button>
    {context&&<SourceContext row={event} files={files} close={()=>open(false)}/>}
  </div>
}

export function Related({openTab=false,trace,anchor,files,compact=false,expand}){
  const [copied,setCopied]=useState(null)
  const {environments,traceAction}=React.useContext(Ops)
  const [instance,choose]=useState({anchor})
  const [gap,setGap]=useState(30)
  const {summary,rows,message,pager,token}=useReport({related:trace,instance:{...instance,environments,gap_minutes:gap}},files)
  const autoOpen=useRef(openTab)
  useEffect(()=>{
    if(autoOpen.current&&summary?.count&&token){
      autoOpen.current=false
      traceAction('在新标签页查看',token,summary)
    }
  },[summary,token])
  const [selected,setSelected]=useState('')
  const points=rows.map(event=>{
    const end=event.stamp/1000
    const begin=end-(event.ms||0)
    return {event,end,begin}
  })
  const timed=points.filter(point=>point.event.stamp!=null)
  const from=summary?.from!=null?summary.from/1000:Math.min(...timed.map(point=>point.begin))
  const span=Math.max(1,(summary?.until!=null?summary.until/1000:Math.max(...timed.map(point=>point.end)))-from)
  return <>
    <div className="trace-identity">
      <span>请求 ID</span><code title={trace}>{trace}</code>
      <button title="复制请求 ID" aria-label="复制请求 ID" onClick={async()=>setCopied(await copyToClipboard(trace))}>{copied?<IconCheck/>:<IconCopy/>}</button>
    </div>
    {copied===false&&<span role="alert">复制失败，请手动复制</span>}
    <div className="trace-scope" title="临时放宽列表筛选，按整个请求的时间范围绘制，只有时间的记录显示为点。">全部来源 · 不限列表筛选{summary&&' · '+number(summary.count)+' 条关联记录'}</div>
    {summary?.instances&&<div className="ops-inline">
      <small>忽略列表级别与关键词 · {summary.source_ids?.length} 个来源</small>
      <InstancePicker data={summary} change={choose}/>
      <details><summary>关联设置</summary><label>无调用关系的间隔（分钟） <input type="number" min="1" max="1440" defaultValue={gap} onBlur={event=>{if(event.target.validity.valid&&event.target.value){choose({anchor});setGap(Number(event.target.value))}}}/></label></details>
      {summary.count>0&&traceAction&&['复制完整链路','在新标签页查看','导出本次请求'].map(action=><button className="btn" key={action} onClick={()=>traceAction(action,token,summary)}>{action}</button>)}
    </div>}
    {message}
    {summary?.repeated?.length>0&&<details><summary>重复 SQL · 按累计耗时排序</summary>{summary.repeated.map((item,index)=><pre key={index}>{item.count} 次 · {duration(item.ms)}{'\n'}{item.sql}</pre>)}</details>}
    {summary?.tree?.length?<Waterfall key={trace} {...{summary,files,rows,Proof,compact,expand}}/>:points.map(({event,end,begin})=>{
      const key=event.id+'-'+event.line
      const root=event.parents===1
      return <div key={key}>
        <button className="trace-row" onClick={()=>setSelected(selected===key?'':key)}>
          <span>{root?'↳ ':''}{event.service||event.level} · {event.fields.kind||event.message}</span>
          <span className="track">{event.stamp!=null&&<i style={{left:(begin-from)/span*100+'%',width:(end-begin)/span*100+'%'}}/>}</span>
          <span>{duration(event.ms)} {event.parentMs>0&&event.ms!=null?ratio(event.ms,event.parentMs):event.parents===0?'父调用缺失':event.parents>1?'父调用不唯一':''}</span>
        </button>
        {selected===key&&<Proof event={event} files={files}/>}
      </div>
    })}
    {!summary?.tree?.length&&pager}
  </>
}

function Metrics({stats,kind}){
  const metrics=[['完成',stats.total-stats.pending],['有效耗时',stats.valid],['未知或异常',stats.total-stats.pending-stats.valid],['待核对',stats.pending],
    ['平均',duration(stats.average)],['最大',duration(stats.max)],['累计',duration(stats.sum)],['慢调用',stats.slow+' · '+ratio(stats.slow,stats.valid)],
    ['P50',duration(stats.p50)],['P95',duration(stats.p95)],['P99',duration(stats.p99)],['成功配对',stats.paired]]
  return <>
    <div className="metrics">{metrics.map(([name,value])=><div key={name}><small>{name}</small><b>{value}</b></div>)}</div>
    {kind==='http'&&<p>4xx {stats.client}　5xx {stats.server}　超时 {stats.timeouts}　结果未知 {stats.total-stats.known}　失败率 {stats.failed}/{stats.known} · {ratio(stats.failed,stats.known)}</p>}
    {!stats.valid&&<p>暂无有效耗时数据</p>}
  </>
}

export function AnalysisExport({token}){
  const [message,notify]=useState('')
  async function save(format){
    try{
      const count=await invoke('export_analysis',{token,format})
      if(count!=null)notify('已导出 '+count+' 条')
    }catch(reason){notify(String(reason))}
  }
  return <div className="lineup"><button className="btn" onClick={()=>save('csv')}>导出 CSV</button><button className="btn" onClick={()=>save('json')}>导出 JSON</button>{message}</div>
}
function Ranking({files,scope,query,related}){
  const [settings,set]=useState({kind:'sql',normalize_route:true,slow:false,group:'',selected:null,begin:'',end:'',keys:'',authority:''})
  const [limits,setLimits]=useState({sql:500,http:1000})
  const [draft,edit]=useState({begin:'',end:'',keys:'',authority:''})
  const [selected,select]=useState('')
  const [all,expand]=useState(false)
  const {kind,group}=settings
  const errors=kind==='errors'
  const options={...settings,threshold:limits[kind]}
  const {summary,rows,message,pager,page,token}=useReport({...query,ids:scope.map(file=>file.id),analysis:options},files)
  function change(patch){set({...settings,...patch});select('');expand(false)}
  const facets=[...Object.entries(query.include).map(([key,values])=>key+' ∈ '+values.join('/')),...Object.entries(query.exclude).map(([key,values])=>key+' ∉ '+values.join('/'))]
  return <>
    <nav className="tabs">{Object.entries(titles).map(([value,title])=><button key={value} aria-pressed={kind===value}
      onClick={()=>change({kind:value,group:'',selected:null,slow:false})}>{title}</button>)}</nav>
    {summary&&<AnalysisExport token={token}/>}
    <OutcomeSummary data={summary}/>
    <p className="analysis-scope">{scope.map(file=>file.name).join('、')} · {[...query.within.map(term=>term.text),query.text,query.expression,...facets,query.range?.map(value=>dateLabel(value)).join(' – ')].filter(Boolean).join(' · ')||'全部记录'} {summary&&' · '+number(summary.events)+' 条事件'}</p>
    {!errors&&<>
      <div className="lineup">
        <label>分组 <select value={group} onChange={event=>change({group:event.target.value,selected:null})}>
          <option value="">{kind==='sql'?'相同语句':'方法与路由'}</option><option value="service">服务</option>
          {kind==='sql'&&<><option value="database">数据库</option><option value="template">语句模板</option></>}
        </select></label>
        <form className="lineup" key={kind} onSubmit={event=>{
          event.preventDefault();setLimits({...limits,[kind]:Number(new FormData(event.currentTarget).get('threshold'))})
        }}>
          <label>慢调用 ≥ <input name="threshold" type="number" min="0" required step="any" defaultValue={limits[kind]}/> ms</label>
          <button className="btn">应用</button>
        </form>
        {kind==='http'&&<label><input type="checkbox" checked={settings.normalize_route} onChange={()=>change({normalize_route:!settings.normalize_route,selected:null})}/> 归并路径参数</label>}
        <label><input type="checkbox" checked={settings.slow} onChange={()=>change({slow:!settings.slow})}/> 仅列慢调用</label>
      </div>
      <details className="pairing">
        <summary>起止匹配与冲突处理 · {settings.begin?'自定义':'内置'}</summary>
        <p>默认按 trace 和 span 配对 BEGIN / END。自定义标记使用原文正则，标识可用解析规则的命名捕获组。</p>
        {[['begin','开始正则','\\bBEGIN\\b'],['end','结束正则','\\bEND\\b'],['keys','组合字段','trace,span']].map(([field,label,example])=>
          <label key={field}>{label}<input placeholder={example} value={draft[field]} onChange={event=>edit({...draft,[field]:event.target.value})}/></label>)}
        <div className="lineup"><select aria-label="冲突处理" value={draft.authority} onChange={event=>edit({...draft,authority:event.target.value})}>
          <option value="">冲突时不计入</option><option value="explicit">采用显式耗时</option><option value="interval">采用起止差</option>
        </select>
        <button className="btn primary" onClick={()=>change({...draft,selected:null,slow:false})}>预览配对</button>
        <button onClick={()=>{const defaults={begin:'',end:'',keys:'',authority:''};edit(defaults);change(defaults)}}>恢复内置</button></div>
      </details>
    </>}
    {message}
    {settings.selected&&<div className="lineup"><button className="btn" onClick={()=>change({selected:null})}>返回全部分组</button>
      <p>当前组 · {settings.selected}{summary&&' · '+number(summary.stats.total)+' 次'}</p></div>}
    {summary&&<>
      {!errors&&<Metrics stats={summary.stats} kind={kind}/>}
      {!errors&&summary.groups.length>0&&<details className="groups">
        <summary>按累计耗时查看分组 · 前 {summary.groups.length} 组</summary>
        {summary.groups.map(item=><button key={item.label} onClick={()=>change({selected:item.label})}>
          <span>{item.label}</span><small>{item.count} 次 · 慢 {item.slow} · 累计 {duration(item.sum)} · 最大 {duration(item.max)}</small></button>)}
      </details>}
      <div className="lineup"><h3>{errors?'异常事件':'调用明细'} · {number(summary.count)} 条</h3>
        {summary.count>20&&!all&&<button className="push" onClick={()=>expand(true)}>展开全部</button>}
        {all&&pager}
      </div>
      {rows.slice(0,all?64:20).map((event,index)=>{
        const key=event.id+'-'+event.line
        const call=event.call
        return <div className="operation" key={key}>
          <button className="rank" aria-expanded={selected===key} onClick={()=>select(selected===key?'':key)}>
            <small>{page*64+index+1}</small>
            <span><b>{call.method} {call.label||event.message}</b>
              <small>{event.service}　{event.trace}　{call.status} {call.failed&&'失败'} {call.reason}</small></span>
            <span className={event.ms!=null&&event.ms>=summary.threshold?'WARN':''}>{errors?event.level:duration(event.ms)}</span>
          </button>
          {selected===key&&<Proof event={event} files={files} related={related}/>}
        </div>
      })}
    </>}
  </>
}

export default function Analysis({files,scope,query,initial,close}){
  const dialog=useRef()
  const [trace,related]=useState(initial)
  useEffect(()=>{
    const node=dialog.current,trigger=document.activeElement
    node.showModal()
    return ()=>{node.close();trigger?.focus({preventScroll:true})}
  },[])
  function back(){if(trace&&!initial)related('');else close()}
  return <dialog className="analysis" ref={dialog} aria-label="调用分析" onCancel={event=>{event.preventDefault();back()}} onClick={event=>{if(event.target===event.currentTarget)back()}}>
    <header>{trace&&!initial&&<button title="返回分析" onClick={back}><IconArrowLeft/></button>}
      <h2>{trace?'同请求 · '+(trace.trace??trace):'调用分析'}</h2><button className="icon push" title="关闭分析" onClick={close}><IconX/></button></header>
    {!initial&&<section hidden={!!trace}><Scope/><Ranking files={files} scope={scope} query={query} related={related}/></section>}
    {trace&&<section><Related key={trace.trace??trace} trace={trace.trace??trace} anchor={trace.anchor} openTab={trace.openTab} files={files}/></section>}
  </dialog>
}
