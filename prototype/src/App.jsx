import {createPortal} from 'react-dom'; import {useEffect,useMemo,useRef,useState} from 'react';
import {
  IconStack2Filled,IconLayoutSidebar,IconLogs,IconDatabase,IconRoute,IconBookmark,IconBookmarkFilled,IconSettings,
  IconPlus,IconChevronDown,IconChevronUp,IconChevronLeft,IconChevronRight,IconCheck,IconX,IconFileText,IconBraces,
  IconClockExclamation,IconAlertCircle,IconBrandWindows,IconDatabaseExclamation,IconActivityHeartbeat,IconArrowDown,IconArrowUp,
  IconDownload,IconFolderOpen,IconSearch,IconClock,IconTable,IconTerminal2,
  IconListDetails,IconColumns,IconLineHeight,IconSun,IconMoon,IconKeyboard,IconPlayerPause,IconCircleFilled,IconChartBar,
  IconFilter,IconFileDatabase,IconSelector,IconRestore,IconArrowBackUp,IconFileSearch
} from '@tabler/icons-react';
import { demo,demoFiles,levels,base,time,date,duration,formatNumber,raw,readText,liveRow } from './data';
import { Histogram } from './Chart';
import { Inspect,Level,Message,Modal,Highlight } from './Inspect';

const nav=[['日志浏览',IconLogs],['SQL 分析',IconDatabase],['接口分析',IconRoute],['我的收藏',IconBookmark]];
const shortcuts=[['错误与异常',IconAlertCircle,'red'],['慢 SQL',IconDatabaseExclamation,'amber'],['慢接口',IconClockExclamation,'purple']];
const views=[['表格',IconTable],['原文',IconTerminal2],['键值',IconListDetails]];
const columns=[['ts','时间'],['level','级别'],['service','服务'],['trace','Trace ID'],['message','消息'],['ms','耗时']];
const sizes={ts:'124px',level:'88px',service:'148px',trace:'110px',message:'minmax(175px,1fr)',ms:'94px'};
const pageSize=100;
const toggle=(arr,v)=>arr.includes(v)?arr.filter(x=>x!==v):[...arr,v];
const initialSort={key:'ts',desc:true};
const empty={query:'',levels:[],service:'',range:null,minimum:'',quick:-1,trace:''};

