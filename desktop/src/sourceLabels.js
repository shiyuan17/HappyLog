function directoryParts(file){
  if(!file.path||file.path===file.name)return []
  const path=file.path.replace(/^\\\\\?\\UNC\\/i,'\\\\').replace(/^\\\\\?\\/,'').replaceAll('\\','/')
  const parts=path.split('/').slice(0,-1).filter(Boolean)
  if(path.startsWith('//')&&parts.length)parts[0]='//'+parts[0]
  else if(path.startsWith('/'))parts.unshift('/')
  return parts
}

function directoryText(parts){
  return parts[0]==='/'?'/'+parts.slice(1).join('/'):parts.join('/')
}

export function describeSources(files,metadata={}){
  const groups=new Map()
  const entries=files.map(file=>{
    const parts=directoryParts(file)
    if(!groups.has(file.name))groups.set(file.name,{count:0,children:new Map()})
    const group=groups.get(file.name)
    group.count++
    let node=group
    for(let index=parts.length-1;index>=0;index--){
      const part=parts[index]
      if(!node.children.has(part))node.children.set(part,{count:0,children:new Map()})
      node=node.children.get(part)
      node.count++
    }
    return {file,parts,group}
  })
  return Object.fromEntries(entries.map(({file,parts,group})=>{
    let node=group
    let start=parts.length,end=start
    while(start>0&&node.count>1){
      node=node.children.get(parts[--start])
      if(node.count===group.count)end=start
    }
    const fallback=node.count>1?'#'+file.id:''
    const tag=fallback||parts.slice(start,end).join(' / ')
    const entry=metadata[file.id]??{}
    const custom=entry.alias?.trim()
    const name=custom||(fallback?fallback+' · '+file.name:directoryText([...parts.slice(start),file.name]))
    const prefix=directoryText(parts.slice(0,start))
    return [file.id,{...entry,alias:custom||file.name,name,tag,
      prefix:prefix&&prefix!=='/'?prefix+'/':prefix,suffix:directoryText(parts.slice(end))}]
  }))
}
