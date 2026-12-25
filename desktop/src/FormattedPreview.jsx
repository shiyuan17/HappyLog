import React from 'react'
import {Paint} from './Highlights'
import {jsonTokens} from './JsonDisplay'
import {copyToClipboard} from './Tools'
import {useT} from './i18n'
import {parseXml,prettyXml,xmlMarkup} from './xmlPreview'

const jsonHint=new Set(['json','jsonl','ndjson','array'])
const sqlWords=/\b(SELECT|FROM|WHERE|JOIN|LEFT|RIGHT|INNER|OUTER|GROUP|ORDER|BY|LIMIT|INSERT|UPDATE|DELETE|INTO|VALUES|SET|AND|OR|NOT|NULL|AS)\b/gi

function formatName(hint){
  const value=String(hint||'').toLowerCase().replace(/^\./,'')
  if(jsonHint.has(value))return 'json'
  if(value==='xml')return 'xml'
  if(value==='markdown'||value==='md')return 'markdown'
  if(value==='sql')return 'sql'
  return ''
}

function detect(raw,hint){
  const explicit=formatName(hint)
  if(explicit)return explicit
  const text=raw.trim()
  if(!text)return 'text'
  if((text.startsWith('{')&&text.endsWith('}'))||(text.startsWith('[')&&text.endsWith(']'))){
    try{JSON.parse(text);return 'json'}catch{}
  }
  if(text.startsWith('<')&&text.endsWith('>'))return 'xml'
  if(/^#{1,6}\s+\S|^```[\w-]*\s*$[\s\S]*^```\s*$/m.test(text))return 'markdown'
  if(sqlWords.test(text)){sqlWords.lastIndex=0;return 'sql'}
  sqlWords.lastIndex=0
  return 'text'
}

export function jsonPayload(raw){
  if(!/[}\]]\s*$/.test(raw))return null
  const trimmed=raw.trimStart()
  if(trimmed.startsWith('{')||trimmed.startsWith('[')){
    try{return {header:'',body:raw,value:JSON.parse(raw)}}catch{}
  }
  const match=/(?:[:=]|\s)\s*(?=\{\s*["}]|\[\s*[\[{"\d\]tfn-])/.exec(raw)
  if(!match)return null
  const start=match.index+match[0].length
  const body=raw.slice(start)
  try{return {header:raw.slice(0,start),body,value:JSON.parse(body)}}catch{return null}
}

const embeddedStart=/"(?:\s|\\[nrt]|\\u00(?:20|09|0a|0d))*(?:[\[{<]|\\u00(?:3c|5b|7b))/i

function decodeContainer(token,includeXml=false){
  if(token.search(embeddedStart)!==0)return null
  try{
    const text=JSON.parse(token)
    if(token.length<=262144&&/^\s*[\[{]/.test(text)){
      const value=JSON.parse(text)
      return {text,count:Object.keys(value).length,array:Array.isArray(value)}
    }
    return includeXml?parseXml(text):null
  }catch{return null}
}

function prettyJson(raw){
  try{JSON.parse(raw)}catch{return raw}
  return indentJson(raw)
}

function indentJson(raw){
  let depth=0,previous='',display=''
  const indent=()=>'\n'+'  '.repeat(depth)
  for(const [token] of raw.matchAll(/"(?:\\.|[^"\\])*"|[{}[\],:]|[^\s{}[\],:"]+/g)){
    const closing=token==='}'||token===']'
    const opened=previous==='{'||previous==='['
    if(closing)depth--
    if((closing!==opened)||previous===',')display+=indent()
    if(token==='{'||token==='[')depth++
    if(depth>64||display.length>4000000)return raw
    display+=token===':'?': ':token
    previous=token
  }
  return display
}

export function formattedPayload({header,body},depth=0){
  const display=indentJson(body)
  const expanded=depth>=3?display:display.replace(/"(?:\\.|[^"\\])*"/g,(token,index)=>{
    const inner=decodeContainer(token)
    if(!inner||/^\s*:/.test(display.slice(index+token.length)))return token
    const indent=display.slice(display.lastIndexOf('\n',index)+1,index).match(/^ */)[0]
    return formattedPayload({header:'',body:inner.text},depth+1).replaceAll('\n','\n'+indent)
  })
  return header.trimEnd()+(header?'\n':'')+expanded
}

const embeddedPageLines=200
const eagerPreviewLimit=8

