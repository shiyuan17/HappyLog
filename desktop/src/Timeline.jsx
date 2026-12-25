import React,{useEffect,useState} from 'react'
import {Panel,copyToClipboard} from './Tools'
import {dateLabel} from './Ops'
import {keyOf} from './Events'
import {useT} from './i18n'

const invoke=window.__TAURI__.core.invoke
const summary=row=>(row?.message||row?.raw||'').slice(0,240)
const escapeCell=text=>text.replace(/\s+/g,' ').replace(/[\\|`*_[\]<>]/g,'\\$&')
function relative(delta){
  if(!delta)return 'T0'
  const sign=delta<0?'T-':'T+'
  const ms=Math.abs(delta)/1000
  if(ms<1000)return sign+ms+'ms'
  const seconds=Math.round(ms/100)/10
  if(seconds<60)return sign+seconds+'s'
  return sign+Math.floor(seconds/60)+'m '+Number((seconds%60).toFixed(1))+'s'
}

export default function Timeline({rows,origins,baselineRow,marks,markers,locate,close}){
  const translate=useT()
  const [bookmarks,load]=useState(null)
  const [status,notify]=useState('')
  const [page]=useState(()=>new Map(rows.map(row=>[keyOf(row),row])))
  useEffect(()=>{
    let cancelled=false
    async function read(){
      const entries=[]
      for(const [key,note] of Object.entries(marks)){
        if(cancelled)return
        const [id,line]=key.split('-').map(Number)
        let row=page.get(key)
        if(!row){
          try{row=(await invoke('context',{id,line,radius:0})).find(item=>keyOf(item)===key)}
          catch{row=null}
        }
        entries.push({id,line,note,stamp:row?.stamp,text:summary(row),failed:!row,type:'书签'})
      }
      if(!cancelled)load(entries)
    }
    read()
    return ()=>{cancelled=true}
  },[page,marks])
  const events=[
    ...(baselineRow?[{...baselineRow,type:'故障基准点',text:summary(baselineRow)}]:[]),
    ...(bookmarks??[]),
    ...markers.flatMap(marker=>Object.entries(marker.lines).map(([id,line])=>({
      id:Number(id),line,stamp:marker.stamp,note:marker.note,type:'复现标记'
    })))
  ].sort((left,right)=>(left.stamp??Infinity)-(right.stamp??Infinity))
  const zero=baselineRow?.stamp??events[0]?.stamp
  const nodes=events.map(item=>({...item,source:(origins[item.id]?.name??'#'+item.id)+':'+item.line,
    time:item.stamp==null?translate('无时间'):dateLabel(item.stamp),
    offset:item.stamp==null?'—':relative(item.stamp-zero),
    text:item.failed?translate('记录不可用'):item.text||'',type:translate(item.type)}))
  async function copy(){
    try{
      const entries=nodes.map(item=>[item.source,item.note||'',item.text])
      const safe=await invoke('mask_timeline',{entries})
      const header=['时间','相对偏移','来源:行号','类型','备注','摘要'].map(key=>translate(key))
      const lines=nodes.map((item,index)=>{
        const [source,note,text]=safe[index].map(escapeCell)
        return [item.time,item.offset,source,item.type,note,text]
      })
      const table=[header,header.map(()=>'---'),...lines].map(line=>'| '+line.join(' | ')+' |').join('\n')
      notify(await copyToClipboard('## '+translate('故障时间线')+'\n\n'+table)?'已复制':'复制失败')
    }catch{notify('复制失败')}
  }
  return <Panel wide title={translate('故障时间线')} close={close}><div className="ops-form">
    <div className="ops-inline">
      <button className="btn primary" disabled={!bookmarks||!nodes.length} onClick={copy}>{translate('复制为 Markdown 时间线')}</button>
      <span className="ops-scope">{translate('已启用脱敏，可能含备注文本，分享前请核对。')}</span>
      {status&&<span role="status">{translate(status)}</span>}
    </div>
    {!bookmarks?<p role="status">{translate('正在读取书签…')}</p>:!nodes.length?<p>{translate('设置故障时间、添加书签或复现标记后，在此查看时间线。')}</p>:
      nodes.map((item,index)=><button className="timeline-node" key={index} onClick={()=>locate(item)}>
        <strong>{item.offset}</strong>
        <span><time>{item.time}</time> · {item.type} · {item.source}
          {item.note&&<b>{item.note}</b>}
          {item.text&&<small>{item.text}</small>}
        </span>
      </button>)}
  </div></Panel>
}
