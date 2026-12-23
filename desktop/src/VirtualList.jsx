import React,{useLayoutEffect,useRef,useState} from 'react'
import {VIRTUAL_ROW_HEIGHT} from './tokens.js'

export async function invokeWindow(command,args){
  const query=command==='query_window'
  const names=query?[command,'query_page']:[command,'page','view']
  for(const name of names){
    try{
      const data=await window.__TAURI__.core.invoke(name,args)
      if(Array.isArray(query?data?.rows:data))return data
    }catch(reason){
      if(name===names.at(-1)||window.__TAURI__.window&&!/unknown|not found|not registered|unsupported|未注册|不存在|window/i.test(String(reason)))throw reason
    }
  }
  throw Error('无法读取记录窗口')
}

function Overview({count,rows,start,result,marks,jump,viewport}){
  const bins=result?.bins||[]
  const percent=position=>100*position/Math.max(count,1)+'%'
  const density=bins.map(bin=>(bin.ERROR||0)+(bin.FATAL||0))
  const peak=Math.max(...density,1)
  const seen=new Set()
  return <button className="overview-ruler" aria-label="概览标尺" title="点击定位到结果位置" disabled={!count}
    onClick={event=>{
      const box=event.currentTarget.getBoundingClientRect()
      const ratio=event.detail?(event.clientY-box.top)/box.height:.5
      jump(Math.max(0,Math.min(count-1,Math.floor(count*ratio))))
    }}>
    {density.map((value,index)=>value>0&&<i key={index} className="heat" style={{top:index*100/bins.length+'%',height:100/bins.length+'%',opacity:.35+.65*value/peak}}/>)}
    {rows.map((row,index)=>{
      const key=row.id+'-'+row.line
      seen.add(key)
      const kind=Object.hasOwn(marks,key)?'pin':row.matched?'hit':/^(ERROR|FATAL)$/.test(row.level)?'heat':''
      return kind&&<i key={key} className={kind} style={{top:percent(start+index)}}/>
    })}
    {Object.keys(marks).filter(key=>!seen.has(key)).map(key=><i key={key} className="pin" style={{top:percent(Math.min(count-1,Number(key.split('-')[1])-1))}}/>)}
    <span style={{top:percent(viewport.first),height:percent(Math.min(viewport.length,count-viewport.first))}}/>
  </button>
}
export default function VirtualList({ref,children,rows,start,count,compact,result,marks,jump,onWindow,loading,follow,onScroll,...props}){
  const height=compact?VIRTUAL_ROW_HEIGHT.compact:VIRTUAL_ROW_HEIGHT.comfortable
  const virtual=count>64&&!follow
  const [viewport,set]=useState({first:0,length:1})
  const requested=useRef(null)
  const stride=Math.min(height,16000000/Math.max(count,1))
  const top=virtual?Math.round(start*stride):0
  const bottom=virtual?Math.max(0,Math.round((count-start-64)*stride)):0
  const position=useRef(null)
  const lastScroll=useRef(0)
  const lastInput=useRef('')
  useLayoutEffect(()=>{
    const list=ref.current
    if(requested.current!==start&&!follow)list.scrollTop=top
    lastScroll.current=list.scrollTop
    requested.current=null
    set({first:start,length:Math.ceil(list.clientHeight/height)})
  },[start,virtual,height])
  useLayoutEffect(()=>{
    if(!loading&&position.current){
      const {key,offset}=position.current
      const anchor=ref.current.querySelector('[data-key="'+key+'"]')
      if(anchor)ref.current.scrollTop+=anchor.getBoundingClientRect().top-offset
      position.current=null
    }
  },[rows,loading])
  function scroll(event){
    onScroll(event)
    const list=event.currentTarget
    const visible=Array.from(list.children).find(item=>item.dataset.key&&item.offsetTop+item.offsetHeight>list.scrollTop)
    const index=visible?Array.prototype.indexOf.call(list.children,visible):-1
    const inWindow=index>=0&&visible.offsetTop<=list.scrollTop+1
    const first=inWindow?start+index:Math.floor(list.scrollTop/stride)
    const length=Math.ceil(list.clientHeight/height)
    set({first:Math.min(count,first),length})
    const direction=list.scrollTop-lastScroll.current
    lastScroll.current=list.scrollTop
    if(!virtual||loading||!direction||lastInput.current==='key')return
    if(start+64>=count&&direction>0)return
    if(start===0&&direction<0)return
    if(start+rows.length>=count&&rows.length<64&&list.scrollTop+list.clientHeight>=list.scrollHeight-1)return
    if(direction<0&&first<start||direction>0&&first+length>=start+60&&start+64<count){
      const next=Math.min(count-64,Math.max(0,first-16))
      if(next===start||requested.current===next)return
      if(inWindow)position.current={key:visible.dataset.key,offset:visible.getBoundingClientRect().top}
      requested.current=next
      onWindow(next)
    }
  }
  return <div className="virtual-shell">
    <div {...props} ref={ref} data-virtual-list="true" aria-rowcount={count} aria-busy={loading}
      onKeyDownCapture={()=>{lastInput.current='key'}} onWheelCapture={()=>{lastInput.current='wheel'}}
      onPointerDownCapture={()=>{lastInput.current='pointer'}}
      style={{'--before':top+'px','--after':bottom+'px'}} onScroll={scroll}>{children}</div>
    {loading&&<small className="loading-window">读取中…</small>}
    <Overview {...{count,rows,start,result,marks,jump,viewport}}/>
  </div>
}
