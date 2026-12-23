import {useState, useMemo, useRef, useEffect, useLayoutEffect} from 'react'
import {createRoot} from 'react-dom/client'
import {
  IconChevronDown, IconChevronUp, IconChevronRight, IconChevronLeft, IconX, IconCheck,
  IconDots, IconArrowDown, IconArrowUp, IconClock, IconFileText, IconBraces, IconCalendar,
  IconSearch, IconFilter, IconTable, IconListDetails, IconTerminal2,
  IconChartHistogram, IconChartBar, IconStack2, IconArrowsDiff, IconMoon, IconSun, IconBookmarks,
  IconBookmarkFilled, IconDownload, IconFocus2, IconFileSearch, IconAlertCircle, IconStopwatch,
  IconColumns3, IconLineHeight, IconTextWrap, IconHistory, IconDatabase, IconArrowRight
} from '@tabler/icons-react'
import {all, files, fileRows, modes, date, clock, number, valueOf, display, error, slow, defaults, labels} from './sample'
import {Inspector, Tool, FieldMenu, Status} from './Inspector'
import {Timeline, Report} from './Reports'

const params = new URLSearchParams(location.search)
const startTrace = params.get('demo')==='trace'
const views = {http:IconTable, general:IconTable, raw:IconTerminal2, kv:IconListDetails}
const quick = [
  {key:'error', label:'仅看错误', match:error, Icon:IconAlertCircle},
  {key:'slow', label:'慢接口 ≥ 1 s', match:slow, Icon:IconStopwatch},
  {key:'5xx', label:'状态码 5xx', match:row=>row.status>=500, Icon:IconFilter}
]
const reports = {calls:'调用分析',clusters:'异常聚类',compare:'日志对比'}
const compare = new Intl.Collator('en', {numeric:true})
const columnWidths = {level:'83px', service:'clamp(105px,15cqw,202px)', status:'83px', ms:'clamp(118px,16cqw,198px)', time:'clamp(133px,17cqw,210px)', trace:'173px', request:'minmax(180px,1fr)', message:'minmax(180px,1fr)', source:'170px', path:'230px'}
function Match({text, term}) {
  const start = term ? text.toLowerCase().indexOf(term.toLowerCase()) : -1
  return start < 0 ? text : <>{text.slice(0,start)}<mark>{text.slice(start,start+term.length)}</mark>{text.slice(start+term.length)}</>
}
function Cell({row, field, term}) {
  const value = display(row,field)
  const paint = text=><Match text={text} term={term}/>
  if(field==='time')return <>{value.slice(0,8)}<span className="milliseconds">{value.slice(8)}</span></>
  if(field==='status')return <Status code={row.status}/>
  if(field==='request'&&row.method)return <><b className={'method '+row.method}>{paint(row.method)}</b>{paint(row.path)}</>
  if(field==='level')return <span className={row.level}>{row.level}</span>
  if(field==='ms')return <><i className="duration-track"><i className={row.ms>=1000?'long':''} style={{width:Math.min(100,Math.max(2,row.ms/14))+'%'}}/></i>
    <span className={row.ms>=1000?'slow':''}>{number(row.ms)} <small>ms</small></span></>
  if(field==='message'&&row.method)return <>{paint(row.message)} <span className="dim">· {paint(row.path)}</span></>
  return paint(value)
}
function Entry({row, marked, selected, mode, columns, term, onPick, onMenu, bookmark}) {
  return <div className={'entry grid '+(selected?'chosen':'')} role="row" data-id={row.id} aria-selected={selected} onClick={()=>{
    if(!window.getSelection()?.toString())onPick(row)
  }}>
    <button className="line" title={marked?'移除书签':'添加书签'} onClick={event=>{event.stopPropagation();bookmark(row)}}>
      {marked?<IconBookmarkFilled className="marked"/>:<>{row.line}<IconBookmarkFilled className="ghost-mark"/></>}
    </button>
    {defaults[mode]?columns.map(field=>
      <span className={'cell '+field} key={field} title={display(row,field)} onContextMenu={event=>onMenu(event,row,field)}>
        <Cell {...{row,field,term}}/>
      </span>
    ):<span className="stream">
      {mode==='raw'?<Match text={row.raw} term={term}/>:Object.entries(row.json).map(([key,value])=>value!=null&&
        <span className="pair" key={key}><span>{key}=</span><b className={key==='level'?value:''}><Match text={typeof value==='object'?JSON.stringify(value):String(value)} term={term}/></b></span>)}
    </span>}
  </div>
}

