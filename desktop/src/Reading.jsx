import React,{useEffect,useLayoutEffect,useRef,useState} from 'react'
import {IconChartHistogram,IconChevronDown,IconChevronLeft,IconChevronRight,IconBraces,IconDots,IconListDetails,IconTable,IconTerminal2,IconCalendar,IconX,IconCheck} from '@tabler/icons-react'
import {useT} from './i18n'
import {invokeWindow} from './VirtualList'
import {defaults} from './Tools'
import * as Dropdown from '@radix-ui/react-dropdown-menu'
import {jsonKeys} from './jsonColumns'

export const baseLayouts={general:['time','level','service','trace','message','duration'],http:['time','service','request','status','duration'],json:[]}
export function normalizeLayout(value,order=defaults){
  const strings=list=>Array.isArray(list)?[...new Set(list.filter(key=>typeof key==='string'&&key))]:[]
  const keys=strings(value?.order)
  const widths=Object.fromEntries(Object.entries(value?.widths||{}).filter(([,width])=>width===''||Number.isFinite(Number(width))))
  return {order:keys.length?keys:[...order],widths,hidden:strings(value?.hidden),pinned:strings(value?.pinned)}
}
export function readingState(view={}){
  const saved=view.reading
  const legacy=!saved&&view.layout
  const dimension=(value,min,max)=>Number.isFinite(value)&&value>=min&&value<=max?value:null
  return {
    preset:legacy?'general':['general','http','json'].includes(saved?.preset)?saved.preset:'auto',
    layouts:{general:normalizeLayout(legacy||saved?.layouts?.general,baseLayouts.general),http:normalizeLayout(saved?.layouts?.http,baseLayouts.http),json:normalizeLayout(saved?.layouts?.json,[])},
    chartOpen:saved?.chartOpen??(localStorage.chartOpen===undefined?undefined:localStorage.chartOpen==='true'),detailTab:['fields','raw','context','trace'].includes(saved?.detailTab)?saved.detailTab:null,
    detailWidth:dimension(saved?.detailWidth,320,800),detailHeight:dimension(saved?.detailHeight,160,1600)
  }
}
export function exportKeys(fields){
  return [...new Set(fields.flatMap(key=>key==='request'?['method','path']:[key]))]
}
export function legacyLayout(layout){
  const {request,...widths}=layout.widths
  if(request&&!widths.path)widths.path=request
  return {...layout,widths,order:exportKeys(layout.order),hidden:exportKeys(layout.hidden),pinned:exportKeys(layout.pinned)}
}
export function profile(rows){
  const valid=rows.filter(row=>!row.issue).slice(0,64)
  const json=jsonKeys(rows.slice(0,64))
  const hits=valid.filter(({fields})=>fields?.method&&fields.path&&/^[1-5]\d\d$/.test(fields.status)).length
  return {json:json.count>0&&json.count>=valid.length*.8&&json.roots.length>0,roots:json.roots,paths:json.paths,http:valid.length>=5&&hits>=valid.length*.8,service:valid.some(row=>row.service),
    trace:valid.some(row=>row.trace),ip:valid.some(row=>row.fields?.ip),bytes:valid.some(row=>row.fields?.bytes!=null),duration:valid.some(row=>row.ms!=null)}
}
export function useProfile(files,revision,restore,enabled){
  const [samples,setSamples]=useState({})
  const cache=useRef({})
  useEffect(()=>{cache.current=restore.current||{};setSamples(cache.current);restore.current=null},[revision])
  const ids=files.map(file=>file.id+':'+!!file.count+':'+(file.count>=64)+':'+!!file.done+':'+!!file.cancelled).join(',')
  useEffect(()=>{
    if(!enabled)return
    let stale=false
    async function sample(){
      for(const file of files){
        if(stale)return
        if(cache.current[file.id]||!file.count||(!file.live&&!file.done&&file.count<64&&!file.cancelled&&!file.issue))continue
        const epoch=cache.current
        try{
          const rows=await invokeWindow('view_window',{ids:[file.id],start:0,limit:64,chronological:false})
          if(!stale&&cache.current===epoch&&Array.isArray(rows)&&rows.length){
            const data=profile(rows)
            epoch[file.id]=data
            setSamples({...epoch})
          }
        }catch{}
      }
    }
    sample()
    return ()=>{stale=true}
  },[ids,revision,enabled])
  const available=files.map(file=>samples[file.id])
  const attributes=Object.fromEntries(['ip','bytes','service','duration','trace'].map(key=>[key,available.some(data=>data?.[key])]))
  const roots=[...new Set(available.flatMap(sample=>sample?.roots??[]))]
  return {samples,...attributes,roots,json:roots.length>0&&available.every(sample=>sample?.json),ready:available.every(Boolean),http:files.length>0&&files.every(file=>file.rule?.format==='nginx_access'||samples[file.id]?.http)}
}
export function Menu({name,label,title,icon,children,align='right'}){
  const [open,setOpen]=useState(false)
  const root=useRef(null)
  useEffect(()=>{
    if(!open)return
    const outside=event=>{if(!root.current?.contains(event.target))setOpen(false)}
    function escape(event){
      if(event.key==='Escape'){event.stopPropagation();setOpen(false);root.current.firstChild.focus()}
    }
    document.addEventListener('pointerdown',outside)
    document.addEventListener('focusin',outside)
    document.addEventListener('keydown',escape,true)
    return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('focusin',outside);document.removeEventListener('keydown',escape,true)}
  },[open])
  return <div className={'menu-root '+name} ref={root}>
    <button type="button" className="menu-trigger" title={title||label} aria-label={title||label} aria-expanded={open} onClick={()=>setOpen(!open)}>
      {icon}{label&&<>{label}<IconChevronDown/></>}
    </button>
    {open&&<div className={'reading-menu '+align} onClick={event=>{if(event.target.closest('button')){root.current.firstChild.focus({preventScroll:true});setOpen(false)}}}>{children}</div>}
  </div>
}
export function SessionStrip({tabs,session,rename,add,count,live}){
  const t=useT()
  const track=useRef(null)
  const [overflow,setOverflow]=useState(false)
  useLayoutEffect(()=>{
    const node=track.current
    const resize=()=>{
      const strip=node.parentElement
      const style=getComputedStyle(strip)
      const available=strip.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)-strip.lastElementChild.offsetWidth-parseFloat(style.columnGap)
      setOverflow(node.scrollWidth>available+1)
      node.querySelector('[aria-pressed=true]')?.parentElement.scrollIntoView({block:'nearest',inline:'nearest'})
    }
    const observer=new ResizeObserver(resize)
    observer.observe(node.parentElement)
    resize()
    return ()=>observer.disconnect()
  },[tabs,overflow,count])
  const move=direction=>track.current.scrollBy({left:direction*track.current.clientWidth*.8})
  const title=tab=>tab.id===1&&tab.title==='标签页 1'?t('日志浏览'):tab.title.replace(/^标签页 /,t('标签页')+' ')
  return <div className="session-strip" aria-label={t('切换标签页')}>
    {overflow&&<button className="icon" aria-label={t('向左滚动')} onClick={()=>move(-1)}><IconChevronLeft/></button>}
    <div className="session-track" ref={track}>
      {tabs.sessions.map(tab=>{
        const active=tab.id===tabs.active
        const name=title(tab)
        return <div className="session-tab" key={tab.id}>
          <button aria-pressed={active} title={tab.title} onClick={()=>!active&&session('switch_session',{id:tab.id})} onDoubleClick={()=>rename(tab)}>
            {(active?live:tab.liveCount>0)&&<i className="session-live" aria-label={t('实时日志')}/>}
            <span>{name}</span><small>{active?count:tab.count}</small>
          </button>
          <button className="icon" aria-label={t('关闭标签页')+' '+name} onClick={()=>session('close_session',{id:tab.id})}><IconX/></button>
        </div>
      })}
    </div>
    {overflow&&<>
      <button className="icon" aria-label={t('向右滚动')} onClick={()=>move(1)}><IconChevronRight/></button>
      <Menu name="session-list" title={t('全部标签页')} icon={<IconChevronDown/>}>
        {tabs.sessions.map(tab=><button key={tab.id} aria-pressed={tab.id===tabs.active} onClick={()=>session('switch_session',{id:tab.id})}>{title(tab)}</button>)}
      </Menu>
    </>}
    {add}
  </div>
}
export function WorkspaceHeader({brand,source,sourceTag,sourcePath,onSourceMenu,dirty,drawer,toggleSources,actions,analysis,more,focused,exit,sourceClear,chart}){
  const translate=useT()
  return <header className="workspace-header" data-tauri-drag-region="">
    {brand}<i className="divider"/>
    <button className="source-picker" aria-label={translate('管理来源')} aria-description={sourcePath} aria-expanded={drawer} title={[translate('管理来源'),sourcePath].filter(Boolean).join('\n')} onClick={toggleSources} onContextMenu={onSourceMenu}>
      <IconBraces/><span>{source}</span>{sourceTag&&<b className="source-tag">{sourceTag}</b>}{dirty&&<small aria-label={translate('有未保存变更')}>●</small>}<IconChevronDown/>
    </button>
    {sourceClear&&<button className="icon" title={translate('清除分组')} aria-label={translate('清除分组')} onClick={sourceClear}><IconX/></button>}
    <div className="drag-space" data-tauri-drag-region=""/>
    {focused?<button title={translate('退出专注')} onClick={exit}><IconX/>{translate('退出专注')}</button>:<>
      <button className="distribution-toggle" title={translate('图表')} aria-label={translate('图表')} aria-expanded={chart.showChart} onClick={chart.toggleChart}><IconChartHistogram/><span>{translate('图表')}</span></button>
      <Menu name="analysis-menu" label={translate('分析')} icon={<IconChartHistogram/>}>{analysis}</Menu>
      {actions}
      <i className="divider"/><Menu name="more-menu" title={translate('更多操作')} icon={<IconDots/>}>{more}</Menu>
    </>}
  </header>
}
export function ViewMenu({mode,preset,manual,choose,children}){
  const translate=useT()
  const choices=[[0,'general','表格 · 通用',IconTable],[0,'http','表格 · HTTP',IconTable],[0,'json','表格 · JSON',IconBraces],[3,null,'智能摘要',IconListDetails],[1,null,'原文',IconTerminal2],[2,null,'键值',IconListDetails]]
  const [,,label,Icon]=choices.find(([index,key])=>index===mode&&(!key||key===preset))
  return <div className="menu-root view-menu"><Dropdown.Root modal={false}>
    <Dropdown.Trigger className="menu-trigger" title={translate('阅读方式')} aria-label={translate('阅读方式')}><Icon/>{translate(label)}<IconChevronDown/></Dropdown.Trigger>
    <Dropdown.Content align="end" sideOffset={6} collisionPadding={8} className="reading-menu view-options">
      <Dropdown.Label>{translate('阅读方式')}</Dropdown.Label>
      <Dropdown.RadioGroup value={label}>
        {choices.map(([index,key,name,Symbol])=><Dropdown.RadioItem asChild key={name} value={name} onSelect={()=>choose(index,key)}>
          <button type="button"><Symbol/>{translate(name)}<Dropdown.ItemIndicator className="push"><IconCheck/></Dropdown.ItemIndicator></button>
        </Dropdown.RadioItem>)}
      </Dropdown.RadioGroup>
      <Dropdown.CheckboxItem checked={mode===0&&!manual} onCheckedChange={enabled=>choose(0,enabled?'auto':preset)} asChild>
        <button type="button">{translate('自动选择预设')}<span className="push auto-switch"/></button>
      </Dropdown.CheckboxItem>
      <hr/>
      {React.Children.map(children,child=>{
        if(!child)return null
        const checked=child.props['aria-pressed']
        if(checked===undefined)return <Dropdown.Item asChild>{child}</Dropdown.Item>
        return <Dropdown.CheckboxItem asChild checked={checked} onSelect={event=>event.preventDefault()}>
          <button type="button" onClick={child.props.onClick}><span className="option-box"><Dropdown.ItemIndicator><IconCheck/></Dropdown.ItemIndicator></span>{child.props.children}</button>
        </Dropdown.CheckboxItem>
      })}
    </Dropdown.Content>
  </Dropdown.Root></div>
}
export function StatusBar({date,zone,failed,unavailable,scanning,loading,percent,total,count,preview,jump,cancel,encoding}){
  const translate=useT()
  return <footer>
    <IconCalendar/>{scanning?<><span>{translate('正在索引')}{percent!=null?' '+percent+'%':''} · {translate('已读取')} {total}</span><button onClick={cancel}>{translate('取消索引')}</button></>:failed||unavailable?<strong className="WARN">{translate(unavailable?'待查询':'部分读取')}</strong>:<span>{date} {date&&'·'} {zone}</span>}
    {encoding}
    {preview}
    {loading&&<span role="status" className="window-status"><i className="metric-spinner"/>{translate('读取中…')}</span>}
    {!scanning&&<button className="push page-range" title={translate('跳转定位 (Ctrl/⌘ + G)')} aria-live="polite" onClick={jump}>{count}{total!==count&&' / '+total} {translate('条记录')}</button>}
  </footer>
}
