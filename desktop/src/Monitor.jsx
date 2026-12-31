import React,{useEffect,useState} from 'react'
import {IconActivityHeartbeat,IconChevronDown,IconChevronRight,IconSearch,IconFolder,IconPlayerPause,IconPlayerPlay} from '@tabler/icons-react'
import {Panel} from './Tools'
import {LiveControls} from './Streams'
import {useT} from './i18n'
import './monitor.css'

const folder=file=>file.path.slice(0,Math.max(file.path.lastIndexOf('/'),file.path.lastIndexOf('\\')))
const active=(file,now)=>!file.live.stopped&&!file.live.ended&&file.live.roundReceived!==0&&file.live.last!=null&&now-file.live.last<30000
const issue=file=>file.live.warning||file.live.recordError
const updated=value=>value?new Date(value).toLocaleString(undefined,{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}):'—'

export function ActivityCount({streams}){
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{
    const timer=setInterval(()=>setNow(Date.now()),1000)
    return ()=>clearInterval(timer)
  },[])
  return streams.filter(file=>active(file,now)).length
}

export function ReceiveRate({count}){
  const [rate,setRate]=useState(0)
  const latest=React.useRef(count)
  useEffect(()=>{latest.current=count},[count])
  useEffect(()=>{
    let last=latest.current,time=performance.now()
    const timer=setInterval(()=>{
      const now=performance.now()
      setRate(Math.max(0,Math.round((latest.current-last)*1000/(now-time))))
      last=latest.current;time=now
    },1000)
    return ()=>clearInterval(timer)
  },[])
  return <>{rate.toLocaleString()} 条/秒</>
}

export function MonitorButton({streams,files,start,manage,configure,busy}){
  const t=useT()
  const running=streams.filter(file=>!file.live.stopped&&!file.live.ended).length
  return <div className="monitor-trigger">
    <button title={t(streams.length?'监控管理':'从现在跟随')} disabled={busy||!streams.length&&!files.length}
      onClick={streams.length?manage:()=>start(files,'new',false)}>
      <IconActivityHeartbeat/>{streams.length?`${t('实时监控')} ${running}/${streams.length}`:t('从现在跟随')}
    </button>
    {!!files.length&&<button title={t('跟随选项')} aria-label={t('跟随选项')} onClick={configure}><IconChevronDown/></button>}
  </div>
}