function SourceIcon({name}) {
  if(/json/.test(name))return <IconBraces className="amber"/>;
  if(/mysql/.test(name))return <IconFileDatabase className="purple"/>;
  if(/evtx/.test(name))return <IconBrandWindows className="blue"/>;
  return <IconFileText className={/worker/.test(name)?'blue':'mint'}/>;
}
function Stats({rows,sql}){
  const times=rows.map(r=>r.ms).filter(v=>v!=null).sort((a,b)=>a-b);
  const avg=times.reduce((sum,t)=>sum+t,0)/times.length;
  const stats=[[sql?'执行次数':'请求次数',formatNumber(rows.length)],['平均耗时',times.length?duration(+avg.toFixed(1)):'—'],['P95 耗时',duration(times[Math.ceil(times.length*.95)-1])],['最大耗时',duration(times.at(-1))]];
  return <div className="stats">{stats.map(([label,value])=><div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
}

export function App() {
  const [mode,setMode]=useState(0), [view,setView]=useState(0), [page,setPage]=useState(0);
  const [side,setSide]=useState(false);
  const [light,setLight]=useState(false),[compact,setCompact]=useState(false),[collapsed,setCollapsed]=useState(false);
  const [saved,setSaved]=useState([1,7,18]),[files,setFiles]=useState(demoFiles),[hidden,setHidden]=useState([]);
  const [rows,setRows]=useState(demo),[live,setLive]=useState(false),[extra,setExtra]=useState([]);
  const [filter,setFilter]=useState(empty), [sort,setSort]=useState(initialSort), [visible,setVisible]=useState(columns.map(c=>c[0]));
  const [dialog,setDialog]=useState(''),[menu,setMenu]=useState(''),[toast,setToast]=useState(''),[drag,setDrag]=useState(false);
  const [interval,setIntervalMs]=useState(0),[fold,setFold]=useState(false),[row,setRow]=useState(null),[tab,setTab]=useState('详情');
  const [limits,setLimits]=useState({sql:500,http:1000}),[draft,setDraft]=useState(limits);
  const [back,setBack]=useState(null),[loading,setLoading]=useState(false);
  const input=useRef(),search=useRef(),list=useRef(),counter=useRef(0),timer=useRef();
  const inDemo=rows===demo;
  const analysis=mode===1||mode===2;
  const notify=t=>{clearTimeout(timer.current);setToast(t);timer.current=setTimeout(()=>setToast(''),2400)};
  const resetPage=()=>{setPage(0);if(list.current)list.current.scrollTop=0};
  function change(patch) {setFilter(f=>({...f,...patch}));resetPage()}
  function go(n,quick=-1){
    setSide(false);setMode(n);setView(0);setMenu('');setBack(null);setLive(false);
    setSort(n===1||n===2?{key:'ms',desc:true}:initialSort);
    change({...empty,quick});setHidden([]);
  }
  function inspect(r,tab='详情') {
    setLive(false);setRow(r);setTab(tab);setMenu('');
  }
  function toggleSave(id){
    setSaved(toggle(saved,id));notify(saved.includes(id)?'已取消收藏':'已添加到我的收藏');
  }
  function filterTrace(trace) {
    setBack({mode,view,sort,filter,page,hidden,top:list.current.scrollTop});
    setIntervalMs(0);setMode(0);setSort(initialSort);setHidden([]);change({...empty,trace});setRow(null);
  }
  function restore(){
    setFilter(back.filter);setMode(back.mode);setView(back.view);setSort(back.sort);setPage(back.page);setHidden(back.hidden);setBack(null);
    requestAnimationFrame(()=>list.current.scrollTop=back.top);
  }
  function picker(){input.current.value='';input.current.click()}
  function toggleLive(){
    if(!inDemo){notify('实时跟随使用示例数据演示');return}
    if(!live){setMode(0);setSort(initialSort);resetPage();notify('正在模拟新日志写入')}
    setLive(!live);
  }
  useEffect(()=>{
    if(!live)return;
    const id=setInterval(()=>{const r=liveRow(++counter.current);setExtra(xs=>[r,...xs])},1400);
    return ()=>clearInterval(id);
  },[live]);
  useEffect(()=>{
    function outside(e) {if (!e.target.closest('.anchor'))setMenu('')}
    function key(e) {
      if(dialog||row)return;
      if(e.key==='Escape'){setMenu('');search.current.blur();return}
      if((e.metaKey||e.ctrlKey)&&e.key==='o'){e.preventDefault();picker();return}
      if((e.metaKey||e.ctrlKey)&&['f','k'].includes(e.key)||e.key==='/'&&!e.target.matches('input,select')){
        e.preventDefault();search.current.focus();search.current.select();
      }
    }
    document.addEventListener('pointerdown',outside);
    document.addEventListener('keydown',key);
    return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',key)};
  },[dialog,row]);
  const all=useMemo(()=>extra.length?[...extra,...rows]:rows,[rows,extra]);
  const services=useMemo(()=>[...new Set(all.map(r=>r.service))],[all]);
  const [first,last]=useMemo(()=>{
    if(inDemo)return [base-7200000,extra.length?extra[0].ts+1:base];
    let lo=Infinity,hi=-Infinity;
    for(const r of all)if(r.ts!=null){lo=Math.min(lo,r.ts);hi=Math.max(hi,r.ts)}
    return lo===Infinity?[0,0]:[lo,hi+1];
  },[all]);
  const [start,end]=filter.range||[first,last];
  function quickMatch(r,i) {return [r.level==='ERROR'||r.level==='FATAL'||/Exception(:|$)/.test(r.message),r.kind==='sql'&&r.ms>=limits.sql,r.kind==='http'&&r.ms>=limits.http][i]}
  const quickCounts=useMemo(()=>shortcuts.map((_,i)=>all.filter(r=>quickMatch(r,i)).length),[all,limits]);
  const matches=useMemo(()=>{
    const q=filter.query.trim().toLowerCase();
    return all.filter(r=>{
      if(hidden.includes(r.file)||mode===3&&!saved.includes(r.id))return false;
      if(mode===1&&r.kind!=='sql'||mode===2&&r.kind!=='http')return false;
      if(filter.quick>=0&&!quickMatch(r,filter.quick))return false;
      if(filter.levels.length&&!filter.levels.includes(r.level)||filter.service&&r.service!==filter.service)return false;
      if(filter.minimum!==''&&(r.ms==null||r.ms<+filter.minimum))return false;
      if(filter.trace&&r.trace!==filter.trace)return false;
      if(filter.range&&(r.ts==null||r.ts<start||r.ts>=end))return false;
      return !q||[r.trace,r.service,r.level,r.message,r.file,raw(r)].join(' ').toLowerCase().includes(q);
    });
  },[all,filter,mode,saved,hidden,limits]);
  const counts=useMemo(()=>{
    const totals={}; for(const r of matches)totals[r.level]=(totals[r.level]||0)+1;return totals;
  },[matches]);
  const results=useMemo(()=>{
    const {key,desc}=sort;
    if(key==='ts'&&desc&&inDemo)return matches;
    return [...matches].sort((a,b)=>{
      const av=a[key],bv=b[key];
      if(av==null||bv==null)return (av==null)-(bv==null);
      return (av>bv?1:av<bv?-1:0)*(desc?-1:1)
    });
  },[matches,sort]);
  const lastPage=Math.max(0,Math.ceil(results.length/pageSize)-1);
  const current=Math.min(page,lastPage);
  const data=results.slice(current*pageSize,(current+1)*pageSize);
  const open=k=>setMenu(menu===k?'':k);
  const close=()=>setDialog('');
  const reset=()=>{change(empty);setHidden([]);setBack(null)};
  const hasFilters=filter.levels.length||filter.minimum!==''||filter.service;
  const active=back||hasFilters||filter.range||filter.quick>=0||filter.trace||hidden.length;
  async function load(fileList) {
    const next=[...fileList];
    if(!next.length)return;
    const names=next.map(f=>f.name);
    if(next.some(f=>/\.evtx$|\.gz$|\.zip$/i.test(f.name))||next.reduce((n,f)=>n+f.size,0)>5000000){
      notify('原型支持合计 5 MB 以内的文本、JSON 和 JSONL 文件');return;
    }
    setLoading(true);
    try{
      const batch=await Promise.all(next.map(async (f,i)=>readText(names.indexOf(f.name)===i?f.name:f.name+' ('+(i+1)+')',await f.text())));
      const list=batch.flat();
      if(!list.length){notify('所选文件没有日志内容');return}
      setIntervalMs(0);setLive(false);setExtra([]);setRows(list);setFiles([...new Set(list.map(r=>r.file))]);setSaved([]);go(0);
      notify('已在本地打开 '+next.length+' 个文件');
    }catch{notify('读取失败，请选择文本格式的日志')}finally{setLoading(false)}
  }
  function exportRows(type){
    const content=results.map(r=>type==='txt'?raw(r):JSON.stringify(r)).join('\n');
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([content],{type:'text/plain'}));a.download='HappyLog.'+type;a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),5000);setMenu('');notify('已导出 '+formatNumber(results.length)+' 条记录');
  }
  function renderField(r,k) {
    switch(k){
      case 'level':return <Level value={r.level}/>;
      case 'ts':return r.ts==null?'—':time(r.ts);
      case 'trace':return r.trace?<button className="trace-link" onClick={e=>{e.stopPropagation();inspect(r,'同请求')}}>{r.trace}</button>:'—';
      case 'message':return <>{mode===2&&r.route&&!r.message.startsWith(r.route)&&<span className="blue">{r.route}　</span>}<Message row={r} query={filter.query}/></>;
      case 'ms':return <span className={r.ms>=3000?'red':r.ms>=500?'amber':''}>{duration(r.ms)}</span>;
      default:return r[k];
    }
  }
  const keys=columns.filter(([k])=>visible.includes(k)||matchMedia('(max-width:810px)').matches);
  const grid={gridTemplateColumns:keys.map(([k])=>sizes[k]).join(' ')+' 36px'};
  const changeView=n=>{
    const i=Math.floor(list.current.scrollTop/list.current.querySelector('.log-row')?.offsetHeight)||0;
    setView(n);requestAnimationFrame(()=>{list.current.scrollTop=i*(list.current.querySelector('.log-row')?.offsetHeight||0)});
  };
  const toolbarFilter=(field,label)=><button className="chip" onClick={()=>change({[field]:empty[field]})}>{label}<IconX/></button>;
  return <div className={'app '+(light?'light ':'')+(collapsed?'collapsed ':'')+(side?'show-side ':'')+(compact?'compact':'')}
    onDragOver={e=>{e.preventDefault();setDrag(true)}} onDrop={e=>{e.preventDefault();setDrag(false);load(e.dataTransfer.files)}}>
    <input ref={input} type="file" hidden multiple accept=".txt,.log,.json,.jsonl,.ndjson,.xml" onChange={e=>load(e.target.files)}/>
    <button className="side-shade" aria-label="关闭侧栏" onClick={()=>setSide(false)}/>
    <aside>
      <div className="brand"><IconStack2Filled className="logo"/><strong>HappyLog</strong><button className="icon" title="折叠侧栏" onClick={()=>{setCollapsed(true);setSide(false)}}><IconLayoutSidebar/></button></div>
      <div className="side-scroll">
        <nav>{nav.map(([name,I],i)=><button title={name} key={name} className={'side-row '+(mode===i?'selected':'')} onClick={()=>go(i)}>
          <I/><span>{name}</span>{i===3&&!!saved.length&&<small>{saved.length}</small>}
        </button>)}</nav>
        <section className="side-section">
          <h5>日志来源 <span>{files.length}</span><button className="icon" title="打开文件" onClick={picker}><IconPlus/></button></h5>
          {files.map(name=><button key={name} title={name+' · 点击显示或隐藏'} className={'side-row source '+(hidden.includes(name)?'hidden':'')} onClick={()=>{
            setHidden(toggle(hidden,name));resetPage()}}>
            <SourceIcon name={name}/><span>{name}</span><IconCheck className="tick"/>
          </button>)}
        </section>
        <section className="side-section">
          <h5>快捷筛选</h5>
          {shortcuts.map(([name,I,color],i)=><button key={name} title={name} className={'side-row quick '+(filter.quick===i?'chosen':'')} onClick={()=>go(0,filter.quick===i?-1:i)}>
            <I className={color}/><span>{name}</span><small>{formatNumber(quickCounts[i])}</small>
          </button>)}
        </section>
      </div>
      <div className="side-base">
        {!inDemo&&<button className="side-row" title="返回示例" onClick={()=>{setIntervalMs(0);setFiles(demoFiles);setRows(demo);setSaved([1,7,18]);go(0)}}><IconRestore/><span>返回示例</span></button>}
        <button className="side-row" title="设置" onClick={()=>{setDraft(limits);setDialog('设置')}}><IconSettings/><span>设置</span></button>
        <button className="icon" title="快捷键" onClick={()=>setDialog('键盘快捷键')}><IconKeyboard/></button>
        <button className="icon" title={light?'深色主题':'浅色主题'} onClick={()=>setLight(!light)}>{light?<IconMoon/>:<IconSun/>}</button>
      </div>
    </aside>
    <main>
      <header className="mast">
        <button className="icon expand" title="展开侧栏" onClick={()=>{setCollapsed(false);setSide(matchMedia('(max-width:1060px)').matches)}}><IconLayoutSidebar/></button>
        <h1>{nav[mode][0]}</h1>{mode===0&&<strong className="narrow-brand"><IconStack2Filled className="logo"/>HappyLog</strong>}
        <div className="push actions">
          <button title="使用示例数据模拟实时日志" onClick={toggleLive} className={'btn follow '+(live?'on':'')}>{live?<IconPlayerPause/>:<IconActivityHeartbeat/>}<span>{live?'暂停跟随':'实时跟随'}</span></button>
          <i className="vline"/>
          <div className="anchor">
            <button className="btn" disabled={!results.length} onClick={()=>open('export')} title="导出"><IconDownload/><span>导出</span><IconChevronDown className="caret"/></button>
            {menu==='export'&&<div className="menu"><h5>导出 {formatNumber(results.length)} 条原始记录</h5>{['txt','jsonl'].map(t=><button key={t} onClick={()=>exportRows(t)}>{t==='txt'?'纯文本 (.txt)':'JSON Lines (.jsonl)'}</button>)}<p>原型导出未脱敏</p></div>}
          </div>
          <button className="btn primary" onClick={picker}><IconFolderOpen/>打开文件</button>
        </div>
      </header>
      <section className="query">
        <div className="query-bar">
          <label className="search">
            <IconSearch/><input ref={search} type="text" value={filter.query} onChange={e=>change({query:e.target.value})} placeholder="搜索日志内容、服务、Trace ID…" aria-label="搜索日志"/>
            {filter.query?<button className="icon" aria-label="清空搜索" onClick={()=>change({query:''})}><IconX/></button>:<kbd>{navigator.platform.includes('Mac')?'⌘':'Ctrl'} K</kbd>}
          </label>
          <div className="anchor">
            <button aria-label="筛选" onClick={()=>open('filters')} className={'btn '+(hasFilters?'on':'')}><IconFilter/>筛选{hasFilters?<IconCircleFilled className="tiny"/>:<IconChevronDown className="caret"/>}</button>
            {menu==='filters'&&<div className="menu filters">
              <h4>筛选条件 <button className="link" onClick={()=>change({levels:[],minimum:'',service:''})}>重置</button></h4>
              <h5>日志级别</h5><div className="choices">{levels.map(l=><button key={l} className={filter.levels.includes(l)?'on':''} onClick={()=>change({levels:toggle(filter.levels,l)})}>{l}</button>)}</div>
              <label>服务<select value={filter.service} onChange={e=>change({service:e.target.value})}><option value="">全部服务</option>{services.map(s=><option key={s}>{s}</option>)}</select></label>
              <label>最短耗时（ms）<input type="number" min="0" placeholder="不限" value={filter.minimum} onChange={e=>change({minimum:e.target.value})}/></label>
              <button className="primary btn wide" onClick={()=>setMenu('')}>查看 {formatNumber(results.length)} 条结果</button>
            </div>}
          </div>
          <div className="anchor">
            <button title="时间范围" className={'btn time-btn '+(filter.range?'on':'')} onClick={()=>open('time')}><IconClock/>{!end?'全部时间':filter.range?time(start).slice(0,8)+' – '+time(end).slice(0,8):'全部时间'}<IconChevronDown className="caret"/></button>
            {menu==='time'&&<div className="menu"><h5>日志时间范围</h5>{[0,60,30,15,5].map(v=><button key={v} onClick={()=>{change({range:v?[last-v*60000,last]:null});setIntervalMs(0);setMenu('')}}>{v?'最后 '+v+' 分钟':'全部时间'}</button>)}</div>}
          </div>
        </div>
        {!!active&&<div className="chips">
          {back&&<button className="link" onClick={restore}><IconArrowBackUp/> 返回原列表</button>}
          {filter.trace&&toolbarFilter('trace','Trace ID = '+filter.trace)}
          {filter.quick>=0&&toolbarFilter('quick',shortcuts[filter.quick][0]+(filter.quick?' ≥ '+(filter.quick===1?limits.sql:limits.http)+' ms':''))}
          {filter.levels.length>0&&toolbarFilter('levels',filter.levels.join(' / '))}
          {filter.service&&toolbarFilter('service',filter.service)}
          {filter.minimum!==''&&toolbarFilter('minimum','耗时 ≥ '+filter.minimum+' ms')}
          {filter.range&&toolbarFilter('range',time(start).slice(0,8)+' – '+time(end).slice(0,8))}
          {hidden.length>0&&<button className="chip" onClick={()=>setHidden([])}>已隐藏 {hidden.length} 个来源<IconX/></button>}
          <button className="link" onClick={reset}>清除筛选</button>
        </div>}
      </section>
      {analysis&&<Stats rows={matches} sql={mode===1}/>}
      {end>start&&<section className={'distribution '+(fold?'fold':'')}>
        <div className="dist-head">
          <button className="dist-title" onClick={()=>setFold(!fold)}><IconChartBar/>日志分布</button>
          <div className="legend">{[...levels,...Object.keys(counts).filter(l=>!levels.includes(l))].map(l=>
            <button key={l} className={filter.levels.length&&!filter.levels.includes(l)?'dim':''} onClick={()=>change({levels:toggle(filter.levels,l)})}>
              <IconCircleFilled className={'dot '+l}/>{l} <span>{formatNumber(counts[l]||0)}</span>
            </button>)}</div>
          <div className="anchor push">
            <button className="period" onClick={()=>open('interval')}>{interval?interval/60000+' 分钟':'自动'}<IconChevronDown/></button>
            {menu==='interval'&&<div className="menu small"><h5>时间间隔</h5>{[0,1,2,5,10].map(n=><button key={n} disabled={!!n&&(end-start)/(n*60000)>400} onClick={()=>{setIntervalMs(n*60000);setMenu('')}}>{n?n+' 分钟':'自动'}{interval===n*60000&&<IconCheck/>}</button>)}</div>}
          </div>
          <button className="icon" title={fold?'展开分布':'收起分布'} onClick={()=>setFold(!fold)}>{fold?<IconChevronDown/>:<IconChevronUp/>}</button>
        </div>
        {!fold&&<Histogram rows={matches} start={start} end={end} interval={interval&&(end-start)/interval<500?interval:0} light={light} onRange={range=>{setIntervalMs(0);change({range})}}/>}
      </section>}
      <div className="bar">
        <div className="tabs">{views.map(([label,I],i)=><button key={i} onClick={()=>changeView(i)} className={view===i?'active':''}><I/>{label}</button>)}</div>
        <span className="rule"/><span className="result-count">共 <b>{formatNumber(results.length)}</b> 条记录</span>
        <div className="push tools">
          <div className="anchor mobile-sort"><button className="icon" title="排序" onClick={()=>open('sort')}><IconSelector/></button>
            {menu==='sort'&&<div className="menu small"><h5>排序</h5>{[['ts',true,'最新优先'],['ts',false,'最早优先'],['ms',true,'耗时最长'],['ms',false,'耗时最短']].map(([key,desc,l])=><button key={l} onClick={()=>{setSort({key,desc});setLive(false);setMenu('');resetPage()}}>{l}{sort.key===key&&sort.desc===desc&&<IconCheck/>}</button>)}</div>}
          </div>
          <button className={'icon '+(compact?'on':'')} title={compact?'舒适行距':'紧凑行距'} onClick={()=>setCompact(!compact)}><IconLineHeight/></button>
          {!view&&<div className="anchor"><button className="icon" title="选择显示列" onClick={()=>open('columns')}><IconColumns/></button>
            {menu==='columns'&&<div className="menu small"><h5>显示列</h5>{columns.map(([k,label])=><button key={k} disabled={k==='message'} onClick={()=>setVisible(toggle(visible,k))}>{label}{visible.includes(k)&&<IconCheck/>}</button>)}</div>}
          </div>}
        </div>
      </div>
      <div className="scroll-x">
        <div className={'sheet view'+view} style={view?{}:{minWidth:keys.reduce((a,[k])=>a+(k==='message'?175:parseInt(sizes[k])),62)}}>
          {!view&&<div className="table-head grid" style={grid}>{keys.map(([k,label])=>
            <button key={k} className={k} onClick={()=>{setSort({key:k,desc:k===sort.key?!sort.desc:true});resetPage();setLive(false)}}>
              {k==='message'&&analysis?mode===1?'SQL 语句':'接口与消息':label}
              {sort.key===k?sort.desc?<IconArrowDown className="mint"/>:<IconArrowUp className="mint"/>:<IconSelector/>}
            </button>)}</div>}
          <div ref={list} className="records" onScroll={e=>{if(live&&e.currentTarget.scrollTop>30)setLive(false)}}>
            {data.map((r,i)=><div key={r.id} role="button" tabIndex={0} className={'log-row '+(view===0?'grid ':'')+'row-'+r.level+(row===r?' current':'')} style={view?{}:grid} onClick={()=>inspect(r)}
              onKeyDown={e=>{
                if(e.target!==e.currentTarget)return;
                if(e.key==='Enter')inspect(r);
                if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();list.current.children[i+(e.key==='ArrowUp'?-1:1)]?.focus()}
              }}>
              {view===0?keys.map(([k])=><div key={k} className={k}>{renderField(r,k)}</div>):view===1?
                <><div className="line">{r.line}</div><div className="raw">{raw(r).split(/(\b(?:INFO|DEBUG|WARN|ERROR|GET|POST|SELECT|FROM|WHERE)\b|\d{2}:\d{2}:\d{2}\.\d+|\b\d+(?:ms)?\b)/g).map((s,i)=><span key={i} className={i%2===1?(levels.includes(s)?s:'blue'):''}><Highlight query={filter.query} text={s}/></span>)}</div></>:
                <><div className="ts">{renderField(r,'ts')}</div><div className="kv"><div><span>level=</span><b className={r.level}>{r.level}</b> <span>msg=</span>"<Message row={r} query={filter.query}/>"</div>
                  <div><span>service=</span>{r.service}　<span>trace_id=</span>{r.trace||'—'}　<span>duration=</span>{duration(r.ms)}</div></div></>}
              <button title={saved.includes(r.id)?'取消收藏':'收藏记录'} className={'save icon '+(saved.includes(r.id)?'saved':'')} onClick={e=>{e.stopPropagation();toggleSave(r.id)}}>{saved.includes(r.id)?<IconBookmarkFilled/>:<IconBookmark/>}</button>
            </div>)}
            {!results.length&&<div className="empty"><IconFileSearch/><h3>{mode===3&&!saved.length?'还没有收藏的记录':'没有符合条件的日志'}</h3>
              <button className="link" onClick={()=>mode===3&&!saved.length?go(0):reset()}>{mode===3&&!saved.length?'浏览全部日志':'清除筛选和搜索'}</button></div>}
          </div>
        </div>
      </div>
      <footer>
        <span className="status"><IconCircleFilled className="dot"/>{live?'实时跟随中':extra.length?'跟随已暂停':'已就绪'}</span><i className="vline"/>
        <span>{files.length-hidden.length} 个文件</span>
        {inDemo&&<span className="demo">示例数据</span>}
        {!!last&&<span className="footer-time">{date(start)}　{time(start,false)} – {time(end,false)}</span>}
        <div className="push pagination"><span>{results.length?formatNumber(current*pageSize+1):0} – {formatNumber(current*pageSize+data.length)} / {formatNumber(results.length)}</span>
          <button className="icon" title="上一页" disabled={!current} onClick={()=>{list.current.scrollTop=0;setPage(current-1)}}><IconChevronLeft/></button>
          <button className="icon" title="下一页" disabled={current>=lastPage} onClick={()=>{list.current.scrollTop=0;setPage(current+1);setLive(false)}}><IconChevronRight/></button>
        </div>
      </footer>
    </main>
    {dialog&&<Modal title={dialog} close={close}>
      {dialog==='设置'?<form className="preferences" onSubmit={e=>{e.preventDefault();setLimits(draft);close();notify('设置已更新')}}>
        <h4>慢调用阈值</h4>
        {['sql','http'].map(k=><label key={k}>{k==='sql'?'慢 SQL':'慢接口'}（ms）<input required min={1} type="number" value={draft[k]||''} onChange={e=>setDraft({...draft,[k]:+e.target.value})}/></label>)}
        <p>耗时达到阈值的记录会出现在对应的快捷筛选中。</p>
        <div className="actions"><button type="button" className="btn push" onClick={close}>取消</button><button className="btn primary">保存设置</button></div>
      </form>:<div className="preferences">{[['搜索日志','⌘ / Ctrl + K'],['打开文件','⌘ / Ctrl + O'],['移动焦点','↑ / ↓'],['打开详情','Enter'],['关闭弹窗','Esc']].map(([a,b])=><h4 key={a}>{a}<kbd>{b}</kbd></h4>)}</div>}
    </Modal>}
    {row&&<Inspect {...{row,rows:all,results,tab,setTab,setRow,close:()=>setRow(null),saved:saved.includes(row.id),toggleSave,light,notify,filterTrace}}/>}
    {toast&&!row&&<div role="status" className="toast">{toast}</div>}
    {toast&&row&&document.querySelector('dialog.drawer')&&createPortal(<div role="status" className="toast">{toast}</div>,document.querySelector('dialog.drawer'))}
    {(drag||loading)&&<div className="drop" onDragLeave={()=>setDrag(false)}><IconFolderOpen/><h2>{loading?'正在读取…':'松开以打开日志'}</h2><span>文本、JSON 或 JSONL · 合计 5 MB 以内</span></div>}
  </div>;
}
