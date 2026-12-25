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
      if(args.rawList&&Array.isArray(data)){
        for(const row of data)if(row.detailIndex!=null)row.message=row.raw
      }
      if(!query&&args.buffered&&Array.isArray(data?.rows))return data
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

export function createWindowQueue(){
  let busy=false,queued=null
  async function run(job){
    busy=true
    try{job.resolve(await job.read())}
    catch(reason){job.reject(reason)}
    finally{
      busy=false
      const next=queued
      queued=null
      if(next)run(next)
    }
  }
  return (read,warm=false)=>new Promise((resolve,reject)=>{
    const job={read,resolve,reject}
    if(!busy)return run(job)
    if(warm)return resolve()
    queued?.resolve(null)
    queued=job
  })
}

export function createWindowBuffer(command,base,count){
  const pages=[]
  const covers=(page,start,size)=>page.start<=start&&page.start+page.limit>=Math.min(count,start+size)
  return async function load(start,size,direction,{fast,warm}){
    const cached=pages.find(page=>covers(page,start,size))
    if(warm&&cached)return
    const exact=cached||fast||size+31>256
    const limit=exact?size:Math.min(256,Math.ceil(size/64)*128)
    const back=direction<0?Math.max(0,limit-size-31):0
    const begin=exact?start:Math.max(0,Math.floor((start-back)/32)*32)
    const args={...base,start:begin,limit,buffered:true}
    const data=await invokeWindow(command,args,cached)
    const page=Array.isArray(data)?{start:begin,rows:data}:data
    if(page!==cached){
      if(cached)pages.length=0
      if(page.pageEpoch&&page.rows.every(row=>row.raw?.length<=4096)){
        pages.unshift({...page,limit:page.rows.length})
        if(pages.length>4)pages.pop()
      }
    }
    const offset=start-page.start
    if(offset<0||page.rows.length-offset<Math.min(size,count-start)){
      if(warm)return
      return invokeWindow(command,{...base,start,limit:size})
    }
    const rows=page.rows.slice(offset,offset+size)
    return command==='query_window'?{start,rows}:rows
  }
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
  let index=0,high=list.childElementCount-1
  while(index<high){
    const middle=(index+high)>>1
    const row=list.children[middle]
    if(row.offsetTop+row.offsetHeight>offset)high=middle
    else index=middle+1
  }
  return {index:start+index,inset:offset-list.children[index].offsetTop}
}