export function MonitorPicker({files,origins,subset,start,close,excluded,busy}){
  const t=useT()
  const [mode,setMode]=useState('new')
  const [pattern,setPattern]=useState('')
  const [sort,setSort]=useState('recent')
  const [selection,setSelection]=useState(()=>new Set(files.map(file=>file.id)))
  const [scope,setScope]=useState('all')
  const [directory,setDirectory]=useState(()=>folder(files[0]))
  const folders=[...new Set(files.map(folder))]
  const chosen=files.filter(file=>scope==='all'||(scope==='current'?subset.includes(file):scope==='folder'?folder(file)===directory:selection.has(file.id)))
  const visible=files.filter(file=>(scope!=='folder'||folder(file)===directory)&&
    [file.name,file.path,origins[file.id].alias].some(value=>value?.toLowerCase().includes(pattern.trim().toLowerCase())))
    .sort((left,right)=>(sort==='recent'&&(right.modified||0)-(left.modified||0))||left.name.localeCompare(right.name,undefined,{numeric:true}))
  const selected=new Set(chosen.map(file=>file.id))
  const toggle=(items,checked)=>{
    for(const file of items)checked?selected.add(file.id):selected.delete(file.id)
    setSelection(selected);setScope('custom')
  }
  return <Panel title={t('实时跟随')} className="monitor-picker" close={close}>
    <div className="monitor-scopes">
      {Object.entries({all:'全部文件',current:'当前范围',custom:'自定义',folder:'监控目录'}).map(([key,label])=>
        <button key={key} disabled={key==='current'&&!files.some(file=>subset.includes(file))}
          aria-pressed={key===scope} onClick={()=>setScope(key)}>{t(label)}</button>)}
    </div>
    {scope==='folder'&&<select aria-label={t('监控目录')} value={directory} onChange={event=>setDirectory(event.target.value)}>
      {folders.map(path=><option key={path}>{path}</option>)}</select>}
    <div className="monitor-fields">
      <label><IconSearch/><input aria-label={t('筛选日志来源')} placeholder={t('搜索文件名或路径')} value={pattern} onChange={event=>setPattern(event.target.value)}/></label>
      <select aria-label={t('读取方式')} value={mode} onChange={event=>setMode(event.target.value)}>
        <option value="new">{t('从现在跟随')}</option>
        {[100,500,1000].map(lines=><option value={lines} key={lines}>{t('最近 {lines} 行 + 新增',{lines})}</option>)}
        <option value="history">{t('从头跟随')}</option>
      </select>
    </div>
    <div className="monitor-row monitor-head">
      <input type="checkbox" disabled={scope==='folder'||!visible.length} aria-label={t('全选当前列表')}
        checked={!!visible.length&&visible.every(file=>selected.has(file.id))} onChange={event=>toggle(visible,event.target.checked)}/>
      <button onClick={()=>setSort('name')}>{t('文件名称')}{sort==='name'?' ↑':''}</button>
      <button onClick={()=>setSort('recent')}>{t('最近更新')}{sort==='recent'?' ↓':''}</button>
      <span>{t('变动')}</span>
    </div>
    <div className="monitor-files">
      {visible.map(file=><label className="monitor-row" key={file.id} title={file.path}>
        <input type="checkbox" disabled={scope==='folder'} checked={selected.has(file.id)} onChange={event=>toggle([file],event.target.checked)}/>
        <article>{origins[file.id].alias}{origins[file.id].tag&&<small> · {origins[file.id].tag}</small>}</article>
        <time>{updated(file.modified)}</time>
        <span className={file.changed?'ERROR':file.appended?'monitor-ok':''}>{file.changed?t('需重载'):file.appended?`+${file.appended.toLocaleString()} B`:'—'}</span>
      </label>)}
      {!visible.length&&<p>{t('没有匹配的文件')}</p>}
    </div>
    <small>{scope==='folder'?t('跟随该目录已打开的文件，自动从头接收新建的 .log、.txt、.jsonl、.ndjson，不含子目录。'):t('在独立标签页接收日志，原文件和阅读位置保持不变。')}</small>
    <div className="monitor-footer">
      <span>{t('已选择')} {chosen.length} / {files.length}{excluded>0&&` · ${excluded} ${t('不可跟随')}`}</span>
      <button className="btn push" onClick={close}>{t('取消')}</button>
      <button className="btn primary" disabled={!chosen.length||busy} onClick={()=>start(chosen,mode,scope==='folder')}>{t('开始跟随')}</button>
    </div>
  </Panel>
}

function FolderGroup({files,origins,selected,filterDirectory,action,run,now,expand}){
  const t=useT()
  const [manual,setManual]=useState(null)
  const [more,setMore]=useState(false)
  const {directory,folder}=origins[files[0].id]
  const count=files.reduce((total,file)=>total+(file.live.roundReceived??file.live.received),0)
  const busy=files.some(file=>active(file,now))
  const open=manual??(expand||!!(busy||count))
  const paused=files.every(file=>file.live.paused||file.live.ended)
  const rows=expand||more?files:files.slice(0,Math.max(3,files.filter(file=>active(file,now)).length))
  return <section className="monitor-group">
    <div className="folder-head">
      <button aria-expanded={open} onClick={()=>setManual(!open)} title={directory}>
        {open?<IconChevronDown/>:<IconChevronRight/>}<IconFolder/><span>{folder||t('其他来源')}</span>
        <small>{files.length}</small><b className={count?'monitor-ok':''}>{count?'+'+count.toLocaleString():'—'}</b>
      </button>
      {directory&&<button className="icon" title={t('仅看此目录')} aria-pressed={selected.includes(directory)}
        onClick={event=>filterDirectory(directory,event.ctrlKey||event.metaKey)}><IconSearch/></button>}
      <button className="icon" title={t(paused?'恢复目录显示':'暂停目录显示')} disabled={files.every(file=>file.live.ended)}
        onClick={()=>action(paused?'resume':'pause',false,files)}>{paused?<IconPlayerPlay/>:<IconPlayerPause/>}</button>
    </div>
    {open&&<>
      {rows.map(file=><details key={file.id}>
        <summary title={file.path}>
          <span>{origins[file.id].alias}</span>
          <small className={issue(file)?'ERROR':active(file,now)?'monitor-ok':''}>
            {t(issue(file)?'异常':file.live.ended?'输入已结束':file.live.stopped?'已停止读取':file.live.paused?'显示已暂停':active(file,now)?'活跃':'空闲')} · {(file.live.roundReceived??file.live.received).toLocaleString()}
          </small>
        </summary>
        <LiveControls file={file} run={run}/>
      </details>)}
      {rows.length<files.length&&<button className="folder-more" onClick={()=>setMore(true)}>{t('显示其余 {count} 个文件',{count:files.length-rows.length})}</button>}
    </>}
  </section>
}

