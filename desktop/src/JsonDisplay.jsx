import React,{useState} from 'react'
import {Paint} from './Highlights'
import {jsonDocument} from './jsonColumns'
import {copyToClipboard} from './Tools'

export function fieldTone(key,value){
  const field=key.toLowerCase().replace(/[_-]/g,'')
  if(value==null||value===''||value==='null')return 'json-null'
  if(/^(time|ts|@?timestamp|datetime)$/.test(field)&&/\d\d:\d\d|\d{10}/.test(value))return 'log-time'
  if(/^(method|requestmethod)$/.test(field))return 'log-method'
  if(/^(url|path|uri|route|target)$/.test(field))return 'log-path'
  if(/^(level|severity|loglevel)$/.test(field)&&/^(info|error|fatal|warn|debug|trace)$/i.test(value))return String(value).toUpperCase()
  if(/^(rootcause(type)?|exception(type)?|error(code)?|vendorcode|sqlstate)$/.test(field))return 'json-error'
  if(field==='id'&&/^\d+$/.test(value))return 'json-number'
  if(/^(trace(id)?|id|requestid|spanid|userid|correlationid|ip|clientip|remoteaddr)$/.test(field))return 'json-id'
  if(/^(status(code)?|httpstatus)$/.test(field)&&/^[2-5]\d\d$/.test(value))return ['http-ok','INFO','WARN','ERROR'][Math.floor(Number(value)/100)-2]
  if(/^(duration(ms)?|latencyms|elapsedms)$/.test(field)&&/^\d+(\.\d+)?(ms|s)?$/.test(value)){
    const duration=parseFloat(value)*(/[\d]s$/.test(value)?1000:1)
    return duration>=3000?'ERROR':duration>=1000?'WARN':''
  }
  if(/^(message|msg)$/.test(field))return 'json-message'
  return /^-?\d+(?:\.\d+)?$/.test(value)?'json-number':''
}

export function jsonTokens(text){
  const parts=[]
  let previous=0,field=''
  for(const match of text.matchAll(/"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\b(?:true|false|null)\b|[{}[\],:]/g)){
    const token=match[0],index=match.index
    if(index>previous)parts.push(text.slice(previous,index))
    previous=index+token.length
    const string=token.startsWith('"')
    if(string&&/^\s*:/.test(text.slice(previous))){
      field=token.slice(1,-1)
      parts.push(<span className="json-key" key={index}>{token}</span>)
    }else if(/^[{}[\],:]$/.test(token)){
      parts.push(token)
      if(token!==':')field=''
    }else{
      const value=string?token.slice(1,-1):token
      const tone=fieldTone(field,value)||(string?'json-string':token==='null'?'json-null':/true|false/.test(token)?'json-bool':'json-number')
      parts.push(<span key={index} className={tone}>{token}</span>)
      field=''
    }
  }
  return [...parts,text.slice(previous)]
}

function StackPreview({frames}){
  const [full,show]=useState(false)
  const [copied,copy]=useState(null)
  const business=frames.filter(frame=>!/^(?:at\s+)?(?:javax?\.|jdk\.|sun\.|org\.springframework\.)/.test(frame.trim()))
  const shown=full?frames:business.length?business:frames
  return <div className="summary-stack">
    <button onClick={()=>show(!full)}>{full?'只看关键帧':'查看完整堆栈'}</button>
    <button onClick={async()=>copy(await copyToClipboard(frames.join('\n')))}>{copied==null?'复制堆栈':copied?'已复制':'复制失败'}</button>
    <pre><Paint text={(full?shown:shown.slice(0,6)).join('\n')}/></pre>
  </div>
}

export const summaryDefaults=['rootCauseType','exceptionType','sqlState','vendorCode','status','duration','duration_ms','service','logger_name','traceId','requestId']
export default function JsonSummary({row,render,layout}){
  const [opened,toggle]=useState('')
  const doc=jsonDocument(row)??row.fields
  const text=doc.message??doc.msg??row.message??row.raw
  const message=typeof text==='string'?text:JSON.stringify(text)
  const stack=doc.stackFrames??doc.stack_trace??doc.stackTrace
  const frames=Array.isArray(stack)?stack:typeof stack==='string'?stack.split('\n'):null
  const important=layout.order.filter(key=>!layout.hidden.includes(key))
  const details=important.filter(key=>!['message','msg','timestamp','@timestamp','level','stackFrames','stack_trace','stackTrace'].includes(key)&&(Object.hasOwn(doc,key)||Object.hasOwn(row.fields,key)))
  const extra=Object.keys(doc).filter(key=>!details.includes(key)&&!['message','msg','level','timestamp','@timestamp','stackFrames','stack_trace','stackTrace'].includes(key))
  const select=key=>toggle(opened===key?'':key)
  return <div className="json-summary">
    <div className="summary-title"><time>{String(doc['@timestamp']??doc.timestamp??row.time??'')}</time>
      <b className={fieldTone('level',row.level)}>{row.level}</b>
      <span>{render(message,row.messageMarks??row.fieldMarks?.message,500)}</span>
    </div>
    <div className="summary-tags">
      {details.map(key=>{
        const item=Object.hasOwn(doc,key)?doc[key]:row.fields[key]
        const value=typeof item==='object'?JSON.stringify(item):String(item)
        const short=['logger_name','rootCauseType','exceptionType'].includes(key)?value.split('.').at(-1):value
        return <span key={key} title={key+': '+value} className={fieldTone(key,value)}>{short===value&&key+' '}{render(short,short===value?row.fieldMarks?.[key]:null,180)}</span>
      })}
      <span className="summary-actions" onClick={event=>event.stopPropagation()} onKeyDown={event=>event.stopPropagation()}>
        {!!frames?.length&&<button aria-expanded={opened==='stack'} onClick={()=>select('stack')}>调用堆栈 ({frames.length})</button>}
        {!!extra.length&&<button aria-expanded={opened==='extra'} onClick={()=>select('extra')}>其他字段 ({extra.length})</button>}
      </span>
    </div>
    {opened==='stack'&&frames&&<div onClick={event=>event.stopPropagation()} onKeyDown={event=>event.stopPropagation()}>
      <StackPreview frames={frames.map(item=>typeof item==='string'?item:JSON.stringify(item))}/>
    </div>}
    {opened==='extra'&&<div className="summary-stack">{extra.map(key=><div key={key}><span className="json-key">{key}: </span>{render(JSON.stringify(doc[key]),null,500)}</div>)}</div>}
  </div>
}
