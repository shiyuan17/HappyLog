import React,{useEffect,useLayoutEffect,useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import logo from './happylog.svg'
import {IconBookmark,IconBookmarkFilled,IconHistory,IconDots,IconColumns,IconArrowUp,IconArrowDown,IconFocus2,IconMaximize,IconMinimize,IconChartBar,IconDownload,IconActivityHeartbeat,IconLayoutSidebar,IconFolderOpen,IconSun,IconMoon,IconBraces,IconFileText,
 IconClipboard,IconChevronLeft,IconChevronRight,IconAdjustmentsHorizontal,IconTable,IconTerminal2,IconListDetails,IconList,
 IconX,IconRefresh,IconPlayerStop,IconLineHeight,IconShieldCheck,IconPlus,IconFiles} from '@tabler/icons-react'
import Clusters from './Clusters'
import Rules from './Rules'
import Analysis from './Analysis'
import Export from './Export'
import {LiveControls,Channels} from './Streams'
import {initial,SearchBar,LevelFilter,useSearch,day} from './Search'
import {Row,Detail,keyOf} from './Events'
import {defaults,labels,Panel,ColumnPanel,Jump} from './Tools'
import './style.css'
import './search.css'
import './workspace.css'

const invoke=window.__TAURI__.core.invoke
const platform=navigator.platform.startsWith('Mac')?'mac':navigator.platform.startsWith('Win')?'windows':''
function WindowControls(){
  const current=window.__TAURI__.window.getCurrentWindow()
  return <div className="window-controls">
    <button aria-label="最小化" onClick={()=>current.minimize()}>─</button>
    <button aria-label="最大化或还原" onClick={()=>current.toggleMaximize()}>□</button>
    <button aria-label="关闭窗口" onClick={()=>current.close()}><IconX/></button>
  </div>
}
const PAGE=64
const modes=[['表格',IconTable],['原文',IconTerminal2],['键值',IconListDetails]]
const fmt=n=>Number(n??0).toLocaleString('zh-CN')
const sum=files=>files.reduce((n,f)=>n+Number(f.count??0),0)
const canFollow=item=>!item.temporary&&(item.live||item.encoding==='UTF-8'&&!['array','xml','evtx'].includes(item.rule?.format))
const SIDEBAR_MIN=180
const SIDEBAR_MAX=420
const clampSidebar=value=>Math.min(SIDEBAR_MAX,Math.max(SIDEBAR_MIN,value))
function normalizeLayout(value){
  const order=Array.isArray(value?.order)?value.order.filter(key=>typeof key==='string'):[]
  const widths=value?.widths&&typeof value.widths==='object'?value.widths:{}
  const hidden=Array.isArray(value?.hidden)?value.hidden.filter(key=>typeof key==='string'):[]
  return {order:order.length?order:[...defaults],widths,hidden}
}
function Brand(){return <div className="brand"><img src={logo} width="31" height="31" alt=""/>HappyLog</div>}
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
  const selectedSnapshot=useRef(null)
  const [warning,warn]=useState('')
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
  const search=useSearch(subset,revision,()=>{
    pageFocus.current=null;setStart(0);setJumping(1);list.current?.scrollTo(0,0)
  },warn,!!range)
  const {result,applied,unavailable}=search
  const columns=result?.columns??{service:true,trace:true,duration:true}
  const fields=layout.order.filter(key=>!layout.hidden.includes(key)&&columns[key]!==false).map(key=>[key,Object.hasOwn(labels,key)?labels[key]:key])
  const grid=fields.map(([key])=>layout.widths[key]?Math.min(900,Math.max(60,Number(layout.widths[key])))+'px':defaults.includes(key)?'var(--col-'+key+')':'136px').join(' ')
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
  function updateSidebarWidth(value){
    const width=clampSidebar(value)
    setSidebarWidth(width)
    localStorage.sidebarWidth=String(width)
  }
  function pick(row){
    selectedSnapshot.current=row
    select(keyOf(row))
  }
  function clearPick(){
    selectedSnapshot.current=null
    select('')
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
    setRange({ids:subset.map(item=>item.id),token:result?.token,selected:current?[current.id,current.line]:null,incomplete:scanning||failed,filtered:search.filtered,count,hits:applied.locate?result?.hits:null,conditions:search.chips.map(([label])=>label)})
  }
  function toggleMark(){
    if(!current)return
    const updated={...marks}
    if(Object.hasOwn(updated,selected))delete updated[selected]
    else updated[selected]=''
    setMarks(updated)
    if(applied.pins)search.submit({...applied,pins:Object.keys(updated).map(key=>key.split('-').map(Number))})
  }
  function bookmarks(){
    const options={...initial,pins:Object.keys(marks).map(key=>key.split('-').map(Number))}
    if(source){search.restore(options,false);focusSource(null)}
    else search.submit(options)
    setDrawer(false)
  }
  async function workspace(action){
    if(action==='open'&&files.length&&!window.confirm('打开工作区会替换当前来源及未保存的排障记录。继续打开？'))return
    try{
      const view={source,layout,marks,saved,query:applied,start,selected,scroll:list.current?.scrollTop,mode,compact,collapsed}
      const response=await invoke('workspace',{action,view:action==='open'?null:view})
      if(!response)return
      setTool('');setDrawer(false)
      if(action!=='open'){setTool('saved');return}
      const {view:state,status}=response
      const ids=status.files.map(item=>item.id)
      lastId.current=Math.max(...ids)
      pageFocus.current=null
      setJumping(0)
      setRows([]);clearPick();setStart(0);setFocus(null);setFiles(status.files)
      setSource(ids.includes(state.source)?state.source:null)
      setLayout(normalizeLayout(state.layout))
      setCompact(!!state.compact);setCollapsed(!!state.collapsed);setMode(state.mode??0)
      setMarks(Object.fromEntries(Object.entries(state.marks??{}).filter(([key])=>ids.includes(Number(key.split('-')[0])))))
      setSaved((state.saved??[]).map(item=>({...item,query:{...initial,...item.query}})));previous.current={}
      search.restore({...initial,...state.query})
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
  const signature=result?.token??JSON.stringify(subset.map(f=>[f.id,Math.min(f.count,start+PAGE),f.cached,f.rule,f.issue,f.live?.revision]))
  useEffect(()=>{
    if(follow)setStart(Math.max(0,Math.floor((count-1)/PAGE)*PAGE))
    else if(start>=count&&start>0)setStart(0)
  },[count,follow])
  useLayoutEffect(()=>{if(follow&&list.current)list.current.scrollTop=list.current.scrollHeight},[rows,follow])
  async function stream(id,action,channel){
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
    if(!count){restored.current=null;setRows([]);return}
    if(restore&&restore.start<count&&restore.start!==start){setStart(restore.start);return}
    const hit=jumping&&applied.locate&&result?.hits?search.hit:null
    const request=result?invoke('query_page',{token:result.token,start,hit}):invoke('view',{ids:subset.map(f=>f.id),start,chronological})
    request.then(data=>{
      if(stale)return
      const next=result?data.rows:data
      setRows(next)
      const matching=next.find(row=>keyOf(row)===selected)
      if(matching)selectedSnapshot.current=matching
      if(restore){
        restored.current=null
        const restoredRow=next.find(row=>keyOf(row)===restore.selected)
        if(restoredRow)pick(restoredRow)
        else clearPick()
        requestAnimationFrame(()=>{if(list.current)list.current.scrollTop=restore.scroll??0})
      }
      if(pageFocus.current!=null&&next.length){
        const target=next.at(pageFocus.current)
        if(target)pick(target)
        else pageFocus.current=null
      }
      if(result&&data.focus!=null){
        setStart(data.start);pick(data.rows[data.focus])
      }
    }).catch(err=>{if(!stale){setRows([]);warn(String(err))}})
    return ()=>{stale=true}
  },[signature,start,revision,search.hit,jumping,unavailable])
  useLayoutEffect(()=>{
    const row=selected&&list.current?.querySelector('[data-key="'+selected+'"]')
    if(row){
      if(pageFocus.current!=null){row.focus();pageFocus.current=null}
      row.scrollIntoView({block:'nearest'})
    }
  },[selected,mode,compact,collapsed,result,jumping,rows])
  function close(){
    list.current?.querySelector('[data-key="'+selected+'"]')?.focus()
    clearPick()
  }
  async function open(command){
    try{await invoke(command);await refresh()}catch(e){warn(String(e))}
  }
  async function change(f,action,rule){
    await invoke('change',{id:f.id,action,rule})
    if(action!=='cancel')setMarks(old=>Object.fromEntries(Object.entries(old).filter(([key])=>!key.startsWith(f.id+'-'))))
    if(action!=='cancel'){
      if(rule)previous.current[f.id]=f.rule
      if(action==='remove')delete previous.current[f.id]
      if(action==='remove'&&source&&source!==f.id)return refresh()
      focusSource(action==='remove'&&source===f.id?null:source)
      setRows([])
      if(action==='reload')setRevision(value=>value+1)
    }
    await refresh()
  }
  function page(pos,focus=null){if(streams.length)hold();pageFocus.current=focus;clearPick();setJumping(0);setStart(pos);list.current.scrollTop=0}
  function focusReading(){
    if(focus){setMode(focus.mode);setCollapsed(focus.collapsed);setFocus(null)}
    else{setFocus({mode,collapsed});setMode(1);setCollapsed(true)}
  }
  async function locate(target){
    try{
      if(!count||unavailable||search.progress)return
      let index=target.position
      if(target.kind!=='position'){
        const token=result?.token||await search.submit(applied,false)
        if(!token)return
        const position=current?start+rows.indexOf(current):target.kind==='previous'?start: start-1
        index=await invoke('locate',{token,target:{position,...target}})
      }
      if(index<0||index>=count)throw Error('不在当前结果范围内')
      const offset=index%PAGE
      if(index-offset===start&&rows[offset]){
        if(follow)hold()
        pick(rows[offset]);list.current.children[offset]?.focus()
      }else page(index-offset,offset)
    }catch(error){warn(String(error))}
  }
  function jump(delta){setJumping(value=>value+1);search.setHit((search.hit+delta+result.hits)%result.hits)}
  useEffect(()=>{
    function key(e){
      if(rules||channels||analysis!==null||range||tool||document.querySelector('dialog[open]'))return
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();document.querySelector('.search input')?.focus()}
      if(files.length&&(e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='g'){e.preventDefault();setTool('jump')}
      if(e.key.toLowerCase()==='b'&&!e.metaKey&&!e.ctrlKey&&!e.target.closest('textarea,input,select,[contenteditable]'))toggleMark()
      if(files.length&&e.key==='F8'){e.preventDefault();locate({kind:e.shiftKey?'previous':'next'})}
      if(e.key==='Escape'){
        if(drawer)setDrawer(false)
        else if(selected)close()
        else if(focus)focusReading()
      }
      if((e.metaKey||e.ctrlKey)&&e.key==='o'){e.preventDefault();open('choose')}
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
      if(step<0&&start>0)page(start-PAGE,-1)
      return
    }
    if(follow)hold()
    list.current.children[index+step].focus()
    pick(rows[index+step])
  }
  const toggle=<button className="icon" title={light?'切换深色':'切换浅色'} onClick={()=>{
    localStorage.theme=light?'dark':'light';setLight(!light)
  }}>{light?<IconMoon/>:<IconSun/>}</button>
  const showPaste=()=>{setDrawer(false);setTool('paste')}
  const choose=<button className="btn primary" onClick={()=>open('choose')}><IconFolderOpen/>打开文件</button>
  const subscribe=platform==='windows'&&<button className="btn" title="Windows 本机事件" onClick={()=>{setTool('');setDrawer(false);setChannels(true)}}>事件订阅</button>
  return <div style={{'--sidebar-width':sidebarWidth+'px'}} className={'app '+platform+(light?' light':'')+(compact?' compact':'')+(collapsed?' collapsed':'')+(focus?' focused':'')+(current?' reading':'')}>
    {platform==='windows'&&window.__TAURI__.window&&<WindowControls/>}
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
        <div className="sources">{files.map(f=>{
          const Icon=/\.(nd)?jsonl?$/i.test(f.name)?IconBraces:IconFileText
          const busy=!f.done&&!f.cancelled&&!f.issue
          const act=action=>change(f,action).catch(e=>warn(String(e)))
          return <div className={'source '+(source===f.id?'selected':'')} key={f.id} onClick={event=>{
            if(!event.target.closest('button,input,select,a'))focusSource(f.id)
          }}>
            <button className="select" title={f.path} aria-pressed={source===f.id} onClick={()=>focusSource(f.id)}>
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
            {files.some(g=>g.id!==f.id&&g.name===f.name)&&<small className="path">{f.path}</small>}
            {f.issue&&<strong>{f.issue}</strong>}
            {busy&&<progress value={f.read} max={Math.max(f.size,1)}/>}
          </div>
        })}
        </div>
      </aside>
      <main style={{'--columns':grid}}>
        <header data-tauri-drag-region="">
          {collapsed&&<button className="icon wide" title="切换侧栏" onClick={()=>setCollapsed(false)}><IconLayoutSidebar/></button>}
          <button className="icon narrow" title="管理来源" aria-expanded={drawer} onClick={()=>setDrawer(true)}><IconLayoutSidebar/></button>
          <h1 data-tauri-drag-region="">{source?subset[0]?.name:'日志浏览'}</h1>
          <select className="narrow" aria-label="日志来源" value={source||0} onChange={e=>focusSource(Number(e.target.value)||null)}>
            <option value="0">全部日志</option>{files.map(f=><option key={f.id} value={f.id}>{f.name} · #{f.id}</option>)}</select>
          <div className="push">{toggle}</div>
          <button className="icon desktop-action" title="实时跟随" disabled={!subset.some(canFollow)} onClick={()=>setTool('live')}><IconActivityHeartbeat/></button>
          <button className="icon desktop-action" title="导出" disabled={!!search.progress||unavailable} onClick={prepareExport}><IconDownload/></button>
          <button className="btn" title="调用分析" disabled={!!search.progress||unavailable} onClick={()=>setAnalysis('')}>分析</button>
          <button className="btn" title="解析规则" disabled={!(file||subset[0])||!!(file||subset[0])?.live} onClick={()=>setRules(file||subset[0])}><IconAdjustmentsHorizontal/><span>解析规则</span></button>
          {choose}
        </header>
        <SearchBar key={revision} search={search} jump={jump}/>
        {streams.length>0&&<div className="live-bar">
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
          <div className="navigation">
            <button className="icon" title="上一个错误 (Shift+F8)" onClick={()=>locate({kind:'previous'})}><IconArrowUp/></button>
            <button className="icon" title="下一个错误 (F8)" onClick={()=>locate({kind:'next'})}><IconArrowDown/></button>
            <button className="icon" title="跳转定位" onClick={()=>setTool('jump')}><IconFocus2/></button>
            <button className="icon" title="表格列" onClick={()=>setTool('columns')}><IconColumns/></button>
          </div>
          <button className="icon small-tools" title="定位与列设置" onClick={()=>setTool('navigation')}><IconFocus2/></button>
          <button className="icon" title={focus?'退出专注':'专注阅读'} onClick={focusReading}>{focus?<IconMinimize/>:<IconMaximize/>}</button>
          <button className="icon" aria-pressed={compact} title="紧凑行高" onClick={()=>setCompact(!compact)}><IconLineHeight/></button>
        </nav>
        {mode===0&&<div className="table head">
          {fields.map(([field,label])=>
            <button key={field} className={field} title={'全局排序 · '+label+'（Shift 添加次级排序）'} onClick={event=>search.sort(field,event.shiftKey)}>
              {field==='time'?'本地时间':label}{result&&applied.sort===field?(applied.desc?' ↓':' ↑'):result&&applied.second===field?(applied.second_desc?' ②↓':' ②↑'):''}
            </button>)}
        </div>}
        <div className="list" ref={list} onScroll={event=>{const head=document.querySelector('.head');if(head)head.scrollLeft=event.currentTarget.scrollLeft}} onWheel={event=>{if(follow&&event.deltaY<0)hold()}}>
          {!unavailable&&rows.map((r,i)=><Row r={r} fields={fields} bookmarked={Object.hasOwn(marks,keyOf(r))} key={keyOf(r)} selected={keyOf(r)===selected} mode={mode} showDate={acrossDays} tabIndex={(current?current===r:i===0)?0:-1}
            onClick={()=>{if(follow)hold();selected===keyOf(r)?close():pick(r)}} onKeyDown={e=>move(e,i)}/>)}
          {unavailable?<p className="empty">{search.progress?'正在应用筛选…':<>此来源的筛选尚未完成 <button onClick={()=>search.submit(applied)}>重新查询</button></>}</p>:
            !rows.length&&<p className="empty">{scanning?'正在读取…':failed?'读取未完成，请检查日志来源':search.filtered?<>没有匹配记录 <button onClick={search.clear}>清空条件</button></>:streams.length?'等待新日志…':'来源中没有记录'}</p>}
        </div>
        {current&&file&&<Detail key={selected} r={current} file={file} files={files} close={close} filter={search.toggle} addColumn={addColumn}>
          <div className="mark-line"><button title="切换书签 (B)" onClick={toggleMark}>{Object.hasOwn(marks,selected)?<><IconBookmarkFilled/>移除书签</>:<><IconBookmark/>添加书签</>}</button>
          {Object.hasOwn(marks,selected)&&<input aria-label="书签备注" placeholder="添加备注…" value={marks[selected]} onChange={event=>setMarks({...marks,[selected]:event.target.value})}/>}</div>
        </Detail>}
        <footer><i className={failed||unavailable?'warn':''}/>{unavailable?'待查询':scanning?'正在索引':failed?'部分读取':'已就绪'}
          <button title="导出与存储" disabled={!!search.progress||unavailable} onClick={prepareExport}>导出与存储</button>
          <small className="push">{count?fmt(start+1)+'–'+fmt(Math.min(count,start+PAGE)):'0'} / {fmt(count)}</small>
          <button className="icon" title="上一页" disabled={!start} onClick={()=>page(start-PAGE)}><IconChevronLeft/></button>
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
    {tool==='clusters'&&<Clusters query={applied} files={subset} close={()=>setTool('')}/>}
    {tool==='workspace'&&<Panel title="更多操作" close={()=>setTool('')}>
      <div className="workspace-actions">
        <button onClick={()=>workspace('open')}>打开工作区</button>
        <button onClick={()=>workspace('save')}>保存工作区</button>
        <button onClick={()=>workspace('as')}>工作区另存为</button>
        {subscribe}
      </div>
      <small>工作区保存静态来源路径、解析规则、阅读位置、布局、查询及书签。查询和备注可能包含敏感信息。临时来源、实时数据和录制文件不写入工作区。</small>
    </Panel>}
    {tool==='saved'&&<Panel title="工作区已保存" close={()=>setTool('')}><button className="btn" onClick={()=>setTool('')}>完成</button></Panel>}
    {tool==='queries'&&<Panel title="已存查询与历史" close={()=>setTool('')}>
      <form onSubmit={event=>{event.preventDefault();const name=event.target.elements.title.value.trim();if(name)setSaved([{name,query:applied},...saved.filter(item=>item.name!==name)])}}>
        <input name="title" aria-label="查询名称" placeholder="给当前查询命名" required/><button className="btn primary">收藏当前查询</button>
      </form>
      {saved.map(item=><div key={item.name} className="lineup"><button onClick={()=>{setTool('');search.submit(item.query)}}>{item.name}</button>
        <button className="push" onClick={()=>setSaved(saved.filter(other=>other!==item))}>删除</button></div>)}
      <h3>本次会话</h3>
      {search.history.map((query,index)=><button key={index} className="history-row" onClick={()=>{setTool('');search.submit(query)}}>
        {[query.text,query.expression,query.locate?.text,...Object.values(query.include).flat(),query.range?.map(day).join(' – '),query.sort,query.pins&&'书签'].filter(Boolean).join(' · ')||'全部日志'}
      </button>)}</Panel>}
    {tool==='jump'&&<Jump files={subset} locate={locate} close={()=>setTool('')}/>}
    {tool==='navigation'&&<Panel title="定位与列设置" close={()=>setTool('')}>
      <div className="lineup"><button className="btn" onClick={()=>setTool('jump')}>跳转定位</button>
        <button className="btn" onClick={()=>setTool('columns')}>表格列</button></div>
      <div className="lineup">{[['previous','上一个错误'],['next','下一个错误']].map(([kind,label])=>
        <button className="btn" key={kind} onClick={()=>{setTool('');locate({kind})}}>{label}</button>)}</div>
    </Panel>}
    {tool==='columns'&&<ColumnPanel layout={layout} setLayout={setLayout} close={()=>setTool('')}/>}
    {tool==='live'&&<Panel title="实时跟随" close={()=>setTool('')}>{subset.filter(canFollow).map(item=><article key={item.id}>{item.name}{item.live?<LiveControls file={item} run={stream}/>:<div className="lineup"><button className="icon" title="仅跟新增" aria-label="仅跟新增" onClick={()=>{setTool('');stream(item.id,'new')}}><IconArrowDown/></button><button className="icon" title="从头跟随" aria-label="从头跟随" onClick={()=>{setTool('');stream(item.id,'history')}}><IconHistory/></button></div>}</article>)}</Panel>}
    {warning&&<div className="warning" role="alert"><pre>{warning}</pre><button className="icon" title="关闭提示" onClick={()=>warn('')}><IconX/></button></div>}
    {channels&&<Channels run={stream} close={()=>setChannels(false)}/>}
    {range&&<Export range={range} refresh={()=>{clearPick();setRows([]);setRevision(value=>value+1)}} close={()=>setRange(null)} clear={search.release}/>}
    {rules&&<Rules files={files.filter(item=>!item.live)} initial={rules} previous={previous.current} apply={(f,r)=>change(f,'reload',r)} close={()=>setRules(null)}/>}
    {analysis!==null&&<Analysis initial={analysis} files={files} scope={subset} query={applied} close={()=>setAnalysis(null)}/>}
  </div>
}
createRoot(document.querySelector('#root')).render(<AppBoundary><App/></AppBoundary>)
