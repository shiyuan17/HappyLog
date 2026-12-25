const cache=new WeakMap()

export function jsonColumnWidth(key){
  switch(key.toLowerCase()){
    case '@timestamp':case 'timestamp':return 'calc(33ch + 16px)'
    case '@version':case 'version':case 'level':return '82px'
    case 'level_value':return '114px'
    case 'thread_name':return '138px'
    case 'message':case 'msg':return 'minmax(240px,1.7fr)'
    case 'logger_name':return 'minmax(180px,1fr)'
    default:return 'minmax(136px,1fr)'
  }
}

export function jsonDocument(row){
  if(cache.has(row))return cache.get(row)
  let document=null
  if(/^\s*\{/.test(row.raw)){
    try{document=JSON.parse(row.raw)}catch{}
  }
  cache.set(row,document)
  return document
}

export function jsonKeys(rows){
  const roots=new Set(),paths=new Set()
  let count=0
  for(const row of rows){
    const document=jsonDocument(row)
    if(!document)continue
    count++
    for(const key of Object.keys(document)){
      if(!key)continue
      roots.add(key)
    }
    for(const key of Object.keys(row.fields??{})){
      if(!roots.has(key)&&/[.[]/.test(key))paths.add(key)
    }
  }
  return {count,roots:[...roots],paths:[...paths]}
}

export function jsonCell(row,key){
  const document=jsonDocument(row)
  if(!document)return Object.hasOwn(row.fields??{},key)?row.fields[key]:undefined
  const value=Object.hasOwn(document,key)?document[key]:undefined
  if(value===null)return 'null'
  if(Array.isArray(value))return `[${value.length}]`
  if(typeof value==='object')return `{${Object.keys(value).length}}`
  if(Object.hasOwn(row.fields,key))return row.fields[key]
  return value===undefined?undefined:String(value)
}
