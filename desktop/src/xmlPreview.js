export function parseXml(raw){
  if(typeof raw!=='string'||raw.length>1048576||!/^\s*</.test(raw)||!/>\s*$/.test(raw)||/<!DOCTYPE/i.test(raw))return null
  const text=raw.trim()
  try{
    const doc=new DOMParser().parseFromString(text,'application/xml')
    if(!doc.documentElement||doc.querySelector('parsererror'))return null
    return {text,root:doc.documentElement}
  }catch{return null}
}

export const xmlMarkup=/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(?![!?])(?:[^<>"']|"[^"]*"|'[^']*')+>/g

export function prettyXml({text,root}){
  const elements=root.ownerDocument.querySelectorAll('*')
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
        if(blocks.length>64)return text
        blocks.push(indent&&node.childElementCount>0&&node.getAttribute('xml:space')!=='preserve'&&
          !Array.from(node.childNodes).some(child=>child.nodeType===4||child.nodeType===3&&child.data.trim()))
      }
    }
    if(display.length>4000000)return text
  }
  return display+text.slice(offset)
}
