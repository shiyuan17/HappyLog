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
      if(args.rawList&&Array.isArray(data?.rows??data)){
        for(const row of data.rows??data)if(row.detailIndex!=null)row.message=row.raw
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
      if(name===names.at(-1)||!/(?:unknown|not found|not registered|unsupported|未注册|不存在|unexpected (?:command|invoke))/i.test(String(reason)))throw reason
    }
  }
  throw Error('无法读取记录窗口')
}

export function createWindowQueue(){
  let active=null,queued=null,warming=false
  function run(job){
    active=job
    const finish=(callback,value)=>{
      if(active!==job)return
      clearTimeout(job.timer)
      active=null
      callback(value)
      const next=queued
      queued=null
      if(next)run(next)
    }
    job.timer=setTimeout(()=>finish(job.reject,Error('读取超时')),10000)
    Promise.resolve().then(job.read).then(data=>finish(job.resolve,data),err=>finish(job.reject,err))
  }
  function enqueue(read,warm=false){
    if(warm){
      if(active||warming)return Promise.resolve()
      warming=true
      return Promise.resolve().then(read).finally(()=>{warming=false})
    }
    return new Promise((resolve,reject)=>{
      const job={read,resolve,reject}
      if(!active)return run(job)
      queued?.resolve(null)
      queued=job
    })
  }
  enqueue.cancel=()=>{
    clearTimeout(active?.timer)
    active?.resolve(null)
    queued?.resolve(null)
    active=queued=null
  }
  return enqueue
}

export const bufferBudget=4*1024*1024
export function payloadBytes(value){
  if(typeof value==='string')return 16+value.length*2
  if(!value||typeof value!=='object')return 8
  let bytes=32
  for(const key in value)bytes+=16+key.length*2+payloadBytes(value[key])
  return bytes
}

