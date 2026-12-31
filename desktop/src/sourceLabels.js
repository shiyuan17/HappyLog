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

function directoryLabels(entries){
  const unique=new Map(entries.map(({parts})=>[directoryText(parts),parts]))
  const groups=Map.groupBy(unique.values(),parts=>parts.at(-1))
  const labels=new Map()
  for(const [parent,paths] of groups){
    if(!parent)continue
    const common=new Set()
    for(let depth=2;depth<=paths[0].length;depth++){
      if(paths.every(parts=>parts.at(-depth)===paths[0].at(-depth)))common.add(depth)
    }
    for(const parts of paths){
      const label=[parent]
      let matches=paths
      for(let depth=2;matches.length>1&&depth<=parts.length;depth++){
        if(common.has(depth))continue
        const segment=parts.at(-depth)
        label.unshift(segment)
        matches=matches.filter(other=>other.at(-depth)===segment)
      }
      labels.set(directoryText(parts),label.join(' / '))
    }
  }
  return labels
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
  const directories=directoryLabels(entries)
  const folderNames=new Set(directories.values())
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
    const directory=directoryText(parts)
    const folder=directories.get(directory)||''
    const category=parts.at(-1)?.match(/^log(Api|Debug|Error|Fatal|Info|Warn)$/i)?.[1].toUpperCase()
    const badge=category&&folder===parts.at(-1)&&!folderNames.has(category)?category:folder
    return [file.id,{...entry,path:file.path,alias:custom||file.name,name,tag,directory,folder,badge,category,
      prefix:prefix&&prefix!=='/'?prefix+'/':prefix,suffix:directoryText(parts.slice(end))}]
  }))
}
