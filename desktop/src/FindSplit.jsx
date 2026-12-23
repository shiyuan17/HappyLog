import React,{useEffect,useState,useRef} from 'react'
import {invokeWindow} from './VirtualList'

export default function FindSplit({rows,marks,result,hits,close,onSelect}){
  const [bookmarks,choose]=useState(!hits)
  const [height,resize]=useState(160)
  const drag=useRef()
  const [offset,setOffset]=useState(0)
  const [page,setPage]=useState(null)
  const [error,fail]=useState('')
  const marked=Object.entries(marks)
  const pins=bookmarks&&marked.length||!hits
  useEffect(()=>{
    if(pins)return
    let disposed=false
    setPage(null);fail('')
    invokeWindow('query_window',{token:result.token,start:0,limit:64,hit:offset}).then(data=>{
      if(disposed)return
      const found=data.rows.slice(data.focus??0).filter(row=>row.matched)
      setPage(found.length?found:data.focus!=null?[data.rows[data.focus]]:[])
    }).catch(reason=>{if(!disposed)fail(String(reason))})
    return ()=>{disposed=true}
  },[pins,result?.token,offset])
  const entries=pins?marked.map(([key,note])=>{
    const [id,line]=key.split('-').map(Number)
    return {...(rows.find(row=>row.id===id&&row.line===line)||{id,line}),note}
  }):page??rows.filter(row=>row.matched)
  return <section className="find-split" aria-label="命中与书签分屏面板" style={{height}}>
    <div role="separator" aria-label="调整分屏高度" tabIndex={0}
      onPointerDown={event=>{drag.current=event.clientY+height;event.currentTarget.setPointerCapture(event.pointerId)}}
      onPointerMove={event=>{if(drag.current)resize(Math.min(420,Math.max(92,drag.current-event.clientY)))}}
      onLostPointerCapture={()=>{drag.current=null}}/>
    <header><button disabled={!hits} aria-pressed={!pins} onClick={()=>choose(false)}>命中 ({hits})</button>
      <button disabled={!marked.length} aria-pressed={!!pins} onClick={()=>choose(true)}>书签 ({marked.length})</button>
      {!pins&&<><button disabled={!offset} onClick={()=>setOffset(0)}>首批</button>
        <button disabled={!entries.length||offset+entries.length>=hits} onClick={()=>setOffset(offset+entries.length)}>下一批</button></>}
      <button className="push" onClick={close}>收起</button></header>
    <div>{error||entries.map(row=><button key={row.id+'-'+row.line} onClick={()=>onSelect(row)}>
      <span>#{row.line}</span> <time>{row.time||'—'}</time> <em>{row.note||row.message||row.raw||'来源 '+row.id}</em>
    </button>)}</div>
  </section>
}
