import React,{useMemo,useState} from 'react'
import {Panel} from './Tools'
import {useT} from './i18n'

const invoke=window.__TAURI__.core.invoke
const mib=1024*1024
const bytes=value=>value==null?'—':value>=1024*mib?(value/(1024*mib)).toFixed(2)+' GiB':value>=mib?(value/mib).toFixed(1)+' MiB':Math.ceil(value/1024)+' KiB'
function dateOf(name){
  const match=name.match(/(?:^|\D)(20\d\d)[-_.]?([01]\d)[-_.]?([0-3]\d)(?!\d)/)
  if(!match)return ''
  const day=match.slice(1).join('-')
  const time=Date.parse(day)
  return Number.isFinite(time)&&new Date(time).toISOString().startsWith(day)?day:''
}
export default function Preflight({review,preview,close,configure,settings,refresh}){
  const t=useT()
  const [filter,set]=useState({})
  const [skip,exclude]=useState(new Set())
  const [busy,wait]=useState(false)
  const [error,warn]=useState('')
  const [report,finish]=useState(null)
  const [limit,more]=useState(100)
  const files=useMemo(()=>preview.files.map((item,index)=>({...item,index,day:dateOf(item.name)})),[preview])
  const visible=files.filter(item=>[item.path,item.name].join(' ').toLowerCase().includes((filter.name||'').toLowerCase())&&
    (!filter.min||item.size>=filter.min*mib)&&(!filter.max||item.size<=filter.max*mib)&&(!item.day||(!filter.from||item.day>=filter.from)&&(!filter.to||item.day<=filter.to)))
  const chosen=visible.filter(item=>!skip.has(item.index)&&!item.blocked)
  const total=chosen.reduce((sum,item)=>sum+item.size,0)
  const extracted=new Map()
  for(const item of chosen)if(item.member)extracted.set(item.path,(extracted.get(item.path)||0)+item.size)
  const quota=(settings.cache_quota_mib||2048)*mib
  const estimate=total/4+Array.from(extracted.values()).reduce((sum,size)=>sum+size,0)
  const over=Array.from(extracted).filter(([,size])=>size>Math.min(quota,2048*mib))
  async function submit(cancel=false){
    if(busy)return
    if(report)return close()
    wait(true)
    try{
      const result=await invoke('finish_import',{review,indices:cancel?[]:chosen.map(item=>item.index)})
      if(cancel)return close()
      finish(result);await refresh()
    }catch(reason){warn(String(reason));if(cancel)close()}finally{wait(false)}
  }
  return <Panel title={t('导入预检')} wide close={()=>submit(true)}><div className="ops-form">
    {report?<><h3>已打开 {report.opened.length} 个来源 · 跳过 {files.length-chosen.length} 项</h3>
      <pre>{report.opened.join('\n')}</pre>
      <details><summary>已跳过 / 超限</summary><pre>{files.filter(item=>!chosen.includes(item)).map(item=>item.path+' · '+item.name+(item.blocked?'（超限）':'')).join('\n')}</pre></details>
      {!!report.warnings.length&&<pre role="alert">{report.warnings.join('\n')}</pre>}
      <button onClick={close}>完成</button></>:<>
      <h3>发现 {files.length} 项 · 已选 {chosen.length} 项，共 {bytes(total)}</h3>
      <p>预计临时空间约 {bytes(estimate)}（索引按 25% 粗估，另计归档成员；单流压缩按压缩体积估算）</p>
      <p>单库配额 {bytes(quota)} · 预检时磁盘可用 {bytes(preview.free)}</p>
      {(total/4>quota||preview.free!=null&&estimate>preview.free)&&<p role="alert">预计空间不足，建议先浏览原文或选择部分来源。不会自动清理或提高配额。</p>}
      <p>归档单项 ≤ 512 MiB，整包 ≤ 2 GiB 且不超过配额，最多 4096 项。</p>
      {over.map(([path])=><p role="alert" key={path}>{path} · 所选解压总量超限，请减少选择</p>)}
      <div className="ops-inline">{[['name','文件名 / 来源','search'],['min','最小 MiB','number'],['max','最大 MiB','number'],['from','开始','date'],['to','结束','date']].map(([key,label,type])=>
        <label key={key}>{label} <input style={{width:type==='number'?76:146}} type={type} min={type==='number'?0:undefined} onChange={event=>set({...filter,[key]:event.target.value})}/></label>)}</div>
      <small>无法识别日期的文件仍保留。仅导入下方筛选范围内勾选的项。</small>
      <div className="ops-inline"><button onClick={()=>exclude(new Set())}>全选</button><button onClick={()=>exclude(new Set(files.map(item=>item.index)))}>全不选</button>
        <button onClick={configure}>调整缓存设置</button><button disabled={busy} onClick={()=>submit(true)}>取消</button><button className="btn primary" disabled={!chosen.length||!!over.length||busy} onClick={()=>submit()}>{busy?'正在打开…':'先浏览原文'}</button></div>
      {visible.slice(0,limit).map(item=><label key={item.index} className="ops-item">
        <input type="checkbox" disabled={item.blocked||busy} checked={!item.blocked&&!skip.has(item.index)} onChange={()=>{const next=new Set(skip);if(!next.delete(item.index))next.add(item.index);exclude(next)}}/>
        <strong>{item.name} · {bytes(item.size)} · {item.day||'日期未知'} {item.blocked?'单项超限':''}<br/><small>{item.path}</small></strong>
      </label>)}
      {limit<visible.length&&<button onClick={()=>more(limit+100)}>继续显示</button>}
    </>}
    {preview.warnings.length>0&&<pre>{preview.warnings.join('\n')}</pre>}
    {error&&<p role="alert">{error}</p>}
  </div></Panel>
}
