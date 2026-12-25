import React,{useState} from 'react'
import {copyToClipboard} from './Tools'
import {FormattedPreview} from './FormattedPreview'
import {usePreview} from './usePreview'
import {useT} from './i18n'
import JsonTree from './JsonTree'

function base64(value){
  const bytes=Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')),char=>char.charCodeAt(0))
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes)
  if(!text.trim()||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text))throw Error()
  return text
}
function detect(value){
  try{
    if(!value||value.length>262144)return
    if(/^(?:\d{10}|\d{13}|\d{16})$/.test(value)){
      const date=new Date(Number(value)*10**(13-value.length))
      return ['Unix Epoch',date.toLocaleString()+'\n'+date.toISOString()]
    }
    if(/%[\da-f]{2}/i.test(value))return ['URL',decodeURIComponent(value)]
    if(/^[\w-]+\.[\w-]+\.[\w-]+$/.test(value)){
      const [header,payload]=value.split('.').slice(0,2).map(base64)
      const document='{"Header":'+header+',"Payload":'+payload+'}'
      JSON.parse(header)
      JSON.parse(payload)
      return ['JWT','Header\n'+header+'\nPayload\n'+payload,document]
    }
    if(/^[\w+/-]{2,}={0,2}$/.test(value))return ['Base64',base64(value)]
  }catch{}
}
export default function Decoder({value}){
  const result=React.useMemo(()=>detect(value?.trim()),[value])
  const [open,setOpen]=useState(false)
  return result?<details className="decoder" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>解码 {result[0]}</summary>
    {open&&<Decoded key={value} text={result[1]} document={result[2]}/>}
  </details>:null
}

function Decoded({text,document=text}){
  const translate=useT()
  const model=usePreview(document)
  const [formatted,format]=useState(false)
  const [copied,copy]=useState(null)
  return <>
    <small>{translate('解码内容可能包含敏感信息')}</small>
    <button onClick={async()=>copy(await copyToClipboard(text))}>{translate(copied==null?'复制解码结果':copied?'已复制':'复制失败')}</button>
    {model?.canTree&&<button aria-pressed={formatted} onClick={()=>format(!formatted)}>{translate(formatted?'查看解码文本':'继续格式化')}</button>}
    {formatted&&model?.canTree?<><FormattedPreview model={model} raw={document}/>
      <details><summary>{translate('字段')}</summary><JsonTree value={model.tree} readOnly/></details></>:<pre>{text}</pre>}
  </>
}
export function Stack({text,render,children}){
  const [expanded,set]=useState(false)
  const lines=text.split('\n')
  const frames=lines.flatMap((line,index)=>/^\s*(?:at\s+|Caused by:|File ".*", line |goroutine\s+|\.\.\. \d+ more|\S+\.go:\d+|\S+\.\S+\(.*\)$)/.test(line)?[index]:[])
  if(frames.length<4)return children
  const first=frames[0],last=frames.at(-1)
  let offset=0
  const encoder=new TextEncoder()
  return <div className="stack">{lines.map((line,index)=>{
    const start=offset
    offset+=encoder.encode(line).length+1
    const frame=index>=first&&index<=last
    const kind=/java\.|javax\.|sun\.|org\.springframework\.|node_modules|node:internal/.test(line)?'framework':'app'
    return <React.Fragment key={index}>
      {index===first&&<button className="btn" aria-expanded={expanded} onClick={()=>set(!expanded)}>{expanded?'收起堆栈':'展开堆栈 · '+(last-first+1)+' 行'}</button>}
      {(!frame||expanded)&&<span className={frame?'frame-'+kind:''}>{render(line,start,offset-1)}</span>}
    </React.Fragment>
  })}</div>
}
