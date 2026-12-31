import {IconSettings,IconPlug,IconSparkles,IconLayoutGrid,IconInfoCircle,IconBroadcast} from '@tabler/icons-react'
import RecentList from './RecentList'
import Settings,{defaults as preferences,fontStyle,normalized} from './Settings'
import CommandPalette from './CommandPalette'
import {I18nContext,useT,setZone,clock} from './i18n'
import React,{lazy,Suspense,useEffect,useLayoutEffect,useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import './tokens.css'
import logo from './happylog.svg'
import {IconBookmark,IconBookmarkFilled,IconHistory,IconDots,IconColumns,IconArrowUp,IconArrowDown,IconFocus2,IconMaximize,IconMinimize,IconChartBar,IconDownload,IconActivityHeartbeat,IconLayoutSidebar,IconFolderOpen,IconSun,IconMoon,IconBraces,IconFileText,
 IconClipboard,IconChevronLeft,IconChevronRight,IconAdjustmentsHorizontal,IconTable,IconTerminal2,IconListDetails,IconList,
 IconX,IconRefresh,IconPlayerStop,IconLineHeight,IconPlus,IconFiles,IconSquare,IconCopy,IconMinus,IconKeyboard} from '@tabler/icons-react'
import Analysis from './Analysis'
import Export from './Export'
import {LiveControls,Channels} from './Streams'
import {MonitorButton,MonitorPicker,MonitorManager,ReceiveRate,ActivityCount} from './Monitor'
import {initial,QuickLinks,SearchBar,useSearch,useChart,day,selectionFilter} from './Search'
import {Row,Detail,keyOf,useDetailSize} from './Events'
import {defaults,labels,Panel,ColumnPanel,Jump} from './Tools'
import './style.css'
import './search.css'
import './workspace.css'
import VirtualList,{invokeWindow,createWindowBuffer,createWindowQueue,payloadBytes,bufferBudget} from './VirtualList'
import {useSelection,SelectionBar} from './Selection'
import {summaryDefaults} from './JsonDisplay'
import {HIGHLIGHT_COLORS,VIRTUAL_ROW_HEIGHT} from './tokens.js'
import FindSplit from './FindSplit'
import Highlights,{compileRules,HighlightContext} from './Highlights'
import ContextMenu from './ContextMenu'
import {Ops,OutcomeSummary,SourceDirectory,SourceGroups} from './Ops'
import {describeSources} from './sourceLabels'
import {copyToClipboard} from './Tools'
import './ops.css'
import Parallel from './Parallel'
import Markers,{useRolling,rollingRange} from './Markers'
import AboutDialog from './AboutDialog'
import {initialAppInfo,readAppInfo} from './appMeta'

import './phase4.css'
import './about.css'

const Providers=lazy(()=>import('./Providers'))
const AiAssistant=lazy(()=>import('./AiAssistant'))
const Compare=lazy(()=>import('./Compare'))
const Clusters=lazy(()=>import('./Clusters'))
const Dedup=lazy(()=>import('./Dedup'))
const Rules=lazy(()=>import('./Rules'))
const Scenarios=lazy(()=>import('./Scenarios'))
const Timeline=lazy(()=>import('./Timeline'))
const Evidence=lazy(()=>import('./Evidence'))

async function optional(command,args){
  try{return await invoke(command,args)}
  catch(error){if(!/unknown|not found|unsupported|unimplemented|not implemented|unexpected|未实现/i.test(String(error)))throw error}
}
const invoke=window.__TAURI__.core.invoke
const platform=(()=>{
  const value=Object.hasOwn(navigator,'platform')?navigator.platform:navigator.userAgentData?.platform||navigator.platform||''
  return /^mac/i.test(value)?'mac':/^win/i.test(value)?'windows':''
})()
const appWindow=window.__TAURI__.window?.getCurrentWindow?.()
function WindowControls(){
  const [maximized,setMaximized]=useState(false)
  useEffect(()=>{
    async function sync(){
      try{setMaximized(await appWindow.isMaximized?.())}catch{}
    }
    sync()
    const subscription=appWindow.onResized?.(sync)
    return ()=>{subscription?.then(unlisten=>unlisten()).catch(()=>{})}
  },[])
  async function toggle(){
    await appWindow.toggleMaximize()
    setMaximized(await appWindow.isMaximized?.()??!maximized)
  }
  return <div className="window-controls">
    <button aria-label="最小化" title="最小化" onClick={()=>appWindow.minimize()}><IconMinus/></button>
    <button aria-label="最大化或还原" title={maximized?'还原':'最大化'} onClick={toggle}>{maximized?<IconCopy/>:<IconSquare/>}</button>
    <button aria-label="关闭窗口" title="关闭窗口" onClick={()=>appWindow.close()}><IconX/></button>
  </div>
}
const PAGE=64
import {WorkspaceHeader,SessionStrip,Menu,ViewMenu,StatusBar,readingState,legacyLayout,baseLayouts,exportKeys,useProfile} from './Reading'
import EncodingSelect from './EncodingSelect'
import {jsonColumnWidth,jsonKeys} from './jsonColumns'
import './reading.css'
const fmt=n=>Number(n??0).toLocaleString('zh-CN')
const sum=files=>files.reduce((n,f)=>n+Number(f.count??0),0)
const canFollow=item=>!item.live&&!item.temporary&&!['array','xml','evtx'].includes(item.rule?.format)
const canReencode=item=>item.live?item.live.fileFollow:item.rule?.format!=='evtx'
const SIDEBAR_MIN=180
const SIDEBAR_MAX=420
const clampSidebar=value=>Math.min(SIDEBAR_MAX,Math.max(SIDEBAR_MIN,value))
function customLayout(reading){
  return Object.entries(reading.layouts).some(([preset,layout])=>layout.pinned.length||layout.hidden.length||Object.values(layout.widths).some(Boolean)||layout.order.join()!==baseLayouts[preset].join())
}
function ruleSignature({fields={},...options}={}){
  const entries=values=>Object.entries(values).filter(([,value])=>value).sort()
  return JSON.stringify([entries(options),entries(fields)])
}
const affectsLineBoundaries=(oldRule={},newRule={})=>['format','start','encoding'].some(key=>(oldRule[key]||'')!==(newRule[key]||''))
function Brand(){return <div className="brand"><img src={logo} width="31" height="31" alt=""/>HappyLog</div>}
function Toast({toast,close,undo}){
  if(!toast)return null
  return <div className="toast" role={toast.error?'alert':'status'}>
    <span>{toast.message}</span>
    {toast.bookmark&&<button onClick={()=>{undo(toast.bookmark);close()}}>撤销</button>}
    <button className="icon" title="关闭提示" aria-label="关闭提示" onClick={close}><IconX/></button>
  </div>
}
function fingerprint(files,{reading,metadata={},marks,saved,compact,collapsed,mode,sidebarWidth,wrap,highlights}){
  return JSON.stringify([metadata,files.map(file=>[file.id,file.path,file.rule,!!file.live]),reading.layouts,reading.preset,marks,saved,compact,collapsed,mode,sidebarWidth,wrap,highlights])
}
function ConfirmPanel({request,close}){
  const t=useT()
  if(!request)return null
  return <Panel title={t('请确认')} close={close}><p>{t(request.message)}</p><div className="lineup"><button className="push" onClick={close}>{t('取消')}</button><button className="btn primary" onClick={()=>{close();request.onConfirm()}}>{t('继续')}</button></div></Panel>
}
class AppBoundary extends React.Component{
  state={failed:false}
  static getDerivedStateFromError(){return {failed:true}}
  componentDidCatch(error){console.error('HappyLog interface error',error)}
  render(){
    if(this.state.failed)return <div className="app error-screen"><section><h1>界面加载失败</h1><p>请重新加载 HappyLog。</p><button className="btn primary" onClick={()=>window.location.reload()}>重新加载</button></section></div>
    return this.props.children
  }
}
function DesktopWindow(){
  useLayoutEffect(()=>{
    if(platform!=='windows'||!appWindow)return
    let frame
    function reveal(){
      clearTimeout(fallback)
      cancelAnimationFrame(frame)
      invoke('ui_ready',{dark:document.documentElement.dataset.theme==='dark'})
        .catch(error=>console.error('HappyLog window error',error))
    }
    const fallback=setTimeout(reveal,250)
    frame=requestAnimationFrame(()=>{frame=requestAnimationFrame(reveal)})
    return ()=>{clearTimeout(fallback);cancelAnimationFrame(frame)}
  },[])
  return <AppBoundary><Desktop/></AppBoundary>
}
function Desktop(){
  const [settings,setSettings]=useState(preferences)
  const [appInfo,setAppInfo]=useState(initialAppInfo)
  function apply(value){
    const config=normalized(value)
    document.documentElement.lang=config.language
    setZone(config.timezone)
    setSettings(config)
  }
  useEffect(()=>{optional('get_settings').then(value=>{if(value?.language)apply(value)}).catch(()=>{})},[])
  useEffect(()=>{
    let current=true
    readAppInfo().then(value=>{if(current)setAppInfo(value)})
    return ()=>{current=false}
  },[])
  async function saveSettings(patch){
    const result=patch?await optional('save_settings',{patch}):await optional('reset_settings')
    if(result?.language)apply(result)
  }
  return <I18nContext.Provider value={settings.language}><App settings={settings} saveSettings={saveSettings} appInfo={appInfo}/></I18nContext.Provider>
}
const SourceList=React.memo(function SourceList({files,sourceFilter,source,origins,sourceActions,setSourceActions,setDrawer,setRules,actions}){
  const t=useT()
  const focusSource=id=>actions.current.focusSource(id)
  const stream=(...args)=>actions.current.stream(...args)
  return <div className="sources">{files.filter(f=>files.length<5||!sourceFilter||[f.name,f.path,origins[f.id].alias].some(value=>value?.toLowerCase().includes(sourceFilter.toLowerCase()))).map(f=>{
    const origin=origins[f.id]
    const Icon=/\.(nd)?jsonl?$/i.test(f.name)?IconBraces:IconFileText
    const busy=!f.done&&!f.cancelled&&!f.issue
    const act=action=>actions.current.change(f,action).catch(error=>actions.current.warn(String(error)))
    return <div className={'source '+(source===f.id?'selected':'')} key={f.id} onContextMenu={event=>actions.current.sourceMenu(event,f)} onClick={event=>{
      if(!event.target.closest('button,input,select,a'))focusSource(f.id)
    }}>
      <button className="select" aria-label={origin.tag?`${origin.alias} · ${origin.tag}`:undefined} title={[f.path,f.size!=null&&fmt(f.size)+' B',f.count!=null&&fmt(f.count)+' 条记录',f.encoding].filter(Boolean).join(' · ')} aria-pressed={source===f.id} onClick={()=>focusSource(f.id)}>
        <Icon/><span>{origin.alias}</span></button>
      <button className="icon source-more" aria-label={t('来源操作')} aria-expanded={sourceActions===f.id}
        onClick={()=>setSourceActions(sourceActions===f.id?null:f.id)}><IconDots/></button>
      <div className="source-actions" role="group" aria-label={f.name+' 操作'} onClick={event=>{event.stopPropagation();setSourceActions(null)}}>
        {!f.live&&canFollow(f)&&<>
          <button className="icon" title={t('解析规则')} onClick={()=>{setDrawer(false);setRules(f)}}><IconAdjustmentsHorizontal/></button>
          <button className="icon" title={t('仅跟新增')} aria-label={t('仅跟新增')} onClick={()=>actions.current.startMonitor([f],'new')}><IconArrowDown/></button>
          <button className="icon" title={t('从头跟随')} aria-label={t('从头跟随')} onClick={()=>actions.current.startMonitor([f],'history')}><IconHistory/></button>
        </>}
        {!f.live&&<button className="icon" title={busy?'取消索引':'重新载入'} onClick={()=>act(busy?'cancel':'reload')}>
          {busy?<IconPlayerStop/>:<IconRefresh/>}</button>}
        <button className="icon remove-source" title={t('移除来源')} aria-label={t('移除来源，不删除文件')} onClick={()=>act('remove')}><IconX/></button>
      </div>
      <SourceDirectory origin={origin} path={f.path}/>
      {!f.live&&(f.changed||f.appended>0)&&<small className={f.changed?'ERROR':'monitor-ok'}>{f.changed?t('需重载'):`+${fmt(f.appended)} B`}</small>}
      {f.live&&(files.length>1?<details className="source-live"><summary>{f.live.stopped?t('已停止读取'):f.live.ended?t('输入已结束'):t('实时监控')} · {fmt(f.live.received)}</summary><LiveControls file={f} run={stream}/></details>:<LiveControls file={f} run={stream}/>)}
      {f.cancelled&&<small>{t('已取消')}</small>}
      {f.issue&&<strong>{f.issue}</strong>}
      {busy&&<progress value={f.read} max={Math.max(f.size,1)}/>}
    </div>
  })}
  </div>
})

function App({settings,saveSettings,appInfo}){
  const t=useT()
  const [about,setAbout]=useState(false)
  const sourceHandlers=useRef(null)
  useLayoutEffect(()=>{sourceHandlers.current={focusSource,stream,startMonitor,change,warn,sourceMenu}})
  const [marks,setMarks]=useState({})
  const [saved,setSaved]=useState([])
  const restored=useRef(null)
  const [tool,setTool]=useState('')
  const [focus,setFocus]=useState(()=>localStorage.readingFocus==='true')
  const [durationBars,setDurationBars]=useState(()=>localStorage.durationBars==='true')
  const [reading,setReading]=useState(()=>readingState())
  const patchReading=patch=>setReading(old=>({...old,...patch}))
  const [expanded,setExpanded]=useState(false)
  const sampleRestore=useRef(null)
  const findRef=useRef(null)
  const [wrap,setWrap]=useState(()=>localStorage.happylogWrap==='true')
  const [overview,setOverview]=useState(()=>localStorage.happylogOverview==='true')
  const [baselineRow,setBaselineRow]=useState(null)
  const [context,setContext]=useState(null)
  const [highlights,setHighlights]=useState(()=>{
    try{const saved=JSON.parse(localStorage.happylogHighlights);return Array.isArray(saved)?saved:[]}catch{return []}
  })
  const compiled=React.useMemo(()=>compileRules(highlights),[highlights])
  useEffect(()=>{localStorage.happylogHighlights=JSON.stringify(highlights)},[highlights])
  useEffect(()=>{localStorage.happylogWrap=String(wrap)},[wrap])
  const [split,toggleSplit]=useState(false)
  const [tail,setTail]=useState(null)
  const [loading,setLoading]=useState(false)
  const scrolling=useRef(false)
  const scrollRequest=useRef(null)
  const [queueWindow]=useState(createWindowQueue)
  const [scrollTarget,requestScroll]=useState(null)
  const [readFailure,setReadFailure]=useState(null)
  const lastPage=useRef(null)
  const [retryRead,retry]=React.useReducer(attempt=>attempt+1,0)
  const resizeColumn=useRef(null)
  const draggingColumn=useRef(null)
  const [light,setLight]=useState(document.documentElement.dataset.theme!=='dark')
  const [compact,setCompact]=useState(true)
  const [maskReading,setMaskReading]=useState(!!settings.privacy?.mask_reading)
  useEffect(()=>setMaskReading(!!settings.privacy?.mask_reading),[settings])
  const [collapsed,setCollapsed]=useState(()=>localStorage.sidebarCollapsed!=='false')
  const [drawer,setDrawer]=useState(false)
  function collapseSidebar(value){
    localStorage.sidebarCollapsed=String(value)
    setCollapsed(value)
    setDrawer(false)
  }
  const [sidebarWidth,setSidebarWidth]=useState(()=>clampSidebar(Number(localStorage.sidebarWidth)||(window.innerWidth<=1080?195:220)))
  const sidebarResize=useRef(null)
  const [files,setFiles]=useState([])
  const [discovering,setDiscovering]=useState(false)
  const [managerOpen,setManagerOpen]=useState(false)
  const [managerWidth,setManagerWidth]=useState(()=>Math.min(480,Math.max(280,Number(localStorage.monitorWidth)||320)))
  const [sourceStyle,setSourceStyle]=useState('both')
  const [source,setSource]=useState(null)
  const [sourceActions,setSourceActions]=useState(null)
  const [rows,setRows]=useState([])
  const [revision,setRevision]=useState(0)
  const [mode,setMode]=useState(1)
  const [summaryLayout,setSummaryLayout]=useState(()=>{
    try{
      const saved=JSON.parse(localStorage.happylogSummaryFields)
      if(Array.isArray(saved?.order)&&Array.isArray(saved.hidden))return saved
    }catch{}
    return {order:summaryDefaults,hidden:[],widths:{},pinned:[]}
  })
  const [start,setStart]=useState(0)
  const [selected,select]=useState('')
  const [detailsOpen,setDetailsOpen]=useState(false)
  const selectedSnapshot=useRef(null)
  const [notifications,setNotifications]=useState([])
  const [ignoredAppends,setIgnoredAppends]=useState({})
  const [ignoredDecode,setIgnoredDecode]=useState({})
  const toast=notifications[0]
  function notify(message,options={}){
    setNotifications(queue=>queue.at(-1)?.message===message&&!options.bookmark?queue:[...queue,{message,...options}])
  }
  function dismiss(){setNotifications(queue=>queue.slice(1))}
  function warn(message){notify(message,{error:true})}
  const [workspaceName,setWorkspaceName]=useState('未命名工作区')
  const [baseline,setBaseline]=useState('')
  const [choosing,setChoosing]=useState(false)
  const [imports,setImports]=useState(0)
  const [metadata,setMetadata]=useState({})
  const [group,setGroup]=useState(null)
  const [bundle,setBundle]=useState(null)
  const origins=React.useMemo(()=>describeSources(files,metadata),[files,metadata])
  const directoryFilter=group?.key==='directory'?group.value:[]
  const grouped=group?files.filter(file=>group.key==='directory'?directoryFilter.includes(origins[file.id].directory):metadata[file.id]?.[group.key]===group.value):[]
  const activeGroup=!source&&grouped.length>0?group:null
  const subset=source?files.filter(file=>file.id===source):activeGroup?grouped:files
  const profile=useProfile(subset,revision,sampleRestore,mode===0||mode===3)
  const preset=reading.preset==='auto'?(profile.http?'http':profile.json?'json':'general'):reading.preset
  const json=preset==='json'
  const originalLayout=reading.layouts[preset]
  const jsonDefaults=profile.roots.slice(0,7)
  const availableJson=React.useMemo(()=>{
    if(!json&&mode!==3)return [...new Set(rows.slice(0,32).flatMap(row=>Object.keys(row.fields??{})))].slice(0,128)
    const windowKeys=jsonKeys(rows)
    return [...new Set([...profile.roots,...windowKeys.roots,...subset.flatMap(file=>profile.samples[file.id]?.paths??[]),...windowKeys.paths])]
  },[json,mode,rows,profile.samples,source])
  const layout=React.useMemo(()=>{
    if(preset==='general'&&subset.length===1&&originalLayout.order.includes('_origin'))return {...originalLayout,order:originalLayout.order.filter(key=>key!=='_origin')}
    if(preset==='general'&&subset.length>1&&!originalLayout.order.includes('_origin'))return {...originalLayout,order:['_origin',...originalLayout.order]}
    if(json&&!originalLayout.order.length)return {...originalLayout,order:jsonDefaults.length?jsonDefaults:availableJson.slice(0,7)}
    if(preset!=='http'||originalLayout.order.join()!==baseLayouts.http.join()||originalLayout.pinned.length||originalLayout.hidden.length||Object.keys(originalLayout.widths).length)return originalLayout
    return {...originalLayout,order:originalLayout.order.map(key=>key==='service'&&!profile.service&&profile.ip?'ip':key==='duration'&&!profile.duration&&profile.bytes?'bytes':key)}
  },[originalLayout,preset,subset.length,availableJson,profile.service,profile.ip,profile.duration,profile.bytes])
  const setLayout=update=>setReading(old=>({...old,preset,layouts:{...old.layouts,[preset]:typeof update==='function'?update(layout):update}}))
  const size=useDetailSize(collapsed||focus?0:sidebarWidth,reading,patchReading,!!files.length,compact)
  const snapshot={metadata,group,layout:legacyLayout(json?reading.layouts.general:layout),reading,marks,saved,compact,collapsed,mode,sidebarWidth,wrap,highlights}
  const signatureView=fingerprint(files,snapshot)
  const initialRules=useRef(new Map())
  const dirty=baseline?baseline!==signatureView:
    Object.keys(metadata).length>0||Object.keys(marks).length>0||saved.length>0||customLayout(reading)||
    files.some(file=>initialRules.current.has(file.id)&&initialRules.current.get(file.id)!==ruleSignature(file.rule))
  const dirtyRef=useRef(false)
  dirtyRef.current=dirty
  const [confirm,setConfirm]=useState(null)
  const [dragging,setDragging]=useState(false)
  const [sourceFilter,setSourceFilter]=useState('')
  const [rules,setRules]=useState(null)
  const [analysis,setAnalysis]=useState(null)
  const [range,setRange]=useState(null)
  const [channels,setChannels]=useState(false)
  const [markers,setMarkers]=useState([])
  const [atTail,setAtTail]=useState(true)
  const previous=useRef({})
  const lastId=useRef(0)
  const list=useRef()
  const tableHeader=useRef()
  const pageFocus=useRef(null)
  const pendingPage=useRef(null)
  const committedPage=useRef(null)
  const adjacent=useRef(null)
  const prefetchBusy=useRef(false)
  const [keyboardRows,setKeyboardRows]=useState(false)
  const [pageLimit,setPageLimit]=useState(PAGE)
  const expandPage=React.useCallback(()=>setPageLimit(PAGE),[])
  const streams=subset.filter(file=>file.live)
  const liveFiles=files.filter(file=>file.live)
  const candidates=files.filter(canFollow)
  const managerVisible=managerOpen&&!!liveFiles.length
  const [restarting,setRestarting]=useState(false)
  const received=streams.reduce((total,item)=>total+(item.live.roundReceived??item.live.received),0)
  const errors=streams.reduce((total,item)=>total+(item.live.roundErrors??0),0)
  const started=liveFiles.reduce((earliest,item)=>Math.min(earliest,item.live.started||Infinity),Infinity)
  const since=Number.isFinite(started)?clock(started*1000).slice(0,8):''
  const receiving=streams.filter(item=>!item.live.ended&&!item.live.stopped)
  const stopped=streams.filter(item=>item.live.stopped&&!item.live.ended)
  const unseen=streams.reduce((total,item)=>total+item.live.unseen,0)
  const paused=streams.some(item=>item.live.paused)
  const [jumping,setJumping]=useState(0)
  useEffect(()=>{
    if(!toast)return
    const timer=setTimeout(dismiss,toast.bookmark?8000:toast.error?6500:3500)
    return ()=>clearTimeout(timer)
  },[toast])
  useEffect(()=>{
    const drag=window.__TAURI__.event?.listen('happylog://drag',({payload})=>{
      const state=payload?.state??payload
      setDragging(state==='enter'||state==='over')
      if(state==='drop')setImports(count=>count+1)
      if(state==='done'){
        setImports(count=>Math.max(0,count-1))
        refresh().catch(reason=>warn(String(reason)))
      }
    })
    const batchReady=window.__TAURI__.event?.listen('happylog://first-batch',()=>refresh().catch(reason=>warn(String(reason))))
    const closing=appWindow?.onCloseRequested?.(event=>{
      if(!dirtyRef.current)return
      event.preventDefault()
      setConfirm({message:'工作区有未保存的变更。放弃变更并关闭窗口？',onConfirm:()=>appWindow.destroy()})
    })
    for(const subscription of [drag,closing,batchReady])subscription?.catch(reason=>warn(String(reason)))
    return ()=>{for(const subscription of [drag,closing,batchReady])subscription?.then(unlisten=>unlisten()).catch(()=>{})}
  },[])
  const search=useSearch(subset,revision,()=>{
    pageFocus.current=null;setStart(0);setJumping(1);list.current?.scrollTo(0,0)
  },warn,!!range||!!bundle)
  const {result,applied,unavailable}=search
  const chart=useChart(search,focus,reading.chartOpen,chartOpen=>{
    localStorage.chartOpen=String(chartOpen)
    patchReading({chartOpen})
  })
  const columns=profile.ready?{service:profile.service,duration:profile.duration,trace:profile.trace,...result?.columns}:result?.columns??{service:true,trace:true,duration:true}
  const hits=applied.locate?result?.hits??0:0
  const canSplit=hits>0||Object.keys(marks).length>0
  const preview=subset.find(item=>!item.done&&!item.live&&!item.cancelled)
  async function showTail(){
    setTool('')
    try{setTail(await invoke('tail_preview',{id:preview.id,limit:64}))}catch(reason){warn(String(reason))}
  }
  const lineDigits=Math.max(3,...files.map(file=>String(file.count??0).length),...rows.map(row=>String(row.line).length))
  const pinnedOffset=27+lineDigits*7
  const widthOf=key=>Math.max(60,Math.min(900,Number(layout.widths[key])||({time:128,level:84,duration:111,message:240,request:240}[key]||136)))
  const fields=React.useMemo(()=>{
    let pinnedWidth=0
    return layout.order.filter(key=>!layout.hidden.includes(key)&&(json||layout.pinned.includes(key)||
    (!(size.narrow&&['trace','service','ip'].includes(key))&&(reading.preset!=='auto'||columns[key]!==false||!defaults.includes(key)||preset==='http'&&key==='duration'&&profile.duration))))
    .sort((left,right)=>Number(layout.pinned.includes(right))-Number(layout.pinned.includes(left))).map(key=>{
      const left=layout.pinned.includes(key)?pinnedWidth+pinnedOffset:null
      if(left!=null)pinnedWidth+=widthOf(key)
      return [key,json?key:Object.hasOwn(labels,key)?labels[key]:key,left]
    })
  },[layout,json,size.narrow,reading.preset,preset,profile.duration,columns.service,columns.trace,columns.duration,pinnedOffset])
  const grid=pinnedOffset+'px '+fields.map(([key])=>layout.pinned.includes(key)||layout.widths[key]?widthOf(key)+'px':
    json?jsonColumnWidth(key):['message','request'].includes(key)?'minmax(110px,1fr)':defaults.includes(key)||['status','bytes','ip'].includes(key)?'var(--col-'+key+')':'136px').join(' ')
  function addColumn(key){
    setLayout({...layout,order:layout.order.includes(key)?layout.order:[...layout.order,key],hidden:layout.hidden.filter(name=>name!==key)})
    setMode(0)
  }
  const [pending,setPending]=useState(null)
  useEffect(()=>{
    let stale=false
    if(paused&&unseen){
      invoke('pending_matches',{query:{...applied,ids:streams.map(item=>item.id)}})
        .then(value=>{if(!stale)setPending(value)}).catch(()=>{if(!stale)setPending(null)})
    }else setPending(null)
    return ()=>{stale=true}
  },[paused,unseen,applied,source])
  const count=unavailable?0:result?.count??sum(subset)
  const follow=streams.length>0&&atTail&&!selected&&!paused&&!applied.sort&&!applied.locate
  useRolling(search,follow&&!tool&&!bundle&&!range&&analysis==null)
  const chronological=result?applied.sort==='time':subset.length>1&&subset.every(f=>f.cached)
  const batch=useSelection({rows,start,count,result,subset,revision,chronological,fields,json,origins,notify,marks,updateMarks,search})
  const current=rows.find(r=>keyOf(r)===selected)??(selectedSnapshot.current&&keyOf(selectedSnapshot.current)===selected?selectedSnapshot.current:null)
  const kv=mode===2
  const listColumns=mode===0&&!json&&!streams.length?JSON.stringify(fields.map(([key])=>key)):null
  const [loadedDetail,setLoadedDetail]=useState(null)
  const detail=current?.partial&&loadedDetail?.origin===current?loadedDetail.row:current
  useEffect(()=>{
    setLoadedDetail(null)
    if(!detailsOpen||!current?.partial)return
    if(current.detailIndex==null&&current.viewRank==null&&current.detailToken!==result?.token)return
    let stale=false
    const request=current.viewRank!=null
      ?invokeWindow('view_window',{ids:subset.map(file=>file.id),start:current.viewRank,limit:1,chronological}).then(rows=>({rows}))
      :current.detailIndex!=null
      ?invokeWindow('view_window',{ids:[current.id],start:current.detailIndex,limit:1,chronological:false}).then(rows=>({rows}))
      :invokeWindow('query_window',{token:current.detailToken,start:current.detailRank,limit:1,hit:null})
    request
      .then(data=>{
        if(stale)return
        const row=data.rows[0]
        if(!row||keyOf(row)!==keyOf(current)||row.partial)throw Error('记录位置失效，请重新查询')
        setLoadedDetail({origin:current,row})
      })
      .catch(reason=>{if(!stale){setDetailsOpen(false);warn(String(reason))}})
    return ()=>{stale=true}
  },[current,detailsOpen,result?.token])
  const acrossDays=result?.bins?.length?day(result.origin)!==day(result.origin+(result.bins.length-1)*result.width):
    new Set(rows.filter(row=>row.stamp!=null).map(row=>day(row.stamp))).size>1
  const file=files.find(f=>f.id===current?.id)
  function updateSidebarWidth(value){
    const width=clampSidebar(value)
    setSidebarWidth(width)
    localStorage.sidebarWidth=String(width)
  }
  function pick(row,openDetails=true,position=start+rows.indexOf(row),keepSelection=false){
    if(!keepSelection)batch.single(position)
    pendingPage.current=null
    selectedSnapshot.current=row
    select(keyOf(row))
    setDetailsOpen(openDetails)
  }
  function clearPick(keepSelection=false){
    if(!keepSelection)batch.single(null)
    pendingPage.current=null
    selectedSnapshot.current=null
    setExpanded(false)
    select('')
    setDetailsOpen(false)
  }
  function beginSidebarResize(event){
    if(event.button!==0)return
    sidebarResize.current={startX:event.clientX,startWidth:sidebarWidth}
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault()
  }
  function moveSidebarResize(event){
    const resize=sidebarResize.current
    if(!resize)return
    updateSidebarWidth(resize.startWidth+event.clientX-resize.startX)
  }
  function endSidebarResize(event){
    if(!sidebarResize.current)return
    sidebarResize.current=null
    if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId)
  }
  const scanning=!result&&subset.some(f=>!f.done&&!f.live&&!f.cancelled&&!f.issue)
  const bytes=scanning&&subset.reduce((total,file)=>total+(file.size||0),0)
  const percent=bytes?Math.min(99,Math.floor(subset.reduce((total,file)=>total+(file.done?file.size||0:file.read||0),0)*100/bytes)):null
  const failed=result?result.errors?.length>0:subset.some(f=>f.issue||f.cancelled)
  function prepareExport(){
    setRange({columns:json?fields.map(([key])=>'json:'+key):exportKeys(fields.map(([key])=>key==='_origin'?'source':key)),bookmarks:Object.entries(marks).map(([key,note])=>{
      const [id,line]=key.split('-').map(Number)
      return {id,line,note}
    }),ids:subset.map(item=>item.id),token:result?.token,selected:current&&!batch.total?[current.id,current.line]:null,
      ranges:batch.ranges,selectionCount:batch.total,chronological,incomplete:scanning||failed,filtered:search.filtered,count,hits:applied.locate?result?.hits:null,conditions:search.chips.map(([label])=>label)})
  }
  function updateMarks(updated){
    setMarks(updated)
    if(applied.pins&&!applied.selectionOnly&&!applied.requestOnly)search.submit({...applied,pins:Object.keys(updated).map(key=>key.split('-').map(Number))})
  }
  function undoBookmark({key,note}){
    if(Object.hasOwn(marks,key))return
    updateMarks({...marks,[key]:note})
  }
  function toggleMark(row=current){
    if(!row)return
    const selected=keyOf(row)
    const updated={...marks}
    if(Object.hasOwn(updated,selected)){
      const note=updated[selected]
      delete updated[selected]
      if(note)notify('已移除带备注书签',{bookmark:{key:selected,note}})
    }else updated[selected]=''
    updateMarks(updated)
  }
  function bookmarks(){
    const options={...initial,pins:Object.keys(marks).map(key=>key.split('-').map(Number))}
    if(source){search.restore(options,false);focusSource(null)}
    else search.submit(options)
    setDrawer(false)
  }
  const snapshots=useRef(new Map()),transition=useRef(false),epoch=useRef(0)
  const [tabs,setTabs]=useState(null),[recent,setRecent]=useState([])
  const [rename,setRename]=useState(null)
  const receive=useRef()
  const multi=tabs?.sessions.length>1
  function updateRecent(){
    optional('recent_items').then(items=>{if(Array.isArray(items))setRecent(items)}).catch(()=>{})
  }
  useEffect(()=>{updateRecent()},[files.length,workspaceName,tool])
  useEffect(()=>{
    let disposed=false
    optional('list_sessions').then(data=>{
      if(disposed||!Array.isArray(data?.sessions))return
      setTabs(data)
    }).catch(()=>{})
    return ()=>{disposed=true}
  },[])
  useEffect(()=>{
    if(!tabs)return
    const listener=window.__TAURI__.event?.listen('happylog://open-files',()=>receive.current())
    listener?.then(()=>receive.current()).catch(()=>{})
    return ()=>{listener?.then(stop=>stop()).catch(()=>{})}
  },[!!tabs])
  function capture(){
    return {...snapshot,markers,samples:profile.samples,source,selected,start,detailsOpen,scroll:list.current?.scrollTop,query:applied,
      edits:search.edits,history:search.history,dirty,workspaceName,baseline,baselineRow,split,sourceFilter,
      previous:previous.current,initialRules:initialRules.current,atTail,ignoredAppends,ignoredDecode}
  }
  async function session(command,args={},confirmed=false){
    if(transition.current||choosing||imports||command==='receive_files'&&document.querySelector('dialog[open]')){
      if(command==='receive_files')setTimeout(()=>receive.current(),350)
      return
    }
    const {id}=args
    if(command==='close_session'&&!confirmed&&(id===tabs.active?dirty:snapshots.current.get(id)?.dirty)){
      setConfirm({message:t('标签页有未保存的变更，确认关闭？'),onConfirm:()=>session(command,args,true)})
      return
    }
    transition.current=true
    const old=tabs?.active??1
    const currentView=capture()
    try{
      const response=command==='start_monitor'?await invoke(command,args):await optional(command,args)
      const next=response?.tabs??response
      if(!Array.isArray(next?.sessions))return
      if(next.active!==old){
        epoch.current++
        snapshots.current.set(old,currentView)
        for(const [key,item] of Object.entries(response.views??{}))snapshots.current.set(Number(key),{workspace:item})
        const target=command==='fork_session'||command==='start_monitor'?{metadata,query:args.query,reading,highlights,compact,wrap,mode}:snapshots.current.get(next.active)??{}
        if(command==='start_monitor'&&search.filtered){
          target.query={...applied,range:null,rolling:null,after_lines:null,pins:null,locate:null,sort:'',second:'',manual:false}
        }
        const status=await invoke('status')
        setTool('');setDrawer(false);setContext(null);setBundle(null);setRange(null);setRules(null);setAnalysis(null);setChannels(false);setTail(null)
        restoreView(status,target.workspace?.view??target,target.workspace?.name,target.workspace?null:target)
        if(target.workspace?.status.warnings.length)warn(target.workspace.status.warnings.join('\n'))
        snapshots.current.delete(next.active)
      }
      if(command==='close_session')snapshots.current.delete(id)
      if(response.errors?.length)warn(response.errors.join('\n'))
      setTabs(next)
    }catch(reason){warn(String(reason))}finally{transition.current=false}
  }
  receive.current=()=>session('receive_files')
  const newTab=()=>session('create_session',{title:null})
  const tabAdd=<button className="icon" title={t('新建标签页')} aria-label={t('新建标签页')} onClick={newTab}><IconPlus/></button>
  const tabbar=multi&&<SessionStrip tabs={tabs} session={session} rename={setRename} add={tabAdd} count={files.length} live={!!liveFiles.length}/>
  async function openRecent(item,confirmed=false){
    if(files.length&&item.kind==='workspace'&&!confirmed){
      setConfirm({message:t('打开工作区会替换当前来源及未保存的排障记录。继续打开？'),onConfirm:()=>openRecent(item,true)})
      return
    }
    try{
      const data=await optional('open_recent',{path:item.path,kind:item.kind})
      if(!data)return
      setTool('');setDrawer(false)
      if(item.kind==='workspace')restoreView(data.status,data.view,data.name)
      else{await refresh();focusSource(data[0]??null)}
      updateRecent()
    }catch(reason){setTool('');warn(String(reason))}
  }
  const recentProps={
    items:recent,open:openRecent,
    remove:item=>optional('remove_recent',{path:item.path}).then(updateRecent).catch(reason=>warn(String(reason))),
    clear:()=>setConfirm({message:'清空所有最近打开记录？不会删除本地文件。',onConfirm:()=>
      optional('clear_recent').then(updateRecent).catch(reason=>warn(String(reason)))})
  }
  dirtyRef.current=dirty||Array.from(snapshots.current.values()).some(item=>item.dirty)
  function restoreView(status,state,name,tab=null){
      setDiscovering(!!status.discovering);setManagerOpen(false)
      setMarkers(tab?.markers??[])
      setWorkspaceName(name||tab?.workspaceName||(tab?'未命名工作区':'当前工作区'))
      setSourceFilter('');setNotifications([])
      setIgnoredAppends(tab?.ignoredAppends??{});setIgnoredDecode(tab?.ignoredDecode??{})
      const ids=status.files.map(item=>item.id)
      lastId.current=Math.max(0,...ids)
      pageFocus.current=null
      setJumping(0)
      setRows([]);clearPick();setStart(0);setFiles(status.files)
      setSource(ids.includes(state.source)?state.source:null)
      sampleRestore.current=tab?.samples
      const localMeta=Object.fromEntries(Object.entries(state.metadata??{}).filter(([key])=>ids.includes(+key)))
      setMetadata(localMeta);setGroup(state.group??null)
      const loaded={metadata:localMeta,
        wrap:!!state.wrap,highlights:state.highlights??[],reading:readingState(state),compact:state.compact??true,collapsed:state.collapsed??(localStorage.sidebarCollapsed!=='false'),mode:state.mode??1,
        marks:Object.fromEntries(Object.entries(state.marks??{}).filter(([key])=>ids.includes(Number(key.split('-')[0])))),
        saved:(state.saved??[]).map(item=>({...item,query:{...initial,...item.query}})),
        sidebarWidth:clampSidebar(Number(state.sidebarWidth)||sidebarWidth)
      }
      setWrap(loaded.wrap);setHighlights(loaded.highlights);setBaselineRow(null);toggleSplit(false);setReading(loaded.reading);setExpanded(false);setCompact(loaded.compact);setCollapsed(loaded.collapsed);setMode(loaded.mode)
      setMarks(loaded.marks);setSaved(loaded.saved);updateSidebarWidth(loaded.sidebarWidth)
      setBaseline(tab?tab.baseline??'':fingerprint(status.files,loaded))
      previous.current=tab?.previous??{};initialRules.current=tab?.initialRules??new Map()
      if(tab){
        setBaselineRow(tab.baselineRow??null);toggleSplit(!!tab.split);setSourceFilter(tab.sourceFilter??'');setAtTail(tab.atTail??true)
      }
      search.restore({...initial,facet_fields:state.facetFields??[],...state.query})
      if(tab)search.restoreTab(tab.history??[],tab.edits??null)
      restored.current=!ids.length||status.warnings.length||!state.query&&tab?null:state
      setRevision(value=>value+1)
      if(status.warnings.length)warn(status.warnings.join('\n'))

  }
  async function workspace(action,confirmed=false){
    if(action==='open'&&files.length&&!confirmed){setConfirm({message:'打开工作区会替换当前来源及未保存的排障记录。继续打开？',onConfirm:()=>workspace(action,true)});return}
    try{
      const view={...snapshot,source,facetFields:applied.facet_fields??[],query:applied,start,selected,detailsOpen,scroll:list.current?.scrollTop}
      const response=await invoke('workspace',{action,view:action==='open'?null:view})
      if(!response)return
      setTool('');setDrawer(false)
      if(action!=='open'){
        setWorkspaceName(response.name||'当前工作区')
        setBaseline(signatureView);notify(t('工作区已保存'));return
      }
      restoreView(response.status,response.view,response.name)
    }catch(error){setTool('');warn(String(error))}
  }
  function focusSource(id){
    setGroup(null)
    setSourceActions(null)
    restored.current=null
    pageFocus.current=null
    setAtTail(true)
    setDrawer(false)
    setSource(id);setStart(0);clearPick();list.current?.scrollTo(0,0)
  }
  async function paste(content,title=null){
    try{
      const id=await invoke('paste_log',{content,title})
      await refresh()
      setTool('');focusSource(id)
    }catch(reason){warn(String(reason))}
  }
  useEffect(()=>{
    function clipboard(event){
      if(document.querySelector('dialog[open]')||event.target.closest('textarea,input,select,[contenteditable]'))return
      const text=event.clipboardData?.getData('text/plain')
      if(text?.trim()){event.preventDefault();paste(text)}
    }
    document.addEventListener('paste',clipboard)
    return ()=>document.removeEventListener('paste',clipboard)
  })
  async function refresh(){
    if(transition.current)return
    const generation=epoch.current
    const status=await invoke('status')
    if(transition.current||generation!==epoch.current)return
    const newest=status.files.at(-1)?.id
    if(newest>lastId.current){
      lastId.current=newest
      if(!status.discovering||!status.files.at(-1)?.live)focusSource(null)
    }
    setDiscovering(!!status.discovering)
    if(status.warnings.length)warn(status.warnings.join('\n'))
    setFiles(old=>JSON.stringify(old)===JSON.stringify(status.files)?old:status.files)
    return status.files.length&&status.files.every(file=>!file.live&&(file.done||file.issue||file.cancelled))
  }
  useEffect(()=>{
    let stop=false,timer
    async function poll(){
      let stable=false
      try{stable=await refresh()}catch(err){warn(String(err))}
      if(!stop)timer=setTimeout(poll,stable?2000:250)
    }
    poll()
    return ()=>{stop=true;clearTimeout(timer)}
  },[])
  const signature=result?.token!=null?result.token+':'+result.count:JSON.stringify(subset.map(f=>[f.id,Math.min(f.count,start+PAGE),f.cached,f.rule,f.issue,f.live?.revision]))
  const pageScope=result&&listColumns&&subset.length<=8&&!unavailable
    ?JSON.stringify([signature,revision,listColumns]):null
  const rawList=mode===1&&!result&&!chronological&&!streams.length
  const bufferScope=JSON.stringify([revision,result?.token,chronological,count,listColumns,rawList,kv,
    subset.map(file=>[file.id,file.count,file.done,file.cached,file.rule,file.issue,!!file.live])])
  const buffer=React.useMemo(()=>{
    if(streams.length||!count||!result&&subset.some(file=>!file.done))return null
    return result
      ?createWindowBuffer('query_window',{token:result.token,hit:null,kv,columns:JSON.parse(listColumns)},count)
      :createWindowBuffer('view_window',{ids:subset.map(file=>file.id),chronological,rawList,kv},count)
  },[bufferScope])
  const preloadWindow=React.useMemo(()=>buffer&&((start,size,direction,ahead)=>
    queueWindow(()=>buffer.load(start,size,direction,{warm:true,ahead}),true)),[buffer,queueWindow])
  const scrollPreview=loading&&scrollTarget?.start===start&&scrollTarget.scope===bufferScope&&scrollTarget.preview
  const frame=scrollPreview||rows
  const showLiveSource=liveFiles.length>1
  const showFolders=showLiveSource&&new Set(liveFiles.map(file=>origins[file.id].directory)).size>1
  const folderTimer=useRef(null)
  useEffect(()=>()=>clearTimeout(folderTimer.current),[tabs?.active])
  function originAction(event,id,menu){
    event.stopPropagation()
    clearTimeout(folderTimer.current)
    const item=files.find(file=>file.id===id)
    if(!item)return
    if(menu)return sourceMenu(event,item)
    const combine=event.ctrlKey||event.metaKey
    if(event.detail>1)focusSource(id)
    else folderTimer.current=setTimeout(()=>filterDirectory(origins[id].directory,combine),240)
  }
  const displayedRows=React.useMemo(()=>json&&!showLiveSource?frame:frame.map((row,index)=>{
    const base=baselineRow?.stamp??frame[index-1]?.stamp
    const origin=origins[row.id]
    return {...row,_origin:origin?.name,liveSource:showLiveSource&&origin?{...origin,showFolders,sourceStyle}:null,baseline:!!baselineRow&&keyOf(row)===keyOf(baselineRow),delta:row.stamp!=null&&base!=null?(row.stamp-base)/1000:null}
  }),[json,frame,baselineRow,origins,showLiveSource,showFolders,sourceStyle])
  const visibleRows=keyboardRows&&mode===0&&!wrap&&!detailsOpen&&!loading&&count>2*PAGE&&pageLimit<rows.length
    &&!rows.some(row=>marks[keyOf(row)])&&rows.indexOf(current)<pageLimit
    ?displayedRows.slice(0,pageLimit):displayedRows
  useEffect(()=>{
    if(follow)setStart(Math.max(0,Math.floor((count-1)/PAGE)*PAGE))
    else if(start>=count&&start>0)setStart(0)
  },[count,follow])
  useLayoutEffect(()=>{if(follow&&list.current)list.current.scrollTop=list.current.scrollHeight},[rows,follow])
  async function stream(id,action,channel,confirmed=false){
    if(action==='clear'&&!confirmed){
      setConfirm({message:'清空此来源的实时缓存？已保存的录制文件会保留。',onConfirm:()=>stream(id,action,channel,true)})
      return
    }
    try{
      await invoke('stream',{id,action,channel})
      if(['history','new','clear'].includes(action)){setMarkers(old=>old.filter(marker=>marker.lines[id]==null));focusSource(id);setRevision(value=>value+1)}
      await refresh()
    }catch(reason){warn(String(reason))}
  }
  function startMonitor(chosen,mode,discover=false){
    if(!tabs){
      setTool('')
      return stream(chosen[0].id,mode)
    }
    return session('start_monitor',{ids:chosen.map(file=>file.id),mode,discover})
  }
  async function monitorAction(action,all=!source&&!activeGroup,targets=streams){
    if(!tabs)return streams.forEach(item=>stream(item.id,action))
    const restart=action==='restart'
    if(restarting||transition.current)return
    if(restart)setRestarting(true)
    const generation=epoch.current
    try{
      await invoke('monitor_action',{ids:all?[]:targets.map(item=>item.id),action,all})
      if(generation!==epoch.current||transition.current)return
      await refresh()
      if(generation!==epoch.current||transition.current)return
      if(restart||action==='show'){
        if(restart){
          search.restore({...applied,sort:'',second:'',manual:false,locate:null,pins:null,after_lines:null,
            range:applied.rolling?rollingRange(applied.rolling):null},false)
          if(files.every(file=>file.live))focusSource(null)
        }
        clearPick();setRows([]);setAtTail(true);setStart(0);setRevision(value=>value+1)
      }
    }catch(error){warn(String(error))}finally{if(restart)setRestarting(false)}
  }
  function hold(){
    setAtTail(false)
    if(receiving.length)monitorAction('pause')
  }
  function latest(){
    if(paused)monitorAction('resume')
    if(applied.sort||applied.locate)search.submit({...applied,manual:false,sort:'',second:'',locate:null})
    clearPick();setAtTail(true)
  }
  function queryRows(data){
    return data.rows.map((row,index)=>row.partial
      ?{...row,detailRank:data.start+index,detailToken:result.token}:row)
  }
  function prefetchPage(ahead,data){
    adjacent.current=null
    if(!data.pageEpoch||ahead<0||ahead>=count||prefetchBusy.current
      ||payloadBytes(data.rows)>bufferBudget)return
    const slot={scope:pageScope,data:null}
    adjacent.current=slot
    prefetchBusy.current=true
    invokeWindow('query_window',{token:result.token,start:ahead,limit:PAGE,hit:null,columns:JSON.parse(listColumns)})
      .then(page=>{
        if(adjacent.current===slot&&page.start===ahead&&page.pageEpoch&&payloadBytes(page.rows)<=bufferBudget){
          slot.data=page
        }
      }).catch(()=>{}).finally(()=>{prefetchBusy.current=false})
  }
  useLayoutEffect(()=>()=>{pendingPage.current=null},[pageScope,start,search.hit,jumping,loading,wrap])
  useEffect(()=>{
    let stale=false
    const committed=committedPage.current
    committedPage.current=null
    if(committed?.scope===bufferScope&&committed.start===start&&committed.rows===rows)return
    setReadFailure(null)
    adjacent.current=null
    const restore=restored.current
    if(restore&&!result)return
    if(!count){scrollRequest.current=null;restored.current=null;lastPage.current=null;setRows([]);setLoading(false);return}
    if(restore&&restore.start<count&&restore.start!==start){setStart(restore.start);return}
    const hit=jumping&&applied.locate&&result?.hits?search.hit:null
    const scroll=scrollTarget===scrollRequest.current?scrollTarget:null
    if(!scroll&&scrollRequest.current)return
    const isScroll=scroll?.start===start&&hit==null
    const buffered=isScroll&&scroll.scope===bufferScope
    const limit=buffered?scroll.size:PAGE
    const args=result&&{token:result.token,start,limit,hit,kv,columns:JSON.parse(listColumns)}
    const isCurrent=()=>!stale&&scrollRequest.current===scroll
    function read(){
      if(!isCurrent())return null
      if(buffered&&buffer)return buffer.load(start,limit,scroll.direction,scroll)
      if(rawList&&buffer)return buffer.load(start,limit,1,{fast:true})
      return result?invokeWindow('query_window',args)
        :invokeWindow('view_window',{ids:subset.map(file=>file.id),start,limit,chronological,rawList,kv})
    }
    const request=queueWindow(read)
    request.then(data=>{
      if(!isCurrent()||!data)return
      scrollRequest.current=null
      setLoading(false)
      const next=result?queryRows(data):data
      setKeyboardRows(false)
      lastPage.current={scope:bufferScope,start:data.start??start,rows:next}
      setRows(next)
      const matching=next.find(row=>keyOf(row)===selected)
      if(matching)selectedSnapshot.current=matching
      if(restore){
        restored.current=null
        const restoredRow=next.find(row=>keyOf(row)===restore.selected)
        if(restoredRow)pick(restoredRow,restore.detailsOpen!==false,start+next.indexOf(restoredRow))
        else clearPick()
        requestAnimationFrame(()=>{if(list.current)list.current.scrollTop=restore.scroll??0})
      }
      if(pageFocus.current?.start===start){
        const {index,openDetails}=pageFocus.current
        const target=next.at(Math.min(index,next.length-1))
        if(target){
          pageFocus.current.key=keyOf(target)
          pick(target,openDetails,start+next.indexOf(target),pageFocus.current.keepSelection)
        }
        else pageFocus.current=null
      }
      if(result&&data.focus!=null){
        setStart(data.start);pick(next[data.focus],true,data.start+data.focus)
      }
    }).catch(err=>{
      if(!isCurrent())return
      stopReading(String(err))
    })
    return ()=>{stale=true}
  },[signature,start,revision,search.hit,jumping,unavailable,listColumns,scrollTarget,rawList,kv,retryRead])
  function stopReading(error){
    queueWindow.cancel()
    scrollRequest.current=null
    requestScroll(null)
    setLoading(false)
    const previous=lastPage.current
    const restore=previous?.scope===bufferScope&&previous.rows===rows
    if(restore){
      committedPage.current=previous
      setStart(previous.start)
    }else setRows([])
    if(error)setReadFailure({scope:bufferScope,start,error})
  }
  function privacyChanged(config){
    queueWindow.cancel()
    lastPage.current=adjacent.current=pendingPage.current=scrollRequest.current=null
    requestScroll(null);setLoading(false);setContext(null);setTail(null);setBaselineRow(null)
    clearPick();setRows([]);setRevision(value=>value+1)
    if(config)setMaskReading(config.mask_reading)
  }
  const lastSelection=useRef(null)
  useLayoutEffect(()=>{
    const changed=lastSelection.current!==selected
    lastSelection.current=selected
    if(scrolling.current){if(!loading)scrolling.current=false;return}
    if(!changed&&!pageFocus.current)return
    const grid=list.current
    const first=grid?.firstElementChild
    const row=selected&&(first?.dataset.key===selected?first:grid?.querySelector('[data-key="'+selected+'"]'))
    if(row){
      if(pageFocus.current?.key===selected){
        pageFocus.current=null
        if(document.activeElement!==row)row.focus({preventScroll:true})
        if(keyboardRows&&row===first&&!wrap)return
      }
      row.scrollIntoView({block:'nearest',inline:'nearest'})
    }
  },[selected,result,jumping,rows])
  function close(){
    list.current?.querySelector('[data-key="'+selected+'"]')?.focus()
    clearPick()
  }
  async function open(command){
    const picker=command==='choose'
    if(picker)setChoosing(true)
    try{await invoke(command);await refresh()}catch(e){warn(String(e))}
    finally{if(picker)setChoosing(false)}
  }
  function filterDirectory(directory,combine=false){
    const values=new Set(combine?directoryFilter:[])
    if(values.has(directory))values.delete(directory)
    else values.add(directory)
    focusSource(null)
    if(values.size)setGroup({key:'directory',value:[...values]})
  }
  function sourceMenu(event,file){
    event.preventDefault()
    const copy=async value=>notify(t(await copyToClipboard(value)?'已复制':'复制失败'))
    setContext({x:event.clientX,y:event.clientY,actions:[
      [t('复制完整路径'),file.path&&(()=>copy(file.path))],
      [t('复制文件名'),()=>copy(file.name)],
      ...(file.live?[
        [t('仅查看此文件'),()=>focusSource(file.id)],
        [t('排除此目录'),showFolders&&(()=>{
          const remaining=[...new Set((directoryFilter.length?directoryFilter:liveFiles.map(item=>origins[item.id].directory)).filter(path=>path!==origins[file.id].directory))]
          if(remaining.length){focusSource(null);setGroup({key:'directory',value:remaining})}
        })]
      ]:[]),
      ...(file.path&&(file.live?file.live.fileFollow:!file.temporary)?[
        [t('打开所在目录'),()=>invoke('open_source_directory',{id:file.id}).catch(reason=>warn(String(reason)))]
      ]:[]),
      [t('关闭其他来源'),files.length>1&&(()=>closeOthers(file)),true]
    ]})
  }
  async function closeOthers(keep,confirmed=false){
    const others=files.filter(file=>file.id!==keep.id)
    if(!confirmed&&(dirty||others.some(file=>file.live||file.id===baselineRow?.id))){
      setConfirm({message:'关闭其他来源会停止其实时流并丢弃相关未保存记录，不会删除文件。继续？',onConfirm:()=>closeOthers(keep,true)})
      return
    }
    if(transition.current)return
    transition.current=true
    try{
      for(const file of others)await change(file,'remove',undefined,true)
    }catch(reason){warn(String(reason))}
    finally{
      transition.current=false
      focusSource(keep.id);setSourceFilter('');setRows([]);setRevision(value=>value+1)
      await refresh().catch(reason=>warn(String(reason)))
    }
  }
  function switchEncoding(item,encoding){
    if(item.live?.recording)return warn(t('请先停止录制再切换编码'))
    const apply=()=>change(item,item.live?'reencode':'reload',{...item.rule,encoding}).catch(warn)
    if(item.live){
      setConfirm({message:'切换编码会清空此来源的实时缓存、书签和复现标记，并从当前文件开头重新跟随。继续？',onConfirm:apply})
    }else if(Object.keys(marks).some(key=>key.startsWith(item.id+'-'))){
      setConfirm({message:'切换编码会清除本来源的书签。继续？',onConfirm:apply})
    }else apply()
  }
  async function change(f,action,rule,deferRefresh=false){
    await invoke('change',{id:f.id,action,rule})
    if(action!=='cancel'&&baselineRow?.id===f.id)setBaselineRow(null)
    if(action==='remove'||action==='reencode'||action==='reload'&&(!rule||affectsLineBoundaries(f.rule,rule))){
      setNotifications(queue=>queue.filter(item=>!item.bookmark?.key.startsWith(f.id+'-')))
      setMarks(old=>Object.fromEntries(Object.entries(old).filter(([key])=>!key.startsWith(f.id+'-'))))
    }
    if(action!=='cancel'){
      setIgnoredAppends(old=>{const next={...old};delete next[f.id];return next})
      setIgnoredDecode(old=>{const next={...old};delete next[f.id];return next})
      if(rule&&!f.live){
        if(!initialRules.current.has(f.id))initialRules.current.set(f.id,ruleSignature(f.rule))
        previous.current[f.id]=f.rule
      }
      if(action==='remove'||action==='reencode'){
        setMarkers(old=>old.flatMap(marker=>{
          const lines={...marker.lines}
          delete lines[f.id]
          return Object.keys(lines).length?[{...marker,lines}]:[]
        }))
      }
      if(action==='remove'){
        delete previous.current[f.id]
        initialRules.current.delete(f.id)
        setMetadata(old=>{const next={...old};delete next[f.id];return next})
        if(deferRefresh)return
      }
      if(action==='remove'&&source&&source!==f.id)return refresh()
      focusSource(action==='remove'&&source===f.id?null:source)
      setRows([])
      if(action==='reload'||action==='reencode')setRevision(value=>value+1)
    }
    await refresh()
  }
  function page(pos,index=null,openDetails=detailsOpen,keepSelection=false){
    if(pos<0||pos>=count||unavailable)return
    const origin=pendingPage.current?.start??start
    const repeated=!!pendingPage.current
    pendingPage.current=null
    if(pos===start)return
    scrollRequest.current=null
    setLoading(false)
    if(streams.length)hold()
    const direction=Math.abs(pos-origin)===PAGE?Math.sign(pos-origin):0
    if(direction&&index!=null&&pageScope&&!restored.current&&!loading){
      const ticket={start:pos}
      pendingPage.current=ticket
      async function readPage(){
        if(repeated)await new Promise(resolve=>requestAnimationFrame(resolve))
        if(pendingPage.current!==ticket)return
        const pending=adjacent.current
        const cached=pending?.scope===pageScope&&pending.data?.start===pos?pending.data:null
        window.__happylogPaging?.('request')
        const data=await invokeWindow('query_window',{token:result.token,start:pos,limit:PAGE,hit:null,columns:JSON.parse(listColumns)},cached)
        if(pendingPage.current!==ticket)return
        window.__happylogPaging?.('response',data===cached)
        const next=queryRows(data)
        const target=next.at(Math.min(index,next.length-1))
        if(data.start!==pos||!target)throw Error('记录位置失效，请重新查询')
        prefetchPage(pos+direction*PAGE,data)
        lastPage.current=committedPage.current={scope:bufferScope,start:pos,rows:next}
        pageFocus.current={start:pos,key:keyOf(target)}
        scrollRequest.current=null
        setLoading(false)
        scrolling.current=false
        const height=compact?VIRTUAL_ROW_HEIGHT.compact:VIRTUAL_ROW_HEIGHT.comfortable
        const viewport=list.current?.clientHeight
        setPageLimit(viewport&&!wrap&&!openDetails&&count*height<=16000000
          ?Math.min(PAGE,Math.max(index+2,Math.ceil(viewport/height)+6)):PAGE)
        setKeyboardRows(!wrap)
        setRows(next)
        setJumping(0)
        setStart(pos)
        pick(target,openDetails,pos+next.indexOf(target),keepSelection)
      }
      readPage().catch(reason=>{
        if(pendingPage.current!==ticket)return
        pendingPage.current=null
        warn(String(reason))
      })
      return
    }
    pageFocus.current=index==null?null:{start:pos,index,openDetails,keepSelection}
    if(index==null&&!detailsOpen)clearPick()
    setJumping(0);setStart(pos)
    scrolling.current=false
  }
  function focusReading(){
    setDrawer(false)
    localStorage.readingFocus=String(!focus)
    setFocus(!focus)
  }
  async function locate(target){
    if(unavailable||search.progress)throw Error('请等待当前查询完成')
    if(!count)throw Error('当前结果中未找到目标')
    let index=target.position
    if(target.kind!=='position'){
      const token=result?.token||await search.submit(applied,false)
      if(!token)throw Error('未能生成定位索引，请重试')
      const position=current?start+rows.indexOf(current):target.kind==='previous'?start:start-1
      index=await invoke('locate',{token,target:{position,...target}})
    }
    if(!Number.isInteger(index)||index<0||index>=count)throw Error('不在当前结果范围内')
    const offset=index-start
    if(rows[offset]){
      if(follow)hold()
      pick(rows[offset])
      requestAnimationFrame(()=>list.current?.children[offset]?.focus())
    }else page(index-index%PAGE,index%PAGE,true)
  }
  function locateRecord(row){
    if(!row)return
    setTool('')
    locate({kind:'line',id:row.id,line:row.line}).catch(()=>{
      focusSource(row.id)
      search.restore({...initial,pins:[[row.id,row.line]]},false)
      restored.current={start:0,selected:keyOf(row),detailsOpen:true}
      setRevision(value=>value+1)
    })
  }
  async function findError(kind){
    try{await locate({kind})}
    catch(reason){
      if(/未找到目标|没有 ERROR|不在当前结果范围内/.test(String(reason)))notify('当前结果中没有 ERROR 或 FATAL 记录')
      else warn(String(reason))
    }
  }
  function jump(delta){setJumping(value=>value+1);search.setHit((search.hit+delta+result.hits)%result.hits)}
  useEffect(()=>{
    function key(e){
      if(e.defaultPrevented||e.target.closest?.('.view-options')||e.isComposing||context||rules||channels||analysis!==null||range||tool||document.querySelector('dialog[open]'))return
      if((e.metaKey||e.ctrlKey)&&e.shiftKey&&e.key.toLowerCase()==='p'){e.preventDefault();setTool('palette');return}
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();document.querySelector('.search input')?.focus()}
      if(files.length&&(e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='g'){e.preventDefault();setTool('jump')}
      const editing=e.target.closest?.('textarea,input,select,[contenteditable]')
      if(!editing&&tabs&&streams.length&&(e.ctrlKey||e.metaKey)&&!e.altKey&&!e.shiftKey&&e.key.toLowerCase()==='l'){
        e.preventDefault()
        if(!e.repeat)monitorAction('restart',true)
        return
      }
      if(!editing&&!e.target.closest?.('.details,.sources,.reading-menu')&&(e.ctrlKey||e.metaKey)&&count){
        if(e.key.toLowerCase()==='a'&&(list.current?.contains(e.target)||e.target===document.body)){
          e.preventDefault();if(follow)hold();batch.all();setDetailsOpen(false);return
        }
        if(e.key.toLowerCase()==='c'&&batch.total&&!window.getSelection()?.toString()){
          e.preventDefault();batch.apply('raw');return
        }
      }
      if(e.key.toLowerCase()==='b'&&!e.metaKey&&!e.ctrlKey&&!editing)batch.total?batch.apply('add'):toggleMark()
      if(files.length&&e.key==='F8'){e.preventDefault();findError(e.shiftKey?'previous':'next')}
      if(e.key==='Escape'){
        if(drawer)setDrawer(false)
        else if(managerVisible)setManagerOpen(false)
        else if(expanded)setExpanded(false)
        else if(batch.total)clearPick()
        else if(selected)close()
        else if(focus)focusReading()
      }
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='o'){e.preventDefault();open('choose')}
      if(files.length&&!editing&&!e.target.closest?.('.details,.sources,.filter-menu,.advanced,.quick-options')&&(e.key==='PageUp'||e.key==='PageDown')){
        e.preventDefault()
        const origin=pendingPage.current?.start??start
        page(Math.max(0,origin+(e.key==='PageUp'?-PAGE:PAGE)),Math.max(0,rows.indexOf(current)))
      }
      if(e.key==='?'&&!editing){e.preventDefault();setTool('shortcuts')}
    }
    document.addEventListener('keydown',key)
    return ()=>document.removeEventListener('keydown',key)
  })
  function move(e,index){
    const step=e.key==='ArrowUp'?-1:e.key==='ArrowDown'?1:0
    if(!step)return
    e.preventDefault()
    if(e.shiftKey&&start+index+step>=0&&start+index+step<count){
      batch.extend(start+index+step,start+index,e.ctrlKey||e.metaKey)
      setDetailsOpen(false)
    }
    if(!rows[index+step]){
      if(step>0&&start+rows.length<count)page(start+rows.length,0,!e.shiftKey&&detailsOpen,e.shiftKey)
      if(step<0&&start>0)page(Math.max(0,start-PAGE),Math.min(start,PAGE)-1,!e.shiftKey&&detailsOpen,e.shiftKey)
      return
    }
    if(follow)hold()
    const target=list.current.children[index+step]
    if(target)target.focus()
    else{
      setPageLimit(PAGE)
      pageFocus.current={key:keyOf(rows[index+step])}
    }
    pick(rows[index+step],!e.shiftKey&&detailsOpen,start+index+step,e.shiftKey)
  }
  function favorite(name,query){
    const updated=saved.some(item=>item.name===name)
    setSaved([{name,query},...saved.filter(item=>item.name!==name)])
    notify(updated?'已更新收藏':'已收藏当前查询')
  }
  function saveHistory(query){
    let index=1
    while(saved.some(item=>item.name==='历史查询 '+index))index++
    favorite('历史查询 '+index,query)
  }
  function toggleTheme(){
    const theme=light?'dark':'light'
    localStorage.theme=theme
    document.documentElement.dataset.theme=theme
    setLight(!light)
  }
  const toggle=<button className="icon" title={t(light?'切换深色':'切换浅色')} onClick={toggleTheme}>{light?<IconMoon/>:<IconSun/>}</button>
  const showPaste=()=>{setDrawer(false);setTool('paste')}
  const choose=<button className="btn primary" title={t('打开文件或文件夹 (Ctrl/⌘ + O)')} onClick={()=>open('choose')}><IconFolderOpen/>{t('打开日志')}</button>
  const subscribe=platform==='windows'&&<button className="btn" title={t('Windows 本机事件')} onClick={()=>{setDrawer(false);setChannels(true)}}><IconBroadcast/>{t('事件订阅')}</button>
  const closeTool=()=>setTool('')
  const panel=name=>()=>{setDrawer(false);setTool(name)}
  const pinnedSidebar=!collapsed&&!focus&&size.viewportWidth>920
  const followAction=tabs?<MonitorButton files={candidates} streams={liveFiles} busy={!!imports||choosing} start={startMonitor}
    manage={()=>{setDrawer(false);setManagerOpen(!managerOpen)}} configure={panel('live')}/>:
    <button title={t('实时跟随')} disabled={!streams.length&&!subset.some(canFollow)} onClick={panel('live')}><IconActivityHeartbeat/>{t('实时跟随')}</button>
  const columnTitle=mode===3?'摘要字段':json?'JSON 字段设置':'表格列'
  function columnMenu(event,field){
    event.preventDefault()
    const fixed=layout.pinned.includes(field)
    const sortKey=!json&&field==='request'?'path':field
    const sort=desc=>search.submit({...applied,manual:true,sort:sortKey,desc,second:'',second_desc:false})
    setContext({x:event.clientX,y:event.clientY,actions:[
      ...(json||!['delta','_origin'].includes(field)?[['升序排列',()=>sort(false)],['降序排列',()=>sort(true)]]:[]),
      [fixed?'取消固定':'固定此列',()=>setLayout({...layout,pinned:fixed?layout.pinned.filter(key=>key!==field):[...layout.pinned,field]})],
      ['隐藏此列',fields.length>1?()=>setLayout({...layout,hidden:[...layout.hidden,field]}):null],
      ['自动调整列宽',()=>setLayout({...layout,widths:{...layout.widths,[field]:''}})],
      [columnTitle,panel('columns')],
      ['恢复默认列',()=>setLayout({order:baseLayouts[preset],hidden:[],widths:{},pinned:[]})]
    ]})
  }
  const phaseTools=tabs&&<>
    {!multi&&tabAdd}
    <button className="icon" aria-label={t('命令面板')} title={t('命令面板')+' (Ctrl/⌘+Shift+P)'} onClick={panel('palette')}><IconTerminal2/></button>
    <button className="icon optional-tool" title={t('全局设置')} onClick={panel('settings')}><IconSettings/></button>
    <button className="icon optional-tool" title={t('扩展日志源')} onClick={panel('providers')}><IconPlug/></button>
    <button className="icon optional-tool" title={t('AI 排障助手')} onClick={panel('ai')}><IconSparkles/></button>
  </>
  const commands=[
    ['故障时间线',panel('timeline'),'','incident timeline'],
    ['打开日志',()=>open('choose'),'Ctrl/⌘+O','Ctrl+O 打开文件夹 Open File Open Folder'],['打开工作区',()=>workspace('open')],['保存工作区',()=>workspace('save')],
    ['粘贴日志',showPaste,'Ctrl/⌘+V','Ctrl+V'],['新建标签页',newTab],['切换主题',toggleTheme],
    ['切换中英文',()=>saveSettings({language:settings.language==='zh-CN'?'en-US':'zh-CN'}).catch(reason=>warn(String(reason))),'','语言 简体中文'],
    ['扩展日志源',panel('providers'),'','docker kubernetes k8s ssh 系统日志'],['AI 排障助手',panel('ai'),'','ollama openai'],
    ['排障模板',panel('scenarios')],['并排阅读',panel('parallel')],['复现标记',panel('markers')],['来源分组',panel('groups')],['日志对比',panel('compare')],['调用分析',()=>setAnalysis('')],['日志去重',panel('dedup')],['异常聚类',panel('clusters')],['高亮规则',panel('highlights')],
    ['导出与存储',prepareExport],['全局设置',panel('settings')],['快捷键帮助',panel('shortcuts'),'?'],['清空查询',()=>{search.setEdits(null);search.clear()}],
    ['最近打开',panel('recent')],['重命名标签页',()=>setRename(tabs?.sessions.find(item=>item.id===tabs.active))],
    ['关闭标签页',()=>tabs&&session('close_session',{id:tabs.active})]
  ]

  const ruleSource=file??subset[0]
  const sourceFile=!activeGroup&&subset.length===1?subset[0]:null
  const sourceTitle=activeGroup?group.key==='directory'?[...new Set(grouped.map(file=>origins[file.id].folder))].join(' + '):`${t(group.key==='host'?'主机':'环境')} · ${group.value} (${subset.length})`:sourceFile?.name??t('全部日志')
  const appended=subset.find(file=>!file.live&&file.appended>0&&ignoredAppends[file.id]!==file.appended)
  const decodeIds=new Set(rows.filter(row=>row.issue?.includes('解码异常')).map(row=>row.id))
  const encodingFile=subset.length===1&&canReencode(subset[0])&&subset[0]
  const decodeTarget=decodeIds.size>0&&subset.find(file=>decodeIds.has(file.id)&&canReencode(file)&&file.encoding?.toUpperCase()!=='GB18030'&&!ignoredDecode[file.id])
  const parseRules=()=>{const item=subset.find(item=>!item.live);if(item)setRules(item)}
  const environments=Object.fromEntries(files.filter(item=>metadata[item.id]?.environment).map(item=>[item.id,metadata[item.id].environment]))
  const fork=(title,query,ids)=>session('fork_session',{title,ids,query})
  function highlightSelection(text){
    const existing=highlights.find(rule=>!rule.regex&&rule.text===text)
    if(existing){
      if(!existing.enabled)setHighlights(highlights.map(rule=>rule===existing?{...rule,enabled:true}:rule))
      notify(t(existing.enabled?'已存在相同高亮规则':'已启用高亮规则'))
      return
    }
    const color=HIGHLIGHT_COLORS.find(value=>!highlights.some(rule=>rule.color===value))??HIGHLIGHT_COLORS[highlights.length%HIGHLIGHT_COLORS.length]
    setHighlights([...highlights,{enabled:true,text,regex:false,sensitive:false,color}])
  }
  async function traceAction(action,token,summary){
    if(action==='导出本次请求'){setBundle({scope:'trace',token,ids:summary.source_ids});return}
    try{
      const copy=action==='复制完整链路'
      const response=await invoke('trace_content',{token,copy})
      if(copy)notify(await copyToClipboard(response.text)?'已复制完整链路':'复制失败')
      else await fork('请求快照',{...initial,pins:response.pins,requestOnly:true,sort:'time'},summary.source_ids)
    }catch(error){warn(String(error))}
  }
  const ops={origins,environments,traceAction,parseRules,zone:settings.timezone,count,range:applied.range,conditions:search.chips.map(([label])=>label),ids:subset.map(item=>item.id)}
  return <Ops.Provider value={ops}><HighlightContext.Provider value={compiled}><div style={{'--sidebar-width':sidebarWidth+'px',...fontStyle(settings)}} className={'app '+(files.length?'workspace ':'')+platform+(light?' light':'')+(compact?' compact':'')+(collapsed||focus?' collapsed':'')+(durationBars?' duration-bars':'')+(focus?' focused':'')+(detailsOpen&&current?' reading':'')}>
    {platform==='windows'&&appWindow&&<WindowControls/>}
    {!files.length?<div className="welcome">
      <header data-tauri-drag-region=""><Brand/><div className="phase-tools">{phaseTools}</div><div className="push">{toggle}</div></header>
      {tabbar}
      <div className="welcome-scroll"><section>
        <div className="art" aria-hidden="true">{[1,2,3].map(row=><div key={row}><i/><i/><i/><i/></div>)}</div>
        <h1>{t('拖入日志文件或文件夹')}</h1>
        <p title={t('自动读取子文件夹中的 TXT、LOG、JSON、JSONL、NDJSON、XML、EVTX、CSV、TSV 和压缩日志')}>{t('支持多种日志格式和压缩包，自动读取子目录')} <IconInfoCircle/></p>
        <div className="actions">
          {choose}
          <button className="btn" onClick={showPaste}><IconClipboard/>{t('粘贴日志')}</button>
        </div>
        <div className="welcome-links">
          <button onClick={()=>workspace('open')}><IconLayoutGrid/>{t('打开工作区')}</button>
          <button onClick={()=>open('sample')}><IconFiles/>{t('查看示例')}</button>
          {subscribe}
        </div>
        {recent.length>0&&<RecentList {...recentProps} showAll={panel('recent')}/>}
      </section></div>
      <footer className="welcome-footer">
        <button className="version-link" title={t('查看关于 HappyLog')} aria-label={t('关于 HappyLog，版本 {version}',{version:appInfo.version})} onClick={()=>setAbout(true)}>v{appInfo.version}</button>
      </footer>
    </div>:<>
      {drawer&&<button className="drawer-backdrop" aria-label={t('关闭侧栏')} onClick={()=>setDrawer(false)}/>}
      <aside className={drawer?'drawer':''} onClickCapture={event=>{
        if(drawer&&event.target.closest('button:not(.source-more)'))document.querySelector('.source-picker')?.focus({preventScroll:true})
      }}>
        <header>
          <Brand/>
          {size.viewportWidth>920&&!focus&&<button className="push icon" title={t('切换侧栏')} onClick={()=>collapseSidebar(!drawer)}><IconLayoutSidebar/></button>}
          {drawer&&<button className="icon" title={t('关闭侧栏')} onClick={()=>setDrawer(false)}><IconX/></button>}
        </header>
        <div className="workspace-name" title={workspaceName}>{dirty&&<span title="有未保存变更">● </span>}{workspaceName==='未命名工作区'?t(workspaceName):workspaceName}</div>
        <div className="sidebar-resizer" role="separator" aria-label="调整侧栏宽度" aria-orientation="vertical" aria-valuemin={SIDEBAR_MIN} aria-valuemax={SIDEBAR_MAX} aria-valuenow={sidebarWidth} tabIndex="0"
          onPointerDown={beginSidebarResize} onPointerMove={moveSidebarResize} onPointerUp={endSidebarResize} onPointerCancel={endSidebarResize}
          onKeyDown={event=>{if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();updateSidebarWidth(sidebarWidth+(event.key==='ArrowRight'?10:-10))}}}/>
        <div className="navitems">
          <button className="all" aria-pressed={!source} onClick={()=>focusSource(null)}><IconList/>{t('日志浏览')}<small className="push">{fmt(sum(files))}</small></button>
          <button disabled={!!search.progress||unavailable} onClick={panel('dedup')}><IconCopy/>{t('日志去重')}</button>
          <button disabled={!!search.progress||unavailable} onClick={panel('clusters')}><IconFiles/>{t('异常聚类')}</button>
          <button disabled={!!search.progress||unavailable} onClick={()=>{setDrawer(false);setAnalysis('')}}><IconChartBar/>{t('调用分析')}</button>
          <button onClick={bookmarks} disabled={!Object.keys(marks).length}><IconBookmark/>{t('我的书签')} <small className="push">{Object.keys(marks).length}</small></button>
        </div>
        <div className="caption">{t('日志来源')}　{files.length}
          <button className="icon push" title={t('来源分组')} onClick={panel('groups')}><IconFiles/></button>
        </div>
        {files.length>=5&&<input className="source-filter" aria-label={t('筛选日志来源')} placeholder={t('筛选来源名称…')} value={sourceFilter} onChange={event=>setSourceFilter(event.target.value)}/>}
        <SourceList {...{files,sourceFilter,source,origins,sourceActions,setSourceActions,setDrawer,setRules}} actions={sourceHandlers}/>
        <QuickLinks search={search} close={()=>setDrawer(false)} history={panel('queries')}/>
        <div className="navitems source-tools">
          {drawer&&followAction}
          <button onClick={()=>{setDrawer(false);open('choose')}}><IconFolderOpen/>{t('打开日志')}</button>
          <button onClick={showPaste}><IconClipboard/>{t('粘贴日志')}</button>
          {tabs&&<button onClick={panel('providers')}><IconPlug/>{t('扩展日志源')}</button>}
          {subscribe}
        </div>
        <div className="sidebar-bottom">
          {tabs&&<button className="icon" title={t('全局设置')} onClick={panel('settings')}><IconSettings/></button>}
          <button className="icon" title={t('快捷键说明')} onClick={panel('shortcuts')}><IconKeyboard/></button>
          {toggle}
        </div>
      </aside>
      <main className={(wrap?'wrap ':'')+(managerVisible?'has-monitor':'')} style={{'--monitor-width':managerWidth+'px','--detail-size':size.value+'px','--columns':grid}}>
        <WorkspaceHeader brand={pinnedSidebar?<h1>{t('日志浏览')}</h1>:<Brand/>} source={sourceTitle} sourceClear={activeGroup?()=>focusSource(null):null} dirty={dirty}
          sourceTag={sourceFile&&origins[sourceFile.id].tag} sourcePath={sourceFile?.path} onSourceMenu={sourceFile?event=>sourceMenu(event,sourceFile):undefined}
          drawer={drawer||pinnedSidebar} toggleSources={()=>{if(pinnedSidebar)collapseSidebar(true);else setDrawer(!drawer)}}
          actions={<div className="header-actions">
            {!drawer&&(!streams.length||candidates.length>0)&&followAction}
            <button className="btn" disabled={!!search.progress||unavailable} onClick={prepareExport}><IconDownload/>{t('导出')}</button>
            {choose}
          </div>}
          focused={focus} exit={focusReading} chart={chart}
          analysis={<>
            <button disabled={!!search.progress||unavailable} onClick={()=>setAnalysis('')}><IconChartBar/>{t('调用分析')}</button>
            <button disabled={!!search.progress||unavailable} onClick={panel('dedup')}><IconCopy/>{t('日志去重')}</button>
            <button disabled={!!search.progress||unavailable} onClick={panel('clusters')}><IconFiles/>{t('异常聚类')}</button>
            <button onClick={panel('compare')}><IconColumns/>{t('对比')}</button>
            <button onClick={panel('timeline')}><IconHistory/>{t('故障时间线')}</button>
            <button onClick={panel('scenarios')}><IconFileText/>{t('排障模板')}</button>
            <button onClick={panel('parallel')}><IconColumns/>{t('并排阅读')}</button>
          </>}
          more={<>
            {tabs&&!multi&&<button onClick={newTab}><IconPlus/>{t('新建标签页')}</button>}
            <button onClick={panel('workspace')}><IconFolderOpen/>{t('管理工作区')}</button>
            <button onClick={()=>findRef.current?.()}><IconFileText/>{t('查找')}<small className="push">{platform==='mac'?'⌘':'Ctrl'} F</small></button>
            <button onClick={panel('jump')}><IconFocus2/>{t('跳转定位')}<small className="push">{platform==='mac'?'⌘':'Ctrl'} G</small></button>
            <button onClick={()=>findError('previous')}><IconArrowUp/>{t('上一个错误')}<small className="push">Shift F8</small></button>
            <button onClick={()=>findError('next')}><IconArrowDown/>{t('下一个错误')}<small className="push">F8</small></button>
            <hr/>
            <button disabled={!!search.progress||unavailable} onClick={prepareExport}><IconDownload/>{t('导出与存储')}</button>
            <button onClick={toggleTheme}>{light?<IconMoon/>:<IconSun/>}{t(light?'切换深色':'切换浅色')}</button>
            {tabs&&<button onClick={panel('settings')}><IconSettings/>{t('全局设置')}</button>}
            {tabs&&<button onClick={panel('palette')}><IconTerminal2/>{t('命令面板')}</button>}
            <button onClick={panel('shortcuts')}><IconKeyboard/>{t('快捷键说明')}</button>
          </>}/>
        {tabbar}
        <SearchBar key={revision} {...{search,jump,findRef,saved}} sampleFields={availableJson} historyPanel={panel('queries')} zone={settings.timezone} openRules={subset.some(file=>!file.live)?()=>setRules(subset.find(file=>!file.live)):null}
          focused={focus} mode={mode} setMode={setMode} chart={chart} http={preset==='http'||rows.some(row=>row.fields?.method)}
          view={<><ViewMenu mode={mode} preset={preset} manual={reading.preset!=='auto'} choose={(index,key)=>{setMode(index);if(key)patchReading({preset:key})}}>
            {mode===0&&<button type="button" onClick={panel('columns')}><IconColumns/>{t(json?'JSON 字段设置':'表格列')}</button>}
            <button type="button" aria-pressed={compact} onClick={()=>setCompact(!compact)}><IconLineHeight/>{t('紧凑行高')}</button>
            <button type="button" aria-pressed={wrap} onClick={()=>setWrap(!wrap)}>{t('自动换行')}</button>
            <button type="button" aria-pressed={overview} onClick={()=>{localStorage.happylogOverview=String(!overview);setOverview(!overview)}}>{t('概览标尺')}</button>
            <button type="button" onClick={panel('highlights')}>{t('高亮规则')}</button>
            <button type="button" aria-pressed={durationBars} onClick={()=>{localStorage.durationBars=String(!durationBars);setDurationBars(!durationBars)}}>{t('耗时条')}</button>
            <button type="button" onClick={focusReading}>{focus?<IconMinimize/>:<IconMaximize/>}{t(focus?'退出专注':'专注阅读')}</button>
            {canSplit&&<button type="button" aria-pressed={split} onClick={()=>toggleSplit(!split)}>{t('分屏面板')}</button>}
            <button type="button" onClick={()=>search.sort('',false)}>{t('按来源查看')}</button>
          </ViewMenu>
          {(mode===0||mode===3)&&<button className="columns-shortcut" type="button" title={t(columnTitle)} aria-label={t(columnTitle)} onClick={panel('columns')}>
            <IconColumns/><span>{mode===3?t('摘要字段'):json?t('字段')+' '+fields.length:t('表格列')}</span>
          </button>}</>}/>
        <OutcomeSummary data={result}/>
        {streams.length>0&&<div className="live-bar" title="暂停显示仍在后台接收；停止读取会中断接收，可能遗漏日志。">
          <span className="monitor-summary">{receiving.length?'正在接收':stopped.length?'已停止读取':'输入已结束'}{paused?' · 显示已暂停':receiving.length>0&&(follow?' · 自动跟随':' · 固定位置')}</span>
          <small className="monitor-stats">监控 {receiving.length} · 活跃 <ActivityCount streams={streams}/> · 新增 {fmt(received)} · <span className={errors?'ERROR':''}>错误 {fmt(errors)}</span> · <ReceiveRate key={started+':'+streams.map(item=>item.id).join(',')} count={received}/>{pending&&!search.behind&&' · '+(pending.partial?'缓存内':'')+'命中 '+fmt(pending.count)}</small>
          {tabs&&<button className="monitor-restart" disabled={restarting} aria-keyshortcuts="Control+l Meta+l" title={t('清屏并从所有监控文件的末尾重新开始（Ctrl/⌘ + L）')} onClick={()=>monitorAction('restart',true)}>{t('清屏')}</button>}
          {!follow?<button className="monitor-latest" onClick={latest}>{unseen>0&&`↓ ${fmt(unseen)} · `}{t(paused?'恢复显示':'跳到最新')}</button>:receiving.length>0&&<button onClick={hold}>{t('暂停显示')}</button>}
          {tabs&&<button onClick={()=>setManagerOpen(!managerOpen)} aria-expanded={managerOpen}>{t('监控管理')}</button>}
          {search.behind>0&&applied.sort&&<button disabled={!!search.progress} onClick={()=>search.submit(applied,false)}>{t('刷新排序')}</button>}
          <Menu name="monitor-more" title={t('更多跟随操作')} icon={<IconDots/>}>
            <small>{since&&since+' 起 · '}已淘汰 {fmt(streams.reduce((total,item)=>total+(item.live.roundEvicted??item.live.evicted),0))}</small>
          <button onClick={panel('markers')}>{t('复现标记')} {markers.length||''}</button>
          <select aria-label={t('滚动时间')} value={applied.rolling||''} onChange={event=>{
            const rolling=Number(event.target.value)||null
            if(rolling){clearPick();setAtTail(true)}
            search.submit({...applied,rolling,range:rolling?rollingRange(rolling):null,locate:null,sort:'',manual:false})
          }}><option value="">{t('不滚动')}</option>{[5,15,30,60].map(minutes=><option key={minutes} value={minutes}>滚动最近 {minutes} 分钟</option>)}</select>
          {tabs&&liveFiles.some(item=>item.live.screenCleared)&&<button title={t('仅恢复缓存中的日志，不改变本轮统计')} onClick={()=>monitorAction('show',true)}>{t('恢复清屏')}</button>}
            {showFolders&&<select aria-label={t('来源显示方式')} value={sourceStyle} onChange={event=>setSourceStyle(event.target.value)}>
              <option value="both">{t('目录和文件名')}</option><option value="folder">{t('仅目录')}</option>
            </select>}
          {stopped.length>0&&<button onClick={()=>monitorAction('read')}>{t('继续读取')}</button>}
          {tabs&&receiving.length>0&&streams.every(item=>item.live.fileFollow)&&<button onClick={()=>monitorAction('stop')}>{t('停止跟随')}</button>}
          </Menu>
        </div>}
        {appended&&<div className="ops-alert source-alert" role="status">
          <span title={appended.path}>{origins[appended.id].name}</span> · {t('新增 {size}',{size:fmt(appended.appended)+' B'})}
          <button onClick={()=>change(appended,'reload').catch(warn)}>{t('重新载入')}</button>
          {canFollow(appended)&&<button onClick={()=>startMonitor([appended],'history')}>{t('转为实时跟随')}</button>}
          <button onClick={()=>setIgnoredAppends({...ignoredAppends,[appended.id]:appended.appended})}>{t('忽略')}</button>
        </div>}
        {decodeTarget&&<div className="ops-alert source-alert" role="status">
          <span title={decodeTarget.path}>{origins[decodeTarget.id].name}</span> · {t('检测到解码异常，可能是 GB18030/GBK 编码')}
          <button onClick={()=>switchEncoding(decodeTarget,'gb18030')}>{t('以 GB18030 重新载入')}</button>
          <button onClick={()=>setIgnoredDecode({...ignoredDecode,[decodeTarget.id]:true})}>{t('忽略')}</button>
        </div>}
        {streams.filter(item=>item.live.evicted||item.live.rotations||item.live.warning||item.live.ended).map(item=><div className="ops-alert" key={item.id} role="status">{item.name} · {item.live.ended?'接收结束 · ':''}{item.live.warning} 轮转/截断 {item.live.rotations||0} · 已淘汰 {item.live.evicted||0} 条</div>)}
        <div className={'reading-body '+(size.vertical?'side-detail':'bottom-detail')+(expanded||size.overlay?' overlay-detail':'')}>
        <div className="log-grid">
        {mode===0&&<button className="head-columns" title={'配置'+columnTitle} aria-label={'配置'+columnTitle} onClick={panel('columns')}><IconColumns/></button>}
        {mode===0&&<div className="head-viewport" ref={tableHeader}><div className="table head"><span className="line-number">#</span>
          {fields.map(([field,label,left])=>
            <button key={field} className={json?'json-column':field} style={left!=null?{position:'sticky',left}:undefined}
              onContextMenu={event=>columnMenu(event,field)}
              draggable onDragStart={event=>{draggingColumn.current=field;event.dataTransfer.setData('text/plain',field)}}
              onDragOver={event=>event.preventDefault()} onDragEnd={()=>{draggingColumn.current=null}}
              onDrop={event=>{
                event.preventDefault()
                const key=draggingColumn.current
                if(!key||key===field)return
                const order=layout.order.filter(item=>item!==key)
                order.splice(layout.order.indexOf(field),0,key)
                setLayout({...layout,order})
              }} title={'全局排序 · '+label+'（Shift 添加次级排序）'} onClick={event=>(json||!['delta','_origin'].includes(field))&&search.sort(!json&&field==='request'?'path':field,event.shiftKey)}>
              {json?label:field==='time'?(settings.timezone==='local'?t('本地时间'):settings.timezone):t(label)}{result&&applied.sort===(!json&&field==='request'?'path':field)?(applied.desc?' ↓':' ↑'):result&&applied.second===(!json&&field==='request'?'path':field)?(applied.second_desc?' ②↓':' ②↑'):''}
              <span className="col-resize" role="separator" aria-label={'调整'+label+'宽度'} onClick={event=>event.stopPropagation()}
                onPointerDown={event=>{
                  event.preventDefault();event.stopPropagation()
                  resizeColumn.current=event.currentTarget.parentElement.offsetWidth-event.clientX
                  event.currentTarget.setPointerCapture(event.pointerId)
                }}
                onPointerMove={event=>{
                  if(resizeColumn.current==null)return
                  const width=Math.round(Math.max(60,Math.min(900,event.clientX+resizeColumn.current)))
                  setLayout(old=>({...old,widths:{...old.widths,[field]:width}}))
                }}
                onLostPointerCapture={()=>{resizeColumn.current=null}}/>
            </button>)}
        </div></div>}
        {readFailure?.scope===bufferScope&&<div className="read-error" role="alert">{readFailure.error}
          <button onClick={()=>{setStart(readFailure.start);retry()}}>{t('重试')}</button>
        </div>}
        <VirtualList onCancel={()=>stopReading()} rows={frame} preview={scrollPreview} {...{start,count,compact,overview,marks,follow,loading}} onPreload={preloadWindow} header={mode===0?tableHeader:null}
          layoutKey={JSON.stringify([mode,wrap,compact,preset,summaryLayout])} dynamic={wrap||mode!==0}
          deferred={frame.length-visibleRows.length} expandPage={expandPage}
          jump={position=>locate({kind:'position',position}).catch(reason=>warn(String(reason)))}
          onWindow={(next,size,direction,fast,ahead)=>{
            if(!detailsOpen)clearPick(true)
            pageFocus.current=null
            scrollRequest.current={start:next,size,direction,fast,ahead,scope:bufferScope,preview:buffer?.peek(next,size)}
            scrolling.current=true;requestScroll(scrollRequest.current);setLoading(true);setJumping(0);setStart(next)
          }}
          className="list virtual-list" role="grid" aria-multiselectable="true" aria-label={t('日志记录')} ref={list} onWheel={event=>{if(follow&&event.deltaY<0)hold()}}>
          {!unavailable&&visibleRows.map((r,i)=><Row originAction={originAction} marker={markers.filter(marker=>marker.lines[r.id]===r.line).map(marker=>clock(marker.stamp)+' '+marker.note).join(' · ')} r={r} json={json} fields={fields} summaryLayout={summaryLayout} toggleBookmark={()=>toggleMark(r)} bookmarked={Object.hasOwn(marks,keyOf(r))} bookmarkNote={marks[keyOf(r)]} key={keyboardRows?'slot-'+i:keyOf(r)} selected={batch.total?batch.has(start+i):keyOf(r)===selected} mode={mode} showDate={acrossDays} wrap={wrap} tabIndex={keyOf(r)===selected||(!selected&&!i)?0:-1}
            onContextMenu={event=>{
              event.preventDefault()
              const range=window.getSelection()
              const selection=range?.containsNode(event.currentTarget,true)?range.toString().trim():''
              setContext({selection,batch:batch.has(start+i),json:json&&!kv,column:event.target.closest("[data-column]")?.dataset.column,x:event.clientX,y:event.clientY,row:r,field:event.target.closest("[data-field]")?.dataset.field})
            }}
            onClick={event=>{
              if(follow)hold()
              const add=event.ctrlKey||event.metaKey
              if(event.shiftKey||add){
                if(event.shiftKey)batch.extend(start+i,start+i,add)
                else if(!batch.change(start+i)){clearPick();return}
                pick(r,false,start+i,true)
              }else if(detailsOpen&&selected===keyOf(r))close()
              else pick(r,true,start+i)
            }} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();if(follow)hold();pick(r,true,start+i)}else move(e,i)}}/>)}
          {unavailable?<p className="empty">{search.progress?'正在应用筛选…':<>此来源的筛选尚未完成 <button onClick={()=>search.submit(applied)}>重新查询</button></>}</p>:
            !rows.length&&!readFailure&&<p className="empty">{scanning?'正在读取…':failed?'读取未完成，请检查日志来源':search.filtered?<>没有匹配记录 <button onClick={search.clear}>清空条件</button>
              {applied.range&&<button onClick={()=>search.submit({...applied,range:null})}>扩大至全时段</button>}
              {subset.some(item=>!item.live)&&<button onClick={parseRules}>检查解析规则</button>}</>:streams.length?(receiving.length?<>{t('正在等待新日志…')}{since&&<small className="monitor-since">{t('从 {time} 开始接收',{time:since})}</small>}</>:t(stopped.length?'已停止读取':'输入已结束')):'来源中没有记录'}</p>}
        </VirtualList>
        {!!batch.total&&<SelectionBar selection={batch} exportRows={prepareExport} clear={()=>clearPick()}/>}
        {canSplit&&split&&<FindSplit key={result?.token} {...{rows,marks,result,hits}} close={()=>toggleSplit(false)} onSelect={row=>{
          const local=rows.findIndex(item=>keyOf(item)===keyOf(row))
          locate(local<0?{kind:'line',id:row.id,line:row.line}:{kind:'position',position:start+local}).catch(reason=>warn(String(reason)))
        }}/>}
        </div>
        {detailsOpen&&detail&&file&&<Detail maskReading={maskReading} size={size} {...{expanded,setExpanded}} tab={reading.detailTab} setTab={detailTab=>patchReading({detailTab})}
          origin={origins[file.id]} onSourceMenu={event=>sourceMenu(event,file)}
          onSelectionMenu={(event,selection)=>setContext({selection,x:event.clientX,y:event.clientY,actions:[]})}
          query={search.filtered?applied:null} r={detail} file={file} files={files} close={close} filter={search.toggle} addColumn={addColumn}
          actions={<>{tabs&&settings.ai?.enabled&&<button title={t('AI 排障助手')} onClick={panel('ai')}><IconSparkles/></button>}
          <button title={t('切换书签 (B)')} aria-label={t(Object.hasOwn(marks,selected)?'移除书签':'添加书签')} onClick={()=>toggleMark()}>{Object.hasOwn(marks,selected)?<IconBookmarkFilled/>:<IconBookmark/>}</button></>}>
          {Object.hasOwn(marks,selected)&&<div className="mark-line"><input aria-label={t('书签备注')} placeholder={t('添加备注…')} value={marks[selected]} onChange={event=>setMarks({...marks,[selected]:event.target.value})}/></div>}
        </Detail>}
        </div>
        <StatusBar date={rows[0]?.stamp!=null?day(rows[0].stamp):''} percent={percent} zone={settings.timezone==='local'?t('本地时间'):settings.timezone} {...{failed,unavailable,scanning,loading}}
          encoding={encodingFile?.encoding&&<EncodingSelect aria-label={t('切换编码')} title={t('切换编码')} actual={encodingFile.encoding}
            value={encodingFile.rule?.encoding} onChange={event=>switchEncoding(encodingFile,event.target.value)}/>}
          total={fmt(sum(subset))} count={fmt(count)} jump={panel('jump')} cancel={()=>subset.filter(item=>!item.done&&!item.cancelled&&!item.issue).forEach(item=>change(item,'cancel').catch(warn))}
          preview={preview&&<button title={t('跳至末尾预览')} onClick={showTail}>{t('跳至末尾预览')}</button>}/>
        {managerVisible&&<MonitorManager streams={liveFiles} origins={origins} run={stream} discovering={discovering} close={()=>setManagerOpen(false)}
          resize={setManagerWidth} width={managerWidth} selected={directoryFilter} filterDirectory={filterDirectory} action={monitorAction}/>}
      </main>
    </>}
    {tool==='parallel'&&<Parallel files={files} origins={origins} close={closeTool}/>}
    {tool==='timeline'&&<Timeline {...{rows,origins,baselineRow,marks,markers}} locate={locateRecord} close={closeTool}/>}
    <Suspense fallback={null}>
    {tool==='scenarios'&&<Scenarios saved={saved} canParse={subset.length===1&&!subset[0].live} close={closeTool} apply={async config=>{
      if(config.parser){
        search.restore(config.query,false)
        await change(subset[0],'reload',config.parser.rule)
      }else if(!await search.submit(config.query))return
      setReading(old=>({...old,preset:config.layout,layouts:{...old.layouts,[config.layout]:{order:config.order,widths:{},hidden:[],pinned:[]}}}))
      setMode(0);setHighlights(config.highlights);setTool(config.compare?'compare':'')
    }}/>}
    {tool==='markers'&&<Markers {...{markers,setMarkers,streams,locate}} after={after_lines=>search.submit({...initial,after_lines})} close={closeTool} pack={setBundle}/>}
    {tool==='groups'&&<Panel wide title="来源分组" close={closeTool}><SourceGroups files={files} metadata={metadata} filter={group}
      save={next=>{setMetadata(next);closeTool()}} choose={next=>{focusSource(null);setGroup(next);closeTool()}}/></Panel>}
    {rename&&<Panel title={t('重命名标签页')} close={()=>setRename(null)}><form onSubmit={event=>{
      event.preventDefault()
      session('rename_session',{id:rename.id,title:event.currentTarget.elements.title.value})
      setRename(null)
    }}><input required name="title" defaultValue={rename.title} aria-label={t('标签页')}/><button className="btn primary">{t('确定')}</button></form></Panel>}
    {tool==='palette'&&<CommandPalette commands={commands} close={closeTool}/>}
    {tool==='settings'&&<Settings settings={settings} save={saveSettings} close={closeTool} refresh={privacyChanged}/>}
    {tool==='recent'&&<Panel title={t('最近打开')} className="recent-panel" close={closeTool}>
      {recent.length?<RecentList {...recentProps} standalone/>:<p className="empty">{t('暂无最近打开记录')}</p>}
    </Panel>}
    {tool==='providers'&&<Providers close={closeTool} attached={async id=>{await refresh();focusSource(id);closeTool()}}/>}
    {tool==='ai'&&<AiAssistant close={closeTool} settings={settings} configure={panel('settings')} sample={detail?.raw??rows[0]?.raw??''}
      apply={ruleSource&&!ruleSource.live?async rule=>{await change(ruleSource,'reload',rule);closeTool()}:null}
      filter={expression=>{search.submit({...initial,expression});closeTool()}}/>}
    {tool==='paste'&&<Panel title={t('粘贴日志')} close={()=>setTool('')}>
      <form onSubmit={event=>{
        event.preventDefault()
        const data=new FormData(event.currentTarget)
        paste(data.get('content'),data.get('title')||null)
      }}>
        <input name="title" aria-label={t('来源名称')} placeholder="来源名称（可选）"/>
        <textarea name="content" rows="10" autoFocus required aria-label={t('日志内容')} placeholder="在这里粘贴日志…"/>
        <small>仅保存在本机临时文件，移除来源后释放。</small>
        <button className="btn primary">{t('打开粘贴内容')}</button>
      </form>
    </Panel>}
    {tool==='compare'&&<Compare files={files.map(file=>({...file,name:origins[file.id].name}))} ids={subset.map(file=>file.id)} result={result} close={()=>setTool('')} locate={locateRecord}/>}
    {tool==='clusters'&&<Clusters query={applied} files={subset} close={closeTool}/>}
    {tool==='dedup'&&<Dedup query={applied} files={subset} close={closeTool}/>}
    {tool==='workspace'&&<Panel title={t('管理工作区')} close={()=>setTool('')}>
      {recent.length>0&&<RecentList {...recentProps}/>}
      <div className="workspace-actions">
        <button onClick={()=>workspace('open')}>{t('打开工作区')}</button>
        <button onClick={()=>workspace('save')}>{t('保存工作区')}</button>
        <button onClick={()=>workspace('as')}>{t('工作区另存为')}</button>
      </div>
      <small>工作区保存静态来源路径、解析规则、阅读位置、布局、查询及书签。查询和备注可能包含敏感信息。临时来源、实时数据和录制文件不写入工作区。</small>
    </Panel>}

    {tool==='queries'&&<Panel title={t('已存查询与历史')} close={()=>setTool('')}>
      <Toast toast={toast} close={dismiss} undo={undoBookmark}/>
      <form onSubmit={event=>{
        event.preventDefault()
        const name=event.currentTarget.elements.title.value.trim()
        if(name){favorite(name,applied);event.currentTarget.reset()}
      }}>
        <input name="title" aria-label="查询名称" placeholder="给当前查询命名" required/><button className="btn primary">收藏当前查询</button>
      </form>
      {!saved.length&&<p className="empty">暂无收藏，给常用查询起个名字吧</p>}
      {saved.map(item=><div key={item.name} className="lineup"><button onClick={()=>{setTool('');search.submit(item.query)}}>{item.name}</button>
        <button className="push" onClick={()=>setSaved(saved.filter(other=>other!==item))}>删除</button></div>)}
      <h3 className="lineup">本次会话 {search.history.length>0&&<button className="push" onClick={search.clearHistory}>清空历史</button>}</h3>
      {!search.history.length&&<p className="empty">暂无查询历史</p>}
      {search.history.map((query,index)=>{
        const describe=term=>[term.text,term.field&&'字段='+term.field,term.regex&&'正则',term.sensitive&&'区分大小写'].filter(Boolean).join(' · ')
        const label=[describe(query),query.expression,query.locate&&describe(query.locate),...query.within.map(describe),
          ...Object.entries(query.include).map(([key,values])=>key+'='+values.join('/')),
          ...Object.entries(query.exclude).map(([key,values])=>'排除 '+key+'='+values.join('/')),
          query.range?.map(day).join(' – '),query.sort,query.pins&&'书签'].filter(Boolean).join(' · ')||'全部日志'
        return <div key={index} className="history-row">
          <button title={label} onClick={()=>{setTool('');search.submit(query)}}>{label}</button>
          <button className="push" onClick={()=>saveHistory(query)}>收藏</button>
        </div>
      })}</Panel>}
    {tool==='jump'&&<Jump zone={settings.timezone} count={count} files={subset} locate={locate} close={()=>setTool('')}/>}
    {tail&&<Panel title="文件末尾预览" close={()=>setTail(null)}>{tail.length?tail.map(row=><pre key={row.offset}>{row.raw}</pre>):'末尾窗口中没有完整记录'}</Panel>}
    {tool==='navigation'&&<Panel title={t('定位与列设置')} close={()=>setTool('')}>
      <div className="lineup"><button className="btn" onClick={()=>setTool('highlights')}>{t('高亮规则')}</button><button className="btn" aria-pressed={wrap} onClick={()=>setWrap(!wrap)}>{t('自动换行')}</button></div>
      <div className="lineup"><button className="btn" onClick={()=>setTool('jump')}>{t('跳转定位')}</button>
        <button className="btn" onClick={()=>setTool('columns')}>{t('表格列')}</button></div>
      <div className="lineup">{[['previous','上一个错误'],['next','下一个错误']].map(([kind,label])=>
        <button className="btn" key={kind} onClick={()=>{setTool('');findError(kind)}}>{label}</button>)}</div>
    </Panel>}
    {tool==='shortcuts'&&<Panel title={t('快捷键说明')} close={()=>setTool('')}>
      <div className="shortcuts"><p><kbd>Ctrl/⌘ L</kbd> 实时清屏，从全部监控文件末尾重新开始</p><p><kbd>Ctrl/⌘ K</kbd> 聚焦搜索</p><p><kbd>Ctrl/⌘ F</kbd> 结果内查找</p><p><kbd>Ctrl/⌘ O</kbd> 打开日志</p><p><kbd>Ctrl/⌘ G</kbd> 跳转定位</p><p><kbd>↑ ↓</kbd> 浏览记录 · <kbd>Enter</kbd> 打开详情</p><p><kbd>PageUp / PageDown</kbd> 翻页</p><p><kbd>B</kbd> 添加或移除书签 · <kbd>F8 / Shift+F8</kbd> 定位错误</p></div>
    </Panel>}
    {tool==='columns'&&(mode===3?<ColumnPanel summary candidates={availableJson} layout={summaryLayout} resetOrder={summaryDefaults}
      setLayout={next=>{setSummaryLayout(next);localStorage.happylogSummaryFields=JSON.stringify(next)}} close={()=>setTool('')}/>
      :<ColumnPanel candidates={json?availableJson:undefined} layout={layout} resetOrder={baseLayouts[preset]} setLayout={setLayout} close={()=>setTool('')}/>)}
    {tool==='highlights'&&<Highlights rules={highlights} rows={rows} close={()=>setTool('')} onChange={setHighlights}/>}
    {context&&<ContextMenu {...context} viewIds={subset.map(file=>file.id)} chronological={chronological}
      includeText={text=>search.submit(selectionFilter(applied,text))}
      excludeText={text=>search.submit(selectionFilter(applied,text,true))}
      findText={text=>findRef.current?.(text)} highlight={highlightSelection}
      searchTab={tabs&&(text=>fork('关联搜索',{...initial,text},ops.ids))}
      extra={value=>{
      const row=context.row
      const text=String(value??row.message??row.raw??'')
      return [
        ...(kv&&context.field?[[t('加入表格'),()=>addColumn(context.field)]]:[]),
        ...(row.trace?[['仅查看本次请求',()=>setAnalysis({trace:row.trace,anchor:[row.id,row.line]})],
          ...(tabs?[['在新标签页查看',()=>setAnalysis({trace:row.trace,anchor:[row.id,row.line],openTab:true})]]:[])]:[]),
        ...(tabs&&!context.selection?[[t('在新标签页搜索'),text&&(()=>fork('关联搜索',{...initial,text},ops.ids))]]:[]),
        ...(row.stamp!=null?[...[30,60,300].map(seconds=>['查看前后 '+(seconds===30?'30 秒':seconds/60+' 分钟'),()=>search.submit({...applied,range:[row.stamp-seconds*1e6,row.stamp+seconds*1e6+1]}),seconds===30]),
          [t('设为故障时间'),()=>{setBaselineRow(row);notify(t('故障时间已标记'))},true]]:[]),
        ['导出相关证据',()=>setBundle({scope:'selection',selected:[row.id,row.line],ids:[row.id],stamp:row.stamp})]
      ]
    }} actions={context.batch?[
      ['复制选中原文',()=>batch.apply('raw')],['复制选中 JSON',()=>batch.apply('json')],['复制表格列',()=>batch.apply('columns')],
      ['添加书签',()=>batch.apply('add')],['移除书签',()=>batch.apply('remove')],['仅看选中',()=>batch.apply('only')],['导出选中',prepareExport]
    ]:context.actions} hide={mode===0&&fields.length>1&&context.field?()=>{
      const key=context.column||context.field
      setLayout({...layout,hidden:[...layout.hidden,key]})
    }:null} close={()=>setContext(null)} notify={notify}
      filter={(group,field,value)=>{
        if(field==='_origin')value=String(context.row.id)
        const other=group==='include'?'exclude':'include'
        const remaining={...applied[other]}
        delete remaining[field]
        search.submit({...applied,[other]:remaining,[group]:{...applied[group],[field]:[value]}})
      }}
      range={from=>{
        const stamp=context.row.stamp
        const [left,right]=applied.range??[result?.firstStamp??-8640000000000000,(result?.lastStamp??8640000000000000)+1]
        search.submit({...applied,range:from?[stamp,Math.max(stamp+1,right)]:[Math.min(left,stamp),stamp+1]})
      }}
      baseline={()=>{setBaselineRow(context.row);addColumn('delta')}}
      clear={baselineRow&&(()=>setBaselineRow(null))}
      bookmark={()=>toggleMark(context.row)}/>}
    {tool==='live'&&tabs&&!!candidates.length&&<MonitorPicker files={candidates} origins={origins} subset={subset} start={startMonitor} close={closeTool} excluded={files.length-candidates.length} busy={!!imports||choosing}/>}
    {tool==='live'&&!tabs&&<Panel title={t('实时跟随')} close={closeTool}>{subset.filter(item=>item.live||canFollow(item)).map(item=><article key={item.id}>{item.name}{item.live?<LiveControls file={item} run={stream}/>:<div className="lineup"><button className="icon" title={t('仅跟新增')} aria-label={t('仅跟新增')} onClick={()=>startMonitor([item],'new')}><IconArrowDown/></button><button className="icon" title={t('从头跟随')} aria-label={t('从头跟随')} onClick={()=>startMonitor([item],'history')}><IconHistory/></button></div>}</article>)}</Panel>}
    {tool!=='queries'&&<Toast toast={toast} close={dismiss} undo={undoBookmark}/>}
    {(choosing||imports>0)&&<div className="scanning" role="status">{t('正在扫描日志来源…')}</div>}
    <ConfirmPanel request={confirm} close={()=>setConfirm(null)}/>
    {dragging&&<div className="drop-overlay" role="status">{t('释放以导入日志文件或文件夹')}</div>}
    {channels&&<Channels run={(...args)=>{setTool('');setDrawer(false);stream(...args)}} close={()=>setChannels(false)}/>}
    {about&&<AboutDialog info={appInfo} close={()=>setAbout(false)}/>}
    {bundle&&<Evidence entry={bundle} ops={ops} marks={marks} fault={baselineRow?.stamp} close={()=>setBundle(null)}/>}
    {range&&<Export pack={()=>setBundle({...range,ranges:range.ranges??[],scope:range.selected||range.selectionCount?'selection':range.hits?'hits':'list'})} range={range} refresh={privacyChanged} close={()=>setRange(null)} clear={()=>setConfirm({message:'清除查询结果及条件？这不会删除日志文件。',onConfirm:()=>{search.release();setRange(null)}})}/>}
    {rules&&<Rules files={files.filter(item=>!item.live)} initial={rules} previous={previous.current} affectsLineBoundaries={affectsLineBoundaries}
      bookmarkCount={id=>Object.keys(marks).filter(key=>key.startsWith(id+'-')).length} apply={(f,r)=>change(f,'reload',r)} close={()=>setRules(null)}/>}
    {analysis!==null&&<Analysis initial={analysis} files={files} scope={subset} query={applied} close={()=>setAnalysis(null)}/>}
    </Suspense>
  </div></HighlightContext.Provider></Ops.Provider>
}
createRoot(document.querySelector('#root')).render(<DesktopWindow/>)
