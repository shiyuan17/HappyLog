import {maxInput,maxOutput,parseXml,overLimit} from './xmlPreview.js'

export const pageLines=200
export const asyncThreshold=16384
export const treeThreshold=65536

export function formatName(hint){
  const name=String(hint||'').toLowerCase().replace(/^\./,'')
  if(['json','jsonl','ndjson','array'].includes(name))return 'json'
  if(['xml','evtx'].includes(name))return 'xml'
  if(['markdown','md'].includes(name))return 'markdown'
  return ['sql','csv','tsv','logfmt'].includes(name)?name:''
}

export function formatHint(file){
  return formatName(file?.rule?.format)||formatName(file?.name?.split('.').pop())
}

export const kvPattern=/(^|\s)([\w.-]+)=("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s'"]+)(?=\s|$)/g
export const sqlPattern=/--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|\\.|[^'\\])*'|"(?:""|\\.|[^"\\])*"|`(?:``|[^`])*`|\[[^\]]*\]|[:@]\w+|\$\d+|\?|[\w$]+|[^\s]/g
export const sqlKeyword=/^(?:select|from|where|join|left|right|full|cross|inner|outer|group|order|by|limit|offset|insert|update|delete|into|values|set|and|or|not|null|as|on|having|union|all|distinct|returning|with)$/i

function sqlStatements(text){
  if(/\$[a-z_]*\$|#/i.test(text))return null
  const statements=[]
  let previous='',offset=0,depth=0,statement=''
  for(const {index,0:token} of text.matchAll(sqlPattern)){
    if(token.startsWith('/*')&&token.includes('/*',2))return null
    if(token==='(')depth++
    if(token===')'&&--depth<0)return null
    if(['"',"'","`","["].includes(token)||text.startsWith('/*',index)&&token==='/')return null
    const space=text.slice(offset,index)
    const clause=/^(?:from|where|group|order|having|limit|offset|returning|values|set|union|left|inner|outer|right|full|cross|join)$/i
    const joinPair=/^(?:join|outer)$/i.test(token)&&/^(left|inner|outer|right|full|cross)$/i.test(previous)
    statement+=depth===0&&statement&&space&&clause.test(token)&&!joinPair?'\n':space
    statement+=token
    previous=token
    offset=index+token.length
    if(token===';'&&!depth){
      statements.push(statement.trim())
      statement=''
    }
  }
  if(depth)return null
  if(statement.trim())statements.push(statement.trim())
  return statements
}

function delimited(text,delimiter){
  const rows=[],issues=[]
  let row=[],value='',quoted=false,closed=false,line=1,start=1
  for(let index=0;index<=text.length;index++){
    const char=text[index]
    if(quoted){
      if(char==null)return {error:{line:start,column:row.length+1}}
      if(char==='"'){
        if(text[index+1]==='"'){value+='"';index++}
        else {quoted=false;closed=true}
      }else{
        if(char==='\n')line++
        value+=char
      }
    }else if(char===delimiter||char==='\r'||char==='\n'||char==null){
      if(char==null&&!row.length&&!value&&!closed)break
      row.push(value)
      value=''
      closed=false
      if(char===delimiter)continue
      if(rows.length&&row.length!==rows[0].values.length)issues.push(start)
      rows.push({line:start,values:row})
      if(char==='\r'&&text[index+1]==='\n')index++
      row=[]
      start=++line
    }else if(closed||char==='"'&&value)return {error:{line,column:row.length+1}}
    else if(char==='"')quoted=true
    else value+=char
    if(row.length>=256||rows.length>=10000)return {tooLarge:true}
  }
  return {rows,issues}
}

export function previewDocument(raw,hint){
  const size=raw.length
  const format=formatName(hint)
  const base={size,kind:'text',confidence:'none',canTree:false,fallbackReason:null,display:raw}
  const result=(kind,data={})=>({...base,kind,confidence:kind===format?'explicit':'detected',...data})
  if(overLimit(raw,maxInput))return {...base,fallbackReason:'size'}
  if(raw.includes('\x1b['))return result('ansi')
  const text=raw.trim()
  if(!text)return base
  if(format==='csv'||format==='tsv'){
    const table=delimited(raw,format==='csv'?',':'\t')
    if(table.tooLarge)return {...base,fallbackReason:'size'}
    return result(format,{...table,fallbackReason:table.error?'quotes':null})
  }
  const payload=jsonPayload(raw)
  if(payload){
    const {header,body,value}=payload
    const formatted=indentJson(body)
    if(formatted===null)return {...base,fallbackReason:'size'}
    const display=header.trimEnd()+(header?'\n':'')+formatted
    if(overLimit(display,maxOutput))return {...base,fallbackReason:'size'}
    return result('json',{payload,display,tree:value,canTree:true})
  }
  if(text.startsWith('<')||format==='xml'){
    const xml=parseXml(text)
    return xml?result('xml',{...xml,canTree:true}):{...base,fallbackReason:'xml'}
  }
  if(format==='json')return {...base,fallbackReason:'json'}
  if(format==='markdown'||/^#{1,6}\s+\S|^```[\w-]*\s*$[\s\S]*^```\s*$|^\s*\|.+\|\r?\n\s*\|\s*:?-{3,}|^\s*[-*+] \[[ xX]\] /m.test(text))return result('markdown')
  const sqlStart=/(?:^|\b(?:sql\s*[:=]|statement:)\s*)(?=(?:select|insert\s+into|update|delete\s+from|with)\s+\S)/i.exec(text)
  if(format==='sql'||sqlStart){
    const start=sqlStart?sqlStart.index+sqlStart[0].length:0
    const statements=sqlStatements(text.slice(start))
    if(!statements?.length)return {...base,fallbackReason:'sql'}
    const prefix=text.slice(0,start).trimEnd()
    const display=statements.length===1&&/[\r\n]/.test(text.slice(start))
      ?raw:[prefix,...statements].filter(Boolean).join('\n')
    return result('sql',{prefix,statements,display})
  }
  if(raw.includes('=')){
    const seen=new Set(),duplicates=new Set()
    let count=0
    for(const [,space,key] of raw.matchAll(kvPattern)){
      if(seen.has(key))duplicates.add(key)
      seen.add(key)
      count++
    }
    if(count>=2||count&&format==='logfmt')return result('logfmt',{duplicates:[...duplicates]})
  }
  return base
}

export function jsonPayload(raw){
  if(!/[}\]]\s*$/.test(raw))return null
  const trimmed=raw.trimStart()
  if(trimmed.startsWith('{')||trimmed.startsWith('[')){
    try{return {header:'',body:raw,value:JSON.parse(raw)}}catch{}
  }
  const match=/[:=\s](?=\{\s*["}]|\[\s*[\[{"\d\]tfn-])/.exec(raw)
  if(!match)return null
  const start=match.index+match[0].length
  const body=raw.slice(start)
  try{return {header:raw.slice(0,start),body,value:JSON.parse(body)}}catch{return null}
}

