import React,{useContext} from 'react'
import {day,clock,useT} from './i18n'
export function describeSources(files,metadata){
  const parts=files.map(file=>(file.path||file.name).split(/[\\/]/))
  return Object.fromEntries(files.map((file,index)=>{
    const entry=metadata[file.id]??{}
    const path=parts[index]
    let depth=1
    const label=()=>path.slice(-depth).join('/')
    const duplicate=()=>parts.some((other,slot)=>slot!==index&&other.slice(-depth).join('/')===label())
    while(depth<path.length&&duplicate())depth++
    const alias=entry.alias?.trim()||file.name
    return [file.id,{...entry,alias,name:entry.alias?.trim()||(duplicate()?'#'+file.id+' · '+file.name:label())}]
  }))
}
export function SourceGroups({files,metadata,save,filter,choose}){
  const [draft,update]=React.useState(metadata)
  return <div className="ops-form">
    <p>主机与环境仅保存在工作区。相同环境内可跨来源关联请求。</p>
    {files.map(file=><div key={file.id} className="ops-item">
      <strong title={file.path}>#{file.id} · {file.name}</strong>
      {['alias','host','environment'].map((key,index)=><input key={key} placeholder={['来源别名','主机','环境'][index]} aria-label={file.name+' '+['来源别名','主机','环境'][index]} maxLength={80} value={draft[file.id]?.[key]??''} onChange={event=>update({...draft,[file.id]:{...draft[file.id],[key]:event.target.value}})}/>)}
    </div>)}
    <div className="ops-inline"><button className="btn primary" onClick={()=>save(draft)}>保存来源设置</button>
    <button className="btn" onClick={()=>choose(null)}>全部来源</button>
    {['host','environment'].map(key=>[...new Set(files.map(file=>draft[file.id]?.[key]).filter(Boolean))].map(name=>
      <button key={key+name} className="btn" aria-pressed={filter?.key===key&&filter.value===name} onClick={()=>{save(draft);choose({key,value:name})}}>{key==='host'?'主机':'环境'} · {name}</button>))}
    </div>
  </div>
}
export const Ops=React.createContext({})
export const dateLabel=stamp=>stamp==null?'—':day(stamp)+' '+clock(stamp)
export function InstancePicker({data,change}){
  const choices=data?.instances
  if(!choices?.length||choices.length===1&&!choices[0].uncertain)return null
  return <label>同 ID 候选
    <select aria-label="请求实例" value={data.active_instance??'all'} onChange={event=>{
      const choice=choices[event.target.value]
      change(choice?{anchor:choice.anchor}:{all:true})
    }}>
      {choices.map((item,index)=><option key={index} value={index}>{item.uncertain?'待确认 · ':''}{item.environment} {dateLabel(item.stamp)} · #{item.anchor.join(':')} · {item.count} 条</option>)}
      <option value="all">查看全部同 ID（合并范围）</option>
    </select>
  </label>
}
export function OutcomeSummary({data}){
  const translate=useT()
  if(!data?.http)return null
  const {http}=data
  const rate=(value,numerator,total)=>value==null?'—':numerator+'/'+total+' · '+(value*100).toFixed(1)+'%'
  return <div className="ops-rates">
    <b>{translate('HTTP 请求失败率')}　{rate(http.rate,http.failed,http.known)}</b>
    <b>{translate('错误事件占比')}　{rate(data.error_rate,data.error_events,data.events??data.count)}</b>
    <small>4xx {http.client} · 5xx {http.server} · {translate('超时')} {http.timeouts} · {translate('结果未知')} {http.unknown}</small>
    <details><summary>{translate('统计说明')}</summary>{translate('HTTP 只计已知结果，超时、5xx 或明确失败算失败。ERROR、FATAL 或 4xx/5xx 算错误事件，不重复计数。')}</details>
  </div>
}
export function Scope({ignore=false}){
  const {count,zone,range,conditions,ids}=useContext(Ops)
  const translate=useT()
  return <p className="ops-scope">{ids?.length} 个来源 · {ignore?'不沿用列表筛选':<>{range?range.map(dateLabel).join(' – '):translate('全时段')} · {count?.toLocaleString()} 条 {conditions?.join(' · ')}</>} · {zone==='local'?translate('本地时间'):zone}</p>
}
