import {useState,useMemo,useEffect} from 'react'
import {asyncThreshold,previewDocument} from './previewModel.js'
import {maxInput} from './xmlPreview.js'

const queue=new Set()
let current=null

function runNext(){
  if(current||!queue.size)return
  const task=queue.values().next().value
  queue.delete(task)
  current=task
  const finish=model=>{
    if(current!==task)return
    clearTimeout(task.timer)
    task.worker?.terminate()
    current=null
    if(!task.cancelled)task.done(model??{kind:'text',display:task.raw,fallbackReason:'worker'})
    runNext()
  }
  task.cancel=()=>{task.cancelled=true;finish()}
  try{
    const worker=new Worker(new URL('./preview.worker.js',import.meta.url),{type:'module'})
    task.worker=worker
    worker.onmessage=event=>finish(event.data)
    worker.onerror=()=>finish()
    worker.onmessageerror=()=>finish()
    task.timer=setTimeout(()=>finish(),5000)
    worker.postMessage({raw:task.raw,hint:task.hint})
  }catch{finish()}
}

export function usePreview(raw,hint){
  const request=useMemo(()=>({raw,hint}),[raw,hint])
  const [ready,setReady]=useState(null)
  const background=raw?.length>asyncThreshold&&raw.length<=maxInput
  const local=useMemo(()=>raw==null||background?null:previewDocument(raw,hint),[raw,hint,background])
  useEffect(()=>{
    if(!background)return
    const task={...request,done:model=>setReady({request,model})}
    queue.add(task)
    runNext()
    return ()=>{queue.delete(task);task.cancel?.()}
  },[request,background])
  return local??(ready?.request===request?ready.model:null)
}