function App(){
  const [dark,setDark] = useState(params.get('theme')==='dark')
  const [source,setSource] = useState(0)
  const [bookmarks,setBookmarks] = useState(new Set(['0:3','0:17','0:625']))
  const [filters,setFilters] = useState([])
  const [range,setRange] = useState(null)
  const [chart,setChart] = useState(false)
  const [query,setQuery] = useState('')
  const [draft,setDraft] = useState('')
  const [history,setHistory] = useState([])
  const [mode,setMode] = useState('http')
  const [layouts,setLayouts] = useState(defaults)
  const [comfortable,setComfortable] = useState(false)
  const [wrap,setWrap] = useState(false)
  const [sort,setSort] = useState(null)
  const [picked,setPicked] = useState(startTrace?fileRows[0][7]:null)
  const [detail,setDetail] = useState(startTrace)
  const [tab,setTab] = useState(startTrace?'trace':'fields')
  const [expanded,setExpanded] = useState(false)
  const [menu,setMenu] = useState(null)
  const [report,setReport] = useState('')
  const [find,setFind] = useState(null)
  const [notice,setNotice] = useState('')
  const [width,setWidth] = useState(window.innerWidth)
  const [top,setTop] = useState(0)
  const [viewport,setViewport] = useState(window.innerHeight-155)
  const list=useRef(null),search=useRef(null),popup=useRef(null),timer=useRef(null)
  const scope = useMemo(()=>source===-2?all.filter(row=>bookmarks.has(row.id)):source===-1?all:fileRows[source],[source,bookmarks])
  const sourceTitle = source===-2?'我的书签':source===-1?'全部来源':files[source]
  const matched = useMemo(()=>scope.filter(row=>
    (!query || row.searchable.includes(query.toLowerCase())) && filters.every(test=>test.match(row))
  ),[scope,query,filters])
  const rows = useMemo(()=>{
    const result = range ? matched.filter(row=>row.time>=range[0]&&row.time<range[1]) : matched.slice()
    if(sort) result.sort((first,second)=>{
      const left = valueOf(first,sort.field), right=valueOf(second,sort.field)
      if(left==null||right==null)return Number(left==null)-Number(right==null)
      return sort.dir*(typeof left==='number'?left-right:compare.compare(left,right))
    })
    return result
  },[matched,range,sort])
  const resultIds = useMemo(()=>new Set(rows.map(row=>row.id)),[rows])
  const current = picked && resultIds.has(picked.id)?picked:null
  const activeIndex = current?rows.indexOf(current):-1
  const found = useMemo(()=>find?rows.filter(row=>row.searchable.includes(find.toLowerCase())):[],[rows,find])
  const columns=layouts[mode]||[]
  const visible=columns.filter(key=>!(width<680&&key==='service'&&columns.length>1))
  const gutter=width<405?'25px':width<600?'33px':'clamp(51px,5.3cqw,80px)'
  const grid = defaults[mode]?[gutter,...visible.map(key=>{
    if(width<600){
      if(key==='time')return width<405?'76px':'107px'
      if(key==='ms')return '73px'
      if(key==='status'||key==='level')return key==='status'?'42px':'57px'
      if(key==='request'||key==='message')return 'minmax(72px,1fr)'
    }
    if(width<805&&key==='ms')return '100px'
    return columnWidths[key]||'132px'
  })].join(' '):gutter+' minmax(0,1fr)'
  const height=comfortable?42:32
  const ViewIcon=views[mode]
  const shown=!!current&&detail
  const lineStart = wrap?0:Math.max(0, Math.floor(top/height)-10)
  const lineEnd = wrap?rows.length:Math.min(rows.length, lineStart+Math.ceil(viewport/height)+22)
  function notify(text){
    clearTimeout(timer.current)
    setNotice(text)
    timer.current=setTimeout(()=>setNotice(''),2200)
  }
  async function copy(text){
    setMenu(null)
    try { await navigator.clipboard.writeText(text);notify('已复制到剪贴板') }
    catch {notify('无法访问剪贴板，请手动复制')}
  }
  function reset(){
    setFilters([]);setRange(null);setDraft('');setQuery('');setMenu(null)
  }
  function choose(row){
    setPicked(row)
    setDetail(true)
    if(!shown)setTab(row?.source===2?'raw':'fields')
  }
  function close(){
    setDetail(false);setExpanded(false)
    list.current.focus({preventScroll:true})
  }
  function bookmark(row){
    if(!row)return
    const next=new Set(bookmarks)
    if(next.has(row.id))next.delete(row.id);else next.add(row.id)
    setBookmarks(next)
  }
  function takeSource(index){
    setSource(index);reset();setSort(null);setPicked(null);close()
    if(index===2||index===1)setMode('general')
    else if(index===0)setMode('http')
  }
  function toggle(test){
    setFilters(existing=>existing.some(item=>item.key===test.key)?existing.filter(item=>item.key!==test.key):[...existing,test])
    setMenu(null)
  }
  function filter(field,value,exclude=false){
    const label=(labels[field]||field)+(exclude?' ≠ ':' = ')+value
    const test={key:label,field,label,match:row=>(valueOf(row,field)===value)!==exclude}
    setFilters(existing=>[...existing.filter(item=>item.field!==field),test])
    setMenu(null)
  }
  function toggleColumn(key){
    const preset=defaults[mode]?mode:'http'
    const fields=layouts[preset]
    if(fields.length===1&&fields.includes(key)){notify('请至少保留一列');return}
    if(fields.includes(key)&&fields.length===2&&width<680&&key!=='service'&&fields.includes('service')){notify('窄屏下请保留一个可见列');return}
    setLayouts({...layouts,[preset]:fields.includes(key)?fields.filter(item=>item!==key):[...fields,key]})
    setMode(preset)
    if(menu?.name==='field')setMenu(null)
  }
  function order(field){
    const first=field==='ms'||field==='status'||field==='size'?-1:1
    setSort(sort?.field!==field?{field,dir:first}:sort.dir===first?{field,dir:-first}:null)
  }
  function searchFor(text){
    const value=text.trim()
    setDraft(value);setQuery(value)
    if(value)setHistory([value,...history.filter(item=>item!==value)].slice(0,5))
    setMenu(null);search.current.blur()
  }
  function show(event,name){
    const box=event.currentTarget.getBoundingClientRect()
    setMenu(menu?.name===name?null:{name,left:box.left,right:box.right,top:box.top,bottom:box.bottom})
  }
  function fieldMenu(event,row,field){
    event.preventDefault()
    if(valueOf(row,field)==null)return
    const box=event.currentTarget.getBoundingClientRect()
    const mouse=event.type==='contextmenu'
    setMenu({name:'field',row,field,left:mouse?event.clientX:box.left,top:mouse?event.clientY:box.top,bottom:mouse?event.clientY:box.bottom})
  }
  function action(run){setMenu(null);run()}
  function download(){
    const text=rows.map(row=>JSON.stringify(row.json)).join('\n')+'\n'
    const anchor=document.createElement('a')
    anchor.href=URL.createObjectURL(new Blob([text],{type:'application/x-ndjson'}))
    anchor.download='HappyLog-results.jsonl'
    anchor.click()
    setTimeout(()=>URL.revokeObjectURL(anchor.href),1500)
    setMenu(null)
  }
  function next(items,direction){
    if(!items.length){notify('没有符合条件的记录');return}
    const index=direction===1?items.findIndex(item=>rows.indexOf(item)>activeIndex):items.findLastIndex(item=>rows.indexOf(item)<activeIndex)
    const target=items[index===-1?(direction===1?0:items.length-1):index]
    setPicked(target)
    ensureVisible(rows.indexOf(target))
  }
  function ensureVisible(index){
    const box=list.current
    if(!box||index<0)return
    if(wrap){
      const entry=box.querySelectorAll('.entry')[index]
      if(entry)entry.scrollIntoView({block:'nearest'})
      return
    }
    const offset = index*height
    if(offset<box.scrollTop||offset+height>box.scrollTop+box.clientHeight)box.scrollTop=Math.max(0,offset-box.clientHeight*.35)
  }
  function scrollRuler(event){
    const box=event.currentTarget.getBoundingClientRect()
    list.current.scrollTop=(event.clientY-box.top)/box.height*rows.length*height-viewport/2
  }
  function keyboard(event){
    const key=event.key.toLowerCase(),mod=event.ctrlKey||event.metaKey
    if(key==='escape'){
      if(menu)setMenu(null)
      else if(report)setReport('')
      else if(find!=null)setFind(null)
      else if(expanded)setExpanded(false)
      else if(shown)close()
      else search.current.blur()
      return
    }
    if(report)return
    if(mod&&['k','f','g'].includes(key)){
      event.preventDefault();setMenu(null)
      if(key==='k'){search.current.focus();search.current.select()}
      if(key==='f')setFind('')
      if(key==='g')setReport('jump')
      return
    }
    if(event.target.closest('input,select')||menu||mod)return
    if(key==='f8'){event.preventDefault();next(rows.filter(error),event.shiftKey?-1:1)}
    if(key==='b')bookmark(current)
    if(!rows.length)return
    if(key==='arrowdown'||key==='arrowup'){
      event.preventDefault()
      const index=Math.min(rows.length-1,Math.max(0,activeIndex+(key==='arrowup'?-1:1)))
      setPicked(rows[index])
      ensureVisible(index)
    }
    if(key==='enter'&&current&&!event.target.closest('button'))choose(current)
  }
  useEffect(()=>{
    const pointer=event=>{if(!event.target.closest('.popup,[data-menu]'))setMenu(null)}
    window.addEventListener('keydown',keyboard)
    window.addEventListener('pointerdown',pointer)
    return ()=>{window.removeEventListener('keydown',keyboard);window.removeEventListener('pointerdown',pointer)}
  })
  useLayoutEffect(()=>{
    const observer=new ResizeObserver(()=>{
      setWidth(list.current.clientWidth);setViewport(list.current.clientHeight)
    })
    observer.observe(list.current)
    return ()=>observer.disconnect()
  },[])
  useLayoutEffect(()=>{
    const box=popup.current
    if(!box || !menu)return
    const left=menu.name==='sources'||menu.name==='history'||menu.name==='field'?menu.left:menu.right-box.offsetWidth
    box.style.left=Math.max(8,Math.min(innerWidth-box.offsetWidth-8,left))+'px'
    box.style.top=Math.max(8,Math.min(innerHeight-box.offsetHeight-8,menu.bottom+6))+'px'
  },[menu,width,viewport,mode])
  useLayoutEffect(()=>{
    if(picked&&!current){setPicked(null);close();notify('已选记录不在当前结果中')}
    if(current)ensureVisible(activeIndex)
    else list.current.scrollTop=0
  },[rows,mode,height,wrap,viewport])
  const tools=(name,label,icon,arrow=true)=>(
    <button data-menu={name} aria-label={label} aria-expanded={menu?.name===name} className={'tool '+name} onClick={event=>show(event,name)}>
      {icon}<span>{label}</span>{arrow&&<IconChevronDown className="arrow"/>}
    </button>
  )
  const option=(key,label,Icon,run,checked=false,meta=null)=><button key={key} className={checked?'checked':''} onClick={run}>
    {Icon&&<Icon/>}<span>{label}</span><span className="spacer"/>{checked?<IconCheck/>:meta}
  </button>
  function renderMenu(){
    switch(menu.name){
      case 'sources':return <>
        <h4>示例来源</h4>
        {option(-1,'全部来源',IconStack2,()=>takeSource(-1),source===-1,<small>{number(all.length)}</small>)}
        {files.map((name,index)=>option(index,name,index===2?IconDatabase:IconBraces,()=>takeSource(index),index===source,<small>{number(fileRows[index].length)}</small>))}
        <hr/>{option(-2,'我的书签',IconBookmarks,()=>takeSource(-2),source===-2,<small>{bookmarks.size}</small>)}
      </>
      case 'history':return <><h4>最近查询</h4>{history.map(text=>option(text,text,IconHistory,()=>searchFor(text)))}</>
      case 'filter':return <>
        <h4>快捷筛选</h4>
        {quick.map(item=>option(item.key,item.label,item.Icon,()=>toggle(item),filters.some(test=>test.key===item.key),<small>{number(scope.filter(item.match).length)}</small>))}
        <hr/><h4>服务</h4>
        <div className="services">{[...new Set(scope.map(row=>row.service))].sort().map(service=>{
          const test=filters.find(item=>item.field==='service'&&item.label==='服务 = '+service)
          return <button key={service} className={test?'checked':''} onClick={()=>test?toggle(test):filter('service',service)}>{service}</button>
        })}</div>
      </>
      case 'time':return <>
        <h4>相对于最后一条记录</h4>
        {[0,30,60,120].map(seconds=>option(seconds,seconds?'最近 '+(seconds<60?seconds+' 秒':seconds/60+' 分钟'):'全时段',IconClock,()=>action(()=>{
          const end=scope.at(-1)?.time+1
          setRange(seconds&&end?[end-seconds*1000,end]:null)
        }),seconds===0?!range:range?.[1]-range?.[0]===seconds*1000))}
        <hr/>{option('chart',chart?'收起时间图':'展开时间图',IconChartHistogram,()=>action(()=>setChart(!chart)))}
      </>
      case 'view':return <>
        <h4>阅读方式</h4>
        {Object.entries(modes).map(([key,label])=>option(key,label,views[key],()=>action(()=>setMode(key)),key===mode))}
        <hr/>
        {defaults[mode]&&option('columns','表格列',IconColumns3,()=>setMenu({...menu,name:'columns'}),false,<IconChevronRight/>)}
        {option('height','紧凑行高',IconLineHeight,()=>action(()=>setComfortable(!comfortable)),!comfortable)}
        {option('wrap','自动换行',IconTextWrap,()=>action(()=>setWrap(!wrap)),wrap)}
      </>
      case 'columns':return <>
        <button onClick={()=>setMenu({...menu,name:'view'})}><IconChevronLeft/>表格列</button><hr/>
        {Object.entries(labels).map(([key,label])=>option(key,label,null,()=>toggleColumn(key),columns.includes(key)))}
        <hr/><button onClick={()=>action(()=>setLayouts({...layouts,[mode]:defaults[mode]}))}>恢复默认列</button>
      </>
      case 'analysis':return Object.entries(reports).map(([key,label],index)=>option(key,label,[IconChartBar,IconStack2,IconArrowsDiff][index],()=>action(()=>setReport(key))))
      case 'more':return <>
        {option('find','结果内查找',IconFileSearch,()=>action(()=>setFind('')),false,<small>Ctrl F</small>)}
        {option('jump','跳转定位',IconFocus2,()=>action(()=>setReport('jump')),false,<small>Ctrl G</small>)}
        {option('next','下一条错误',IconArrowRight,()=>action(()=>next(rows.filter(error),1)),false,<small>F8</small>)}
        <hr/><button onClick={download} disabled={!rows.length}><IconDownload/>导出结果 · JSONL</button>
        {option('theme',dark?'浅色外观':'深色外观',dark?IconSun:IconMoon,()=>action(()=>setDark(!dark)))}
      </>
      case 'field':return <FieldMenu {...{copy,filter,toggleColumn,columns,row:menu.row,field:menu.field}}/>
    }
  }
  return <div className={'app'+(dark?' dark':'')+(comfortable?' comfortable':'')+(wrap?' wrap':'')}>
    <header>
      <div className="brand"><img src={document.querySelector('link[rel=icon]').href} alt=""/><span>HappyLog</span></div><i className="divider"/>
      {tools('sources',sourceTitle,source===-2?<IconBookmarks/>:source===2?<IconFileText/>:<IconBraces/>)}
      <span className="spacer"/>{tools('analysis','分析',<IconChartHistogram/>)}
      <i className="divider"/><Tool title="更多操作" data-menu="more" aria-expanded={menu?.name==='more'} onClick={event=>show(event,'more')}><IconDots/></Tool>
    </header>
    <div className="controls">
      <form className="search" onSubmit={event=>{event.preventDefault();searchFor(draft)}}>
        <Tool title="执行查询" type="submit"><IconSearch/></Tool>
        <input ref={search} aria-label="搜索日志" data-menu="history" value={draft} placeholder="搜索日志内容，回车筛选…" onFocus={event=>history.length&&show(event,'history')} onChange={event=>{setMenu(null);setDraft(event.target.value)}}/>
        {draft!==query?<small>回车应用</small>:draft?<Tool title="清空查询" type="button" onClick={()=>searchFor('')}><IconX/></Tool>:<kbd>Ctrl K</kbd>}
      </form>
      {tools('filter','筛选',<IconFilter/>,false)}
      {tools('time',range?'已选时段':'全时段',<IconClock/>)}
      <i className="divider"/>{tools('view',modes[mode],<ViewIcon/>)}
    </div>
    {(filters.length>0||range||query!==draft&&query)&&<div className="conditions">
      {query!==draft&&query&&<button onClick={()=>searchFor('')}>{query}<IconX/></button>}
      {filters.map(test=><button key={test.key} onClick={()=>toggle(test)}>{test.label}<IconX/></button>)}
      {range&&<button onClick={()=>setRange(null)}>{clock(range[0])} – {clock(range[1])}<IconX/></button>}
      {filters.length+Number(!!range)+Number(!!query)>1&&<button className="clear" onClick={reset}>清空条件</button>}
    </div>}
    {chart&&<Timeline {...{scope,matched,range,setRange}} close={()=>setChart(false)}/>}
    {find!=null&&<form className="find" onSubmit={event=>{event.preventDefault();next(found,1)}}>
      <IconFileSearch/><input autoFocus value={find} onChange={event=>setFind(event.target.value)} aria-label="查找内容" placeholder="在结果中查找，不改变筛选"/>
      <small>{found.length} 条匹配</small><Tool title="上一条" type="button" onClick={()=>next(found,-1)}><IconChevronUp/></Tool><Tool title="下一条"><IconChevronDown/></Tool>
      <Tool title="退出查找" type="button" onClick={()=>setFind(null)}><IconX/></Tool>
    </form>}
    <main>
      <section className="logs" role="table" aria-label="日志记录" style={{'--cols':grid}}>
        <div className="grid head" role="row">
          <span className="line">#</span>
          {defaults[mode]?visible.map(field=><button key={field} className={'cell '+field} onClick={()=>order(field)} title={'按'+labels[field]+'排序'}>
            {labels[field]}{sort?.field===field?(sort.dir===-1?<IconArrowDown/>:<IconArrowUp/>):field==='time'&&!sort?<IconArrowDown className="dim"/>:null}
          </button>):<span>{modes[mode]}</span>}
        </div>
        <div className="records" ref={list} tabIndex={0} onScroll={event=>{setTop(event.currentTarget.scrollTop);event.currentTarget.previousElementSibling.scrollLeft=event.currentTarget.scrollLeft}}>
          <div style={{height:lineStart*height}}/>
          {rows.slice(lineStart,lineEnd).map(row=><Entry key={row.id} {...{row,mode,columns:visible,term:find||query,marked:bookmarks.has(row.id),selected:current===row,onPick:choose,onMenu:fieldMenu,bookmark}}/>)}
          <div style={{height:Math.max(0,rows.length-lineEnd)*height}}/>
          {!rows.length&&<div className="empty"><IconSearch/><strong>{!scope.length?'还没有书签':'没有匹配记录'}</strong><button onClick={()=>scope.length?reset():takeSource(0)}>{scope.length?'清空条件':'返回日志'}</button></div>}
        </div>
        {!wrap&&rows.length>viewport/height&&<button className="ruler" aria-label="跳转到日志位置" onPointerDown={event=>{
          event.currentTarget.setPointerCapture(event.pointerId)
          scrollRuler(event)
        }} onPointerMove={event=>{if(event.currentTarget.hasPointerCapture(event.pointerId))scrollRuler(event)}} onClick={event=>{if(!event.detail)setReport('jump')}}>{rows.map((row,index)=>(error(row)||bookmarks.has(row.id))&&<i key={row.id} className={error(row)?'fault':'pin'} style={{top:100*index/rows.length+'%'}}/>)}
          <b style={{top:100*top/(rows.length*height)+'%',height:100*viewport/(rows.length*height)+'%'}}/>
        </button>}
      </section>
      {shown&&<Inspector {...{row:current,tab,setTab,close,expanded,setExpanded,copy,marked:bookmarks.has(current.id),bookmark:()=>bookmark(current),actions:(event,field)=>fieldMenu(event,current,field),results:resultIds,select:choose}}/>}
    </main>
    <footer><IconCalendar/>{date}<span className="dot"/>本地时间<span className="spacer"/>
      <button onClick={()=>setReport('jump')} title="跳转定位 (Ctrl G)">{number(rows.length)}{rows.length!==scope.length&&' / '+number(scope.length)} 条记录</button>
    </footer>
    {menu&&<div ref={popup} className={'popup '+menu.name}>{renderMenu()}</div>}
    {report&&<Report {...{report,rows,filter}} title={reports[report]||'跳转定位'} close={()=>setReport('')} jump={row=>{choose(row);ensureVisible(rows.indexOf(row))}}/>}
    {notice&&<div className="notice" role="status">{notice}</div>}
  </div>
}
createRoot(document.getElementById('root')).render(<App/>)
