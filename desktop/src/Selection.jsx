import React,{useLayoutEffect,useRef,useState} from 'react'
import {invokeWindow} from './VirtualList'
import {copyToClipboard} from './Tools'
import {jsonCell,jsonDocument} from './jsonColumns'
import {cellValue,keyOf} from './Events'

function merge(ranges,from,to){
  const merged=[]
  for(const [begin,end] of [...ranges,[from,to]].sort((left,right)=>left[0]-right[0])){
    const last=merged.at(-1)
    if(last&&last[1]>=begin)last[1]=Math.max(last[1],end)
    else merged.push([begin,end])
  }
  return merged
}
function contains(ranges,index){
  return ranges.some(([begin,end])=>begin<=index&&index<end)
}
function toggle(ranges,index){
  if(!contains(ranges,index))return merge(ranges,index,index+1)
  return ranges.flatMap(([begin,end])=>index<begin||index>=end?[[begin,end]]:
    [[begin,index],[index+1,end]].filter(([left,right])=>left<right))
}
function format(row,kind,fields,json){
  if(kind==='raw')return row.raw
  if(kind==='json')return jsonDocument(row)?row.raw.trim():JSON.stringify({raw:row.raw,fields:row.fields})
  return fields.map(([key])=>{
    const value=json?jsonCell(row,key):key==='request'?[row.fields.method,row.fields.path||row.message].filter(Boolean).join(' '):cellValue(row,key)
    return String(value??'').replace(/[\t\r\n]+/g,' ')
  }).join('\t')
}
export function useSelection({rows,start,count,result,subset,revision,chronological,fields,json,origins,notify,marks,updateMarks,search}){
  const scope=JSON.stringify([revision,result?.selectionToken??result?.token??'unfiltered',result?.generation??'',count,chronological,subset.map(file=>[file.id,file.live?.evicted])])
  const [selection,set]=useState(null)
  const [busy,setBusy]=useState(false)
  const task=useRef(null)
  const current=selection?.scope===scope?selection:null
  const ranges=current?.ranges
  const total=ranges?.reduce((sum,[begin,end])=>sum+end-begin,0)??0
  useLayoutEffect(()=>{
    setBusy(false)
    return ()=>{task.current=null}
  },[current])
  function single(anchor){
    set(anchor==null?null:{scope,anchor})
  }
  function extend(index,origin,add=false){
    const anchor=current?.anchor??origin
    set({scope,anchor,ranges:merge(add?(ranges??[]):[],Math.min(index,anchor),Math.max(index,anchor)+1)})
  }
  function change(index){
    const anchor=current?.anchor
    const next=toggle(ranges??(anchor==null?[]:[[anchor,anchor+1]]),index)
    set(next.length?{scope,anchor:index,ranges:next}:null)
    return !!next.length
  }
  async function apply(kind){
    if(task.current||!total)return
    if(total>10000){notify('超过 10,000 条，请缩小选区或使用导出');return}
    const ticket={}
    task.current=ticket
    setBusy(true)
    const keys=[],lines=[]
    let size=0
    try{
      for(const [begin,end] of ranges){
        for(let offset=begin;offset<end;){
          const limit=Math.min(64,end-offset)
          const page=result?(await invokeWindow('query_window',{token:result.token,start:offset,limit,hit:null})).rows:
            await invokeWindow('view_window',{ids:subset.map(file=>file.id),start:offset,limit,chronological})
          if(task.current!==ticket)return
          if(page.length<limit)throw Error('选区已变化，请重新选择')
          for(const row of page.slice(0,limit)){
            if(['add','remove','only'].includes(kind))keys.push([row.id,row.line])
            else{
              const line=format({...row,_origin:origins?.[row.id]?.name},kind,fields,json)
              size+=line.length
              if(size>8000000)throw Error('内容过大，请使用导出')
              lines.push(line)
            }
          }
          offset+=limit
        }
      }
      if(kind==='only')search.submit({...search.applied,pins:keys,selectionOnly:true})
      else if(keys.length){
        const next={...marks}
        for(const [id,line] of keys){
          const key=keyOf({id,line})
          if(kind==='add')next[key]??=''
          else delete next[key]
        }
        updateMarks(next)
        notify(kind==='add'?'已添加书签':'已移除书签')
      }else{
        if(kind==='columns')lines.unshift(fields.map(([key])=>key).join('\t'))
        notify(await copyToClipboard(lines.join('\n'))?'已复制 '+total+' 条':'复制失败')
      }
    }catch(reason){notify(String(reason))}
    finally{if(task.current===ticket){task.current=null;setBusy(false)}}
  }
  const local=ranges?rows.filter((row,index)=>contains(ranges,start+index)):[]
  const times=local.map(row=>row.stamp).filter(value=>value!=null)
  const stats=total&&local.length===total?'错误 '+local.filter(row=>['ERROR','FATAL'].includes(row.level)).length+
    (times.length>1?' · 跨度 '+((Math.max(...times)-Math.min(...times))/1000).toLocaleString()+' ms':''):''
  return {ranges,total,stats,single,extend,change,apply,busy,has:index=>contains(ranges??[],index),
    all:()=>set({scope,anchor:0,ranges:[[0,count]]})}
}

export function SelectionBar({selection,exportRows,clear}){
  const {total,stats,busy,apply}=selection
  return <div className="selection-bar" role="toolbar" aria-label="批量操作">
    <strong>已选 {total.toLocaleString()} 条</strong>
    {stats&&<small>{stats}</small>}
    <button disabled={busy} onClick={()=>apply('raw')}>{busy?'处理中…':'复制原文'}</button>
    <select aria-label="批量操作选项" value="" disabled={busy} onChange={event=>apply(event.target.value)}>
      <option value="" disabled>更多操作</option>
      <option value="json">复制 JSON</option><option value="columns">复制表格列</option>
      <option value="add">添加书签</option><option value="remove">移除书签</option>
      <option value="only">仅看选中</option>
    </select>
    <button onClick={exportRows}>导出选中</button>
    <button onClick={clear} title="取消选择 (Esc)">取消选择</button>
  </div>
}
