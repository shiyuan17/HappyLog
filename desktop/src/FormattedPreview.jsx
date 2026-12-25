import React from 'react'
import {Paint} from './Highlights'
import {jsonTokens} from './JsonDisplay'
import {copyToClipboard} from './Tools'
import {useT} from './i18n'
import {xmlMarkup} from './xmlPreview'
import JsonTree from './JsonTree'
import {decodeContainer,embeddedStart,indentJson,formatName,pageLines,kvPattern,sqlPattern,sqlKeyword} from './previewModel'
import {usePreview} from './usePreview'

const eagerPreviewLimit=8

function embeddedPages(display){
  const pages=[]
  let start=0,lines=0
  for(let index=display.indexOf('\n');index!==-1;index=display.indexOf('\n',index+1)){
    if(++lines<pageLines)continue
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
    return embeddedPages(depth?indentJson(body)??body:body)
  },[body,depth])
  return <>
    {pages.slice(0,limit).map((display,index)=><PayloadPage key={index} display={display} depth={depth}/>)}
    <More remaining={pages.length-limit} load={()=>setLimit(limit+1)}/>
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
    if(inner.xml){
      const tail=display.slice(end).match(/^,?\n?/)[0]
      parts.push(<XmlCandidate key={end} text={inner.text} label={label} fallback={label+match[0]+tail} initiallyOpen={depth===0&&xmlCount===0}/>)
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

function XmlCandidate({text,label,fallback,initiallyOpen}){
  const xml=usePreview(text,'xml')
  return xml?.kind==='xml'?<EmbeddedXml xml={xml} label={jsonTokens(label.trimStart())} initiallyOpen={initiallyOpen}/>:markedSyntax(fallback,null,'json')
}

export function EmbeddedXml({xml,label,initiallyOpen=false}){
  const translate=useT()
  const [mounted,mount]=React.useState(initiallyOpen)
  return <details className="embedded-xml" open={initiallyOpen} onToggle={event=>{if(event.currentTarget.open)mount(true)}}>
    <summary>{label}{translate('内嵌 XML')} · {xml.name}</summary>
    {mounted&&<XmlBody xml={xml}/>}
  </details>
}

function XmlBody({xml}){
  const translate=useT()
  const [copied,setCopied]=React.useState(null)
  const [tree,showTree]=React.useState(false)
  return <>
    <button className="xml-copy" aria-pressed={tree} onClick={()=>showTree(!tree)}>{translate(tree?'查看 XML 文本':'XML 字段')}</button>
    <button className="xml-copy" onClick={async()=>setCopied(await copyToClipboard(xml.display))}>{translate(copied==null?'复制 XML':copied?'已复制':'复制失败')}</button>
    {tree?<JsonTree value={xml.tree} readOnly/>:<PagedText display={xml.display} language="xml"/>}
  </>
}

function syntaxParts(text,language){
  if(language==='json')return jsonTokens(text)
  if(language==='logfmt'){
    const parts=[]
    let offset=0
    for(const match of text.matchAll(kvPattern)){
      const [,space,name,value]=match
      const tone=/^\d+(?:\.\d+)?(?:ms|s)?$/.test(value)?'number':/^(true|false|null)$/i.test(value)?'literal':'string'
      const level=/^level$/i.test(name)&&/^(info|warn|error|debug|fatal|trace)$/i.test(value)
      parts.push(text.slice(offset,match.index)+space,<span className="json-key" key={'key'+match.index}>{name}</span>,'=',
        <span key={match.index} className={level?value.toUpperCase():'syntax-'+tone}>{value}</span>)
      offset=match.index+match[0].length
    }
    return [...parts,text.slice(offset)]
  }
  if(language==='sql'){
    const parts=[]
    let offset=0,table=false
    for(const {index,0:token} of text.matchAll(sqlPattern)){
      const type=/^(--|\/\*)/.test(token)?'comment':/^['"`]/.test(token)?'string':sqlKeyword.test(token)?'keyword'
        :/^[?@$:]/.test(token)?'literal':/^\d/.test(token)?'number':table?'tag':''
      if(type){
        parts.push(text.slice(offset,index),<span className={'syntax-'+type} key={index}>{token}</span>)
        offset=index+token.length
      }
      if(type!=='comment')table=/^(from|into|join|update)$/i.test(token)
    }
    return [...parts,text.slice(offset)]
  }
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
      const content=special?value:value.split(/("[^"]*"|'[^']*')/).map((part,position)=>
        position%2?<span className="syntax-attribute" key={position}>{part}</span>:part)
      parts.push(<span className={special?'syntax-comment':'syntax-tag'} key={index}>{content}</span>)
      continue
    }
    const type=/^['"]/.test(value)?'string':/^\d/.test(value)?'number':/^<!--|^\/\//.test(value)?'comment':/^(true|false|null|undefined)$/i.test(value)?'literal':'string'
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
  const [limit,setLimit]=React.useState(pageLines)
  const lines=React.useMemo(()=>text.split(/\r?\n/),[text])
  const cells=line=>line.trim().replace(/^\||\|$/g,'').split(/(?<!\\)\|/).map(cell=>cell.trim().replaceAll('\\|','|'))
  const blocks=[]
  let code=[]
  let language=''
  let inCode=false
  let skip=0
  const renderCode=key=><React.Fragment key={key}>
    {language&&<small className="code-language">{language}</small>}
    <pre className="markdown-code"><code>{syntaxParts(code.join('\n'),formatName(language)||'text')}</code></pre>
  </React.Fragment>
  lines.slice(0,limit).forEach((line,index)=>{
    if(index<skip)return
    const fence=line.match(/^```\s*([\w-]*)\s*$/)
    if(fence){
      if(inCode){blocks.push(renderCode('code-'+index));code=[];language='';inCode=false}
      else {language=fence[1];inCode=true}
      return
    }
    if(inCode){code.push(line);return}
    if(line.includes('|')&&lines[index+1]?.includes('|')){
      const columns=cells(line),separator=cells(lines[index+1])
      if(columns.length===separator.length&&separator.every(cell=>/^:?-{3,}:?$/.test(cell))){
        skip=index+2
        const rows=[]
        while(skip<limit&&lines[skip]?.includes('|'))rows.push(cells(lines[skip++]))
        blocks.push(<div className="preview-table" key={index}><table>
          <thead><tr>{columns.map((cell,column)=><th key={column}>{inlineMarkdown(cell)}</th>)}</tr></thead>
          <tbody>{rows.map((row,position)=><tr key={position}>{row.map((cell,column)=><td key={column}>{inlineMarkdown(cell)}</td>)}</tr>)}</tbody>
        </table></div>)
        return
      }
    }
    const heading=line.match(/^(#{1,6})\s+(.*)$/)
    if(heading){const Tag='h'+heading[1].length;blocks.push(<Tag key={index}>{inlineMarkdown(heading[2])}</Tag>);return}
    const item=line.match(/^(\s*)[-*+]\s+(?:\[([ xX])\]\s+)?(.*)$/)
    if(item){
      const task=item[2]!=null
      blocks.push(<div className={'markdown-item'+(task?' markdown-task':'')} key={index} style={{marginLeft:Math.min(item[1].length,12)+'ch'}}>
        {task&&<input type="checkbox" disabled checked={item[2]!==' '}/>}{inlineMarkdown(item[3])}
      </div>)
      return
    }
    if(/^>\s?/.test(line)){
      const quote=line.replace(/^>\s?/,'')
      blocks.push(<blockquote key={index}>{inlineMarkdown(quote)}</blockquote>)
      return
    }
    if(!line.trim()){blocks.push(<br key={index}/>);return}
    blocks.push(<p key={index}>{inlineMarkdown(line)}</p>)
  })
  if(inCode)blocks.push(renderCode('code-end'))
  return <div className="markdown-preview">{blocks}<More remaining={lines.length-limit} load={()=>setLimit(limit+pageLines)}/></div>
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

function More({remaining,load}){
  const translate=useT()
  return remaining>0&&<button className="btn" onClick={load}>{translate('加载更多')} ({remaining})</button>
}

function PagedText({display,language,marks}){
  const [limit,setLimit]=React.useState(1)
  const pages=React.useMemo(()=>marks?.length?[display]:embeddedPages(display),[display,marks])
  return <>
    <pre className="formatted-preview" data-format={language}>{pages.slice(0,limit).map((part,index)=>
      <React.Fragment key={index}>{markedSyntax(part,marks,language)}</React.Fragment>)}</pre>
    <More remaining={pages.length-limit} load={()=>setLimit(limit+1)}/>
  </>
}

function TablePreview({model,issue}){
  const translate=useT()
  const [limit,setLimit]=React.useState(pageLines)
  const {rows,issues,error,kind,display}=model
  if(error)return <>
    <small className="danger">{translate('引号异常')} · {error.line}:{error.column}</small>
    <PagedText display={display} language="text"/>
  </>
  const columns=Math.max(...rows.map(row=>row.values.length))
  return <div className="formatted-preview" data-format={kind}>
    {(issues.length>0||issue)&&<small className="danger">{translate('请核对列数和分隔符')} {issues.slice(0,10).join(', ')}</small>}
    <div className="preview-table"><table>
      <thead><tr><th>#</th>{Array.from({length:columns},(_,index)=><th key={index}>{index+1}</th>)}</tr></thead>
      <tbody>{rows.slice(0,limit).map(({line,values})=>
        <tr className={values.length!==rows[0].values.length?'danger':''} key={line}>
          <th>{line}</th>{values.map((value,index)=><td key={index}><Paint text={value}/></td>)}
        </tr>)}</tbody>
    </table></div>
    <More remaining={rows.length-limit} load={()=>setLimit(limit+pageLines)}/>
  </div>
}

function Statements({model}){
  const [limit,setLimit]=React.useState(pageLines)
  return <div className="formatted-preview" data-format="sql">
    {model.prefix&&<div className="payload-header">{markedSyntax(model.prefix,null,'text')}</div>}
    {model.statements.slice(0,limit).map((statement,index)=>
      <details key={index} open={index===0}><summary>SQL {index+1}</summary>
        <PagedText display={statement} language="sql"/>
      </details>)}
    <More remaining={model.statements.length-limit} load={()=>setLimit(limit+pageLines)}/>
  </div>
}

export function FormattedPreview({raw,hint,marks,plain=false,model,issue}){
  const text=String(raw??'')
  const parsed=usePreview(plain||model?null:text,hint)
  const preview=model??parsed
  const translate=useT()
  if(text.includes('\x1b[')&&preview?.fallbackReason!=='size')return <pre className="formatted-preview" data-format="ansi">{ansiText(text,marks)}</pre>
  if(plain||!preview||preview.fallbackReason==='size'||preview.fallbackReason==='worker')return <pre className="formatted-preview" data-format="text">{marks?.length?markedSyntax(text,marks,'text'):<Paint text={text}/>}</pre>
  const {kind,display,payload}=preview
  if(!marks?.length){
    if(payload&&(payload.header||embeddedStart.test(text)))return <div className="formatted-preview" data-format="json">
      {payload.header&&<div className="payload-header">{markedSyntax(payload.header.trimEnd(),null,'text')}</div>}
      <PayloadBody body={payload.header?display.slice(payload.header.trimEnd().length+1):display}/>
    </div>
    if(kind==='markdown')return <div className="formatted-preview" data-format="markdown"><MarkdownPreview text={text}/></div>
    if(kind==='csv'||kind==='tsv')return <TablePreview model={preview} issue={issue}/>
    if(kind==='sql'&&preview.statements.length>1)return <Statements model={preview}/>
  }
  const mapped=mapMarks(text,display,marks)
  return <>
    {!!preview.duplicates?.length&&<small className="danger">{translate('重复键')} · {preview.duplicates.slice(0,10).join(', ')}</small>}
    <PagedText language={kind} display={mapped===null?text:display} marks={mapped??marks}/>
  </>
}
