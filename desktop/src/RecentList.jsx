import React,{useContext,useEffect,useState} from 'react'
import {IconArchive,IconChevronRight,IconDots,IconFileText,IconLayoutGrid,IconTrash,IconX} from '@tabler/icons-react'
import {I18nContext,useT} from './i18n'
import {Menu} from './Reading'

function openedLabel(timestamp,now,language,relative){
  const minutes=Math.floor((now-timestamp)/60000)
  if(minutes<1)return relative.format(0,'second')
  if(minutes<60)return relative.format(-minutes,'minute')
  if(minutes<1440)return relative.format(-Math.floor(minutes/60),'hour')
  const date=new Date(timestamp)
  return date.toLocaleDateString(language,{month:'short',day:'numeric',year:date.getFullYear()===new Date(now).getFullYear()?undefined:'numeric'})
}

function RecentRow({item,open,remove,when}){
  const translate=useT()
  const workspace=item.kind==='workspace'
  const Symbol=workspace?IconLayoutGrid:/\.(gz|zip|bz2|xz|zst)$/i.test(item.name)?IconArchive:IconFileText
  const separator=Math.max(item.path.lastIndexOf('/'),item.path.lastIndexOf('\\'))
  const directory=item.path.slice(0,separator+1)
  const prefix=directory.match(/^(?:[A-Za-z]:[\\/]|[\\/]*[^\\/]+[\\/])/)?.[0]??''
  return <div className="recent-row">
    <button className="recent-open" title={item.path} onClick={()=>open(item)}>
      <span className={'recent-symbol'+(workspace?' workspace-symbol':'')}><Symbol aria-label={translate(workspace?'工作区':'文件')}/></span>
      <span className="recent-meta">
        <span className="recent-name"><bdi>{item.name}</bdi></span>
        {directory&&<small><span>{prefix}</span><span><bdi>{directory.slice(prefix.length)}</bdi></span></small>}
      </span>
      {when&&<time dateTime={new Date(item.opened_at).toISOString()} title={new Date(item.opened_at).toLocaleString(document.documentElement.lang)}>{when}</time>}
    </button>
    <button className="icon recent-remove" aria-label={translate('移除')+' '+item.name} onClick={()=>remove(item)}><IconX/></button>
  </div>
}

export default function RecentList({items,open,remove,clear,showAll,standalone=false}){
  const language=useContext(I18nContext)
  const translate=useT()
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{
    const timer=setInterval(()=>setNow(Date.now()),60000)
    return ()=>clearInterval(timer)
  },[])
  const relative=new Intl.RelativeTimeFormat(language,{numeric:'auto'})
  const rows=showAll?items.slice(0,4):items
  return <div className={'recent'+(showAll?' recent-preview':'')}>
    <div className="recent-heading">
      {!standalone&&<h3>{translate('最近打开')}</h3>}
      <span className="recent-count">{standalone?translate('共 {count} 项',{count:items.length}):items.length}</span>
      <div className="push"/>
      {showAll&&<button className="recent-all" onClick={showAll}>{translate('查看全部')}<IconChevronRight/></button>}
      <Menu name="recent-menu" title={translate('最近记录选项')} icon={<IconDots/>}>
        <button onClick={clear}><IconTrash/>{translate('清空记录')}</button>
      </Menu>
    </div>
    <div className="recent-card">
      {rows.map(item=><RecentRow key={item.path} item={item} open={open} remove={remove}
        when={item.opened_at?openedLabel(item.opened_at,now,language,relative):null}/>)}
    </div>
  </div>
}
