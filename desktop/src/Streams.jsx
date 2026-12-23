import React,{useEffect,useRef,useState} from 'react'
import {IconX,IconPlayerPause,IconPlayerPlay,IconCircleFilled} from '@tabler/icons-react'
import './streams.css'

const fmt=value=>value.toLocaleString('zh-CN')
const stamp=value=>value?new Date(value).toLocaleTimeString():'—'
export function LiveControls({file,run}){
  const live=file.live
  const action=name=>run(file.id,name,file.rule.format)
  return <section className="live-controls">
    <div>
      <b>{live.ended?'输入已结束':live.stopped?'已停止读取':live.paused?'显示已暂停':'正在接收'}</b>
      <small>累计 {fmt(live.received)} · 缓存 {fmt(live.retained)} · 淘汰 {fmt(live.evicted)}</small>
      <small>{stamp(live.first)} – {stamp(live.last)}{live.partial?' · 写入中':''}{live.backlog?' · 积压 '+fmt(live.backlog)+' B':''}</small>
      {live.warning&&<strong>{live.warning}</strong>}
      {live.recordError&&<strong>{live.recordError}</strong>}
      {live.recorded>0&&<small>已录制 {fmt(live.recorded)} 行</small>}
    </div>
    <div>
      {(!live.ended||live.paused)&&<button onClick={()=>action(live.paused?'resume':'pause')}>{live.paused?<IconPlayerPlay/>:<IconPlayerPause/>}{live.paused?'恢复显示':'暂停显示'}</button>}
      {!live.ended&&<button onClick={()=>action(live.stopped?'read':'stop')}>{live.stopped?'继续读取':'停止读取'}</button>}
      {!live.ended&&<button title="仅录制后续原始内容，可能包含敏感信息" onClick={()=>action(live.recording?'finish':'record')}><IconCircleFilled className={live.recording?'ERROR':''}/>{live.recording?'停止录制':'开始录制'}</button>}
      <button onClick={()=>{if(window.confirm('清空此来源的实时缓存？已保存的录制文件会保留。'))action('clear')}}>清缓存</button>
    </div>
  </section>
}
export function Channels({run,close}){
  const dialog=useRef()
  const [channel,setChannel]=useState('Application')
  const [history,setHistory]=useState(false)
  useEffect(()=>{dialog.current.showModal()},[])
  return <dialog className="channels" onCancel={close} ref={dialog}>
    <header><h2>Windows 本机事件</h2><button className="icon push" title="关闭" onClick={close}><IconX/></button></header>
    <section className="editor">
      <label>事件通道<input value={channel} onChange={event=>setChannel(event.target.value)}/></label>
      <label>读取范围<select value={history?'history':'new'} onChange={event=>setHistory(event.target.value==='history')}><option value="new">仅看新增</option><option value="history">包含已有记录</option></select></label>
      <p>停止读取后可在本次会话使用书签续读。日志清理或权限变化可能造成缺口。</p>
      <button disabled={!channel.trim()} className="btn primary" onClick={()=>{run(0,history?'windows_history':'windows',channel.trim());close()}}>订阅</button>
    </section>
  </dialog>
}