function embeddedPages(display){
  const pages=[]
  let start=0,lines=0
  for(let index=display.indexOf('\n');index!==-1;index=display.indexOf('\n',index+1)){
    if(++lines<embeddedPageLines)continue
    pages.push(display.slice(start,index+1))
    start=index+1
    lines=0
  }
  if(start<display.length)pages.push(display.slice(start))
  return pages
}

const PayloadBody=React.memo(function PayloadBody({body,depth=0}){
  const [limit,setLimit]=React.useState(1)
  const pages=React.useMemo(()=>{
    const display=indentJson(body)
    return depth||display.includes('<')||/\\u003c/i.test(display)?embeddedPages(display):[display]
  },[body,depth])
  return <>
    {pages.slice(0,limit).map((display,index)=><PayloadPage key={index} display={display} depth={depth}/>)}
    {limit<pages.length&&<button className="btn" onClick={()=>setLimit(limit+1)}>加载更多（剩余 {pages.length-limit} 页）</button>}
  </>
})

const PayloadPage=React.memo(function PayloadPage({display,depth}){
  const parts=[]
  let offset=0,previews=0,xmlCount=0
  if(depth<3)for(const match of display.matchAll(/"(?:\\.|[^"\\])*"/g)){
    const end=match.index+match[0].length
    if(/^\s*:/.test(display.slice(end)))continue
    const inner=decodeContainer(match[0],true)
    if(!inner)continue
    const start=display.lastIndexOf('\n',match.index)+1
    if(start<offset)continue
    parts.push(<React.Fragment key={offset}>{markedSyntax(display.slice(offset,start),null,'json')}</React.Fragment>)
    const label=display.slice(start,match.index)
    if(inner.root){
      parts.push(<EmbeddedXml key={end} xml={inner} label={jsonTokens(label.trimStart())} initiallyOpen={depth===0&&xmlCount===0}/>)
      xmlCount++
    }else{
      const eager=previews<eagerPreviewLimit&&inner.text.length<=1024&&inner.count<=32
      if(eager)previews++
      parts.push(<NestedBody key={end} inner={inner} label={label} depth={depth} eager={eager}/>)
    }
    offset=end+(display[end]===','?1:0)
    if(display[offset]==='\n')offset++
  }
  return <>{parts}{markedSyntax(display.slice(offset),null,'json')}</>
})

function NestedBody({inner,label,depth,eager}){
  const initiallyOpen=depth===0&&inner.text.length<=16384&&inner.count<=100
  const [mounted,setMounted]=React.useState(initiallyOpen||eager)
  const mount=mounted?undefined:()=>setMounted(true)
  return <details className="embedded-json" open={initiallyOpen}>
    <summary onClick={mount}>{jsonTokens(label.trimStart())}内嵌 JSON · {inner.array?'数组':'对象'} ({inner.count})</summary>
    {mounted&&<PayloadBody body={inner.text} depth={depth+1}/>}
  </details>
}

export function EmbeddedXml({xml,label,initiallyOpen=false}){
  const t=useT()
  const [open,setOpen]=React.useState(initiallyOpen)
  const [mounted,mount]=React.useState(initiallyOpen)
  return <details className="embedded-xml" open={open} onToggle={event=>{setOpen(event.currentTarget.open);if(event.currentTarget.open)mount(true)}}>
    <summary>{label}{t('内嵌 XML')} · {xml.root.nodeName}</summary>
    {mounted&&<XmlBody xml={xml}/>}
  </details>
}

function XmlBody({xml}){
  const t=useT()
  const [limit,setLimit]=React.useState(1)
  const [copied,setCopied]=React.useState(null)
  const display=React.useMemo(()=>prettyXml(xml),[xml])
  const pages=React.useMemo(()=>embeddedPages(display),[display])
  return <>
    <button className="xml-copy" onClick={async()=>setCopied(await copyToClipboard(display))}>{t(copied==null?'复制 XML':copied?'已复制':'复制失败')}</button>
    <pre className="formatted-preview" data-format="xml">{pages.slice(0,limit).map((page,index)=><Paint key={index} text={page} render={part=>syntaxParts(part,'xml')}/>)}</pre>
    {limit<pages.length&&<button className="btn" onClick={()=>setLimit(limit+1)}>{t('加载更多')} ({pages.length-limit})</button>}
  </>
}