export function createWindowBuffer(command,base,count){
  const pages=[]
  let ticket=0,lastStored=0
  const covers=(page,start,size)=>page.start<=start&&page.start+page.limit>=Math.min(count,start+size)
  const find=(start,size)=>pages.find(page=>covers(page,start,size))
  function peek(start,size){
    const page=find(start,size)
    if(!page)return null
    const offset=start-page.start
    return page.rows.slice(offset,offset+size)
  }
  async function load(start,size,direction,{fast,warm,ahead=64}){
    const cached=find(start,size)
    if(warm&&cached)return
    const exact=cached||fast||size+31>256
    const limit=exact?size:Math.min(256,Math.ceil((size+ahead)/32)*32)
    const back=direction<0?Math.max(0,limit-size-31):0
    const begin=exact?start:Math.max(0,Math.floor((start-back)/32)*32)
    const args={...base,start:begin,limit,buffered:true}
    const id=++ticket
    const data=await invokeWindow(command,args,cached)
    const page=Array.isArray(data)?{start:begin,rows:data}:data
    if(page!==cached&&id>lastStored){
      lastStored=id
      if(cached||pages.length&&String(pages[0].pageEpoch)!==String(page.pageEpoch))pages.length=0
      const bytes=page.pageEpoch&&payloadBytes(page.rows)
      if(bytes&&bytes<=bufferBudget){
        pages.unshift({...page,bytes,limit:page.rows.length})
        let used=pages.reduce((sum,item)=>sum+item.bytes,0)
        while(used>bufferBudget||pages.length>12)used-=pages.pop().bytes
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
  return {load,peek}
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

export default function VirtualList({ref,children,rows,start,count,compact,overview,marks,jump,onWindow,loading,preview,follow,header,deferred=0,expandPage,layoutKey,dynamic,onPreload,onCancel,...props}){
  const translate=useT()
  const height=compact?VIRTUAL_ROW_HEIGHT.compact:VIRTUAL_ROW_HEIGHT.comfortable
  const virtual=count>64&&!follow
  const pending=useRef(null)
  const position=useRef(null)
  const [slow,setSlow]=React.useState(false)
  useLayoutEffect(()=>{
    if(!loading){setSlow(false);return}
    const timer=setTimeout(()=>setSlow(true),1000)
    return ()=>clearTimeout(timer)
  },[loading])
  const displayedStart=loading&&!preview&&pending.current?.next===start?pending.current.from:start
  const [estimate,setEstimate]=React.useState(null)
  const anchorRef=useRef(null)
  const stride=Math.min(dynamic&&estimate?.key===layoutKey?estimate.height:height,16000000/Math.max(count,1))
  const top=virtual?Math.round(displayedStart*stride):0
  const bottom=virtual?Math.max(0,Math.round((count-displayedStart-rows.length)*stride))+deferred*height:0
  const lastScroll=useRef(0)
  const lastFrame=useRef(0)
  const lastTime=useRef(0)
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
  function requestWindow(anchor,direction=1,fast=false,ahead){
    const {next,size}=windowFor(anchor,direction)
    if(next===start&&(loading||size<=Math.max(64,rows.length)||pending.current?.size===size))return
    const list=ref.current
    pending.current={from:pending.current?.from??displayedStart,next,size,anchor,back:pending.current?.back??lastFrame.current,maxScroll:list.scrollHeight-list.clientHeight}
    lastScroll.current=list.scrollTop
    holdFrame(list,anchor)
    onWindow(next,size,direction,fast,ahead)
  }
  function holdFrame(list,anchor){
    const first=list.firstElementChild
    const last=list.lastElementChild
    if(!first?.dataset.key)return
    const offset=list.scrollTop
    const end=last.offsetTop+last.offsetHeight
    const maxTop=Math.max(first.offsetTop,end-list.clientHeight)
    if(offset>=first.offsetTop&&offset<=maxTop)lastFrame.current=offset
    const shift=offset-Math.max(first.offsetTop,Math.min(lastFrame.current,maxTop))
    if(shift)list.style.setProperty('--frame-offset',shift+'px')
    else list.style.removeProperty('--frame-offset')
    list.toggleAttribute('data-held',!!shift)
    const index=anchor.index+1
    position.current.textContent=translate('目标位置')+' · '+index.toLocaleString()+' / '+count.toLocaleString()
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
    const gap=list.scrollTop+list.clientHeight-last.offsetTop-last.offsetHeight
    if(start+rows.length<count&&gap>1){
      requestWindow(viewportAnchor(list,start,stride,count),1,gap>list.clientHeight*.5)
    }
  }
  useLayoutEffect(()=>{
    const list=ref.current
    const request=pending.current
    if(request?.next===start&&loading&&virtual){
      if(preview)restoreAnchor(list,request.anchor)
      holdFrame(list,request.anchor)
      return
    }
    list.removeAttribute('data-held')
    list.style.removeProperty('--frame-offset')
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
    }else if(request?.from===start&&!follow){
      list.scrollTop=request.back
    }else if(!follow){
      const previous=anchorRef.current
      if(!previous||previous.start!==start||!restoreAnchor(list,previous))list.scrollTop=top
    }
    lastScroll.current=list.scrollTop
    lastFrame.current=list.scrollTop
    if(list.firstElementChild?.dataset.key){
      anchorRef.current={...viewportAnchor(list,start,stride,count),start}
      ensureCoverage(list)
    }else anchorRef.current=null
  },[start,virtual,stride,loading,layoutKey,preview])
  useLayoutEffect(()=>{
    const list=ref.current
    if(loading||follow||!list.firstElementChild?.dataset.key)return
    const observer=new ResizeObserver(()=>{
      const previous=anchorRef.current
      if(previous?.start===start&&list.scrollTop===lastScroll.current)restoreAnchor(list,previous)
      if(dynamic&&virtual){
        const last=list.lastElementChild
        const average=(last.offsetTop+last.offsetHeight-list.firstElementChild.offsetTop)/list.childElementCount
        const current=estimate?.key===layoutKey?estimate.height:null
        if(average>=height&&(!current||Math.abs(average-current)>current*.2&&estimate.start!==start)){
          setEstimate({key:layoutKey,start,height:Math.round(current?current*.75+average*.25:average)})
        }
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
    const now=performance.now()
    const speed=Math.abs(direction)/Math.max(8,now-lastTime.current)
    lastTime.current=now
    const screens=Math.min(5,2+Math.floor(speed*150/list.clientHeight))
    const ahead=Math.ceil(list.clientHeight/height)*screens
    if(loading){
      if(pending.current){
        pending.current.anchor=anchor
        holdFrame(list,anchor)
        if(anchor.index<start||anchor.index+Math.ceil(list.clientHeight/height)>start+pending.current.size)requestWindow(anchor,direction,fast,ahead)
      }
      return
    }
    const firstTop=list.firstElementChild.offsetTop
    const lastBottom=list.lastElementChild.offsetTop+list.lastElementChild.offsetHeight+deferred*height
    const viewportEnd=list.scrollTop+list.clientHeight
    const distance=direction<0?offset-firstTop:lastBottom-viewportEnd
    if(offset>=firstTop&&viewportEnd<=lastBottom)lastFrame.current=offset
    const runway=Math.min(list.clientHeight,(lastBottom-firstTop-list.clientHeight)*.38)
    if(direction<0?start===0:start+rows.length>=count)return
    if(distance<runway)requestWindow(anchor,direction,fast,ahead)
    else if(onPreload&&distance<screens*list.clientHeight){
      const {next,size}=windowFor(anchor,direction)
      if(next!==start)preload.current=requestAnimationFrame(()=>onPreload(next,size,direction,ahead).catch(()=>{}))
    }
  }
  return <div className="virtual-shell">
    <div {...props} ref={ref} data-virtual-list="true" aria-rowcount={count} aria-busy={loading}
      onFocusCapture={event=>{
        const list=event.currentTarget
        const row=event.target.closest('[data-key]')
        if(row&&(row.offsetTop<list.scrollTop||row.offsetTop+row.offsetHeight>list.scrollTop+list.clientHeight))lastInput.current='key'
      }}
      onKeyDownCapture={event=>{
        if(loading&&['Enter',' ','ArrowUp','ArrowDown'].includes(event.key)){
          event.preventDefault()
          event.stopPropagation()
          return
        }
        lastInput.current='key'
      }} onWheelCapture={()=>{lastInput.current='wheel'}}
      onClickCapture={event=>{if(loading){event.preventDefault();event.stopPropagation()}}}
      onContextMenuCapture={event=>{if(loading){event.preventDefault();event.stopPropagation()}}}
      onPointerDownCapture={()=>{lastInput.current='pointer'}}
      data-before={top} data-after={bottom}
      style={typedSpacers?undefined:{'--before':top+'px','--after':bottom+'px'}} onScroll={scroll}>{children}</div>

    <div className="scroll-position" hidden={!loading||!pending.current||!slow}>
      <span ref={position}/>{onCancel&&<button onClick={onCancel}>{translate('取消定位')}</button>}
    </div>
    {overview&&<Overview {...{count,rows,marks,jump}} start={displayedStart}/>}
  </div>
}
