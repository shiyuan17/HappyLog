import React,{useState,useEffect,useRef} from 'react'
import {Panel} from './Tools'
import {dateLabel} from './Ops'
import {useT} from './i18n'

export function rollingRange(minutes){
  const end=Date.now()*1000
  return [end-minutes*60000000,end]
}
export function useRolling(search,enabled){
  const current=useRef(search)
  current.current=search
  const minutes=search.applied.rolling
  useEffect(()=>{
    if(!minutes||!enabled)return
    const tick=()=>{
      const {submit,applied,progress,edits,error}=current.current
      if(!progress&&!edits&&!error&&applied.rolling===minutes&&Date.now()*1000-applied.range[1]>=950000)
        submit({...applied,range:rollingRange(minutes)},false)
    }
    tick()
    const timer=setInterval(tick,1000)
    return ()=>clearInterval(timer)
  },[enabled,minutes])
}
export default function Markers({markers,setMarkers,streams,close,locate,after,pack}){
  const [note,write]=useState('')
  const [from,select]=useState(0)
  const [error,warn]=useState('')
  const t=useT()
  async function add(){
    try{
      const {files}=await window.__TAURI__.core.invoke('status')
      const lines=Object.fromEntries(files.filter(file=>file.live&&streams.some(item=>item.id===file.id)).map(file=>[file.id,file.live.nextLine]))
      if(!Object.keys(lines).length||Object.values(lines).some(line=>!line))throw Error('实时来源已变更')
      setMarkers(old=>[...old,{stamp:Date.now()*1000,lines,note:note.trim()||'开始复现'}])
      write('');warn('')
    }catch(reason){warn(String(reason))}
  }
  function exportRange(end){
    const first=markers[from].lines
    const ids=Object.keys(first).map(Number)
    if(ids.length!==Object.keys(end.lines).length||ids.some(id=>end.lines[id]==null))return warn('两次标记的来源不同')
    pack({scope:'markers',ids,boundaries:Object.fromEntries(ids.map(id=>[id,[first[id],end.lines[id]]]))})
    close()
  }
  return <Panel wide title={t('复现标记')} close={close}><div className="ops-form">
    <p>标记按接收行号划界，仅保留在当前标签。暂停显示仍接收，停止读取可能遗漏；开始录制将后续原文写入另选文件。</p>
    <div className="ops-inline"><input aria-label="复现备注" placeholder="复现备注" value={note} maxLength={120} onChange={event=>write(event.target.value)}/>
      <button disabled={!streams.length} onClick={add}>{t('从现在开始标记')}</button></div>
    {error&&<p role="alert">{error}</p>}
    {markers.map((marker,index)=>{
      const available=streams.filter(file=>marker.lines[file.id]!=null)
      const target=available.find(file=>file.live.firstLine<=marker.lines[file.id]&&marker.lines[file.id]<file.live.nextLine)
      return <div className="ops-item" key={index}>
        <label><input type="radio" name="start" checked={from===index} onChange={()=>select(index)}/> 起点 {dateLabel(marker.stamp)}</label>
        <input aria-label="标记备注" maxLength={120} value={marker.note} onChange={event=>setMarkers(markers.map(item=>item===marker?{...item,note:event.target.value}:item))}/>
        <button disabled={!target} onClick={()=>locate({kind:'line',id:target.id,line:marker.lines[target.id]}).then(close).catch(reason=>warn(String(reason)))}>跳转</button>
        <button disabled={!available.length} onClick={()=>{after(marker.lines);close()}}>仅显示标记之后</button>
        <button disabled={index<=from} onClick={()=>exportRange(marker)}>导出至此</button>
      </div>
    })}
  </div></Panel>
}
