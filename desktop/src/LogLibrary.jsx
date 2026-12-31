import React,{useEffect,useMemo,useState} from 'react'
import {
  IconAdjustmentsHorizontal,IconArrowDown,IconArrowLeft,IconBraces,IconBroadcast,IconChevronDown,IconChevronRight,
  IconClipboard,IconFileText,IconFolder,IconFolderOpen,IconHistory,IconPin,IconPinFilled,IconPlayerPause,
  IconPlayerPlay,IconPlug,IconPlus,IconRefresh,IconSearch,IconMenu2,IconX
} from '@tabler/icons-react'
import {Menu} from './Reading'
import {useT} from './i18n'

const FILTER_VALUES=['all','monitoring','recent','pinned']
const SORT_VALUES=['recent','name','size']
const GROUP_VALUES=['date','directory','status','none']
const GROUP_STORAGE_KEY='happylogLibraryGroupV2'

const formatSize=value=>{
  if(value==null||!Number.isFinite(Number(value)))return''
  const bytes=Number(value)
  if(bytes<1024)return bytes+' B'
  if(bytes<1024**2)return (bytes/1024).toFixed(bytes<10240?1:0)+' KB'
  if(bytes<1024**3)return (bytes/1024**2).toFixed(1)+' MB'
  return (bytes/1024**3).toFixed(1)+' GB'
}
const followable=file=>!file.live&&!file.temporary&&!['array','xml','evtx'].includes(file.rule?.format)
const pathKey=file=>file.path||file.name
const isRunning=file=>!!file.live&&!file.live.stopped&&!file.live.ended
const dateTimeFormat=new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})

function compactDirectory(value,depth=3){
  const path=String(value||'').replaceAll('\\','/').replace(/\/+$/,'')
  if(!path)return''
  const absolute=path.startsWith('/')
  const parts=path.split('/').filter(Boolean)
  if(parts.length<=depth)return(absolute?'/':'')+parts.join('/')
  return'…/'+parts.slice(-depth).join('/')
}

function parentDirectory(value){
  const path=String(value||'').replaceAll('\\','/').replace(/\/+$/,'')
  const slash=path.lastIndexOf('/')
  if(slash<0)return''
  return slash===0?'/':path.slice(0,slash)
}

function compactTime(value){
  const timestamp=Number(value)
  return Number.isFinite(timestamp)&&timestamp>0?dateTimeFormat.format(timestamp):''
}

function storedValue(key,fallback,allowed){
  try{
    const value=localStorage.getItem(key)
    return value&&allowed.includes(value)?value:fallback
  }catch{return fallback}
}
function bucketFor(value,now){
  const timestamp=Number(value)
  if(!Number.isFinite(timestamp)||timestamp<=0)return{key:'older',label:'较早的日志',order:4}
  const day=86400000
  const today=new Date(now)
  today.setHours(0,0,0,0)
  const distance=Math.floor((today.getTime()-timestamp)/day)
  if(distance<=0)return{key:'today',label:'今天',order:0}
  if(distance===1)return{key:'yesterday',label:'昨天',order:1}
  if(distance<7)return{key:'week',label:'最近 7 天',order:2}
  return{key:'older',label:'较早的日志',order:4}
}
function relativeTime(timestamp,now,t){
  const value=Number(timestamp)
  if(!Number.isFinite(value)||value<=0)return''
  const elapsed=Math.max(0,now-value)
  if(elapsed<60000)return t('刚刚')
  if(elapsed<3600000)return t('{count} 分钟前',{count:Math.floor(elapsed/60000)})
  if(elapsed<86400000)return t('{count} 小时前',{count:Math.floor(elapsed/3600000)})
  return new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(value)
}

function sourceState(file){
  if(file.live){
    if(file.live.issue||file.live.warning||file.live.recordError)return{kind:'warning',label:'需要处理'}
    if(file.live.ended)return{kind:'stopped',label:'输入已结束'}
    if(file.live.stopped)return{kind:'stopped',label:'已停止读取'}
    if(file.live.paused)return{kind:'paused',label:'已暂停显示'}
    return{kind:'monitoring',label:'监控中'}
  }
  if(file.issue)return{kind:'error',label:'读取异常'}
  if(!file.done&&!file.cancelled)return{kind:'reading',label:'读取中'}
  if(file.changed)return{kind:'warning',label:'文件已变化'}
  if(file.cancelled)return{kind:'stopped',label:'已取消'}
  return{kind:'ready',label:'已就绪'}
}