function syntaxParts(text,language){
  if(language==='json')return jsonTokens(text)
  const pattern=language==='xml'
    ? xmlMarkup
    : /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|<!--[\s\S]*?-->|\/\/[^\n]*|\b\d+(?:\.\d+)?\b|\b(?:true|false|null|undefined)\b|\b(?:SELECT|FROM|WHERE|JOIN|LEFT|RIGHT|INNER|OUTER|GROUP|ORDER|BY|LIMIT|INSERT|UPDATE|DELETE|INTO|VALUES|SET|AND|OR|NOT|NULL|AS)\b)/gi
  const parts=[]
  let previous=0
  for(const match of text.matchAll(pattern)){
    const value=match[0]
    const index=match.index
    if(index>previous)parts.push(text.slice(previous,index))
    previous=index+value.length
    if(language==='xml'){
      const special=/^<[!?]/.test(value)
      const content=special?value:value.split(/("[^"]*"|'[^']*')/).map((part,i)=>
        i%2?<span className="syntax-attribute" key={i}>{part}</span>:part)
      parts.push(<span className={special?'syntax-comment':'syntax-tag'} key={index}>{content}</span>)
      continue
    }
    const type=/^['"]/.test(value)?'string':/^\d/.test(value)?'number':/^<!--|^\/\//.test(value)?'comment':/^(true|false|null|undefined)$/i.test(value)?'literal':language==='sql'?'keyword':'string'
    parts.push(<span className={'syntax-'+type} key={index}>{value}</span>)
  }
  if(previous<text.length)parts.push(text.slice(previous))
  return parts
}

function markedSyntax(text,marks,language){
  const paint=value=><Paint text={value} render={part=>syntaxParts(part,language)}/>
  if(!marks?.length)return paint(text)
  const bytes=new TextEncoder().encode(text)
  const decoder=new TextDecoder()
  const parts=[]
  let previous=0
  marks.forEach(([start,end],index)=>{
    if(start<previous||start>=bytes.length)return
    parts.push(<React.Fragment key={'before-'+index}>{paint(decoder.decode(bytes.subarray(previous,start)))}</React.Fragment>)
    parts.push(<mark key={'mark-'+index}><Paint text={decoder.decode(bytes.subarray(start,Math.min(end,bytes.length)))}/></mark>)
    previous=Math.min(end,bytes.length)
  })
  parts.push(<React.Fragment key="after">{paint(decoder.decode(bytes.subarray(previous)))}</React.Fragment>)
  return parts
}

function mapMarks(raw,display,marks){
  if(!marks?.length||raw===display)return marks
  const encoder=new TextEncoder()
  const source=encoder.encode(raw),target=encoder.encode(display)
  const space=byte=>byte===32||byte===9||byte===10||byte===13
  let cursor=0,offset=0
  const mapped=[]
  for(const [start,end] of marks){
    let first=null,last=null
    while(cursor<end&&cursor<source.length){
      if(source[cursor]!==target[offset]){
        if(space(source[cursor])){cursor++;continue}
        while(space(target[offset]))offset++
        if(source[cursor]!==target[offset])return null
      }
      if(cursor>=start){first??=offset;last=offset+1}
      cursor++;offset++
    }
    if(first==null)return null
    mapped.push([first,last])
  }
  return mapped
}

function inlineMarkdown(text){
  return <Paint text={text} render={inlineParts}/>
}
function inlineParts(text){
  const pattern=/(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|\[[^\]]+\]\([^)]+\))/g
  const parts=[]
  let previous=0
  for(const match of text.matchAll(pattern)){
    const value=match[0]
    const index=match.index
    if(index>previous)parts.push(text.slice(previous,index))
    if(value.startsWith('`'))parts.push(<code key={index}>{value.slice(1,-1)}</code>)
    else if(value.startsWith('**')||value.startsWith('__'))parts.push(<strong key={index}>{value.slice(2,-2)}</strong>)
    else parts.push(<span className="markdown-link" key={index}>{value.slice(1,value.indexOf(']'))}</span>)
    previous=index+value.length
  }
  if(previous<text.length)parts.push(text.slice(previous))
  return parts
}

