import React,{useState} from 'react'
import {copyToClipboard} from './Tools'
import {Paint} from './Highlights'
import {EmbeddedXml} from './FormattedPreview'
import {parseXml} from './xmlPreview'

function element(node,depth=0){
  if(depth>64)throw Error()
  const values=Object.create(null)
  for(const attr of node.attributes)values['@'+attr.name]=attr.value
  for(const child of node.children){
    const key=child.nodeName,value=element(child,depth+1)
    if(Array.isArray(values[key]))values[key].push(value)
    else if(Object.hasOwn(values,key))values[key]=[values[key],value]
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
    const xml=parseXml(raw)
    return xml?{[xml.root.nodeName]:element(xml.root)}:null
  }catch{return null}
}
function Node({name,value,path,depth,max,filter,addColumn,query,fields}){
  const [open,toggle]=useState(!!query||depth<max)
  const [limit,show]=useState(100)
  const [nested,parse]=useState(false)
  const [copied,setCopied]=useState(false)
  const xml=React.useMemo(()=>parseXml(value),[value])
  const inner=typeof value==='string'&&/^\s*[\[{]/.test(value)&&parseTree(value)
  const shown=nested?inner:value
  const object=shown!==null&&typeof shown==='object'
  const entries=object?Object.entries(shown):[]
  const matching=query?entries.filter(([key,item])=>key.toLowerCase().includes(query)||JSON.stringify(item).toLowerCase().includes(query)):entries
  const field=path.replace(/^\$\.?/,'')
  const searchable=field&&(!fields||Object.hasOwn(fields,field))
  return <li>
    <div className="tree-row" tabIndex={0}>
      {object?<button aria-expanded={open} onClick={()=>toggle(!open)}>{open?'▾':'▸'} {name} ({entries.length})</button>
        :xml?<EmbeddedXml xml={xml} label={<span className="json-key">{name}: </span>} initiallyOpen={depth===1&&xml.text.length>16384}/>
        :<span><span className="json-key">{name}</span>: <Paint text={JSON.stringify(value)}/></span>}
      {inner&&<button onClick={()=>{parse(!nested);toggle(true)}}>{nested?'查看原字符串':'解析内嵌 JSON'}</button>}
      {filter&&<span className="node-actions">
        <button title={path} onClick={async()=>setCopied(await copyToClipboard(path)&&'path')}>{copied==='path'?'已复制':'复制路径'}</button>
        <button onClick={async()=>setCopied(await copyToClipboard(typeof value==='string'?value:JSON.stringify(value))&&'value')}>{copied==='value'?'已复制':'复制值'}</button>
        {searchable&&addColumn&&<button onClick={()=>addColumn(field)}>加入表格</button>}
        {searchable&&['include','exclude'].map((action,index)=><button key={action} onClick={()=>filter(action,field,typeof value==='object'?JSON.stringify(value):String(value))}>{index?'排除筛选':'包含筛选'}</button>)}
      </span>}
    </div>
    {object&&open&&depth<96&&<ul>{matching.slice(0,limit).map(([key,item])=><Node key={key} value={item} name={key} path={path+(Array.isArray(shown)?'['+key+']':'.'+key)} depth={depth+1} max={max} filter={filter} addColumn={addColumn} fields={fields} query={query&&key.toLowerCase().includes(query)?'':query}/>)}
      {matching.length>limit&&<li><button onClick={()=>show(limit+100)}>加载更多 ({matching.length-limit})</button></li>}</ul>}
  </li>
}
export default function JsonTree({value,filter,addColumn,fields}){
  const [query,search]=useState('')
  const [state,set]=useState({max:2,id:0})
  return <div className="json-tree">
    <input type="search" aria-label="搜索树形字段或值" placeholder="搜索字段或值" value={query} onChange={event=>search(event.target.value)}/>
    <button onClick={()=>set({max:Infinity,id:state.id+1})}>展开全部</button>
    <button onClick={()=>set({max:2,id:state.id+1})}>折叠至第 2 层</button>
    <ul><Node key={state.id+':'+query} name="$" path="$" value={value} depth={0} max={state.max} filter={filter} addColumn={addColumn} fields={fields} query={query.trim().toLowerCase()}/></ul>
  </div>
}