export function MonitorManager({streams,origins,run,close,discovering,width,resize,action,selected,filterDirectory}){
  const t=useT()
  const [filter,setFilter]=useState('all')
  const [now,setNow]=useState(Date.now)
  const [pattern,setPattern]=useState('')
  const drag=React.useRef(null)
  useEffect(()=>{
    const timer=setInterval(()=>setNow(Date.now()),1000)
    return ()=>clearInterval(timer)
  },[])
  function adjust(value){
    const clamped=Math.min(480,Math.max(280,value))
    resize(clamped)
    localStorage.monitorWidth=String(clamped)
  }
  const groups={all:streams,active:streams.filter(file=>active(file,now)),warning:streams.filter(issue)}
  const term=pattern.trim().toLowerCase()
  const files=groups[filter].filter(file=>[file.path,origins[file.id].alias].some(value=>value.toLowerCase().includes(term)))
  const update=file=>file.live.last||file.modified||0
  const folders=[...Map.groupBy(files,file=>origins[file.id].directory).values()]
  for(const items of folders)items.sort((left,right)=>Number(active(right,now))-Number(active(left,now))||update(right)-update(left)||right.name.localeCompare(left.name,undefined,{numeric:true}))
  folders.sort(([left],[right])=>Number(active(right,now))-Number(active(left,now))||origins[left.id].folder.localeCompare(origins[right.id].folder))
  return <section className="monitor-manager" aria-label={t('监控管理')}>
    <div className="monitor-resize" role="separator" tabIndex={0} aria-label={t('调整监控面板宽度')} aria-orientation="vertical" aria-valuemin={280} aria-valuemax={480} aria-valuenow={width}
      onPointerDown={event=>{drag.current=event.clientX+width;event.currentTarget.setPointerCapture(event.pointerId)}}
      onPointerMove={event=>{if(drag.current!=null)adjust(drag.current-event.clientX)}} onLostPointerCapture={()=>{drag.current=null}}
      onKeyDown={event=>{if(['ArrowLeft','ArrowRight'].includes(event.key)){event.preventDefault();adjust(width+(event.key==='ArrowLeft'?10:-10))}}}/>
    <div className="monitor-caption"><IconActivityHeartbeat/><b>{t('监控管理')}</b><button className="icon push" title={t('收起监控管理')} onClick={close}><IconChevronRight/></button></div>
    {discovering&&<small>{t('已配置同目录新日志自动发现')}</small>}
    <div className="monitor-scopes">{Object.entries({all:'全部',active:'活跃',warning:'异常'}).map(([key,label])=>
      <button key={key} aria-pressed={filter===key} onClick={()=>setFilter(key)}>{t(label)} {groups[key].length}</button>)}</div>
    <input placeholder={t('搜索文件名或路径')} aria-label={t('搜索文件名或路径')} value={pattern} onChange={event=>setPattern(event.target.value)}/>
    <div className="monitor-files">
      {folders.map(items=><FolderGroup key={origins[items[0].id].directory} files={items} expand={!!term||filter!=='all'}
        {...{origins,run,now,action,selected,filterDirectory}}/>)}
      {!files.length&&<p>{t('没有匹配的文件')}</p>}
    </div>
  </section>
}