export default function VirtualList({ref,children,rows,start,count,compact,overview,marks,jump,onWindow,loading,follow,header,deferred=0,expandPage,layoutKey,dynamic,onPreload,...props}){
  const height=compact?VIRTUAL_ROW_HEIGHT.compact:VIRTUAL_ROW_HEIGHT.comfortable
  const virtual=count>64&&!follow
  const pending=useRef(null)
  const displayedStart=loading&&pending.current?.next===start?pending.current.from:start
  const [estimate,setEstimate]=React.useState(null)
  const anchorRef=useRef(null)
  const stride=Math.min(dynamic&&estimate?.key===layoutKey?estimate.height:height,16000000/Math.max(count,1))
  const top=virtual?Math.round(displayedStart*stride):0
  const bottom=virtual?Math.max(0,Math.round((count-displayedStart-rows.length)*stride))+deferred*height:0
  const lastScroll=useRef(0)
  const lastInput=useRef('')
  const preload=useRef(0)
  useLayoutEffect(()=>()=>cancelAnimationFrame(preload.current),[onPreload,start,loading,layoutKey])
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
  function windowFor(anchor,direction){
    const screen=Math.ceil(ref.current.clientHeight/height)
    const size=Math.min(count,512,Math.max(64,screen+32))
    const margin=direction<0?Math.max(16,size-screen-16):16
    return {next:Math.min(count-size,Math.max(0,anchor.index-margin)),size}
  }
  function requestWindow(anchor,direction=1,fast=false){
    const {next,size}=windowFor(anchor,direction)
    if(next===start&&(loading||size<=Math.max(64,rows.length)||pending.current?.size===size))return
    const list=ref.current
    pending.current={from:displayedStart,next,size,anchor,maxScroll:list.scrollHeight-list.clientHeight}
    lastScroll.current=list.scrollTop
    onWindow(next,size,direction,fast)
  }
  function restoreAnchor(list,anchor){
    const row=list.children[anchor.index-start]
    if(!row)return false
    list.scrollTop=anchor.tail?list.scrollHeight:row.offsetTop+Math.min(anchor.inset,row.offsetHeight-1)
    lastScroll.current=list.scrollTop
    return true
  }
  function ensureCoverage(list){
    if(!virtual||loading||deferred||rows.length<64||!list.firstElementChild?.dataset.key)return
    const last=list.lastElementChild
    if(start+rows.length<count&&list.scrollTop+list.clientHeight>last.offsetTop+last.offsetHeight+1){
      requestWindow(viewportAnchor(list,start,stride,count))
    }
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
      if(!restoreAnchor(list,anchor)){
        requestWindow(anchor)
        return
      }
    }else if(!follow){
      const previous=anchorRef.current
      if(!previous||previous.start!==start||!restoreAnchor(list,previous))list.scrollTop=top
    }
    lastScroll.current=list.scrollTop
    if(list.firstElementChild?.dataset.key){
      anchorRef.current={...viewportAnchor(list,start,stride,count),start}
      ensureCoverage(list)
    }else anchorRef.current=null
  },[start,virtual,stride,loading,layoutKey])
  useLayoutEffect(()=>{
    const list=ref.current
    if(loading||follow||!list.firstElementChild?.dataset.key)return
    const observer=new ResizeObserver(()=>{
      const previous=anchorRef.current
      if(previous?.start===start&&list.scrollTop===lastScroll.current)restoreAnchor(list,previous)
      if(dynamic&&virtual&&estimate?.key!==layoutKey){
        const last=list.lastElementChild
        const average=(last.offsetTop+last.offsetHeight-list.firstElementChild.offsetTop)/list.childElementCount
        if(average>=height)setEstimate({key:layoutKey,height:Math.round(average)})
      }
      ensureCoverage(list)
    })
    observer.observe(list)
    if(dynamic)for(const row of list.children)observer.observe(row)
    return ()=>observer.disconnect()
  },[rows,loading,layoutKey,estimate,follow,count,virtual,deferred,start])
  function scroll(event){
    const list=event.currentTarget
    const head=header?.current
    if(head&&head.scrollLeft!==list.scrollLeft)head.scrollLeft=list.scrollLeft
    const offset=list.scrollTop
    const direction=offset-lastScroll.current
    lastScroll.current=offset
    if(direction&&deferred)expandPage()
    if(!rows.length||!list.firstElementChild?.dataset.key)return
    const anchor=viewportAnchor(list,displayedStart,stride,count)
    anchorRef.current={...anchor,start:displayedStart}
    if(!virtual||!direction)return
    if(lastInput.current==='key'){lastInput.current='';return}
    cancelAnimationFrame(preload.current)
    const fast=Math.abs(direction)>list.clientHeight*.5
    if(loading){
      if(pending.current){
        pending.current.anchor=anchor
        if(anchor.index<start||anchor.index+Math.ceil(list.clientHeight/height)>start+pending.current.size)requestWindow(anchor,direction,fast)
      }
      return
    }
    const firstTop=list.firstElementChild.offsetTop
    const lastBottom=list.lastElementChild.offsetTop+list.lastElementChild.offsetHeight+deferred*height
    const viewportEnd=list.scrollTop+list.clientHeight
    const distance=direction<0?offset-firstTop:lastBottom-viewportEnd
    const runway=Math.min(list.clientHeight,(lastBottom-firstTop-list.clientHeight)*.38)
    if(direction<0?start===0:start+rows.length>=count)return
    if(distance<runway)requestWindow(anchor,direction,fast)
    else if(onPreload&&distance<2*list.clientHeight){
      const {next,size}=windowFor(anchor,direction)
      if(next!==start)preload.current=requestAnimationFrame(()=>onPreload(next,size,direction).catch(()=>{}))
    }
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