export const embeddedStart=/"(?:\s|\\[nrt]|\\u00(?:20|09|0a|0d))*(?:[\[{<]|\\u00(?:3c|5b|7b))/i

export function decodeContainer(token,includeXml=false){
  if(token.search(embeddedStart)!==0)return null
  try{
    const text=JSON.parse(token)
    if(token.length<=262144&&/^\s*[\[{]/.test(text)){
      const value=JSON.parse(text)
      return {text,count:Object.keys(value).length,array:Array.isArray(value)}
    }
    return includeXml&&/^\s*</.test(text)?{text,xml:true}:null
  }catch{return null}
}

export function indentJson(raw){
  let depth=0,previous='',display=''
  const indent=()=>'\n'+'  '.repeat(depth)
  for(const [token] of raw.matchAll(/"(?:\\.|[^"\\])*"|[{}[\],:]|[^\s{}[\],:"]+/g)){
    const closing=token==='}'||token===']'
    const opened=previous==='{'||previous==='['
    if(closing)depth--
    if((closing!==opened)||previous===',')display+=indent()
    if(token==='{'||token==='[')depth++
    if(depth>64||display.length>maxOutput)return null
    display+=token===':'?': ':token
    previous=token
  }
  return overLimit(display,maxOutput)?null:display
}

export function formattedPayload({header,body},depth=0){
  const display=indentJson(body)
  if(display===null)return header+body
  let size=display.length
  const expanded=depth>=3?display:display.replace(/"(?:\\.|[^"\\])*"/g,(token,index)=>{
    const inner=decodeContainer(token)
    if(!inner||/^\s*:/.test(display.slice(index+token.length)))return token
    const indent=display.slice(display.lastIndexOf('\n',index)+1,index).match(/^ */)[0]
    const nested=formattedPayload({header:'',body:inner.text},depth+1)
    size+=nested.length-token.length+(nested.split('\n').length-1)*indent.length
    return size>maxOutput?token:nested.replaceAll('\n','\n'+indent)
  })
  const prefix=header.trimEnd()+(header?'\n':'')
  return overLimit(prefix+expanded,maxOutput)?prefix+display:prefix+expanded
}
