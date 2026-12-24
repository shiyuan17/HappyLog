import React,{useLayoutEffect,useRef} from 'react'
import {useT} from './i18n'
import {VIRTUAL_ROW_HEIGHT} from './tokens.js'
const typedSpacers=globalThis.CSS?.supports('height','attr(data-before px, 0px)')

export async function invokeWindow(command,args,prefetched=null){
  const query=command==='query_window'
  const names=query?[command,'query_page']:[command,'page','view']
  for(const name of names){
    try{
      const data=await window.__TAURI__.core.invoke(name,prefetched&&name===command
        ?{...args,reuseEpoch:prefetched.pageEpoch}:args)
      if(prefetched&&data?.reuse===true)return prefetched
      if(name==='query_page'&&data?.start==null&&args.hit==null&&Array.isArray(data?.rows)){
        data.start=args.start
      }
      if(query&&args.columns&&Array.isArray(data?.rows)){
        for(const row of data.rows){
          if(row.sameRaw){row.message=row.raw;delete row.sameRaw}
          if(row.sameField){row.fields.message=row.message;delete row.sameField}
        }
      }
      if(Array.isArray(query?data?.rows:data))return data
    }catch(reason){
      if(name===names.at(-1)||window.__TAURI__.window&&!/unknown|not found|not registered|unsupported|未注册|不存在|window/i.test(String(reason)))throw reason
    }
  }
  throw Error('无法读取记录窗口')
}

function Overview({count,rows,start,marks,jump}){
  const translate=useT()
  return <button className="overview-ruler" aria-label={translate('概览标尺')} title={translate('点击定位到结果位置，标记仅显示当前加载的记录')} disabled={!count}
    onClick={event=>{
      const box=event.currentTarget.getBoundingClientRect()
      const ratio=event.detail?(event.clientY-box.top)/box.height:.5
      jump(Math.max(0,Math.min(count-1,Math.floor(count*ratio))))
    }}>
    {rows.map((row,index)=>{
      const key=row.id+'-'+row.line
      const kind=Object.hasOwn(marks,key)?'pin':row.matched?'hit':/^(ERROR|FATAL)$/.test(row.level)?'heat':''
      return kind&&<i key={key} className={kind} style={{top:100*(start+index)/Math.max(count,1)+'%'}}/>
    })}
  </button>
}
function viewportAnchor(list,start,stride,count){
  const offset=list.scrollTop
  const first=list.firstElementChild
  const last=list.lastElementChild
  if(offset<=0)return {index:0,inset:0}
  if(offset+list.clientHeight>=list.scrollHeight-1)return {index:count-1,inset:0,tail:true}
  if(offset<first.offsetTop){
    const distance=first.offsetTop-offset
    const steps=Math.ceil(distance/stride)
    return {index:Math.max(0,start-steps),inset:steps*stride-distance}
  }
  const end=last.offsetTop+last.offsetHeight
  if(offset>=end){
    const steps=Math.floor((offset-end)/stride)
    return {index:Math.min(count-1,start+list.childElementCount+steps),inset:offset-end-steps*stride}
  }
  const index=Array.prototype.findIndex.call(list.children,row=>row.offsetTop+row.offsetHeight>offset)
  return {index:start+index,inset:offset-list.children[index].offsetTop}
}

