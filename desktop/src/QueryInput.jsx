import React,{useEffect,useLayoutEffect,useRef,useState} from 'react'
const invoke=window.__TAURI__.core.invoke
const pipes=['| stats count() by service | sort desc','| stats avg(duration), p95(duration), max(duration) by service | sort desc']
const operators=['=','!=','=~','!~','>','>=','<','<=','CONTAINS','ICONTAINS','PREFIX','LIKE','IN','EXISTS','MISSING']
const builtins=['service','level','message','trace','duration','status','kind','type','method','time','raw']

export function useValues(token,field,prefix){
  const [remote,setRemote]=useState(null)
  useEffect(()=>{
    setRemote(null)
    if(!field||!token)return
    let active=true
    const timer=setTimeout(async()=>{
      try{
        const data=await invoke('facet_values',{token,field,prefix,limit:50})
        const entries=Array.isArray(data)?data:data?.values
        if(active&&Array.isArray(entries))setRemote(entries)
      }catch{}
    },160)
    return ()=>{active=false;clearTimeout(timer)}
  },[token,field,prefix])
  return remote
}

export default function QueryInput({value,change,choices,result,knownFields=[],settled}){
  const input=useRef(null)
  const caret=useRef(null)
  useLayoutEffect(()=>{
    if(caret.current!=null)input.current.setSelectionRange(caret.current,caret.current)
    caret.current=null
  })
  const [cursor,move]=useState(0)
  const [open,show]=useState(false)
  const [selected,select]=useState(0)
  const [check,validate]=useState(null)
  const before=value.slice(0,cursor)
  const match=before.match(/([^\s(),|=!<>]+)\s*(?:!=|=(?!~)|IN\s*\((?:[^)]*,)?)\s*("[^"]*|[^\s(),"]*)$/i)
  const prefix=match?.[2]??before.match(/(?:\|\s*\w*|[^\s(),|]*)$/)[0]
  const base=before.slice(0,before.length-prefix.length)
  const field=match?.[1]
  const needle=prefix.replace(/^"/,'').toLowerCase()
  const remote=useValues(result?.token,field,needle)
  const fields=[...new Set([...builtins,...knownFields,...Object.keys(choices)])]
  const items=field?[...new Set([...(remote||[]).map(([name])=>name),...choices[field]||[]])]:
    /(?:^|\b(?:AND|OR|NOT|by)\s+|[(,])\s*$/i.test(base)?[...fields,'NOT',...pipes]:
    /(?:^|\b(?:AND|OR|NOT)\s+|\()\S+\s+$/i.test(base)?operators:['AND','OR','NOT',...pipes]
  const options=items.filter(item=>field?item.toLowerCase().includes(needle):item.toLowerCase().startsWith(needle))
  useEffect(()=>{
    validate(null)
    let active=true
    const timer=setTimeout(async()=>{
      try{
        const status=await invoke('validate_expression',{expression:value})
        if(active)validate(status)
      }catch{}
    },180)
    return ()=>{active=false;clearTimeout(timer)}
  },[value])
  function insert(item){
    const text=field?JSON.stringify(item):item==='IN'?'IN (':item+' '
    const next=base+text
    change(next+value.slice(cursor));move(next.length);select(0);show(!field&&!item.startsWith('|'))
    caret.current=next.length
  }
  function key(event){
    if(event.nativeEvent.isComposing)return
    if(event.key==='Escape'&&open){show(false);event.stopPropagation();event.preventDefault();return}
    if(!options.length)return
    if(['ArrowUp','ArrowDown'].includes(event.key)){
      event.preventDefault();show(true)
      select(index=>open?(index+(event.key==='ArrowDown'?1:-1)+options.length)%options.length:0)
    }else if(open&&['Tab','Enter'].includes(event.key)){
      event.preventDefault();insert(options[selected]??options[0])
    }
  }
  const chars=Array.from(value)
  return <div className="query-editor">
    <input ref={input} aria-label="条件表达式" value={value} onChange={event=>{change(event.target.value);move(event.target.selectionStart);show(true);select(0)}}
      onSelect={event=>move(event.target.selectionStart)} onFocus={()=>show(true)} onBlur={event=>{if(event.relatedTarget?.type!=='submit')show(false)}} onKeyDown={key} autoComplete="off" placeholder="service = report AND level IN (WARN, ERROR)"/>
    {check?.ok===false?<div role="alert">{chars.slice(0,check.start)}<mark>{chars.slice(check.start,check.end).join('')||'▏'}</mark>{chars.slice(check.end)} · {check.message}</div>:
      check?.ok&&value&&(settled&&result?.count===0&&result.missingFields?.length?
        <small className="unknown-field">本次扫描未识别字段 {result.missingFields.join('、')}，请检查字段名或解析规则</small>:
        <small>{check.has_pipeline?'管道聚合 · 保留原记录':'语法正确'}{settled&&result?.count!=null&&(result.count?' · 匹配 '+result.count+' 条':' · 当前条件无匹配记录')}</small>)}
    {open&&options.length>0&&<div role="listbox">{options.map((item,index)=><button type="button" role="option" key={item}
      ref={element=>{if(element&&selected===index)element.scrollIntoView({block:'nearest'})}} aria-selected={selected===index}
      onMouseDown={event=>event.preventDefault()} onClick={()=>insert(item)}>{item}</button>)}</div>}
  </div>
}

export function StatsTable({table}){
  const [order,sort]=useState({})
  const [notice,setNotice]=useState('')
  const rows=[...table.rows]
  const {index,desc}=order
  if(index!=null)rows.sort((left,right)=>{
    const first=left[index],second=right[index]
    const diff=typeof first==='number'&&typeof second==='number'?first-second:String(first).localeCompare(String(second),'zh',{numeric:true})
    return desc?-diff:diff
  })
  async function csv(copy){
    const content=[table.columns,...rows].map(row=>row.map(value=>'"'+String(value??'').replaceAll('"','""')+'"').join(',')).join('\r\n')
    if(copy){
      try{await navigator.clipboard.writeText(content);setNotice('已复制')}catch{setNotice('剪贴板不可用')}
    }else{
      const link=document.createElement('a')
      link.href=URL.createObjectURL(new Blob(['\ufeff',content],{type:'text/csv'}));link.download='HappyLog-stats.csv';link.click()
      setTimeout(()=>URL.revokeObjectURL(link.href),1000)
    }
  }
  return <details className="stats-table" open>
    <summary>管道聚合结果 · {table.groups} 组 {table.truncated?'（仅显示前 2000 组）':''}</summary>
    <button onClick={()=>csv(true)}>复制 CSV</button><button onClick={()=>csv(false)}>导出 CSV</button>{notice}
    <table><thead><tr>{table.columns.map((label,col)=><th key={col}><button onClick={()=>sort({index:col,desc:index===col&&!desc})}>{label}{col===index?(desc?' ↓':' ↑'):''}</button></th>)}</tr></thead>
    <tbody>{rows.map((row,pos)=><tr key={pos}>{row.map((value,col)=><td key={col}>{value??'—'}</td>)}</tr>)}</tbody></table>
  </details>
}
