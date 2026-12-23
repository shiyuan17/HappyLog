import React,{useEffect,useState} from 'react'
import {Panel,SourceContext} from './Tools'
import {useReport,AnalysisExport} from './Analysis'
import {day,clock} from './Search'

const invoke=window.__TAURI__.core.invoke
const stamp=value=>value==null?'无时间':day(value)+' '+clock(value)
function Groups({query,files}){
  const [range,selectRange]=useState(null)
  const {token,summary,message}=useReport({...query,...(range?{range}: {})})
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
    if(!summary)return
    let active=true
    invoke('cluster_page',{token,start}).then(result=>{if(active)setGroups(result)}).catch(reason=>{if(active)warn(String(reason))})
    return ()=>{active=false}
  },[summary,token,start])
  useEffect(()=>{
    show([]);plot([])
    if(!current)return
    let active=true
    invoke('cluster_page',{token,start:0,group:current.id}).then(bins=>{if(active)plot(bins)}).catch(reason=>{if(active)warn(String(reason))})
    return ()=>{active=false}
  },[current,token])
  useEffect(()=>{
    show([])
    if(!current)return
    let active=true
    invoke('query_page',{token,start:current.start+offset,hit:null}).then(result=>{
      if(active)show(result.rows.slice(0,current.total-offset))
    }).catch(reason=>{if(active)warn(String(reason))})
    return ()=>{active=false}
  },[current,offset,token])
  function move(value){page(0);select(null);setGroups(null);setStart(value)}
  return <>{summary&&<AnalysisExport token={token}/>}{message}{error&&<p role="alert">{error}</p>}
    {summary&&<div className="cluster-grid">
      <div className="patterns">
        <div className="lineup"><strong>{summary.groups-skip.length} 组 · {total} 条</strong>
          <button className="push" disabled={!start} onClick={()=>move(start-32)}>上一页</button>
          <button disabled={start+32>=summary.groups} onClick={()=>move(start+32)}>下一页</button>
        </div>
        {skip.length>0&&<button onClick={()=>{exclude([]);page(0)}}>恢复已排除的 {skip.length} 组</button>}
        {visible.map(group=><button className="pattern" key={group.id} aria-pressed={current===group} onClick={()=>{select(group.id);page(0)}}>
          <small>{group.service||'未知服务'} · {group.total} 次 · {(100*group.total/total).toFixed(1)}%</small>
          <b>{group.message}</b><progress value={group.total} max={total}/>
        </button>)}
      </div>
      {!groups&&!error?<p role="status">分组加载中…</p>:!current?<p>当前页没有可见异常</p>:<div className="members" key={current.id}>
        <h2>{current.message}</h2>
        <div className="lineup"><b>{current.total} 次 · 异常占比 {(current.total*100/total).toFixed(1)}% · {current.traces} 个请求</b>
          <button className="push btn" onClick={()=>{exclude([...skip,{id:current.id,total:current.total}]);page(0)}}>排除此组</button>
        </div>
        {current.first!=null&&<><div className="trend" aria-label="聚类迷你趋势">{trend.map((value,index)=>{
          const width=(current.last-current.first)/40+1,from=current.first+index*width
          return <button key={index} aria-label={stamp(from)+' '+value+' 条'} title={value+' 条 · 点击只看该时段'} onClick={()=>selectRange([from,Math.min(current.last+1,from+width)])} style={{height:Math.max(1,value*100/Math.max(...trend,1))+'%'}}><i title={value+' 条'}/></button>
        })}</div>
        <div className="trend-caption"><small>{stamp(current.first)} – {stamp(current.last)} · 点击柱筛选该时段</small>{range&&<button onClick={()=>selectRange(null)}>清除时段</button>}</div></>}
        <div className="lineup"><h3>成员 {offset+1}–{offset+members.length}</h3>
          <button className="push" disabled={!offset} onClick={()=>page(offset-64)}>上一页</button>
          <button disabled={offset+64>=current.total} onClick={()=>page(offset+64)}>下一页</button>
        </div>
        {!members.length&&!error&&current.total>offset&&<p role="status">成员加载中…</p>}
        {members.map(row=><details key={row.id+'-'+row.line}><summary>{stamp(row.stamp)} · {files.find(file=>file.id===row.id)?.name} · 第 {row.line} 行　{row.trace}</summary>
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
  const cluster={normalize,scope,similarity}
  return <Panel wide title="异常聚类" close={close}>
    <div className="lineup"><button className="btn" aria-pressed={normalize} onClick={()=>setNormalize(true)}>忽略动态参数</button>
      <button className="btn" aria-pressed={!normalize} onClick={()=>setNormalize(false)}>完全相同</button>
      <select aria-label="聚类范围" value={scope} onChange={event=>setScope(event.target.value)}><option value="errors">仅错误与异常</option><option value="all">当前筛选全部日志</option></select>
      {normalize&&<label>相似度 {Math.round(similarity*100)}% <input type="range" min="0" max="1" step="0.05" value={similarity} onChange={event=>setSimilarity(+event.target.value)}/></label>}</div>
    <Groups key={JSON.stringify(cluster)} query={{...query,ids:files.map(file=>file.id),cluster}} files={files}/>
  </Panel>
}
