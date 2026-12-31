import {Scope} from './Ops'
import React,{useEffect,useState} from 'react'
import {Panel,SourceContext} from './Tools'
import {useReport,AnalysisExport} from './Analysis'
import {day,clock} from './Search'
import FieldPicker from './FieldPicker'

const invoke=window.__TAURI__.core.invoke
const stamp=value=>value==null?'无时间':day(value)+' '+clock(value)
function Groups({query,files,selectRange,retry}){
  const {token,summary,message,error:reportError}=useReport(query,files)
  const ready=!!summary&&Number.isSafeInteger(token)
  const [groups,setGroups]=useState(null)
  const [start,setStart]=useState(0)
  const [selected,select]=useState(null)
  const [skip,exclude]=useState([])
  const [members,show]=useState([])
  const [offset,page]=useState(0)
  const [trend,plot]=useState([])
  const [error,warn]=useState('')
  const [context,open]=useState(null)
  const visible=(groups??[]).filter(group=>!skip.some(entry=>entry.id===group.id))
  const total=(summary?.count??0)-skip.reduce((sum,entry)=>sum+entry.total,0)
  const current=visible.find(group=>group.id===selected)||visible[0]
  useEffect(()=>{
    if(!ready)return
    let active=true
    invoke('cluster_page',{token,start}).then(result=>{if(active)setGroups(result)}).catch(reason=>{if(active)warn(String(reason))})
    return ()=>{active=false}
  },[ready,token,start])
  useEffect(()=>{
    show([]);plot([])
    if(!ready||!current||current.first==null)return
    let active=true
    invoke('cluster_page',{token,start:0,group:current.id}).then(bins=>{if(active)plot(bins)}).catch(reason=>{if(active)warn(String(reason))})
    return ()=>{active=false}
  },[current,token,ready])
  useEffect(()=>{
    show([])
    if(!ready||!current)return
    let active=true
    invoke('query_page',{token,start:current.start+offset,hit:null}).then(result=>{
      if(active)show(result.rows.slice(0,current.total-offset))
    }).catch(reason=>{if(active)warn(String(reason))})
    return ()=>{active=false}
  },[current,offset,token,ready])
  function move(value){page(0);select(null);setGroups(null);setStart(value)}
  if(reportError||error)return <div className="cluster-error">
    <div className="lineup"><strong role="alert">聚类数据加载失败</strong><button className="btn" onClick={retry}>重新加载</button></div>
    <details><summary>查看错误详情</summary>{reportError||error}</details>
  </div>
  return <>{ready&&<AnalysisExport token={token}/>}{message}
    {summary?.linkedPairs>0&&!skip.length&&<small className="cluster-links" title="同一来源中相邻、间隔不超过 5 毫秒的接口错误与失败提示，未删除原始记录">疑似重复 {summary.linkedPairs} 对 · 估计独立事件 {total-summary.linkedPairs} 次</small>}
    {summary&&<div className="cluster-grid">
      <div className="patterns">
        <div className="lineup"><strong>{summary.groups-skip.length} 组 · {total} 条</strong>
          <button className="push" disabled={!start} onClick={()=>move(start-32)}>上一页</button>
          <button disabled={start+32>=summary.groups} onClick={()=>move(start+32)}>下一页</button>
        </div>
        {skip.length>0&&<button onClick={()=>{exclude([]);page(0)}}>恢复已排除的 {skip.length} 组</button>}
        {visible.map(group=><button className="pattern" key={group.id} aria-pressed={current===group} onClick={()=>{select(group.id);page(0)}}>
          <small>{group.service||group.sourceName||'未知服务'} · {group.total} 次 · {(100*group.total/total).toFixed(1)}%</small>
          <b>{group.message}</b><progress value={group.total} max={total}/>
        </button>)}
      </div>
      {!groups&&!error?<p role="status">分组加载中…</p>:!current?<p>当前页没有可见异常</p>:<div className="members" key={current.id}>
        <h2>{current.message}</h2>
        <div className="lineup"><b>{current.total} 次 · 异常占比 {(current.total*100/total).toFixed(1)}% · {current.traces} 个请求</b>
          <button className="push btn" onClick={()=>{exclude([...skip,{id:current.id,total:current.total}]);page(0)}}>排除此组</button>
        </div>
        {current.first!=null&&<><div className="trend" aria-label="聚类迷你趋势">{trend.map(({count,from,until},index)=>{
          const valid=count>0&&Number.isSafeInteger(from)&&Number.isSafeInteger(until)&&until>from
          const title=valid?stamp(from)+' · '+count+' 条 · 点击只看该时段':'无可筛选记录'
          return <button key={index} disabled={!valid} aria-label={title} title={title} onClick={()=>selectRange([from,until])}
            style={{height:Math.max(1,count*100/Math.max(...trend.map(bin=>bin.count),1))+'%'}}><i/></button>
        })}</div>
        <div className="trend-caption"><small>{stamp(current.first)} – {stamp(current.last)} · 点击柱筛选该时段</small></div></>}
        <div className="lineup"><h3>成员 {offset+1}–{offset+members.length}</h3>
          <button className="push" disabled={!offset} onClick={()=>page(offset-64)}>上一页</button>
          <button disabled={offset+64>=current.total} onClick={()=>page(offset+64)}>下一页</button>
        </div>
        {!members.length&&!error&&current.total>offset&&<p role="status">成员加载中…</p>}
        {members.map(row=><details key={row.id+'-'+row.line}><summary>{stamp(row.stamp)} · {files.find(file=>file.id===row.id)?.name} · 第 {row.line} 行　{row.trace}</summary>
          {row.linkedLine&&<button className="btn" onClick={()=>open({id:row.id,line:row.linkedLine})}>疑似同一事件 · 第 {row.linkedLine} 行</button>}
          <pre>{row.raw}</pre><button className="btn" onClick={()=>open(row)}>查看原文与上下文</button></details>)}
        {context&&<SourceContext row={context} files={files} close={()=>open(null)}/>}
      </div>}
    </div>}
  </>
}
export default function Clusters({close,files,query}){
  const [normalize,setNormalize]=useState(true)
  const [scope,setScope]=useState('errors')
  const [similarity,setSimilarity]=useState(0.5)
  const [slider,setSlider]=useState(0.5)
  const [range,selectRange]=useState(null)
  const [attempt,setAttempt]=useState(0)
  useEffect(()=>{
    if(similarity===slider)return
    const timer=setTimeout(()=>setSimilarity(slider),250)
    return ()=>clearTimeout(timer)
  },[slider,similarity])
  const cluster={normalize,scope,similarity}
  const request={...query,ids:files.map(file=>file.id),cluster,range:range??query.range}
  return <Panel wide title="异常聚类" close={close}>
    <Scope/>
    <div className="lineup"><button className="btn" aria-pressed={normalize} onClick={()=>setNormalize(true)}>忽略动态参数</button>
      <button className="btn" aria-pressed={!normalize} onClick={()=>setNormalize(false)}>完全相同</button>
      <FieldPicker label="聚类范围" editable={false} value={scope} onChange={setScope} options={[['errors','仅错误与异常'],['all','当前筛选全部日志']]}/>
      {normalize&&<label className="cluster-slider">相似度 {Math.round(slider*100)}% <input type="range" min="0" max="1" step="0.05" value={slider} onChange={event=>setSlider(+event.target.value)}/></label>}</div>
    {range&&<div className="trend-caption"><small>{stamp(range[0])} – {stamp(range[1]-1)}</small><button onClick={()=>selectRange(null)}>清除时段</button></div>}
    <Groups key={JSON.stringify([request,attempt])} query={request} files={files} selectRange={selectRange} retry={()=>setAttempt(attempt+1)}/>
  </Panel>
}
