import {SaxesParser} from 'saxes'

export const maxInput=1048576
export const maxOutput=4194304

export function overLimit(text,limit){
  return text.length>limit||text.length>limit/3&&new TextEncoder().encode(text).length>limit
}

export function parseXml(raw){
  if(typeof raw!=='string'||overLimit(raw,maxInput)||!/^\s*</.test(raw)||!/>\s*$/.test(raw)||/<!DOCTYPE/i.test(raw))return null
  const text=raw.trim()
  const stack=[],elements=[],tree=Object.create(null)
  const parser=new SaxesParser({xmlns:true})
  let name
  parser.on('opentag',tag=>{
    if(stack.length>=64||elements.length>=50000)throw Error()
    name??=tag.name
    const values=Object.create(null)
    for(const attribute of Object.values(tag.attributes))values['@'+attribute.name]=attribute.value
    const node={name:tag.name,values,text:'',block:false,preserve:values['@xml:space']==='preserve'}
    if(stack.length)stack.at(-1).block=true
    stack.push(node)
    elements.push(node)
  })
  parser.on('text',value=>{if(stack.length)stack.at(-1).text+=value})
  parser.on('cdata',value=>{
    stack.at(-1).preserve=true
    stack.at(-1).text+=value
  })
  parser.on('closetag',()=>{
    const node=stack.pop()
    const {name:key,values}=node
    if(node.text.trim())node.block=false
    node.block&&=!node.preserve
    const structured=Object.keys(values).length>0
    if(structured&&node.text.trim())values['#text']=node.text
    const value=structured?values:node.text
    const parent=stack.at(-1)?.values??tree
    if(Array.isArray(parent[key]))parent[key].push(value)
    else if(Object.hasOwn(parent,key))parent[key]=[parent[key],value]
    else parent[key]=value
  })
  try{
    parser.write(text).close()
    const display=prettyXml(text,elements)
    return overLimit(display,maxOutput)?null:{name,tree,display}
  }catch{return null}
}

export const xmlMarkup=/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(?![!?])(?:[^<>"']|"[^"]*"|'[^']*')+>/g

function prettyXml(text,elements){
  const blocks=[true]
  let next=0,offset=0,display=''
  for(const match of text.matchAll(xmlMarkup)){
    const token=match[0],gap=text.slice(offset,match.index)
    const closing=token.startsWith('</')
    const indent=blocks.at(-1)
    if(closing&&blocks.length===1)return text
    if(closing)blocks.pop()
    display+=indent&&offset&&!gap.trim()?'\n'+'  '.repeat(blocks.length-1):gap
    display+=token
    offset=match.index+token.length
    if(!closing&&!/^<[!?]/.test(token)){
      const node=elements[next++]
      if(!node)return text
      if(!token.endsWith('/>')){
        blocks.push(indent&&node.block)
      }
    }
    if(display.length>maxOutput)return text
  }
  return display+text.slice(offset)
}
