import React,{useEffect,useState,useMemo,useRef} from 'react'
import {createRoot} from 'react-dom/client'
import {IconStack2Filled,IconBookmarks,IconBookmark,IconBookmarkFilled,IconKeyboard,IconMoon,IconSun,IconArrowsDiff,IconDatabase,IconRoute,IconBraces,IconFileText,IconFileDatabase,IconList,IconClock,IconAlertCircle,IconChevronDown,IconChevronLeft,IconChevronRight,IconChevronUp,IconArrowDown,IconArrowUp,IconArrowBackUp,IconSearch,IconX,IconPlus,IconCheck,IconLayoutSidebar,IconTable,IconTerminal2,IconListDetails,IconFilter,IconChartHistogram,IconHighlight,IconStopwatch,IconCopy,IconDots,IconActivity,IconMinus,IconFocus2,IconMap,IconLayoutRows,IconZoomIn,IconChevronRight as Next} from '@tabler/icons-react'
import {Histogram,Detail,Compare} from './Insights'
import {demo,traces,sql,slow,sources,raw,clock,tick,number,bucket} from './example'
const sourceIcons=[IconBraces,IconFileText,IconFileDatabase,IconFileText]
const levels=['INFO','WARN','ERROR']
const views=[['表格',IconTable],['原文',IconTerminal2],['键值',IconListDetails]]
const pageSize=100
const commands=[['⌘ / Ctrl + K','聚焦搜索框'],['E / Shift + E','下一条 / 上一条错误'],['↑ / ↓','切换选中记录'],['B','收藏或取消收藏'],['Esc','关闭弹层或返回列表']]
const base={source:null,kind:0,level:'',q:'',exclude:'',range:null}
const nav=[['日志浏览',IconList,()=>true],['SQL 分析',IconDatabase,sql],['接口分析',IconRoute,row=>row.source===0],['我的收藏',IconBookmarks]]
const shortcuts=[['错误与异常',IconAlertCircle,row=>row.level==='ERROR'],['慢 SQL',IconDatabase,row=>sql(row)&&slow(row)],['慢接口',IconStopwatch,row=>row.source===0&&slow(row)]]
const kinds=[...nav,...shortcuts]
const same=(text,part)=>text.toLowerCase().includes(part.toLowerCase())
const entries=demo.map(row=>({...row,text:raw(row)}))
const first=entries.find(row=>row.trace===traces[0].trace)
const colors=['h0','h1','h2','h3']
function Paint({text,terms}){
  const tokens=terms.filter(Boolean).map(term=>term.replace(/[.*+?^$()|[\]\\]/g,'\\$&'))
  const regex=new RegExp('('+[...tokens,'\\b(?:SELECT|WHERE|FROM|UPDATE|SET|INSERT|POST|GET|200 OK|504 Gateway Timeout|INFO|WARN|ERROR)\\b'].join('|')+')','gi')
  return String(text).split(regex).map((part,index)=>{
    if(index%2===0)return part
    const match=terms.findIndex(term=>term.toLowerCase()===part.toLowerCase())
    if(match!==-1)return <mark key={index} className={colors[match%4]}>{part}</mark>
    return <span key={index} className={/^(GET|200|INFO)/.test(part)?'INFO':/^(504|ERROR)/.test(part)?'ERROR':part==='POST'?'blue':part==='WARN'?'WARN':'violet'}>{part}</span>
  })
}
function App(){
  const [filters,change]=useState(base)
  const [past,history]=useState([])
  const [light,theme]=useState(false)
  const [side,toggleSide]=useState(innerWidth>940)
  const [mode,view]=useState(0)
  const [order,sort]=useState('time')
  const [desc,direction]=useState(true)
  const [marks,setMarks]=useState([first.id,first.id-1,entries[12].id])
  const [focus,select]=useState(null)
  const [comparison,compare]=useState(null)
  const [showRaw,setRaw]=useState(false)
  const [menu,popup]=useState(null)
  const [page,turn]=useState(0)
  const [anchor,setAnchor]=useState(null)
  const [gap,delta]=useState(false)
  const [mini,toggleMini]=useState(true)
  const [terms,highlight]=useState([])
  const [term,setTerm]=useState('')
  const [toast,message]=useState('')
  const [dense,density]=useState(false)
  const [cursor,point]=useState(null)
  const list=useRef(),search=useRef(),timer=useRef()
  const {q,source,kind,level,exclude,range}=filters
  const counts=useMemo(()=>[...kinds.map((item,index)=>index===3?marks.length:entries.filter(item[2]).length)],[marks])
  const scoped=useMemo(()=>entries.filter(row=>(source===null||row.source===source)&&(kind===3?marks.includes(row.id):kinds[kind][2](row))&&(!q||same(row.text,q))&&(!exclude||!same(row.text,exclude))),[source,kind,marks,q,exclude])
  const rows=useMemo(()=>scoped.filter(row=>(!level||row.level===level)&&(!range||bucket(row)>=range[0]&&bucket(row)<=range[1])).sort((left,right)=>{
    if(left[order]==null||right[order]==null)return Number(left[order]==null)-Number(right[order]==null)
    return (left[order]-right[order])*(desc?-1:1)
  }),[scoped,level,range,desc,order])
  const start=Math.min(page,Math.max(0,Math.ceil(rows.length/pageSize)-1))*pageSize
  const visible=rows.slice(start,start+pageSize)
  const sections=useMemo(()=>Array.from({length:112},(_,index)=>{
    const begin=Math.floor(index*rows.length/112)
    const group=rows.slice(begin,Math.floor((index+1)*rows.length/112))
    const position=group.findIndex(row=>marks.includes(row.id))
    const errors=group.filter(row=>row.level==='ERROR')
    const error=errors.length>=Math.max(1,group.length*.04)?group.indexOf(errors[0]):-1
    const warnings=group.filter(row=>row.level==='WARN')
    const warn=warnings.length>=Math.max(1,group.length*.08)?group.indexOf(warnings[0]):-1
    return {index:begin+Math.max(0,position>=0?position:error>=0?error:warn),color:position>=0?'blue':error>=0?'ERROR':warn>=0?'WARN':''}
  }),[rows,marks])
  function inform(text){
    clearTimeout(timer.current);message(text);timer.current=setTimeout(()=>message(''),1800)
  }
  function resetPosition(){
    turn(0);select(null);point(null);popup(null);list.current?.scrollTo(0,0)
  }
  function apply(changes,remember=true){
    if(remember)history(items=>[filters,...items.slice(0,20)])
    change({...filters,...changes});resetPosition()
  }
  function go(index){
    apply({...base,kind:index});sort(index===1||index===2||index>4?'cost':'time');direction(true)
    if(innerWidth<=940)toggleSide(false)
  }
  function undo(){
    if(past.length){apply(past[0],false);history(past.slice(1))}
  }
  function bookmark(row){
    const found=marks.includes(row.id)
    setMarks(found?marks.filter(id=>id!==row.id):[...marks,row.id])
    inform(found?'已取消收藏':'已加入我的收藏')
    if(found&&kind===3)select(null)
  }
  function add(text){
    if(!text.trim())return
    if(terms.some(value=>value.toLowerCase()===text.trim().toLowerCase()))return inform('该关键词已高亮')
    if(terms.length===4)return inform('最多同时高亮四组关键词')
    highlight([...terms,text.trim()]);setTerm('');popup(null)
  }
  async function copy(text){
    try{await navigator.clipboard.writeText(text);inform('已复制')}
    catch{const field=document.createElement('textarea');field.value=text;document.body.append(field);field.select();inform(document.execCommand('copy')?'已复制':'请手动复制');field.remove()}
  }
  function locate(row,details=true){
    const index=rows.indexOf(row)
    if(index>=0){
      turn(Math.floor(index/pageSize));point(row)
      requestAnimationFrame(()=>document.getElementById('event'+row.id)?.scrollIntoView({block:'nearest'}))
    }
    if(details)select(row)
  }
  function jump(step){
    if(!rows.length)return
    const pos=rows.indexOf(cursor)
    for(let count=1;count<=rows.length;count++){
      const next=rows[((pos<0&&step<0?0:pos)+step*count+rows.length)%rows.length]
      if(next.level==='ERROR'){locate(next,!!focus);return}
    }
    inform('当前结果中没有错误')
  }
  function close(){popup(null);compare(null);setRaw(false);select(null);requestAnimationFrame(()=>document.getElementById('event'+cursor?.id)?.focus({preventScroll:true}))}
  useEffect(()=>{
    function key(event){
      if(event.key==='Escape'){
        if(menu)popup(null)
        else if(comparison)compare(null)
        else if(document.activeElement===search.current)search.current.blur()
        else close()
        return
      }
      if((event.ctrlKey||event.metaKey)&&event.key==='k'){event.preventDefault();search.current.focus();return}
      if(event.target.matches('input,select')||menu||comparison||event.metaKey||event.ctrlKey)return
      if(event.key.toLowerCase()==='e')jump(event.shiftKey?-1:1)
      if(event.key.toLowerCase()==='b'&&cursor)bookmark(cursor)
      if(event.key==='ArrowDown'||event.key==='ArrowUp'){
        event.preventDefault()
        const index=rows.indexOf(cursor)
        const next=rows[index<0?start:index+(event.key==='ArrowDown'?1:-1)]
        if(next)locate(next)
      }
    }
    document.addEventListener('keydown',key)
    return ()=>document.removeEventListener('keydown',key)
  })
  function showMenu(event,type,row,target){
    event.preventDefault();event.stopPropagation()
    const rect=event.currentTarget.getBoundingClientRect()
    const contextual=type==='context'
    popup({type,row,target,x:Math.max(8,Math.min(innerWidth-288,contextual?event.clientX:rect.right-280)),y:Math.max(8,Math.min(innerHeight-(contextual?380:300),contextual?event.clientY:rect.bottom+6))})
  }
  function orderBy(key){
    direction(order===key?!desc:true);sort(key);resetPosition()
  }
  const pills=[
    ...(source!==null?[[sources[source],()=>apply({source:null})]]:[]),
    ...(level?[[level,()=>apply({level:''})]]:[]),
    ...(exclude?[['排除 '+exclude,()=>apply({exclude:''})]]:[]),
    ...(range?[[tick(range[0])+' – '+tick(range[1]+1),()=>apply({range:null})]]:[]),
    ...(anchor?[['基准 '+clock(anchor.time),()=>setAnchor(null)]]:[])
  ]
  const rowMenu=menu?.row
  const target=menu?.target
  const compareOpen=(trace,db)=>{setRaw(!!db);compare(null);locate(entries.find(item=>item.trace===trace&&(!db||sql(item))))}
  const related=traces.find(trace=>trace.trace===focus?.trace)
  const FilterIcon=order==='time'?IconClock:IconStopwatch
  const SortIcon=desc?IconArrowDown:IconArrowUp
  const painted=q?[...terms,q]:terms
  return <div className={'app '+(light?'light ':'')+(dense?'dense ':'')+(side?'expanded ':'')+((gap||anchor)?'delta ':'')}>
    {side&&<><button className="sideShade" aria-label="隐藏侧栏" onClick={()=>toggleSide(false)}/><aside>
      <div className="bar brand"><IconStack2Filled/>HappyLog<button className="ico push" title="收起侧栏" onClick={()=>toggleSide(false)}><IconLayoutSidebar/></button></div>
      <div className="sideScroll">
        {nav.map(([label,Icon],index)=><button className="nav" key={label} aria-pressed={kind===index} onClick={()=>go(index)}><Icon/>{label}{index===3&&<small className="push count">{marks.length}</small>}</button>)}
        <section><small>日志来源 <span>{sources.length}</span></small>
          {sources.map((name,index)=>{
            const Icon=sourceIcons[index]
            return <button className="nav file" key={name} aria-pressed={source===index} onClick={()=>{apply({source:source===index?null:index});if(innerWidth<=940)toggleSide(false)}}><Icon/>{name}{(source===null||source===index)&&<IconCheck className="push"/>}</button>
          })}</section>
        <section><small>快捷筛选</small>
          {shortcuts.map(([label,Icon],index)=><button className="nav shortcut" key={label} aria-pressed={kind===index+4} onClick={()=>go(kind===index+4?0:index+4)}><Icon/>{label}<small className="push">{number(counts[index+4])}</small></button>)}</section>
      </div>
      <div className="bar sideFoot"><button onClick={event=>showMenu(event,'keys')}><IconKeyboard/>快捷键</button><button className="ico push" title={light?'深色主题':'浅色主题'} onClick={()=>theme(!light)}>{light?<IconMoon/>:<IconSun/>}</button></div>
    </aside></>}
    <main>
      <header className="bar">{!side&&<button className="ico" title="显示侧栏" onClick={()=>toggleSide(true)}><IconLayoutSidebar/></button>}
        <h1>{kinds[kind][0]}</h1><button className="ico" disabled={!past.length} onClick={undo} title="撤销筛选"><IconArrowBackUp/></button>
        <div className="push bar"><button className="btn" onClick={()=>compare(related||traces[0])}><IconArrowsDiff/>请求对比</button>
        <button className="btn main" onClick={()=>{go(0);point(first);select(first)}}><IconFocus2/>排查超时</button></div>
      </header>
      <div className="bar search">
        <div className="bar input"><IconSearch/><input ref={search} aria-label="搜索日志" placeholder="搜索日志内容、服务、Trace ID…" value={q} onChange={event=>apply({q:event.target.value},false)}/>
          {q?<button className="ico" title="清空搜索" onClick={()=>apply({q:''})}><IconX/></button>:<kbd>{navigator.platform.includes('Mac')?'⌘ K':'Ctrl K'}</kbd>}</div>
        <button className="btn" onClick={event=>showMenu(event,'filters')}><IconFilter/>筛选<IconChevronDown/></button>
        <button className="btn period" onClick={event=>showMenu(event,'range')}><IconClock/>{range?'选定时段':'全部时间'}<IconChevronDown/></button>
      </div>
      {(pills.length>0||terms.length>0)&&<div className="bar pills">
        {pills.map(([label,remove])=><button key={label} onClick={remove}>{label}<IconX/></button>)}
        {terms.map((text,index)=><button className={colors[index]} key={text} onClick={()=>highlight(terms.filter(item=>item!==text))}>{text}<IconX/></button>)}
        <button className="push" onClick={()=>{highlight([]);setAnchor(null);apply(base)}}>清空</button></div>}
      {kind===1||kind===2?<section className="metrics">{[['调用总数',scoped.length],['慢调用',scoped.filter(slow).length],['平均耗时',Math.round(scoped.reduce((sum,row)=>sum+row.cost,0)/(scoped.length||1))+' ms'],['最大耗时',Math.max(0,...scoped.map(row=>row.cost))+' ms']].map(([label,value])=><div key={label}><small>{label}</small><h2>{value}</h2></div>)}</section>:
      <Histogram rows={scoped} range={range} setRange={value=>apply({range:value})} level={level} filter={value=>apply({level:value})}/>}
      <div className="bar tools">
        <div className="bar tabs">{views.map(([label,Icon],index)=><button key={label} aria-pressed={mode===index} onClick={()=>view(index)}><Icon/>{label}</button>)}</div>
        <small className="summaryCount">共 {number(rows.length)} 条记录</small>
        <div className="bar push utilities">
          <button title="上一条错误 (Shift + E)" className="ico" onClick={()=>jump(-1)}><IconChevronUp/></button><button className="jump" title="下一条错误 (E)" onClick={()=>jump(1)}><IconAlertCircle/>错误<IconChevronDown/></button>
          <span className="sep"/>
          <button title="多色高亮" className="ico" aria-pressed={!!terms.length} onClick={event=>showMenu(event,'color')}><IconHighlight/></button>
          <button title="相邻时间差" className="ico" aria-pressed={gap||!!anchor} onClick={()=>{setAnchor(null);delta(!gap)}}><IconStopwatch/></button>
          <button title="日志缩略图" className="ico" aria-pressed={mini} onClick={()=>toggleMini(!mini)}><IconMap/></button>
          <button title="紧凑行高" className="ico" aria-pressed={dense} onClick={()=>density(!dense)}><IconLayoutRows/></button>
        </div>
      </div>
      {mode===0&&<div className="grid head">
        <button onClick={()=>orderBy('time')}>时间{order==='time'&&<SortIcon/>}</button>
        {(gap||anchor)&&<span className="diff">时间差</span>}
        <span>级别</span><span className="service">服务</span><span className="trace">Trace ID</span><span>消息</span>
        <button className="elapsed" onClick={()=>orderBy('cost')}>耗时{order==='cost'&&<SortIcon/>}</button></div>}
      <div className="body">
        <div className="list" ref={list}>
        {visible.map((row,index)=>{
          const before=anchor||rows[start+index+(desc?1:-1)]
          const diff=before?row.time-before.time:null
          const marked=marks.includes(row.id)
          const difference=<span className={'diff '+(Math.abs(diff)>1000?'WARN':'')}>{diff==null?'—':(diff>0?'+':'')+diff+' ms'}</span>
          return <div key={row.id} id={'event'+row.id} role="button" tabIndex={0} aria-pressed={row===cursor} className={(mode===0?'grid ':'stream ' )+'record '+row.level+'Row'}
            onClick={()=>{if(!window.getSelection().toString())locate(row)}} onKeyDown={event=>{if(event.key==='Enter')locate(row)}}
            onContextMenu={event=>showMenu(event,'context',row,window.getSelection()?.toString().trim()||event.target.closest('[data-term]')?.dataset.term||row.trace)}>
            {mode===0?<><code>{clock(row.time)}</code>{(anchor||gap)&&difference}
              <span><b className={'badge '+row.level}>{row.level}</b></span>
              <span className="service" data-term={row.service}>{row.service}</span>
              <code className="trace blue" data-term={row.trace}><Paint text={row.trace} terms={painted}/></code>
              <code className="ellipsis" title={row.msg} data-term={row.msg}><Paint text={row.msg} terms={painted}/></code>
              <code className={'elapsed '+(slow(row)?row.level:'')}>{row.cost==null?'—':number(row.cost)+' ms'}</code></>:
              <><code className="line">{row.line}</code><code className="raw">{(anchor||gap)&&difference}
              {mode===1?<Paint text={row.text} terms={painted}/>:Object.entries({time:clock(row.time),level:row.level,service:row.service,trace:row.trace,msg:row.msg,duration_ms:row.cost??'—'}).map(([key,value])=><span className="kv" key={key} data-term={value}><i>{key}=</i><Paint text={value} terms={painted}/></span>)}</code></>}
            <button className={'ico bookmark '+(marked?'marked':'')} title={marked?'取消收藏':'收藏'} onClick={event=>{event.stopPropagation();bookmark(row)}}>{marked?<IconBookmarkFilled/>:<IconBookmark/>}</button>
          </div>
        })}
        {rows.length===0&&<div className="empty"><IconSearch/><h2>没有符合条件的记录</h2><button className="btn" onClick={()=>go(0)}>查看全部日志</button></div>}
        </div>
        {mini&&rows.length>pageSize&&<div className="map" title="点击跳转到对应位置">{sections.map((section,index)=><button key={index} className={section.color} title={'第 '+number(section.index+1)+' 条附近'} onClick={()=>locate(rows[section.index],false)}/>)}<div style={{top:Math.min(96,start/rows.length*100)+'%',height:Math.max(4,Math.min(100,10000/rows.length))+'%'}}/></div>}
      </div>
      <footer className="bar"><i className="INFO"/>已就绪<span className="sep"/><span>4 个文件</span><small className="count">示例数据</small><code>2026-12-22　10:00 – 11:00</code>
        <small className="push">{rows.length?number(start+1)+' – '+number(start+visible.length):0} / {number(rows.length)}</small>
        {[-1,1].map(step=><button key={step} className="ico" title={step<0?'上一页':'下一页'} disabled={step<0?!start:start+pageSize>=rows.length} onClick={()=>{turn(start/pageSize+step);point(null);list.current.scrollTop=0}}>{step<0?<IconChevronLeft/>:<IconChevronRight/>}</button>)}
      </footer>
    </main>
    {(comparison||focus)&&<><button className="shade" aria-label="返回列表" onClick={close}/><section className={'panel '+(comparison?'comparing':'')} role="dialog" aria-label={comparison?'请求对比':'事件详情'}>
      {comparison?<Compare initial={comparison} back={()=>compare(null)} open={compareOpen}/>:<Detail row={focus} rows={entries} showRaw={showRaw} close={close} marked={marks.includes(focus.id)} bookmark={bookmark} focus={locate} compare={compare} copy={copy} anchor={anchor} setAnchor={setAnchor}/>}
    </section></>}
    {menu&&<><div className="catch" onMouseDown={()=>popup(null)} onContextMenu={event=>{event.preventDefault();popup(null)}}/><div className="menu" style={{left:menu.x,top:menu.y}}>
      {menu.type==='context'&&<>
        <code className="ellipsis">{target}</code>
        <button onClick={()=>apply({q:target})}><IconZoomIn/>仅显示包含此内容的日志</button>
        <button onClick={()=>apply({exclude:target})}><IconMinus/>排除此内容</button>
        <button onClick={()=>add(target)}><IconHighlight/>高亮此内容</button>
        <hr/><button onClick={()=>goTrace(rowMenu)}><IconRoute/>追踪此请求</button>
        <button onClick={()=>{setAnchor(rowMenu);view(0);popup(null)}}><IconStopwatch/>设为时间基准</button>
        <button onClick={()=>{bookmark(rowMenu);popup(null)}}><IconBookmark/>{marks.includes(rowMenu.id)?'取消收藏':'收藏此记录'}</button>
        <button onClick={()=>{copy(rowMenu.text);popup(null)}}><IconCopy/>复制原文</button></>}
      {menu.type==='color'&&<><strong>多色高亮</strong><form className="bar input" onSubmit={event=>{event.preventDefault();add(term)}}><input autoFocus placeholder="输入关键词，按回车添加" value={term} onChange={event=>setTerm(event.target.value)}/><button title="添加高亮"><IconPlus/></button></form>
        {['a7f3c2b1','reports','504','超时'].map((value,index)=><button key={value} onClick={()=>add(value)}><mark className={colors[index]}>{value}</mark>{terms.includes(value)&&<IconCheck className="push"/>}</button>)}</>}
      {menu.type==='keys'&&<><strong>键盘快捷键</strong>{commands.map(([key,label])=><div className="bar" key={key}>{label}<kbd className="push">{key}</kbd></div>)}<small>选中文字后右键，可筛选或高亮。</small></>}
      {menu.type==='filters'&&<><strong>日志级别</strong>{['',...levels].map(value=><button key={value} onClick={()=>apply({level:value})}>{value&&<i className={value}/>}{value||'全部级别'}{level===value&&<IconCheck className="push"/>}</button>)}<hr/><button onClick={()=>apply(base)}>清除所有筛选</button></>}
      {menu.type==='range'&&<><strong>时间范围</strong>{[['全部时间',null],['最近 5 分钟',[110,119]],['最近 15 分钟',[90,119]],['错误高峰 · 10:36 – 10:40',[72,79]]].map(([label,value])=><button key={label} onClick={()=>apply({range:value})}>{label}{JSON.stringify(range)===JSON.stringify(value)&&<IconCheck className="push"/>}</button>)}<small>也可以直接在分布图上拖选。</small></>}
    </div></>}
    {toast&&<div className="toast" role="status">{toast}</div>}
  </div>
  function goTrace(row){apply({...base,q:row.trace});sort('time');direction(false)}
}
createRoot(document.getElementById('root')).render(<App/>)