function MarkdownPreview({text}){
  const lines=text.split(/\r?\n/)
  const blocks=[]
  let code=[]
  let language=''
  let inCode=false
  lines.forEach((line,index)=>{
    const fence=line.match(/^```\s*([\w-]*)\s*$/)
    if(fence){
      if(inCode){blocks.push(<pre className="markdown-code" key={'code-'+index}><code>{syntaxParts(code.join('\n'),formatName(language)||'text')}</code></pre>);code=[];language='';inCode=false}
      else {language=fence[1];inCode=true}
      return
    }
    if(inCode){code.push(line);return}
    const heading=line.match(/^(#{1,6})\s+(.*)$/)
    if(heading){const Tag='h'+heading[1].length;blocks.push(<Tag key={index}>{inlineMarkdown(heading[2])}</Tag>);return}
    if(/^\s*[-*+]\s+/.test(line)){blocks.push(<div className="markdown-item" key={index}>{inlineMarkdown(line.replace(/^\s*[-*+]\s+/,''))}</div>);return}
    if(/^>\s?/.test(line)){
      const quote=line.replace(/^>\s?/,'')
      blocks.push(<blockquote key={index}>{inlineMarkdown(quote)}</blockquote>)
      return
    }
    if(!line.trim()){blocks.push(<br key={index}/>);return}
    blocks.push(<p key={index}>{inlineMarkdown(line)}</p>)
  })
  if(inCode)blocks.push(<pre className="markdown-code" key="code-end"><code>{syntaxParts(code.join('\n'),formatName(language)||'text')}</code></pre>)
  return <div className="markdown-preview">{blocks}</div>
}

export function formatHint(file){
  return file?.rule?.format||file?.name?.split('.').pop()||''
}

export function ansiText(text,marks){
  const parts=[]
  let foreground='',background='',bold='',offset=0,previous=0
  function append(value){
    if(!value)return
    const size=new TextEncoder().encode(value).length
    const ranges=marks?.filter(([start,end])=>start<offset+size&&end>offset)
      .map(([start,end])=>[Math.max(0,start-offset),Math.min(size,end-offset)])
    parts.push(<span key={previous} className={[foreground,background,bold].filter(Boolean).join(' ')}>
      {ranges?.length?markedSyntax(value,ranges,'text'):<Paint text={value}/>}</span>)
    offset+=size
  }
  for(const match of text.matchAll(/\x1b\[([0-9;]*)m/g)){
    append(text.slice(previous,match.index))
    previous=match.index+match[0].length
    const codes=match[1].split(';').map(Number)
    for(let index=0;index<codes.length;index++){
      const code=codes[index]
      if(code===0)foreground=background=bold=''
      else if(code===1)bold='ansi-bold'
      else if(code===22)bold=''
      else if(code===39)foreground=''
      else if(code===49)background=''
      else if(code>=30&&code<=37||code>=90&&code<=97)foreground='ansi-'+code
      else if(code>=40&&code<=47)background='ansi-'+code
      else if(code===38||code===48)index+=codes[index+1]===2?4:2
    }
  }
  append(text.slice(previous))
  return parts
}

export function FormattedPreview({raw,hint,marks,plain=false,payload}){
  const text=String(raw??'')
  if(text.includes('\x1b['))return <pre className="formatted-preview" data-format="ansi">{ansiText(text,marks)}</pre>
  if(plain)return <pre className="formatted-preview" data-format="text">{marks?.length?markedSyntax(text,marks,'text'):<Paint text={text}/>}</pre>
  if(payload&&!marks?.length&&(payload.header||embeddedStart.test(text)))return <div className="formatted-preview" data-format="json">
    {payload.header&&<div className="payload-header">{markedSyntax(payload.header.trimEnd(),null,'text')}</div>}
    <PayloadBody body={payload.body}/>
  </div>
  if(payload&&marks?.length){
    const display=payload.header.trimEnd()+(payload.header?'\n':'')+indentJson(payload.body)
    const mapped=mapMarks(text,display,marks)
    return <pre className="formatted-preview" data-format="json">{markedSyntax(mapped===null?text:display,mapped??marks,'json')}</pre>
  }
  const language=detect(text,hint)
  if(language==='markdown'&&!marks?.length)return <div className="formatted-preview" data-format="markdown"><MarkdownPreview text={text}/></div>
  const xml=language==='xml'&&parseXml(text)
  const display=language==='json'?prettyJson(text):xml?prettyXml(xml):text
  const mapped=mapMarks(text,display,marks)
  return <pre className="formatted-preview" data-format={language}>{mapped===null?markedSyntax(text,marks,language):markedSyntax(display,mapped,language)}</pre>
}