export default function VirtualList({ref,children,rows,start,count,compact,overview,marks,jump,onWindow,loading,follow,header,deferred=0,expandPage,...props}){
  const height=compact?VIRTUAL_ROW_HEIGHT.compact:VIRTUAL_ROW_HEIGHT.comfortable
  const virtual=count>64&&!follow
  const pending=useRef(null)
  const displayedStart=loading&&pending.current?.next===start?pending.current.from:start
  const stride=Math.min(height,16000000/Math.max(count,1))
  const top=virtual?Math.round(displayedStart*stride):0
  const bottom=virtual?Math.max(0,Math.round((count-displayedStart-64)*stride))+deferred*height:0
  const lastScroll=useRef(0)
  const lastInput=useRef('')
  useLayoutEffect(()=>{
    if(!deferred)return
    const list=ref.current
    const observer=new ResizeObserver(()=>{
      if(list.clientHeight>(rows.length-deferred-2)*height)expandPage()
    })
    observer.observe(list)
    return ()=>observer.disconnect()
  },[ref,deferred,rows.length,height,expandPage])
  useLayoutEffect(()=>{
    const list=ref.current
    const head=header?.current
    if(!head)return
    function sync(){
      head.style.width=list.clientWidth+'px'
      head.scrollLeft=list.scrollLeft
    }
    sync()
    const observer=new ResizeObserver(sync)
    observer.observe(list)
    return ()=>observer.disconnect()
  },[ref,header])
  function requestWindow(anchor){
    const next=Math.min(count-64,Math.max(0,anchor.index-16))
    if(next===start)return
    const list=ref.current
    pending.current={from:displayedStart,next,anchor,maxScroll:list.scrollHeight-list.clientHeight}
    lastScroll.current=list.scrollTop
    onWindow(next)
  }
  useLayoutEffect(()=>{
    const list=ref.current
    const request=pending.current
    if(request?.next===start&&loading&&virtual)return
    pending.current=null
    if(request?.next===start&&virtual&&rows.length){
      let {anchor}=request
      if(list.scrollTop!==lastScroll.current){
        if(list.scrollTop===0)anchor={index:0,inset:0}
        else if(list.scrollTop>=Math.min(request.maxScroll,list.scrollHeight-list.clientHeight)-1){
          anchor={index:count-1,inset:0,tail:true}
        }
      }
      const row=list.children[anchor.index-start]
      if(!row){
        requestWindow(anchor)
        return
      }
      list.scrollTop=anchor.tail?list.scrollHeight:row.offsetTop+Math.min(anchor.inset,row.offsetHeight-1)
      if(start+rows.length<count&&list.scrollTop+list.clientHeight>list.lastElementChild.offsetTop+list.lastElementChild.offsetHeight){
        requestWindow(anchor)
      }
    }else if(!follow)list.scrollTop=top
    lastScroll.current=list.scrollTop
  },[start,virtual,height,loading])
  function scroll(event){
    const list=event.currentTarget
    const head=header?.current
    if(head&&head.scrollLeft!==list.scrollLeft)head.scrollLeft=list.scrollLeft
    const offset=list.scrollTop
    const direction=offset-lastScroll.current
    lastScroll.current=offset
    if(direction&&deferred)expandPage()
    if(!virtual||!direction||lastInput.current==='key'||!rows.length||!list.firstElementChild?.dataset.key)return
    if(loading){
      if(pending.current){
        const anchor=viewportAnchor(list,displayedStart,stride,count)
        pending.current.anchor=anchor
        if(Math.abs(anchor.index-start)>96)requestWindow(anchor)
      }
      return
    }
    const firstTop=list.firstElementChild.offsetTop
    const lastBottom=list.lastElementChild.offsetTop+list.lastElementChild.offsetHeight+deferred*height
    const viewportEnd=list.scrollTop+list.clientHeight
    const before=start>0&&list.scrollTop<firstTop+(direction<0?4*height:0)
    const after=start+rows.length<count&&viewportEnd>lastBottom-(direction>0?4*height:0)
    if(before||after)requestWindow(viewportAnchor(list,start,stride,count))
  }
  return <div className="virtual-shell">
    <div {...props} ref={ref} data-virtual-list="true" aria-rowcount={count} aria-busy={loading}
      onKeyDownCapture={()=>{lastInput.current='key'}} onWheelCapture={()=>{lastInput.current='wheel'}}
      onPointerDownCapture={()=>{lastInput.current='pointer'}}
      data-before={top} data-after={bottom}
      style={typedSpacers?undefined:{'--before':top+'px','--after':bottom+'px'}} onScroll={scroll}>{children}</div>

    {overview&&<Overview {...{count,rows,marks,jump}} start={displayedStart}/>}
  </div>
}
