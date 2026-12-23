import React,{useEffect,useLayoutEffect,useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import {IconStack2Filled,IconLayoutSidebar,IconFolderOpen,IconSun,IconMoon,IconBraces,IconFileText,
 IconChevronLeft,IconChevronRight,IconAdjustmentsHorizontal,IconTable,IconTerminal2,IconListDetails,IconList,
 IconX,IconRefresh,IconPlayerStop,IconLineHeight,IconShieldCheck,IconPlus,IconFiles} from '@tabler/icons-react'
import Rules from './Rules'
import {Row,Detail,keyOf} from './Events'
import './style.css'

const invoke=window.__TAURI__.core.invoke
const PAGE=64
const modes=[['表格',IconTable],['原文',IconTerminal2],['键值',IconListDetails]]
const fmt=n=>n.toLocaleString('zh-CN')
const sum=files=>files.reduce((n,f)=>n+f.count,0)
function Brand(){return <div className="brand"><IconStack2Filled/>HappyLog</div>}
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
  const previous=useRef({})
  const lastId=useRef(0)
  const list=useRef()
  const subset=source?files.filter(f=>f.id===source):files
  const count=sum(subset)
  const chronological=subset.every(f=>f.cached)
  const current=rows.find(r=>keyOf(r)===selected)
  const file=files.find(f=>f.id===current?.id)
  const scanning=subset.some(f=>!f.done&&!f.cancelled&&!f.issue)
  const failed=subset.some(f=>f.issue||f.cancelled)
  function focusSource(id){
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
      if(!stop)timer=setTimeout(poll,500)
    }
    poll()
    return ()=>{stop=true;clearTimeout(timer)}
  },[])
  const signature=JSON.stringify(subset.map(f=>[f.id,Math.min(f.count,start+PAGE),f.cached,f.rule,f.issue]))
  useEffect(()=>{
    let stale=false
    if(!count){setRows([]);return}
    invoke('view',{ids:subset.map(f=>f.id),start,chronological}).then(data=>{
      if(!stale)setRows(data)
    }).catch(err=>{if(!stale){setRows([]);warn(String(err))}})
    return ()=>{stale=true}
  },[signature,start,revision])
  useLayoutEffect(()=>{
    if(selected)list.current?.querySelector('[data-key="'+selected+'"]')?.scrollIntoView({block:'nearest'})
  },[selected,mode,compact,collapsed])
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
      focusSource(action==='remove'&&source===f.id?null:source)
      setRows([])
      if(action==='reload')setRevision(value=>value+1)
    }
    await refresh()
  }
  function page(pos){select('');setStart(pos);list.current.scrollTop=0}
  useEffect(()=>{
    function key(e){
      if(rules)return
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
    if(!step||!rows[index+step])return
    e.preventDefault()
    list.current.children[index+step].focus()
    select(keyOf(rows[index+step]))
  }
  const toggle=<button className="icon" title={light?'切换深色':'切换浅色'} onClick={()=>{
    localStorage.theme=light?'dark':'light';setLight(!light)
  }}>{light?<IconMoon/>:<IconSun/>}</button>
  const choose=<button className="btn primary" onClick={()=>open('choose')}><IconFolderOpen/>打开文件</button>
  return <div className={'app'+(light?' light':'')+(compact?' compact':'')+(collapsed?' collapsed':'')}>
    {!files.length?<div className="welcome">
      <header><Brand/><div className="push">{toggle}</div></header>
      <section>
        <div className="art" aria-hidden="true">{[1,2,3].map(i=><div key={i}><i/><i/><i/><i/></div>)}</div>
        <h1>把日志拖到这里</h1><p>支持多选 TXT、LOG 和 JSONL 文件</p>
        <div className="actions">{choose}<button className="btn" onClick={()=>open('sample')}><IconFiles/>查看示例</button></div>
      </section>
      <footer><IconShieldCheck/>仅在本机读取 · 离线可用</footer>
    </div>:<>
      <aside className={drawer?'drawer':''}>
        <header><Brand/><button className="narrow icon push" title="关闭侧栏" onClick={()=>setDrawer(false)}><IconX/></button></header>
        <button className="all" aria-pressed={!source} onClick={()=>focusSource(null)}><IconList/>全部日志<small className="push">{fmt(sum(files))}</small></button>
        <div className="caption">日志来源　{files.length}<button className="icon push" title="添加来源" onClick={()=>open('choose')}><IconPlus/></button></div>
        <div className="sources">{files.map(f=>{
          const Icon=/\.(nd)?jsonl?$/i.test(f.name)?IconBraces:IconFileText
          const busy=!f.done&&!f.cancelled&&!f.issue
          const act=action=>change(f,action).catch(e=>warn(String(e)))
          return <div className={'source '+(source===f.id?'selected':'')} key={f.id}>
            <button className="select" title={f.path} aria-pressed={source===f.id} onClick={()=>focusSource(f.id)}>
              <Icon/><span>{f.name}</span></button>
            <button className="icon" title="移除来源" onClick={()=>act('remove')}><IconX/></button>
            <small>{fmt(f.count)} 条 · {busy?Math.floor(f.read/Math.max(f.size,1)*100)+'%':f.cancelled?'已取消':f.encoding}</small>
            <button className="icon" title={busy?'取消索引':'重新载入'} onClick={()=>act(busy?'cancel':'reload')}>
              {busy?<IconPlayerStop/>:<IconRefresh/>}</button>
            {files.some(g=>g.id!==f.id&&g.name===f.name)&&<small className="path">{f.path}</small>}
            {f.issue&&<strong>{f.issue}</strong>}
            {busy&&<progress value={f.read} max={Math.max(f.size,1)}/>}
          </div>
        })}</div>
        <footer><IconShieldCheck/>本地离线<span className="push">v0.2.0</span></footer>
      </aside>
      <main>
        <header><button className="icon wide" title="切换侧栏" onClick={()=>setCollapsed(!collapsed)}><IconLayoutSidebar/></button>
          <button className="icon narrow" title="管理来源" aria-expanded={drawer} onClick={()=>setDrawer(true)}><IconLayoutSidebar/></button>
          <h1>{source?subset[0]?.name:'日志浏览'}</h1>
          <select className="narrow" aria-label="日志来源" value={source||0} onChange={e=>focusSource(Number(e.target.value)||null)}>
            <option value="0">全部日志</option>{files.map(f=><option key={f.id} value={f.id}>{f.name} · #{f.id}</option>)}</select>
          <div className="push">{toggle}</div>
          <button className="btn" title="解析规则" onClick={()=>setRules(file||subset[0])}><IconAdjustmentsHorizontal/><span>解析规则</span></button>
          {choose}
        </header>
        <nav className="tabs">{modes.map(([label,Icon],i)=>
          <button key={label} aria-pressed={mode===i} onClick={()=>setMode(i)}><Icon/>{label}</button>)}
          <small className="total">{scanning?'已索引':'共'} {fmt(count)} 条记录</small>
          <small className="push">{chronological?'时间顺序':'来源顺序'}</small>
          <button className="icon" aria-pressed={compact} title="紧凑行高" onClick={()=>setCompact(!compact)}><IconLineHeight/></button>
        </nav>
        {mode===0&&<div className="table head"><span>时间</span><span>级别</span><span className="service">服务</span>
          <span className="trace">Trace ID</span><span>消息</span><span className="duration">耗时</span></div>}
        <div className="list" ref={list}>
          {rows.map((r,i)=><Row r={r} key={keyOf(r)} selected={keyOf(r)===selected} mode={mode}
            onClick={()=>selected===keyOf(r)?close():select(keyOf(r))} onKeyDown={e=>move(e,i)}/>)}
          {!rows.length&&<p className="empty">{scanning?'正在读取…':failed?'读取未完成，请检查日志来源':'暂无可显示的记录'}</p>}
        </div>
        {current&&file&&<Detail r={current} file={file} close={close}/>}
        <footer><i className={failed?'warn':''}/>{scanning?'正在索引':failed?'部分读取':'已就绪'}
          <span className="wide">　{files.length} 个文件</span>
          <small className="push">{count?fmt(start+1)+'–'+fmt(Math.min(count,start+PAGE)):'0'} / {fmt(count)}</small>
          <button className="icon" title="上一页" disabled={!start} onClick={()=>page(start-PAGE)}><IconChevronLeft/></button>
          <button className="icon" title="下一页" disabled={start+PAGE>=count} onClick={()=>page(start+PAGE)}><IconChevronRight/></button>
        </footer>
      </main>
    </>}
    {warning&&<div className="warning" role="alert"><pre>{warning}</pre><button className="icon" title="关闭提示" onClick={()=>warn('')}><IconX/></button></div>}
    {rules&&<Rules files={files} initial={rules} previous={previous.current} apply={(f,r)=>change(f,'reload',r)} close={()=>setRules(null)}/>}
  </div>
}
createRoot(document.querySelector('#root')).render(<App/>)
