import React,{useEffect,useRef,useState} from 'react'
import {Panel} from './Tools'
import {dateLabel} from './Ops'
import {parseTime} from './i18n'
const invoke=window.__TAURI__.core.invoke
const labels={trace:'本次请求',selection:'选中记录',hits:'查找命中项',bookmarks:'全部书签及备注',time:'指定故障时间段',list:'当前列表全部',markers:'两次标记之间'}
let serial=Date.now()
export default function Evidence({entry,ops,marks,close,fault}){
  const [scope,choose]=useState(entry.scope)
  const [radius,setRadius]=useState(0)
  const [preview,show]=useState(null)
  const [busy,wait]=useState(false)
  const [message,warn]=useState('')
  const [processed,progress]=useState(0)
  const pivot=entry.stamp??fault??Date.now()*1000
  const [interval,setIntervalRange]=useState(()=>entry.interval??ops.range??[pivot-60000000,pivot+60000000])
  const active=useRef(null)
  function cancel(){
    const job=active.current
    active.current=null
    if(job)invoke('pack_status',{job,cancel:true}).catch(()=>{})
  }
  useEffect(()=>cancel,[])
  useEffect(()=>{
    if(!busy)return
    const timer=setInterval(()=>{const job=active.current
      if(job)invoke('pack_status',{job,cancel:false}).then(count=>{if(job===active.current)progress(count)}).catch(()=>{})
    },250)
    return ()=>clearInterval(timer)
  },[busy])
  async function prepare(){
    cancel()
    const job=++serial
    active.current=job
    show(null);wait(true);warn('');progress(0)
    const bookmarks=Object.entries(marks).map(([key,note])=>{
      const [id,line]=key.split('-').map(Number)
      return {id,line,note}
    })
    const aliases=Object.fromEntries(Object.entries(ops.origins).map(([id,item])=>[id,item.alias]))
    const request={...entry,bookmarks,aliases,scope,radius,zone:ops.zone,fault,interval:scope==='time'?interval:null}
    try{
      const data=await invoke('prepare_pack',{job,request})
      if(active.current===job)show(data)
    }catch(error){if(active.current===job)warn(String(error))}
    finally{if(active.current===job)wait(false)}
  }
  useEffect(()=>{if(entry.scope==='trace'||entry.scope==='markers')prepare()},[])
  async function save(){
    wait(true);progress(0)
    const date=dateLabel(Date.now()*1000).slice(0,19).replaceAll('-','').replace(' ','-').replaceAll(':','')
    try{
      const count=await invoke('write_pack',{job:active.current,date})
      if(count!=null){show(null);warn('已生成离线证据包 · '+count+' 条')}
    }catch(error){show(null);warn(String(error))}finally{wait(false)}
  }
  const choices=['trace','markers'].includes(entry.scope)?[entry.scope]:Object.keys(labels).filter(key=>!['trace','markers'].includes(key))
  return <Panel wide title="脱敏证据包" close={close}><div className="ops-form">
    <p>离线 ZIP · HTML 报告、JSONL 日志、来源清单、相关书签。强制脱敏，仅使用来源别名。</p>
    <div className="ops-inline">
      <label>范围 <select disabled={busy} value={scope} onChange={event=>{choose(event.target.value);show(null);warn('')}}>
        {choices.map(key=><option key={key} value={key} disabled={key==='selection'&&!entry.selected&&!entry.ranges?.length||key==='hits'&&!entry.hits||key==='bookmarks'&&!Object.keys(marks).length}>{labels[key]}</option>)}
      </select></label>
      <label>前后各 <select disabled={busy} value={radius} onChange={event=>{setRadius(+event.target.value);show(null)}}>{[0,3,10,20,50,100].map(value=><option key={value}>{value}</option>)}</select> 条</label>
    </div>
    {scope==='time'&&<div className="ops-inline">{interval.map((stamp,index)=><label key={index}>{index?'终点（不含）':'起点'} <input type="datetime-local" required step=".001" disabled={busy} defaultValue={dateLabel(stamp).replace(' ','T')} onChange={event=>{setIntervalRange(interval.map((value,pos)=>pos===index?parseTime(event.target.value):value));show(null)}}/></label>)}</div>}
    <small>{ops.zone} · {scope==='bookmarks'?'所有来源':entry.ids.length+' 个来源'} · {['list','selection','hits'].includes(scope)?ops.conditions.join(' · '):'不沿用列表筛选'}</small>
    {preview&&<><h3>命中 {preview.matched} 条 · 上下文 {preview.context} 条 · 已固定 {preview.total} 条</h3>
      {preview.samples.map((row,index)=><pre key={index}>{row.source}:{row.line}　{row.text}</pre>)}
      <p>请核对自由文本、业务编号和 SQL 字面量。预览只展示部分命中。</p></>}
    {message&&<p role="status">{message}</p>}
    <div className="ops-inline"><button className="btn" onClick={close}>{busy?'取消任务':'关闭'}</button>
      {busy?<span>已处理 {processed} 条…</span>:<button className="btn primary" onClick={preview?save:prepare}>{preview?'保存脱敏 ZIP':'生成脱敏预览'}</button>}
    </div>
  </div></Panel>
}
