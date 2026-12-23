import Compare from './Compare'
import React,{useEffect,useLayoutEffect,useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import logo from './happylog.svg'
import {IconBookmark,IconBookmarkFilled,IconHistory,IconDots,IconColumns,IconArrowUp,IconArrowDown,IconFocus2,IconMaximize,IconMinimize,IconChartBar,IconDownload,IconActivityHeartbeat,IconLayoutSidebar,IconFolderOpen,IconSun,IconMoon,IconBraces,IconFileText,
 IconClipboard,IconChevronLeft,IconChevronRight,IconAdjustmentsHorizontal,IconTable,IconTerminal2,IconListDetails,IconList,
 IconX,IconRefresh,IconPlayerStop,IconLineHeight,IconShieldCheck,IconPlus,IconFiles,IconSquare,IconCopy,IconMinus,IconKeyboard} from '@tabler/icons-react'
import Clusters from './Clusters'
import Rules from './Rules'
import Analysis from './Analysis'
import Export from './Export'
import {LiveControls,Channels} from './Streams'
import {initial,SearchBar,LevelFilter,useSearch,day} from './Search'
import {Row,Detail,keyOf,useDetailSize} from './Events'
import {defaults,labels,Panel,ColumnPanel,Jump} from './Tools'
import './style.css'
import './search.css'
import './workspace.css'
import VirtualList,{invokeWindow} from './VirtualList'
import FindSplit from './FindSplit'
import Highlights,{compileRules,HighlightContext} from './Highlights'
import ContextMenu from './ContextMenu'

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
const modes=[['表格',IconTable],['原文',IconTerminal2],['键值',IconListDetails]]
const fmt=n=>Number(n??0).toLocaleString('zh-CN')
const sum=files=>files.reduce((n,f)=>n+Number(f.count??0),0)
const canFollow=item=>!item.temporary&&(item.live||!['array','xml','evtx'].includes(item.rule?.format))
const SIDEBAR_MIN=180
const SIDEBAR_MAX=420
const clampSidebar=value=>Math.min(SIDEBAR_MAX,Math.max(SIDEBAR_MIN,value))
function normalizeLayout(value){
  const order=Array.isArray(value?.order)?value.order.filter(key=>typeof key==='string'):[]
  const widths=value?.widths&&typeof value.widths==='object'?value.widths:{}
  const hidden=Array.isArray(value?.hidden)?value.hidden.filter(key=>typeof key==='string'):[]
  const pinned=Array.isArray(value?.pinned)?value.pinned.filter(key=>typeof key==='string'):[]
  return {order:order.length?order:[...defaults],widths,hidden,pinned}
}
function customLayout({order,widths,hidden,pinned}){
  return pinned.length>0||hidden.length>0||Object.values(widths).some(Boolean)||
    order.length!==defaults.length||order.some((key,index)=>key!==defaults[index])
}
function ruleSignature({fields={},...options}={}){
  const entries=values=>Object.entries(values).filter(([,value])=>value).sort()
  return JSON.stringify([entries(options),entries(fields)])
}
function Brand(){return <div className="brand"><img src={logo} width="31" height="31" alt=""/>HappyLog</div>}
function Toast({toast,close,undo}){
  if(!toast)return null
  return <div className="toast" role={toast.error?'alert':'status'}>
    <span>{toast.message}</span>
    {toast.bookmark&&<button onClick={()=>{undo(toast.bookmark);close()}}>撤销</button>}
    <button className="icon" title="关闭提示" aria-label="关闭提示" onClick={close}><IconX/></button>
  </div>
}
function fingerprint(files,{layout,marks,saved,compact,collapsed,mode,sidebarWidth,wrap,highlights}){
  return JSON.stringify([files.map(file=>[file.id,file.path,file.rule,!!file.live]),layout,marks,saved,compact,collapsed,mode,sidebarWidth,wrap,highlights])
}
function ConfirmPanel({request,close}){
  if(!request)return null
  return <Panel title="请确认" close={close}><p>{request.message}</p><div className="lineup"><button className="push" onClick={close}>取消</button><button className="btn primary" onClick={()=>{close();request.onConfirm()}}>继续</button></div></Panel>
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
function App(){
  const [marks,setMarks]=useState({})
  const [saved,setSaved]=useState([])
  const restored=useRef(null)
  const [tool,setTool]=useState('')
  const [focus,setFocus]=useState(null)
  const [layout,setLayout]=useState(()=>normalizeLayout())
  const [wrap,setWrap]=useState(()=>localStorage.happylogWrap==='true')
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
  const resizeColumn=useRef(null)
  const draggingColumn=useRef(null)
  const [light,setLight]=useState(localStorage.theme?localStorage.theme==='light':!matchMedia('(prefers-color-scheme: dark)').matches)
  const [compact,setCompact]=useState(false)
  const [collapsed,setCollapsed]=useState(false)
  const [drawer,setDrawer]=useState(false)
  const [sidebarWidth,setSidebarWidth]=useState(()=>clampSidebar(Number(localStorage.sidebarWidth)||(window.innerWidth<=1080?195:220)))
  const sidebarResize=useRef(null)
  const [files,setFiles]=useState([])
  const [source,setSource]=useState(null)
  const [sourceActions,setSourceActions]=useState(null)
  const [rows,setRows]=useState([])
  const [revision,setRevision]=useState(0)
  const [mode,setMode]=useState(0)
  const [start,setStart]=useState(0)
  const [selected,select]=useState('')
  const [detailsOpen,setDetailsOpen]=useState(false)
  const selectedSnapshot=useRef(null)
  const [notifications,setNotifications]=useState([])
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
  const size=useDetailSize(collapsed?0:sidebarWidth)
  const snapshot={layout,marks,saved,compact,collapsed,mode,sidebarWidth,wrap,highlights}
  const signatureView=fingerprint(files,snapshot)
  const initialRules=useRef(new Map())
  const dirty=baseline?baseline!==signatureView:
    Object.keys(marks).length>0||saved.length>0||customLayout(layout)||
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
  const [atTail,setAtTail]=useState(true)
  const previous=useRef({})
  const lastId=useRef(0)
  const list=useRef()
  const pageFocus=useRef(null)
  const subset=source?files.filter(f=>f.id===source):files
  const streams=subset.filter(file=>file.live)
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
      if(state==='done')setImports(count=>Math.max(0,count-1))
    })
    const closing=appWindow?.onCloseRequested?.(event=>{
      if(!dirtyRef.current)return
      event.preventDefault()
      setConfirm({message:'工作区有未保存的变更。放弃变更并关闭窗口？',onConfirm:()=>appWindow.destroy()})
    })
    for(const subscription of [drag,closing])subscription?.catch(reason=>warn(String(reason)))
    return ()=>{for(const subscription of [drag,closing])subscription?.then(unlisten=>unlisten()).catch(()=>{})}
  },[])
  const search=useSearch(subset,revision,()=>{
    pageFocus.current=null;setStart(0);setJumping(1);list.current?.scrollTo(0,0)
  },warn,!!range)
  const {result,applied,unavailable}=search
  const columns=result?.columns??{service:true,trace:true,duration:true}
  const hits=applied.locate?result?.hits??0:0
  const canSplit=hits>0||Object.keys(marks).length>0
  const preview=subset.find(item=>!item.done&&!item.live&&!item.cancelled)
  async function showTail(){
    setTool('')
    try{setTail(await invoke('tail_preview',{id:preview.id,limit:64}))}catch(reason){warn(String(reason))}
  }
  let pinnedWidth=0
  const widthOf=key=>Math.max(60,Math.min(900,Number(layout.widths[key])||({time:124,level:84,duration:94,message:240}[key]||136)))
  const fields=layout.order.filter(key=>!(size.narrow&&['trace','service'].includes(key))&&!layout.hidden.includes(key)&&columns[key]!==false).sort((left,right)=>Number(layout.pinned.includes(right))-Number(layout.pinned.includes(left))).map(key=>{
    const left=layout.pinned.includes(key)?pinnedWidth:null
    if(left!=null)pinnedWidth+=widthOf(key)
    return [key,Object.hasOwn(labels,key)?labels[key]:key,left]
  })
  const grid=fields.map(([key])=>layout.pinned.includes(key)||layout.widths[key]?widthOf(key)+'px':key==='message'&&layout.order.length>6?'minmax(150px,1fr)':defaults.includes(key)?'var(--col-'+key+')':'136px').join(' ')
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
  const chronological=result?applied.sort==='time':subset.length>1&&subset.every(f=>f.cached)
  const current=rows.find(r=>keyOf(r)===selected)??(selectedSnapshot.current&&keyOf(selectedSnapshot.current)===selected?selectedSnapshot.current:null)
  const acrossDays=result?.bins?.length?day(result.origin)!==day(result.origin+(result.bins.length-1)*result.width):
    new Set(rows.filter(row=>row.stamp!=null).map(row=>day(row.stamp))).size>1
  const file=files.find(f=>f.id===current?.id)
  const displayedRows=rows.map((row,index)=>{
    const base=baselineRow?.stamp??rows[index-1]?.stamp
    return {...row,baseline:!!baselineRow&&keyOf(row)===keyOf(baselineRow),delta:row.stamp!=null&&base!=null?(row.stamp-base)/1000:null}
  })
  function updateSidebarWidth(value){
    const width=clampSidebar(value)
    setSidebarWidth(width)
    localStorage.sidebarWidth=String(width)
  }
  function pick(row,openDetails=true){
    selectedSnapshot.current=row
    select(keyOf(row))
    setDetailsOpen(openDetails)
  }
  function clearPick(){
    selectedSnapshot.current=null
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
  const scanning=!result&&subset.some(f=>!f.done&&!f.cancelled&&!f.issue)
  const failed=result?result.errors?.length>0:subset.some(f=>f.issue||f.cancelled)
  function prepareExport(){
    setRange({columns:fields.map(([key])=>key),bookmarks:Object.entries(marks).map(([key,note])=>{
      const [id,line]=key.split('-').map(Number)
      return {id,line,note}
    }),ids:subset.map(item=>item.id),token:result?.token,selected:current?[current.id,current.line]:null,incomplete:scanning||failed,filtered:search.filtered,count,hits:applied.locate?result?.hits:null,conditions:search.chips.map(([label])=>label)})
  }
  function updateMarks(updated){
    setMarks(updated)
    if(applied.pins)search.submit({...applied,pins:Object.keys(updated).map(key=>key.split('-').map(Number))})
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
  async function workspace(action,confirmed=false){
    if(action==='open'&&files.length&&!confirmed){setConfirm({message:'打开工作区会替换当前来源及未保存的排障记录。继续打开？',onConfirm:()=>workspace(action,true)});return}
    try{
      const view={...snapshot,source,facetFields:applied.facet_fields??[],query:applied,start,selected,detailsOpen,scroll:list.current?.scrollTop}
      const response=await invoke('workspace',{action,view:action==='open'?null:view})
      if(!response)return
      setTool('');setDrawer(false)
      if(action!=='open'){
        setWorkspaceName(response.name||'当前工作区')
        setBaseline(signatureView);notify('工作区已保存');return
      }
      setWorkspaceName(response.name||'当前工作区')
      setSourceFilter('');setNotifications([])
      const {view:state,status}=response
      const ids=status.files.map(item=>item.id)
      lastId.current=Math.max(...ids)
      pageFocus.current=null
      setJumping(0)
      setRows([]);clearPick();setStart(0);setFocus(null);setFiles(status.files)
      setSource(ids.includes(state.source)?state.source:null)
      const loaded={
        wrap:!!state.wrap,highlights:state.highlights??[],layout:normalizeLayout(state.layout),compact:!!state.compact,collapsed:!!state.collapsed,mode:state.mode??0,
        marks:Object.fromEntries(Object.entries(state.marks??{}).filter(([key])=>ids.includes(Number(key.split('-')[0])))),
        saved:(state.saved??[]).map(item=>({...item,query:{...initial,...item.query}})),
        sidebarWidth:clampSidebar(Number(state.sidebarWidth)||sidebarWidth)
      }
      setWrap(loaded.wrap);setHighlights(loaded.highlights);setBaselineRow(null);toggleSplit(false);setLayout(loaded.layout);setCompact(loaded.compact);setCollapsed(loaded.collapsed);setMode(loaded.mode)
      setMarks(loaded.marks);setSaved(loaded.saved);updateSidebarWidth(loaded.sidebarWidth)
      setBaseline(fingerprint(status.files,loaded));previous.current={};initialRules.current.clear()
      search.restore({...initial,facet_fields:state.facetFields??[],...state.query})
      restored.current=status.warnings.length?null:state
      setRevision(value=>value+1)
      if(status.warnings.length)warn(status.warnings.join('\n'))
    }catch(error){setTool('');warn(String(error))}
  }
  function focusSource(id){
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
    const status=await invoke('status')
    const newest=status.files.at(-1)?.id
    if(newest>lastId.current){lastId.current=newest;focusSource(null)}
    if(status.warnings.length)warn(status.warnings.join('\n'))
    setFiles(old=>JSON.stringify(old)===JSON.stringify(status.files)?old:status.files)
  }
  useEffect(()=>{
    let stop=false,timer
    async function poll(){
      try{await refresh()}catch(err){warn(String(err))}
      if(!stop)timer=setTimeout(poll,350)
    }
    poll()
    return ()=>{stop=true;clearTimeout(timer)}
  },[])
  const signature=result?.token!=null?result.token+':'+result.count:JSON.stringify(subset.map(f=>[f.id,Math.min(f.count,start+PAGE),f.cached,f.rule,f.issue,f.live?.revision]))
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
      if(['history','new','clear'].includes(action)){focusSource(id);setRevision(value=>value+1)}
      await refresh()
    }catch(reason){warn(String(reason))}
  }
  function hold(){
    setAtTail(false)
    streams.filter(item=>!item.live.paused&&!item.live.ended).forEach(item=>stream(item.id,'pause'))
  }
  function latest(){
    streams.filter(item=>item.live.paused).forEach(item=>stream(item.id,'resume'))
    if(applied.sort||applied.locate)search.submit({...applied,manual:false,sort:'',second:'',locate:null})
    clearPick();setAtTail(true)
  }
  useEffect(()=>{
    let stale=false
    const restore=restored.current
    if(restore&&!result)return
    if(!count){restored.current=null;setRows([]);setLoading(false);return}
    if(restore&&restore.start<count&&restore.start!==start){setStart(restore.start);return}
    const hit=jumping&&applied.locate&&result?.hits?search.hit:null
    const request=result
      ?invokeWindow('query_window',{token:result.token,start,limit:PAGE,hit})
      :invokeWindow('view_window',{ids:subset.map(f=>f.id),start,limit:PAGE,chronological})
    request.then(data=>{
      if(stale)return
      setLoading(false)
      const next=result?data.rows:data
      setRows(next)
      const matching=next.find(row=>keyOf(row)===selected)
      if(matching)selectedSnapshot.current=matching
      if(restore){
        restored.current=null
        const restoredRow=next.find(row=>keyOf(row)===restore.selected)
        if(restoredRow)pick(restoredRow,restore.detailsOpen!==false)
        else clearPick()
        requestAnimationFrame(()=>{if(list.current)list.current.scrollTop=restore.scroll??0})
      }
      if(pageFocus.current?.start===start){
        const {index,openDetails}=pageFocus.current
        const target=next.at(Math.min(index,next.length-1))
        if(target){
          pageFocus.current.key=keyOf(target)
          pick(target,openDetails)
        }
        else pageFocus.current=null
      }
      if(result&&data.focus!=null){
        setStart(data.start);pick(data.rows[data.focus])
      }
    }).catch(err=>{if(!stale){setLoading(false);setRows([]);warn(String(err))}})
    return ()=>{stale=true}
  },[signature,start,revision,search.hit,jumping,unavailable])
  useLayoutEffect(()=>{
    if(scrolling.current){if(!loading)scrolling.current=false;return}
    const row=selected&&list.current?.querySelector('[data-key="'+selected+'"]')
    if(row){
      if(pageFocus.current?.key===selected){row.focus();pageFocus.current=null}
      row.scrollIntoView({block:'nearest'})
    }
  },[selected,mode,compact,collapsed,result,jumping,rows])
  function close(){
    list.current?.querySelector('[data-key="'+selected+'"]')?.focus()
    clearPick()
  }
  async function open(command){
    if(command==='choose_folder')setChoosing(true)
    try{await invoke(command);await refresh()}catch(e){warn(String(e))}
    finally{if(command==='choose_folder')setChoosing(false)}
  }
  async function change(f,action,rule){
    await invoke('change',{id:f.id,action,rule})
    if(action!=='cancel'&&baselineRow?.id===f.id)setBaselineRow(null)
    if(action!=='cancel')setNotifications(queue=>queue.filter(item=>!item.bookmark?.key.startsWith(f.id+'-')))
    if(action!=='cancel')setMarks(old=>Object.fromEntries(Object.entries(old).filter(([key])=>!key.startsWith(f.id+'-'))))
    if(action!=='cancel'){
      if(rule){
        if(!initialRules.current.has(f.id))initialRules.current.set(f.id,ruleSignature(f.rule))
        previous.current[f.id]=f.rule
      }
      if(action==='remove'){
        delete previous.current[f.id]
        initialRules.current.delete(f.id)
      }
      if(action==='remove'&&source&&source!==f.id)return refresh()
      focusSource(action==='remove'&&source===f.id?null:source)
      setRows([])
      if(action==='reload')setRevision(value=>value+1)
    }
    await refresh()
  }
  function page(pos,index=null,openDetails=detailsOpen){
    if(pos<0||pos>=count||pos===start||unavailable)return
    if(streams.length)hold()
    pageFocus.current=index==null?null:{start:pos,index,openDetails}
    if(index==null&&!detailsOpen)clearPick()
    setJumping(0);setStart(pos)
    scrolling.current=false
  }
  function focusReading(){
    if(focus){setMode(focus.mode);setCollapsed(focus.collapsed);setFocus(null)}
    else{setFocus({mode,collapsed});setMode(1);setCollapsed(true)}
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
      if(e.isComposing||context||rules||channels||analysis!==null||range||tool||document.querySelector('dialog[open]'))return
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();document.querySelector('.search input')?.focus()}
      if(files.length&&(e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='g'){e.preventDefault();setTool('jump')}
      const editing=e.target.closest?.('textarea,input,select,[contenteditable]')
      if(e.key.toLowerCase()==='b'&&!e.metaKey&&!e.ctrlKey&&!editing)toggleMark()
      if(files.length&&e.key==='F8'){e.preventDefault();findError(e.shiftKey?'previous':'next')}
      if(e.key==='Escape'){
        if(drawer)setDrawer(false)
        else if(selected)close()
        else if(focus)focusReading()
      }
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='o'){e.preventDefault();open('choose')}
      if(files.length&&!editing&&!e.target.closest?.('.details,.sources,.filter-menu,.advanced,.quick-options')&&(e.key==='PageUp'||e.key==='PageDown')){
        e.preventDefault()
        page(Math.max(0,start+(e.key==='PageUp'?-PAGE:PAGE)),Math.max(0,rows.indexOf(current)))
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
    if(!rows[index+step]){
      if(step>0&&start+PAGE<count)page(start+PAGE,0)
      if(step<0&&start>0)page(Math.max(0,start-PAGE),Math.min(start,PAGE)-1)
      return
    }
    if(follow)hold()
    list.current.children[index+step].focus()
    pick(rows[index+step],detailsOpen)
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
  const toggle=<button className="icon" title={light?'切换深色':'切换浅色'} onClick={()=>{
    localStorage.theme=light?'dark':'light';setLight(!light)
  }}>{light?<IconMoon/>:<IconSun/>}</button>
  const showPaste=()=>{setDrawer(false);setTool('paste')}
  const choose=<button className="btn primary" title="打开文件 (Ctrl/⌘ + O)" onClick={()=>open('choose')}><IconFolderOpen/>打开文件</button>
  const subscribe=platform==='windows'&&<button className="btn" title="Windows 本机事件" onClick={()=>{setDrawer(false);setChannels(true)}}>事件订阅</button>
  return <HighlightContext.Provider value={compiled}><div style={{'--sidebar-width':sidebarWidth+'px'}} className={'app '+platform+(light?' light':'')+(compact?' compact':'')+(collapsed?' collapsed':'')+(focus?' focused':'')+(detailsOpen&&current?' reading':'')}>
    {platform==='windows'&&appWindow&&<WindowControls/>}
    {!files.length?<div className="welcome">
      <header data-tauri-drag-region=""><Brand/><div className="push">{toggle}</div></header>
      <section>
        <div className="art" aria-hidden="true">{[1,2,3].map(i=><div key={i}><i/><i/><i/><i/></div>)}</div>
        <h1>拖入日志文件或文件夹</h1><p>自动读取子文件夹中的 TXT、LOG、JSON、JSONL、NDJSON、XML、EVTX、CSV、TSV 和压缩日志</p>
        <div className="actions"><button className="btn" onClick={()=>workspace('open')}>打开工作区</button>{choose}<button className="btn" onClick={showPaste}>粘贴日志</button><button className="btn" onClick={()=>open('choose_folder')}>打开文件夹</button><button className="btn" onClick={()=>open('sample')}><IconFiles/>查看示例</button>{subscribe}</div>
      </section>
      <footer><IconShieldCheck/>仅在本机读取 · 离线可用</footer>
    </div>:<>
      {drawer&&<button className="drawer-backdrop" aria-label="关闭侧栏" onClick={()=>setDrawer(false)}/>}
      <aside className={drawer?'drawer':''}>
        <header data-tauri-drag-region="">
          <button className="wide icon" title="切换侧栏" onClick={()=>setCollapsed(true)}><IconLayoutSidebar/></button>
          <button className="narrow icon" title="关闭侧栏" onClick={()=>setDrawer(false)}><IconX/></button>
          <button className="icon" title="管理工作区" aria-label="更多操作" aria-haspopup="dialog" onClick={()=>setTool('workspace')}><IconDots/></button>
        </header>
        <div className="side-brand" data-tauri-drag-region=""><Brand/></div>
        <div className="workspace-name" title={workspaceName}>{dirty&&<span aria-label="有未保存变更" title="有未保存变更">● </span>}{workspaceName}</div>
        <div className="sidebar-resizer" role="separator" aria-label="调整侧栏宽度" aria-orientation="vertical" aria-valuemin={SIDEBAR_MIN} aria-valuemax={SIDEBAR_MAX} aria-valuenow={sidebarWidth} tabIndex="0"
          onPointerDown={beginSidebarResize} onPointerMove={moveSidebarResize} onPointerUp={endSidebarResize} onPointerCancel={endSidebarResize}
          onKeyDown={event=>{if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();updateSidebarWidth(sidebarWidth+(event.key==='ArrowRight'?10:-10))}}}/>
        <div className="navitems">
        <button className="all" aria-pressed={!source} onClick={()=>focusSource(null)}><IconList/>全部日志<small className="push">{fmt(sum(files))}</small></button>
        <button disabled={!!search.progress||unavailable} onClick={()=>{setDrawer(false);setTool('clusters')}}><IconFiles/>异常聚类</button>
        <button onClick={()=>{setDrawer(false);setAnalysis('')}} disabled={!!search.progress||unavailable}><IconChartBar/>调用分析</button>
        <button onClick={bookmarks} disabled={!Object.keys(marks).length}><IconBookmark/>我的书签 <small className="push">{Object.keys(marks).length}</small></button>
        <button onClick={()=>setTool('queries')}><IconHistory/>已存查询与历史</button>
        </div>
        <div className="caption">日志来源　{files.length}<button className="icon push" title="粘贴日志" aria-label="粘贴日志" onClick={showPaste}><IconClipboard/></button><button className="icon" title="添加文件夹" onClick={()=>open('choose_folder')}><IconFolderOpen/></button><button className="icon" title="添加来源" onClick={()=>open('choose')}><IconPlus/></button></div>
        {files.length>=5&&<input className="source-filter" aria-label="筛选日志来源" placeholder="筛选来源名称…" value={sourceFilter} onChange={event=>setSourceFilter(event.target.value)}/>}
        <div className="sources">{files.filter(f=>files.length<5||!sourceFilter||f.name.toLowerCase().includes(sourceFilter.toLowerCase())||f.path?.toLowerCase().includes(sourceFilter.toLowerCase())).map(f=>{
          const Icon=/\.(nd)?jsonl?$/i.test(f.name)?IconBraces:IconFileText
          const busy=!f.done&&!f.cancelled&&!f.issue
          const act=action=>change(f,action).catch(e=>warn(String(e)))
          return <div className={'source '+(source===f.id?'selected':'')} key={f.id} onClick={event=>{
            if(!event.target.closest('button,input,select,a'))focusSource(f.id)
          }}>
            <button className="select" title={[f.path,f.size!=null&&fmt(f.size)+' B',f.count!=null&&fmt(f.count)+' 条记录',f.encoding].filter(Boolean).join(' · ')} aria-pressed={source===f.id} onClick={()=>focusSource(f.id)}>
              <Icon/><span>{f.name}</span></button>
            <button className="icon source-more" aria-label="来源操作" aria-expanded={sourceActions===f.id}
              onClick={()=>setSourceActions(sourceActions===f.id?null:f.id)}><IconDots/></button>
            <div className="source-actions" role="group" aria-label={f.name+' 操作'} onClick={event=>{event.stopPropagation();setSourceActions(null)}}>
              {!f.live&&canFollow(f)&&<>
                <button className="icon" title="仅跟新增" aria-label="仅跟新增" onClick={()=>stream(f.id,'new')}><IconArrowDown/></button>
                <button className="icon" title="从头跟随" aria-label="从头跟随" onClick={()=>stream(f.id,'history')}><IconHistory/></button>
              </>}
              {!f.live&&<button className="icon" title={busy?'取消索引':'重新载入'} onClick={()=>act(busy?'cancel':'reload')}>
                {busy?<IconPlayerStop/>:<IconRefresh/>}</button>}
              <button className="icon remove-source" title="移除来源" aria-label="移除来源，不删除文件" onClick={()=>act('remove')}><IconX/></button>
            </div>
            {f.live&&<LiveControls file={f} run={stream}/>}
            {f.cancelled&&<small>已取消</small>}
            {f.issue&&<strong>{f.issue}</strong>}
            {busy&&<progress value={f.read} max={Math.max(f.size,1)}/>}
          </div>
        })}
        </div>
      </aside>
      <main className={wrap?'wrap':''} style={{'--detail-size':size.value+'px','--columns':grid}}>
        <header data-tauri-drag-region="">
          {collapsed&&<button className="icon wide" title="切换侧栏" onClick={()=>setCollapsed(false)}><IconLayoutSidebar/></button>}
          <button className="icon narrow" title="管理来源" aria-expanded={drawer} onClick={()=>setDrawer(true)}><IconLayoutSidebar/></button>
          <h1 data-tauri-drag-region="">{source?subset[0]?.name:'日志浏览'}</h1>
          <select className="narrow" aria-label="日志来源" value={source||0} onChange={e=>focusSource(Number(e.target.value)||null)}>
            <option value="0">全部日志</option>{files.map(f=><option key={f.id} value={f.id}>{f.name} · #{f.id}</option>)}</select>
          <div className="push">{toggle}</div>
          <button className="icon desktop-action" title="实时跟随" disabled={!subset.some(canFollow)} onClick={()=>setTool('live')}><IconActivityHeartbeat/></button>
          <button className="icon desktop-action" title="导出" disabled={!!search.progress||unavailable} onClick={prepareExport}><IconDownload/></button>
          <button className="btn compare-open" onClick={()=>setTool('compare')}>对比</button>
          <button className="btn" title="调用分析" disabled={!!search.progress||unavailable} onClick={()=>setAnalysis('')}>分析</button>
          <button className="btn" title="解析规则" disabled={!(file||subset[0])||!!(file||subset[0])?.live} onClick={()=>setRules(file||subset[0])}><IconAdjustmentsHorizontal/><span>解析规则</span></button>
          {choose}
        </header>
        <SearchBar key={revision} search={search} jump={jump}/>
        {streams.length>0&&<div className="live-bar" title="暂停显示仍在后台接收；停止读取会中断接收，可能遗漏日志。">
          <span>{receiving.length?'正在接收'+(stopped.length?' · '+stopped.length+' 个已停止':''):stopped.length?'已停止读取':'输入已结束'}
            {paused?' · 显示已暂停':receiving.length>0&&(follow?' · 自动跟随':' · 固定位置')}</span>
          <small>新增 {fmt(unseen+search.behind)}{pending&&!search.behind&&' · '+(pending.partial?'缓存内':'')+'命中 '+fmt(pending.count)} · 已淘汰 {fmt(streams.reduce((total,item)=>total+item.live.evicted,0))}</small>
          {stopped.length>0&&<button onClick={()=>stopped.forEach(item=>stream(item.id,'read'))}>继续读取</button>}
          {search.behind>0&&applied.sort&&<button disabled={!!search.progress} onClick={()=>search.submit(applied,false)}>刷新排序</button>}
          {!follow?<button onClick={latest}>跳到最新</button>:receiving.length>0&&<button onClick={hold}>暂停显示</button>}
        </div>}
        <nav className="tabs">{modes.map(([label,Icon],i)=>
          <button key={label} aria-pressed={mode===i} onClick={()=>setMode(i)}><Icon/>{label}</button>)}
          <LevelFilter search={search}/>
          <small className="total">{scanning?'已索引':'共'} {fmt(count)} 条记录</small>
          <button className="push order" title="按来源查看" onClick={()=>search.sort('',false)}>{chronological?(applied.desc?'时间倒序':'时间顺序'):result&&applied.sort?'全局排序':'来源顺序'}</button>
          {canSplit&&<button className="icon split-toggle" title="分屏面板" aria-pressed={split} onClick={()=>toggleSplit(!split)}>分屏</button>}
          <div className="navigation">
            <button className="icon" title="上一个错误 (Shift+F8)" onClick={()=>findError('previous')}><IconArrowUp/></button>
            <button className="icon" title="下一个错误 (F8)" onClick={()=>findError('next')}><IconArrowDown/></button>
            <button className="icon" title="跳转定位 (Ctrl/⌘ + G)" onClick={()=>setTool('jump')}><IconFocus2/></button>
            <button className="icon" title="表格列" onClick={()=>setTool('columns')}><IconColumns/></button>
          <button className="icon" title="高亮规则" aria-label="高亮规则" onClick={()=>setTool('highlights')}>高亮</button>
          <button className="icon" aria-pressed={wrap} title="自动换行" aria-label="自动换行" onClick={()=>setWrap(!wrap)}>换行</button>
          </div>
          <button className="icon small-tools" title="定位与列设置" onClick={()=>setTool('navigation')}><IconFocus2/></button>
          <button className="icon" title={focus?'退出专注':'专注阅读'} onClick={focusReading}>{focus?<IconMinimize/>:<IconMaximize/>}</button>
          <button className="icon" aria-pressed={compact} title="紧凑行高" onClick={()=>setCompact(!compact)}><IconLineHeight/></button>
        </nav>
        {mode===0&&<div className="table head">
          {fields.map(([field,label,left])=>
            <button key={field} className={field} style={left!=null?{position:'sticky',left}:undefined}
              draggable onDragStart={event=>{draggingColumn.current=field;event.dataTransfer.setData('text/plain',field)}}
              onDragOver={event=>event.preventDefault()} onDragEnd={()=>{draggingColumn.current=null}}
              onDrop={event=>{
                event.preventDefault()
                const key=draggingColumn.current
                if(!key||key===field)return
                const order=layout.order.filter(item=>item!==key)
                order.splice(layout.order.indexOf(field),0,key)
                setLayout({...layout,order})
              }} title={'全局排序 · '+label+'（Shift 添加次级排序）'} onClick={event=>field!=='delta'&&search.sort(field,event.shiftKey)}>
              {field==='time'?'本地时间':label}{result&&applied.sort===field?(applied.desc?' ↓':' ↑'):result&&applied.second===field?(applied.second_desc?' ②↓':' ②↑'):''}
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
        </div>}
        <VirtualList {...{rows,start,count,compact,result,marks,follow,loading}}
          jump={position=>locate({kind:'position',position}).catch(reason=>warn(String(reason)))}
          onWindow={next=>{pageFocus.current=null;scrolling.current=true;setLoading(true);setJumping(0);setStart(next)}}
          className="list virtual-list" role="grid" aria-label="日志记录" ref={list} onScroll={event=>{const head=document.querySelector('.head');if(head)head.scrollLeft=event.currentTarget.scrollLeft}} onWheel={event=>{if(follow&&event.deltaY<0)hold()}}>
          {!unavailable&&displayedRows.map((r,i)=><Row r={r} fields={fields} bookmarked={Object.hasOwn(marks,keyOf(r))} bookmarkNote={marks[keyOf(r)]} key={keyOf(r)} selected={keyOf(r)===selected} mode={mode} showDate={acrossDays} wrap={wrap} tabIndex={keyOf(r)===selected||(!selected&&!i)?0:-1}
            onContextMenu={event=>{event.preventDefault();setContext({x:event.clientX,y:event.clientY,row:r,field:event.target.closest("[data-field]")?.dataset.field})}}
            onClick={()=>{if(follow)hold();detailsOpen&&selected===keyOf(r)?close():pick(r)}} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();if(follow)hold();pick(r)}else move(e,i)}}/>)}
          {unavailable?<p className="empty">{search.progress?'正在应用筛选…':<>此来源的筛选尚未完成 <button onClick={()=>search.submit(applied)}>重新查询</button></>}</p>:
            !rows.length&&<p className="empty">{scanning?'正在读取…':failed?'读取未完成，请检查日志来源':search.filtered?<>没有匹配记录 <button onClick={search.clear}>清空条件</button></>:streams.length?'等待新日志…':'来源中没有记录'}</p>}
        </VirtualList>
        {canSplit&&split&&<FindSplit key={result?.token} {...{rows,marks,result,hits}} close={()=>toggleSplit(false)} onSelect={row=>{
          const local=rows.findIndex(item=>keyOf(item)===keyOf(row))
          locate(local<0?{kind:'line',id:row.id,line:row.line}:{kind:'position',position:start+local}).catch(reason=>warn(String(reason)))
        }}/>}
        {detailsOpen&&current&&file&&<Detail size={size} expand={setAnalysis} key={selected} r={current} file={file} files={files} close={close} filter={search.toggle} addColumn={addColumn}>
          <div className="mark-line"><button title="切换书签 (B)" onClick={()=>toggleMark()}>{Object.hasOwn(marks,selected)?<><IconBookmarkFilled/>移除书签</>:<><IconBookmark/>添加书签</>}</button>
          {Object.hasOwn(marks,selected)&&<input aria-label="书签备注" placeholder="添加备注…" value={marks[selected]} onChange={event=>setMarks({...marks,[selected]:event.target.value})}/>}</div>
        </Detail>}
        <footer><i className={failed||unavailable?'warn':''}/>{unavailable?'待查询':scanning?'正在索引':failed?'部分读取':'已就绪'}
          {preview&&<button title="跳至末尾预览" onClick={showTail}>跳至末尾预览</button>}
          <button title="导出与存储" disabled={!!search.progress||unavailable} onClick={prepareExport}>导出与存储</button>
          <button className="push page-range" title="跳转到记录 (Ctrl/⌘ + G) · PageUp / PageDown 翻页" aria-live="polite" onClick={()=>setTool('jump')}>{count?fmt(start+1)+'–'+fmt(Math.min(count,start+PAGE)):'0'} / {fmt(count)}</button>
          <button className="icon" title="上一页" disabled={!start} onClick={()=>page(Math.max(0,start-PAGE))}><IconChevronLeft/></button>
          <button className="icon" title="下一页" disabled={start+PAGE>=count} onClick={()=>page(start+PAGE)}><IconChevronRight/></button>
        </footer>
      </main>
    </>}
    {tool==='paste'&&<Panel title="粘贴日志" close={()=>setTool('')}>
      <form onSubmit={event=>{
        event.preventDefault()
        const data=new FormData(event.currentTarget)
        paste(data.get('content'),data.get('title')||null)
      }}>
        <input name="title" aria-label="来源名称" placeholder="来源名称（可选）"/>
        <textarea name="content" rows="10" autoFocus required aria-label="日志内容" placeholder="在这里粘贴日志…"/>
        <small>仅保存在本机临时文件，移除来源后释放。</small>
        <button className="btn primary">打开粘贴内容</button>
      </form>
    </Panel>}
    {tool==='compare'&&<Compare files={files} ids={subset.map(file=>file.id)} result={result} close={()=>setTool('')} locate={row=>{
      if(!row)return
      setTool('')
      locate({kind:'line',id:row.id,line:row.line}).catch(()=>{
        focusSource(row.id)
        search.restore({...initial,pins:[[row.id,row.line]]},false)
        restored.current={start:0,selected:keyOf(row),detailsOpen:true}
        setRevision(value=>value+1)
      })
    }}/>}
    {tool==='clusters'&&<Clusters query={applied} files={subset} close={()=>setTool('')}/>}
    {tool==='workspace'&&<Panel title="更多操作" close={()=>setTool('')}>
      <div className="workspace-actions">
        <button onClick={()=>workspace('open')}>打开工作区</button>
        <button onClick={()=>workspace('save')}>保存工作区</button>
        <button onClick={()=>workspace('as')}>工作区另存为</button>
        <button title="快捷键说明 (?)" onClick={()=>setTool('shortcuts')}><IconKeyboard/>快捷键说明</button>
        {subscribe}
      </div>
      <small>工作区保存静态来源路径、解析规则、阅读位置、布局、查询及书签。查询和备注可能包含敏感信息。临时来源、实时数据和录制文件不写入工作区。</small>
    </Panel>}

    {tool==='queries'&&<Panel title="已存查询与历史" close={()=>setTool('')}>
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
    {tool==='jump'&&<Jump count={count} files={subset} locate={locate} close={()=>setTool('')}/>}
    {tail&&<Panel title="文件末尾预览" close={()=>setTail(null)}>{tail.length?tail.map(row=><pre key={row.offset}>{row.raw}</pre>):'末尾窗口中没有完整记录'}</Panel>}
    {tool==='navigation'&&<Panel title="定位与列设置" close={()=>setTool('')}>
      <div className="lineup"><button className="btn" onClick={()=>setTool('highlights')}>高亮规则</button><button className="btn" aria-pressed={wrap} onClick={()=>setWrap(!wrap)}>自动换行</button></div>
      <div className="lineup"><button className="btn" onClick={()=>setTool('jump')}>跳转定位</button>
        <button className="btn" onClick={()=>setTool('columns')}>表格列</button></div>
      <div className="lineup">{[['previous','上一个错误'],['next','下一个错误']].map(([kind,label])=>
        <button className="btn" key={kind} onClick={()=>{setTool('');findError(kind)}}>{label}</button>)}</div>
    </Panel>}
    {tool==='shortcuts'&&<Panel title="快捷键说明" close={()=>setTool('')}>
      <div className="shortcuts"><p><kbd>Ctrl/⌘ K</kbd> 聚焦搜索</p><p><kbd>Ctrl/⌘ F</kbd> 结果内查找</p><p><kbd>Ctrl/⌘ O</kbd> 打开日志</p><p><kbd>Ctrl/⌘ G</kbd> 跳转定位</p><p><kbd>↑ ↓</kbd> 浏览记录 · <kbd>Enter</kbd> 打开详情</p><p><kbd>PageUp / PageDown</kbd> 翻页</p><p><kbd>B</kbd> 添加或移除书签 · <kbd>F8 / Shift+F8</kbd> 定位错误</p></div>
    </Panel>}
    {tool==='columns'&&<ColumnPanel layout={layout} setLayout={setLayout} close={()=>setTool('')}/>}
    {tool==='highlights'&&<Highlights rules={highlights} rows={rows} close={()=>setTool('')} onChange={setHighlights}/>}
    {context&&<ContextMenu {...context} close={()=>setContext(null)} notify={notify}
      filter={(group,field,value)=>{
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
    {tool==='live'&&<Panel title="实时跟随" close={()=>setTool('')}>{subset.filter(canFollow).map(item=><article key={item.id}>{item.name}{item.live?<LiveControls file={item} run={stream}/>:<div className="lineup"><button className="icon" title="仅跟新增" aria-label="仅跟新增" onClick={()=>{setTool('');stream(item.id,'new')}}><IconArrowDown/></button><button className="icon" title="从头跟随" aria-label="从头跟随" onClick={()=>{setTool('');stream(item.id,'history')}}><IconHistory/></button></div>}</article>)}</Panel>}
    {tool!=='queries'&&<Toast toast={toast} close={dismiss} undo={undoBookmark}/>}
    {(choosing||imports>0)&&<div className="scanning" role="status">正在扫描日志来源…</div>}
    <ConfirmPanel request={confirm} close={()=>setConfirm(null)}/>
    {dragging&&<div className="drop-overlay" role="status">释放以导入日志文件或文件夹</div>}
    {channels&&<Channels run={(...args)=>{setTool('');setDrawer(false);stream(...args)}} close={()=>setChannels(false)}/>}
    {range&&<Export range={range} refresh={()=>{clearPick();setRows([]);setRevision(value=>value+1)}} close={()=>setRange(null)} clear={()=>setConfirm({message:'清除查询结果及条件？这不会删除日志文件。',onConfirm:()=>{search.release();setRange(null)}})}/>}
    {rules&&<Rules files={files.filter(item=>!item.live)} initial={rules} previous={previous.current} apply={(f,r)=>change(f,'reload',r)} close={()=>setRules(null)}/>}
    {analysis!==null&&<Analysis initial={analysis} files={files} scope={subset} query={applied} close={()=>setAnalysis(null)}/>}
  </div></HighlightContext.Provider>
}
createRoot(document.querySelector('#root')).render(<AppBoundary><App/></AppBoundary>)
