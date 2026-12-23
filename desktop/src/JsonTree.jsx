import React,{useState} from 'react'
import {copyToClipboard} from './Tools'
import {Paint} from './Highlights'

function element(node,depth=0){
  if(depth>64)throw Error()
  const values=Object.create(null)
  for(const attr of node.attributes)values['@'+attr.name]=attr.value
  for(const child of node.children){
    const key=child.nodeName,value=element(child,depth+1)
    if(Object.hasOwn(values,key))values[key]=[...[values[key]].flat(),value]
    else values[key]=value
  }
  const text=Array.from(node.childNodes).filter(item=>[3,4].includes(item.nodeType)).map(item=>item.textContent).join('').trim()
  if(!Object.keys(values).length)return text
  if(text)values['#text']=text
  return values
}
export function parseTree(raw){
  try{
    if(/^\s*[\[{]/.test(raw))return JSON.parse(raw)
    if(!/^\s*</.test(raw)||/<!DOCTYPE/i.test(raw))return null
    const doc=new DOMParser().parseFromString(raw,'application/xml')
    if(doc.querySelector('parsererror'))return null
    return {[doc.documentElement.nodeName]:element(doc.documentElement)}
  }catch{return null}
}
function Node({name,value,path,depth,max,filter}){
  const [open,toggle]=useState(depth<max)
  const [nested,parse]=useState(false)
  const [copied,setCopied]=useState(false)
  const inner=typeof value==='string'&&/^\s*[\[{]/.test(value)&&parseTree(value)
  const shown=nested?inner:value
  const object=shown!==null&&typeof shown==='object'
  const entries=object?Object.entries(shown):[]
  const field=path.slice(2)
  return <li>
    <div className="tree-row" tabIndex={0}>
      {object?<button aria-expanded={open} onClick={()=>toggle(!open)}>{open?'▾':'▸'} {name} ({entries.length})</button>:<span>{name}: <Paint text={JSON.stringify(value)}/></span>}
      {inner&&<button onClick={()=>{parse(!nested);toggle(true)}}>{nested?'查看原字符串':'解析内嵌 JSON'}</button>}
      {filter&&<span className="node-actions">
        <button title={path} onClick={async()=>setCopied(await copyToClipboard(path))}>{copied?'已复制':'复制路径'}</button>
        {field&&['include','exclude'].map((action,index)=><button key={action} onClick={()=>filter(action,field,typeof value==='object'?JSON.stringify(value):String(value))}>{index?'排除筛选':'包含筛选'}</button>)}
      </span>}
    </div>
    {object&&open&&depth<96&&<ul>{entries.map(([key,item])=><Node key={key} value={item} name={key} path={path+(Array.isArray(shown)?'['+key+']':'.'+key)} depth={depth+1} max={max} filter={filter}/>)}</ul>}
  </li>
}
export default function JsonTree({value,filter}){
  const [state,set]=useState({max:2,id:0})
  return <div className="json-tree">
    <button onClick={()=>set({max:Infinity,id:state.id+1})}>展开全部</button>
    <button onClick={()=>set({max:2,id:state.id+1})}>折叠至第 2 层</button>
    <ul><Node key={state.id} name="$" path="$" value={value} depth={0} max={state.max} filter={filter}/></ul>
  </div>
}
