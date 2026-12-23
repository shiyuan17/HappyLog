import React,{useState} from 'react'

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
      const [header,payload]=value.split('.').slice(0,2).map(part=>JSON.stringify(JSON.parse(base64(part)),null,2))
      return ['JWT','Header\n'+header+'\nPayload\n'+payload]
    }
    if(/^[\w+/-]{2,}={0,2}$/.test(value))return ['Base64',base64(value)]
  }catch{}
}
export default function Decoder({value}){
  const result=detect(value?.trim())
  return result?<details className="decoder"><summary>解码 {result[0]}</summary><pre>{result[1]}</pre></details>:null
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
