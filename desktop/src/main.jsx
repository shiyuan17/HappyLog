import React,{useEffect,useLayoutEffect,useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import logo from './happylog.svg'
import {IconLayoutSidebar,IconFolderOpen,IconSun,IconMoon,IconBraces,IconFileText,
 IconChevronLeft,IconChevronRight,IconAdjustmentsHorizontal,IconTable,IconTerminal2,IconListDetails,IconList,
 IconX,IconRefresh,IconPlayerStop,IconLineHeight,IconShieldCheck,IconPlus,IconFiles} from '@tabler/icons-react'
import Rules from './Rules'
import Analysis from './Analysis'
import Export from './Export'
import {LiveControls,Channels} from './Streams'
import {SearchBar,Facets,LevelFilter,useSearch,day} from './Search'
import {Row,Detail,keyOf} from './Events'
import './style.css'
import './search.css'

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
const fmt=n=>n.toLocaleString('zh-CN')
const sum=files=>files.reduce((n,f)=>n+f.count,0)
function Brand(){return <div className="brand"><img src={logo} width="31" height="31" alt=""/>HappyLog</div>}
function App(){
  const [light,setLight]=useState(localStorage.theme==='light')
  const [compact,setCompact]=useState(false)
  const [collapsed,setCollapsed]=useState(false)
  const [drawer,setDrawer]=useState(false)
  const [files,setFiles]=useState([])
  const [source,setSource]=useState(null)
  const [rows,setRows]=useState([])
  const [revision,setRevision]=useState(0)
  const [mode,setMode]=useState(0)
  const [start,setStart]=useState(0)
  const [selected,select]=useState('')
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
    pageFocus.current=null;setStart(0);select('');setJumping(1);list.current?.scrollTo(0,0)
  },warn,!!range)
  const {result,applied,unavailable}=search
  const columns=result?.columns??{service:true,trace:true,duration:true}
  const fields=Object.entries({time:'时间',level:'级别',service:'服务',trace:'Trace ID',message:'消息',duration:'耗时'}).filter(([field])=>columns[field]!==false)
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
  const current=!unavailable&&rows.find(r=>keyOf(r)===selected)
  const acrossDays=result?.bins.length?day(result.origin)!==day(result.origin+(result.bins.length-1)*result.width):
    new Set(rows.filter(row=>row.stamp!=null).map(row=>day(row.stamp))).size>1
  const file=files.find(f=>f.id===current?.id)
  const scanning=!result&&subset.some(f=>!f.done&&!f.cancelled&&!f.issue)
  const failed=result?result.errors.length>0:subset.some(f=>f.issue||f.cancelled)
  function focusSource(id){
    pageFocus.current=null
    setAtTail(true)
    setDrawer(false)
    setSource(id);setStart(0);select('');list.current?.scrollTo(0,0)
  }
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
    select('');setAtTail(true)
  }
  useEffect(()=>{
    let stale=false
    if(!count){setRows([]);return}
    const hit=jumping&&applied.locate&&result?.hits?search.hit:null
    const request=result?invoke('query_page',{token:result.token,start,hit}):invoke('view',{ids:subset.map(f=>f.id),start,chronological})
    request.then(data=>{
      if(stale)return
      const next=result?data.rows:data
      setRows(next)
      if(pageFocus.current!=null&&next.length){
        const target=next.at(pageFocus.current)
        select(keyOf(target))
      }
      if(result&&data.focus!=null){
        setStart(data.start);select(keyOf(data.rows[data.focus]))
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
    select('')
  }
  async function open(command){
    try{await invoke(command);await refresh()}catch(e){warn(String(e))}
  }
  async function change(f,action,rule){
    await invoke('change',{id:f.id,action,rule})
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
  function page(pos,focus=null){if(streams.length)hold();pageFocus.current=focus;select('');setJumping(0);setStart(pos);list.current.scrollTop=0}
  function jump(delta){setJumping(value=>value+1);search.setHit((search.hit+delta+result.hits)%result.hits)}
  useEffect(()=>{
    function key(e){
      if(rules||channels||analysis!==null||range)return
      if(e.key==='Escape'){
        if(drawer)setDrawer(false)
        else close()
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
    select(keyOf(rows[index+step]))
  }
  const toggle=<button className="icon" title={light?'切换深色':'切换浅色'} onClick={()=>{
    localStorage.theme=light?'dark':'light';setLight(!light)
  }}>{light?<IconMoon/>:<IconSun/>}</button>
  const choose=<button className="btn primary" onClick={()=>open('choose')}><IconFolderOpen/>打开文件</button>
  const subscribe=/Win/i.test(navigator.platform)&&<button className="btn" title="Windows 本机事件" onClick={()=>setChannels(true)}>事件订阅</button>
  return <div className={'app '+platform+(light?' light':'')+(compact?' compact':'')+(collapsed?' collapsed':'')}>
    {platform==='windows'&&window.__TAURI__.window&&<WindowControls/>}
    {!files.length?<div className="welcome">
      <header data-tauri-drag-region=""><Brand/><div className="push">{toggle}</div></header>
      <section>
        <div className="art" aria-hidden="true">{[1,2,3].map(i=><div key={i}><i/><i/><i/><i/></div>)}</div>
        <h1>拖入日志文件或文件夹</h1><p>自动读取子文件夹中的 TXT、LOG、JSON、JSONL、NDJSON、XML 和 EVTX</p>
        <div className="actions">{choose}<button className="btn" onClick={()=>open('choose_folder')}>打开文件夹</button><button className="btn" onClick={()=>open('sample')}><IconFiles/>查看示例</button>{subscribe}</div>
      </section>
      <footer><IconShieldCheck/>仅在本机读取 · 离线可用</footer>
    </div>:<>
      <aside className={drawer?'drawer':''}>
        <header data-tauri-drag-region=""><Brand/><button className="narrow icon push" title="关闭侧栏" onClick={()=>setDrawer(false)}><IconX/></button></header>
        <button className="all" aria-pressed={!source} onClick={()=>focusSource(null)}><IconList/>全部日志<small className="push">{fmt(sum(files))}</small></button>
        <div className="caption">日志来源　{files.length}<button className="icon push" title="添加文件夹" onClick={()=>open('choose_folder')}><IconFolderOpen/></button><button className="icon" title="添加来源" onClick={()=>open('choose')}><IconPlus/></button></div>
        <div className="sources">{files.map(f=>{
          const Icon=/\.(nd)?jsonl?$/i.test(f.name)?IconBraces:IconFileText
          const busy=!f.done&&!f.cancelled&&!f.issue
          const act=action=>change(f,action).catch(e=>warn(String(e)))
          return <div className={'source '+(source===f.id?'selected':'')} key={f.id} onClick={event=>{
            if(!event.target.closest('button,input,select,a'))focusSource(f.id)
          }}>
            <button className="select" title={f.path} aria-pressed={source===f.id} onClick={()=>focusSource(f.id)}>
              <Icon/><span>{f.name}</span></button>
            <button className="icon" title="移除来源" onClick={()=>act('remove')}><IconX/></button>
            <small>{fmt(f.count)} 条 · {busy?Math.floor(f.read/Math.max(f.size,1)*100)+'%':f.cancelled?'已取消':f.encoding}</small>
            {!f.live&&<button className="icon" title={busy?'取消索引':'重新载入'} onClick={()=>act(busy?'cancel':'reload')}>
              {busy?<IconPlayerStop/>:<IconRefresh/>}</button>}
            {f.live?<LiveControls file={f} run={stream}/>:f.encoding==='UTF-8'&&!['array','xml','evtx'].includes(f.rule?.format)&&
              <div className="follow-actions"><button onClick={()=>stream(f.id,'new')}>仅跟新增</button><button onClick={()=>stream(f.id,'history')}>从头跟随</button></div>}
            {files.some(g=>g.id!==f.id&&g.name===f.name)&&<small className="path">{f.path}</small>}
            {f.issue&&<strong>{f.issue}</strong>}
            {busy&&<progress value={f.read} max={Math.max(f.size,1)}/>}
          </div>
        })}<Facets search={search}/></div>
        <footer><IconShieldCheck/>本地离线{subscribe}</footer>
      </aside>
      <main style={{'--columns':fields.map(([field])=>'var(--col-'+field+')').join(' ')}}>
        <header data-tauri-drag-region=""><button className="icon wide" title="切换侧栏" onClick={()=>setCollapsed(!collapsed)}><IconLayoutSidebar/></button>
          <button className="icon narrow" title="管理来源" aria-expanded={drawer} onClick={()=>setDrawer(true)}><IconLayoutSidebar/></button>
          <h1 data-tauri-drag-region="">{source?subset[0]?.name:'日志浏览'}</h1>
          <select className="narrow" aria-label="日志来源" value={source||0} onChange={e=>focusSource(Number(e.target.value)||null)}>
            <option value="0">全部日志</option>{files.map(f=><option key={f.id} value={f.id}>{f.name} · #{f.id}</option>)}</select>
          <div className="push">{toggle}</div>
          <button className="btn" title="调用分析" disabled={!!search.progress||unavailable} onClick={()=>setAnalysis('')}>分析</button>
          <button className="btn" title="解析规则" disabled={!(file||subset[0])||!!(file||subset[0])?.live} onClick={()=>setRules(file||subset[0])}><IconAdjustmentsHorizontal/><span>解析规则</span></button>
          {choose}
        </header>
        <SearchBar search={search} jump={jump}/>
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
          <button className="icon" aria-pressed={compact} title="紧凑行高" onClick={()=>setCompact(!compact)}><IconLineHeight/></button>
        </nav>
        {mode===0&&<div className="table head">
          {fields.map(([field,label])=>
            <button key={field} className={field} title={'全局排序 · '+label+'（Shift 添加次级排序）'} onClick={event=>search.sort(field,event.shiftKey)}>
              {field==='time'?'本地时间':label}{result&&applied.sort===field?(applied.desc?' ↓':' ↑'):result&&applied.second===field?(applied.second_desc?' ②↓':' ②↑'):''}
            </button>)}
        </div>}
        <div className="list" ref={list} onWheel={event=>{if(follow&&event.deltaY<0)hold()}}>
          {!unavailable&&rows.map((r,i)=><Row r={r} columns={columns} key={keyOf(r)} selected={keyOf(r)===selected} mode={mode} showDate={acrossDays} tabIndex={(current?current===r:i===0)?0:-1}
            onClick={()=>{if(follow)hold();selected===keyOf(r)?close():select(keyOf(r))}} onKeyDown={e=>move(e,i)}/>)}
          {unavailable?<p className="empty">{search.progress?'正在应用筛选…':<>此来源的筛选尚未完成 <button onClick={()=>search.submit(applied)}>重新查询</button></>}</p>:
            !rows.length&&<p className="empty">{scanning?'正在读取…':failed?'读取未完成，请检查日志来源':search.filtered?<>没有匹配记录 <button onClick={search.clear}>清空条件</button></>:streams.length?'等待新日志…':'来源中没有记录'}</p>}
        </div>
        {current&&file&&<Detail r={current} file={file} close={close} related={setAnalysis}/>}
        <footer><i className={failed||unavailable?'warn':''}/>{unavailable?'待查询':scanning?'正在索引':failed?'部分读取':'已就绪'}
          <button title="导出与存储" disabled={!!search.progress||unavailable} onClick={()=>setRange({ids:subset.map(item=>item.id),token:result?.token,selected:current?[current.id,current.line]:null,incomplete:scanning||failed,filtered:search.filtered,count,hits:applied.locate?result?.hits:null,conditions:search.chips.map(([label])=>label)})}>导出与存储</button>
          <small className="push">{count?fmt(start+1)+'–'+fmt(Math.min(count,start+PAGE)):'0'} / {fmt(count)}</small>
          <button className="icon" title="上一页" disabled={!start} onClick={()=>page(start-PAGE)}><IconChevronLeft/></button>
          <button className="icon" title="下一页" disabled={start+PAGE>=count} onClick={()=>page(start+PAGE)}><IconChevronRight/></button>
        </footer>
      </main>
    </>}
    {warning&&<div className="warning" role="alert"><pre>{warning}</pre><button className="icon" title="关闭提示" onClick={()=>warn('')}><IconX/></button></div>}
    {channels&&<Channels run={stream} close={()=>setChannels(false)}/>}
    {range&&<Export range={range} close={()=>setRange(null)} clear={search.release}/>}
    {rules&&<Rules files={files.filter(item=>!item.live)} initial={rules} previous={previous.current} apply={(f,r)=>change(f,'reload',r)} close={()=>setRules(null)}/>}
    {analysis!==null&&<Analysis initial={analysis} files={files} scope={subset} query={applied} close={()=>setAnalysis(null)}/>}
  </div>
}
createRoot(document.querySelector('#root')).render(<App/>)