export default function LogLibrary({
  files,origins,liveFiles,recentPaths,pinnedPaths,togglePinned,query,setQuery,
  source,drawer,pinnedSidebar,toggleDrawer,openReader,openLog,choose,paste,providers,subscribe,tabs,newTab,
  stream,startMonitor,change,setRules,removeSource,sourceMenu,runAction
}){
  const t=useT()
  const [filter,setFilterState]=useState(()=>storedValue('happylogLibraryFilter','all',FILTER_VALUES))
  const [sort,setSortState]=useState(()=>storedValue('happylogLibrarySort','recent',SORT_VALUES))
  const [groupMode,setGroupModeState]=useState(()=>storedValue(GROUP_STORAGE_KEY,'directory',GROUP_VALUES))
  const [collapsed,setCollapsed]=useState(()=>new Set())
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{
    const timer=setInterval(()=>setNow(Date.now()),60000)
    return ()=>clearInterval(timer)
  },[])
  const pinned=useMemo(()=>new Set(pinnedPaths),[pinnedPaths])
  const recent=recentPaths||{}
  const running=liveFiles.filter(isRunning)
  function store(key,value){localStorage.setItem(key,value)}
  function setFilter(value){setFilterState(value);store('happylogLibraryFilter',value)}
  function setSort(value){setSortState(value);store('happylogLibrarySort',value)}
  function setGroupMode(value){setGroupModeState(value);store(GROUP_STORAGE_KEY,value)}

  const tabsList=[
    {key:'all',label:t('全部'),count:files.length},
    {key:'monitoring',label:t('监控中'),count:running.length},
    {key:'recent',label:t('最近使用'),count:files.filter(file=>recent[pathKey(file)]).length},
    {key:'pinned',label:t('已固定'),count:files.filter(file=>pinned.has(pathKey(file))).length}
  ]
  const visible=useMemo(()=>{
    const term=(query||'').trim().toLocaleLowerCase()
    const entries=files.map((file,index)=>({file,index,origin:origins[file.id],key:pathKey(file)}))
      .filter(({file,origin,key})=>{
        if(filter==='monitoring'&&!isRunning(file))return false
        if(filter==='recent'&&!recent[key])return false
        if(filter==='pinned'&&!pinned.has(key))return false
        if(!term)return true
        return [file.name,file.path,origin.alias,origin.tag].some(value=>value?.toLocaleLowerCase().includes(term))
      })
    entries.sort((left,right)=>{
      if(sort==='name')return left.origin.alias.localeCompare(right.origin.alias,'zh-CN',{numeric:true,sensitivity:'base'})
      if(sort==='size')return Number(right.file.size||0)-Number(left.file.size||0)
      const pinnedOrder=Number(pinned.has(right.key))-Number(pinned.has(left.key))
      if(sort==='recent')return pinnedOrder||Number(recent[right.key]||0)-Number(recent[left.key]||0)||left.index-right.index
      return pinnedOrder||left.index-right.index
    })
    return entries
  },[files,origins,filter,query,recent,pinned,sort,t])

  const groups=useMemo(()=>{
    if(!visible.length)return[]
    if(groupMode==='none')return[{key:'all',kind:'none',label:'',order:0,items:visible}]
    const result=new Map()
    for(const entry of visible){
      let key,kind=groupMode,label,detail,fullPath,order
      const isPinned=pinned.has(entry.key)&&(filter==='all'||filter==='recent')
      if(isPinned){key='pinned';kind='pinned';label=t('已固定');order=-10}
      else if(groupMode==='directory'){
        key=entry.origin.directory||'__root'
        label=entry.origin.folder||entry.origin.directory||t('其他来源')
        detail=parentDirectory(entry.origin.directory)
        fullPath=entry.origin.directory||''
        order=entry.index
      }else if(groupMode==='status'){
        const state=sourceState(entry.file)
        key=state.kind
        label=t(state.label)
        order={monitoring:-2,paused:-1,reading:0,warning:1,error:1,ready:2,stopped:3}[state.kind]??4
      }else{
        const bucket=bucketFor(entry.file.modified,now)
        key=bucket.key
        label=t(bucket.label)
        order=bucket.order
      }
      if(!result.has(key))result.set(key,{key,kind,label,detail,fullPath,order,items:[]})
      result.get(key).items.push(entry)
    }
    return[...result.values()].sort((left,right)=>left.order-right.order||left.label.localeCompare(right.label,'zh-CN'))
  },[visible,groupMode,pinned,filter,now,t])

  function clearCriteria(){
    setQuery('')
    if(filter!=='all')setFilter('all')
  }
  function toggleGroup(key){
    setCollapsed(old=>{
      const next=new Set(old)
      if(next.has(key))next.delete(key)
      else next.add(key)
      return next
    })
  }
  const emptyHint=filter==='recent'?t('打开过的日志会出现在这里'):filter==='pinned'?t('使用日志右侧的固定按钮，将常用日志留在这里'):t('尝试更换搜索词或状态筛选')
  const hasCriteria=!!(query||'').trim()||filter!=='all'

  function renderRow({file,origin,key}){
    const state=sourceState(file)
    const pinnedFile=pinned.has(key)
    const busy=!file.done&&!file.cancelled&&!file.issue
    const FileIcon=/\.(nd)?jsonl?$/i.test(file.name)?IconBraces:IconFileText
    const when=relativeTime(recent[key],now,t)
    const directory=compactDirectory(origin.directory)
    const updated=compactTime(file.modified)
    const summary=[
      file.count!=null&&{label:`${Number(file.count).toLocaleString('zh-CN')} ${t('条记录')}`},
      formatSize(file.size)&&{label:formatSize(file.size)},
      updated&&{label:t('更新于 {time}',{time:updated}),className:'library-updated'}
    ].filter(Boolean)
    const title=[file.path,formatSize(file.size),file.count!=null&&`${file.count.toLocaleString()} ${t('条记录')}`,file.encoding].filter(Boolean).join(' · ')
    return <article className={'library-source'+(source===file.id?' current':'')} data-state={state.kind} data-pinned={pinnedFile||undefined} key={file.id} title={title}
      onContextMenu={event=>sourceMenu?.(event,file)}>
      <button className="library-open" onClick={()=>openLog(file)} title={[t('打开'),file.path].filter(Boolean).join(' · ')}>
        <span className="library-file-icon"><FileIcon/></span>
        <span className="library-info">
          <span className="library-name">
            {pinnedFile&&<IconPinFilled className="library-pinned-mark" aria-label={t('已固定')}/>}
            <strong>{origin.alias}</strong>
            {origin.tag&&<small>{origin.tag}</small>}
          </span>
          <span className="library-detail">
            {directory&&<span className="library-path" title={origin.directory}>{directory}</span>}
            {summary.length>0&&<span className="library-summary">{summary.map((item,index)=><span className={item.className} key={index}>{item.label}</span>)}</span>}
          </span>
        </span>
      </button>
      <span className="library-meta">
        {when&&<time dateTime={new Date(Number(recent[key])).toISOString()}>{when}</time>}
        {file.live&&<span className={`library-status ${state.kind}`} title={t(state.label)}><i/>{state.kind==='monitoring'?t('监控中'):state.kind==='paused'?t('已暂停'):''}</span>}
        {!file.live&&file.issue&&<span className="library-status error" title={file.issue}><i/></span>}
        {!file.live&&busy&&<span className="library-status reading" title={t('读取中')}><i/>{t('读取中')}</span>}
        {!file.live&&!busy&&!file.issue&&(file.cancelled||file.changed)&&<span className={`library-status ${state.kind}`} title={t(state.label)}><i/>{t(state.label)}</span>}
      </span>
      <div className="library-actions" role="group" aria-label={t('日志操作')}>
        <button className={'icon library-pin'+(pinnedFile?' active':'')} title={t(pinnedFile?'取消固定':'固定日志')} aria-label={t(pinnedFile?'取消固定日志':'固定日志')} aria-pressed={pinnedFile} onClick={()=>togglePinned(key)}>
          {pinnedFile?<IconPinFilled/>:<IconPin/>}
        </button>
        {!file.live&&followable(file)&&<>
          <button className="icon" title={t('解析规则')} aria-label={t('解析规则')} onClick={()=>setRules(file)}><IconAdjustmentsHorizontal/></button>
          <button className="icon" title={t('仅跟新增')} aria-label={t('仅跟新增')} onClick={()=>startMonitor([file],'new')}><IconArrowDown/></button>
          <button className="icon" title={t('从头跟随')} aria-label={t('从头跟随')} onClick={()=>startMonitor([file],'history')}><IconHistory/></button>
        </>}
        {file.live&&!file.live.ended&&<button className="icon" title={t(file.live.paused?'恢复显示':'暂停显示')} aria-label={t(file.live.paused?'恢复显示':'暂停显示')}
          onClick={()=>stream(file.id,file.live.paused?'resume':'pause',file.rule?.format)}>
          {file.live.paused?<IconPlayerPlay/>:<IconPlayerPause/>}
        </button>}
        {!file.live&&<button className="icon" title={t(busy?'取消索引':'重新载入')} aria-label={t(busy?'取消索引':'重新载入')} onClick={()=>runAction(file,busy?'cancel':'reload')}>
          {busy?<IconX/>:<IconRefresh/>}
        </button>}
        <button className="icon remove-source" title={t('移除来源')} aria-label={t('移除来源，不删除文件')} onClick={()=>removeSource(file)}><IconX/></button>
      </div>
    </article>
  }

  return <>
    <header className="library-header" data-tauri-drag-region="">
      <div className="library-leading">
        <button className="icon library-back" title={t('返回日志浏览')} aria-label={t('返回日志浏览')} onClick={openReader}><IconArrowLeft/></button>
        {!pinnedSidebar&&<button className="icon library-nav-toggle" title={t(drawer?'关闭导航菜单':'打开导航菜单')} aria-label={t(drawer?'关闭导航菜单':'打开导航菜单')} aria-expanded={drawer} onClick={toggleDrawer}><IconMenu2/></button>}
      </div>
      <div className="library-title">
        <h1>{t('全部日志')}</h1>
        <small>{files.length} {t('个日志来源')}</small>
      </div>
      <div className="drag-space" data-tauri-drag-region=""/>
      <button className="btn primary library-open-action" onClick={choose}><IconFolderOpen/><span>{t('打开日志')}</span></button>
      <Menu name="library-add" title={t('添加日志')} icon={<IconPlus/>}>
        <button onClick={choose}><IconFolderOpen/>{t('打开日志')}</button>
        <button onClick={paste}><IconClipboard/>{t('粘贴日志')}</button>
        {tabs&&<button onClick={providers}><IconPlug/>{t('扩展日志源')}</button>}
        {subscribe&&<button onClick={subscribe}><IconBroadcast/>{t('事件订阅')}</button>}
        {newTab&&<button onClick={newTab}><IconPlus/>{t('新建标签页')}</button>}
      </Menu>
    </header>
    <section className="library-page" aria-label={t('全部日志')}>
      <div className="library-toolbar">
        <label className="library-search">
          <IconSearch/>
          <input type="search" aria-label={t('搜索日志来源')} placeholder={t('搜索文件名、路径或标签…')} value={query} onChange={event=>setQuery(event.target.value)}/>
          {query&&<button type="button" className="icon" title={t('清除搜索')} aria-label={t('清除搜索')} onClick={()=>setQuery('')}><IconX/></button>}
        </label>
        <div className="library-tabs" role="group" aria-label={t('日志筛选')}>
          {tabsList.map(item=><button key={item.key} aria-pressed={filter===item.key} onClick={()=>setFilter(item.key)}>
            {item.label}<small>{item.count}</small>
          </button>)}
        </div>
      </div>
      <div className="library-controls">
        <span className="library-result-count">{t('日志来源')} <b>{visible.length}</b> / {files.length}</span>
        <label>{t('排序')}
          <select aria-label={t('排序方式')} value={sort} onChange={event=>setSort(event.target.value)}>
            <option value="recent">{t('最近使用')}</option>
            <option value="name">{t('文件名')}</option>
            <option value="size">{t('文件大小')}</option>
          </select>
        </label>
        <label>{t('分组')}
          <select aria-label={t('分组方式')} value={groupMode} onChange={event=>setGroupMode(event.target.value)}>
            <option value="directory">{t('按目录分组')}</option>
            <option value="status">{t('按状态分组')}</option>
            <option value="date">{t('按日期分组')}</option>
            <option value="none">{t('不分组')}</option>
          </select>
        </label>
      </div>
      <div className="library-scroll" data-empty={!visible.length||undefined}>
        {!visible.length?<div className="library-empty">
          <IconSearch/>
          <strong>{hasCriteria?t('没有匹配的日志'):t('还没有日志来源')}</strong>
          <span>{hasCriteria?emptyHint:t('打开文件、粘贴日志或添加日志提供方后，它们会显示在这里')}</span>
          {hasCriteria?<button className="btn" onClick={clearCriteria}>{t('清除筛选')}</button>:<button className="btn primary" onClick={choose}><IconFolderOpen/>{t('打开日志')}</button>}
        </div>:groups.map(group=>{
          const open=!collapsed.has(group.key)
          return <section className="library-group" data-mode={groupMode} key={group.key}>
            {group.label&&<button className="library-group-head" aria-expanded={open} title={group.fullPath||undefined} onClick={()=>toggleGroup(group.key)}>
              {open?<IconChevronDown/>:<IconChevronRight/>}
              {group.kind==='directory'&&<span className="library-group-icon"><IconFolder/></span>}
              {group.kind==='pinned'&&<span className="library-group-icon pinned"><IconPinFilled/></span>}
              <span className="library-group-copy">
                <strong>{group.label}</strong>
                {group.detail&&<small>{group.detail}</small>}
              </span>
              <span className="library-group-count">{group.items.length}</span>
            </button>}
            {open&&<div className="library-list">{group.items.map(renderRow)}</div>}
          </section>
        })}
      </div>
      <footer className="library-footer">
        <span>{t('显示 {shown} / {total}',{shown:visible.length,total:files.length})}</span>
        <span className="push">{t('正在监控')} <b>{running.length}</b> / {liveFiles.length}</span>
      </footer>
    </section>
  </>
}
