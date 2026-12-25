import {useEffect,useMemo,useRef,useState} from 'react';
import {
  IconLayoutSidebar,IconListDetails,IconChartBar,IconStack2,IconBookmark,IconKeyboard,
  IconDatabase,IconChevronDown,IconChevronLeft,IconChevronRight,IconChevronUp,IconFileText,IconBraces,IconBrandWindows,
  IconArrowDown,IconArrowUp,IconPlus,IconFolderOpen,IconMoon,IconSun,IconSearch,IconFilter,IconClock,IconTable,
  IconTerminal2,IconLineHeight,IconColumns,IconDownload,IconX,IconPlayerPause,IconActivityHeartbeat,IconCheck,
  IconFocus2,IconHistory,IconAlertCircle,IconBolt,IconStar,IconSettings2,IconRoute,IconLayersSubtract
} from '@tabler/icons-react';
import {demo,demoFiles,time,date,duration,formatNumber as fmt,raw,liveRow,readText} from './data';
import {Bookmark,Button,Choice,Clusters,Inspector,Level,Modal,Timeline} from './Panels';
import mark from './mark.svg';
import './workbench.css';
import {Dedup,previewRows} from './Dedup';

const layouts={A:'日志工作区',B:'专注阅读',C:'异常排查'};
const startLayout=location.hash.slice(1)||new URLSearchParams(location.search).get('variant');
const defaultLayout=Object.hasOwn(layouts,startLayout)?startLayout:'A';
const preview=startLayout==='dedup';
const showSwitcher=!preview&&(import.meta.env.DEV||import.meta.env.MODE==='prototype');
const navigation=[['日志浏览',IconListDetails],['异常聚类',IconStack2],['调用分析',IconChartBar],['我的书签',IconBookmark]];
if(preview)navigation.push(['日志去重',IconLayersSubtract]);
const example=preview?previewRows(demo):demo;
const quick=[['错误与异常',IconAlertCircle,row=>row.level==='ERROR'],['慢 SQL',IconDatabase,row=>row.kind==='sql'&&row.ms>=500],['慢接口',IconBolt,row=>row.kind==='http'&&row.ms>=1000]];
const views=[['表格',IconTable],['原文',IconTerminal2],['键值',IconListDetails]];
const labels={ts:'时间',level:'级别',service:'服务',trace:'Trace ID',message:'消息',status:'状态码',file:'来源',route:'请求',ms:'耗时'};
const columns=['ts','level','service','trace','message','ms'];
const empty={text:'',levels:[],service:'',slow:'',quick:null,range:null,match:null,hidden:[]};
const toggle=(list,value)=>list.includes(value)?list.filter(item=>item!==value):[...list,value];
const pageSize=100;
const defaultSort={key:'ts',desc:true};
const clock=stamp=>stamp==null?'—':time(stamp);
const short=stamp=>time(stamp).slice(0,8);
const sourceIcon=name=>/json/i.test(name)?IconBraces:/evtx/i.test(name)?IconBrandWindows:/mysql/i.test(name)?IconDatabase:IconFileText;

function Syntax({value,query}){
  const text=String(value??'—');
  const found=query?text.toLowerCase().indexOf(query.toLowerCase()):-1;
  if(found>=0)return <>{text.slice(0,found)}<mark>{text.slice(found,found+query.length)}</mark>{text.slice(found+query.length)}</>;
  return text.split(/\b(GET|POST|DELETE|PUT|PATCH|SELECT|UPDATE|SET|FROM|WHERE|INSERT|INFO|WARN|ERROR|DEBUG|200 OK|502 Bad Gateway|504)\b/g).map((part,index)=>
    index%2?<b key={index} className={/^(GET|200|INFO)/.test(part)?'green':/^(502|504|ERROR)/.test(part)?'red':part==='WARN'?'gold':/^(SELECT|UPDATE|FROM|INSERT|WHERE|SET)/.test(part)?'violet':'blue'}>{part}</b>:part);
}

function Statistics({rows,kind}){
  const values=rows.map(row=>row.ms).filter(value=>value!=null).sort((left,right)=>left-right);
  return <section className="metrics">{[
    ['调用次数',fmt(rows.length)],['平均耗时',duration(values.length?Math.round(values.reduce((sum,value)=>sum+value,0)/values.length):null)],
    ['P95 耗时',duration(values[Math.ceil(values.length*.95)-1])],['最慢调用',duration(values.at(-1))],
    ['慢调用 ≥ '+(kind==='sql'?'500 ms':'1 s'),fmt(values.filter(value=>value>=(kind==='sql'?500:1000)).length)]
  ].map(([label,value])=><div key={label}>{label}<b>{value}</b></div>)}</section>
}

export function Workbench(){
  const [variant,layout]=useState(defaultLayout);
  const [mode,section]=useState(preview?4:variant==='C'?1:0),[kind,analyze]=useState('sql');
  const [view,display]=useState(variant==='B'?1:0);
  const [dark,theme]=useState(variant==='B'),[compact,density]=useState(false);
  const [collapsed,collapse]=useState(false),[drawer,expand]=useState(false);
  const [visible,show]=useState(columns),[dialog,modal]=useState(''),[pop,popup]=useState('');
  const [rows,load]=useState(example),[extra,append]=useState([]),[live,follow]=useState(false);
  const [selected,select]=useState(variant==='B'?demo[1]:null),[tab,setTab]=useState(variant==='B'?'同请求':'详情');
  const [marks,markRows]=useState([1,7,18]),[notes,annotate]=useState({});
  const [query,apply]=useState(empty),[page,paginate]=useState(0),[sort,order]=useState(defaultSort);
  const [history,remember]=useState([]),[saved,save]=useState([]),[cluster,group]=useState(null);
  const [notice,toast]=useState(''),[drag,drop]=useState(false);
  const search=useRef(),input=useRef(),timer=useRef(),sequence=useRef(0),list=useRef();
  const demoMode=rows===example;
  function notify(message){toast(message);clearTimeout(timer.current);timer.current=setTimeout(()=>toast(''),2200)}
  function close(){popup('');modal('');expand(false)}
  function inspect(row,name='详情'){select(row);setTab(name);follow(false);close()}
  function reset(){paginate(0);select(null);list.current?.scrollTo(0,0)}
  function change(patch){reset();apply({...query,...patch})}
  function clear(){change(empty);group(null);close()}
  function navigate(next){
    reset();close();group(null);section(next);follow(false);
    order(next===2?{key:'ms',desc:true}:defaultSort);
    apply(next===3?empty:{...query,quick:next===4||mode===4&&next===0?query.quick:null,levels:next===1?[]:query.levels});
    if(next===2)display(0);
  }
  function cycle(direction){
    const names=Object.keys(layouts);
    const next=names[(names.indexOf(variant)+direction+names.length)%names.length];
    const url=new URL(location.href);
    if(url.protocol==='file:')url.hash=next;
    else url.searchParams.set('variant',next);
    window.history.replaceState(null,'',url);
    layout(next);theme(next==='B');navigate(next==='C'?1:0);display(next==='B'?1:0);apply(empty);
    if(next==='B')inspect(rows.find(row=>row.level==='ERROR')||rows[0],'同请求');
  }
  useEffect(()=>{
    if(!live)return;
    const interval=setInterval(()=>append(old=>[liveRow(++sequence.current),...old].slice(0,1000)),1300);
    return ()=>clearInterval(interval);
  },[live]);
  const all=useMemo(()=>[...extra,...rows],[rows,extra]);
  const files=useMemo(()=>demoMode?demoFiles:[...new Set(rows.map(row=>row.file))],[rows]);
  const services=useMemo(()=>[...new Set(rows.map(row=>row.service))].sort(),[rows]);
  const domain=useMemo(()=>{
    let start=Infinity,end=-Infinity;
    for(const row of all)if(row.ts!=null){start=Math.min(row.ts,start);end=Math.max(row.ts,end)}
    return isFinite(start)?[Math.floor(start/60000)*60000,(Math.floor(end/60000)+1)*60000]:null;
  },[all]);
  const source=useMemo(()=>all.filter(row=>!query.hidden.includes(row.file)),[all,query.hidden]);
  const totals=useMemo(()=>quick.map(([, ,accept])=>source.filter(accept).length),[source]);
  const matches=useMemo(()=>{
    const term=query.text.trim().toLowerCase();
    return source.filter(row=>{
      if(mode===3&&!marks.includes(row.id)||mode===2&&row.kind!==kind||mode===1&&row.level!=='ERROR')return false;
      if(cluster&&!cluster.has(row.id))return false;
      if(query.range&&(row.ts==null||row.ts<query.range[0]||row.ts>=query.range[1]))return false;
      if(query.quick!=null&&!quick[query.quick][2](row))return false;
      if(query.match&&row[query.match[0]]!==query.match[1])return false;
      if(query.service&&row.service!==query.service||query.slow&&(row.ms==null||row.ms<+query.slow))return false;
      return !term||[row.message,row.service,row.level,row.trace,row.route,row.file,row.raw].some(value=>value&&String(value).toLowerCase().includes(term));
    })
  },[source,mode,marks,kind,cluster,query]);
  const counts=useMemo(()=>{
    const result={INFO:0,WARN:0,ERROR:0,DEBUG:0};
    matches.forEach(row=>result[row.level]=(result[row.level]||0)+1);
    return result;
  },[matches]);
  const filtered=useMemo(()=>{
    const result=matches.filter(row=>!query.levels.length||query.levels.includes(row.level));
    const key=sort.key;
    return result.sort((left,right)=>{
      if(left[key]==null||right[key]==null)return Number(left[key]==null)-Number(right[key]==null);
      return (sort.desc?-1:1)*(typeof left[key]==='number'?left[key]-right[key]:String(left[key]).localeCompare(String(right[key])));
    });
  },[matches,sort,query.levels]);
  const pages=Math.max(1,Math.ceil(filtered.length/pageSize)),current=Math.min(pages-1,page);
  const items=filtered.slice(current*pageSize,(current+1)*pageSize);
  const displayed=Object.keys(labels).filter(name=>visible.includes(name));
  const range=query.range||domain;
  const active=!!(query.levels.length||query.hidden.length||query.match||query.range||query.slow||query.service||query.text||query.quick!=null||cluster);
  function go(index){
    if(!filtered.length)return;
    const position=(index+filtered.length)%filtered.length;
    paginate(Math.floor(position/pageSize));
    inspect(filtered[position]);
    requestAnimationFrame(()=>list.current?.querySelector('[data-pos="'+position%pageSize+'"]')?.scrollIntoView({block:'nearest'}));
  }
  function nextError(delta){
    const index=selected?filtered.indexOf(selected):(delta>0?-1:0);
    for(let offset=1;offset<=filtered.length;offset++){
      const next=(index+delta*offset+filtered.length)%filtered.length;
      if(filtered[next]?.level==='ERROR'){go(next);return}
    }
    notify('当前列表没有错误记录');
  }
  function saveQuery(){
    const text=query.text.trim();
    if(text)remember(old=>[text,...old.filter(value=>value!==text)].slice(0,8));
  }
  function jump(event){
    event.preventDefault();
    const value=event.target.elements.target.value.trim();
    const index=value.includes(':')?filtered.findIndex(row=>row.ts!=null&&short(row.ts).startsWith(value)):Number(value)-1;
    if(!Number.isInteger(index)||index<0||index>=filtered.length){event.target.elements.target.setCustomValidity('当前列表中没有这个位置');event.target.reportValidity();return}
    go(index)
  }
  function bookmark(row){
    const marked=marks.includes(row.id);
    markRows(toggle(marks,row.id));notify(marked?'已移除书签':'已添加到我的书签');
    if(mode===3&&marked&&selected===row)select(null);
  }
  async function copy(text){
    try{await navigator.clipboard.writeText(text);notify('已复制')}
    catch{notify('请选中文字后复制')}
  }
  function replace(next){
    close();follow(false);append([]);load(next);apply(empty);group(null);section(0);reset();order(defaultSort);
    markRows(next===demo?[1,7,18]:[]);annotate({});remember([]);save([]);display(0);
  }
  async function open(fileList){
    if(!fileList.length)return;
    if(fileList.reduce((size,file)=>size+file.size,0)>5000000)return notify('原型支持合计 5 MB 以内的文本和 JSON 文件');
    if(fileList.some(file=>!/\.(log|txt|json|jsonl|ndjson)$/i.test(file.name)))return notify('请选择 LOG、TXT 或 JSON 日志');
    const result=[];
    for(const file of fileList){
      for(const row of readText(file.name,await file.text()))result.push({...row,id:result.length});
    }
    if(!result.length)return notify('没有可读取的记录');
    replace(result);
  }
  function download(format){
    const body=filtered.map(row=>format==='txt'?raw(row):JSON.stringify(row)).join('\n');
    const url=URL.createObjectURL(new Blob([body],{type:'text/plain;charset=utf-8'}));
    const anchor=document.createElement('a');anchor.href=url;anchor.download='HappyLog.'+format;anchor.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);close();
  }
  useEffect(()=>{
    function key(event){
      if(dialog)return;
      const command=event.ctrlKey||event.metaKey;
      if(event.key==='Escape'){
        if(pop||drawer)close();else if(selected)select(null);else search.current?.blur();
        return;
      }
      if(command&&event.key==='k'){event.preventDefault();search.current.focus();return}
      if(command&&event.key==='g'&&mode!==1&&mode!==4){event.preventDefault();modal('跳转到记录');return}
      if(event.target.closest('input,textarea,select,[contenteditable]'))return;
      if(showSwitcher&&['ArrowLeft','ArrowRight'].includes(event.key))cycle(event.key==='ArrowLeft'?-1:1);
      if(mode===1||mode===4)return;
      if(event.key==='F8'){event.preventDefault();nextError(event.shiftKey?-1:1)}
      if(['ArrowUp','ArrowDown'].includes(event.key)){
        event.preventDefault();const delta=event.key==='ArrowUp'?-1:1;
        go(selected?filtered.indexOf(selected)+delta:current*pageSize);
      }
      if(event.key.toLowerCase()==='b'&&selected&&!command)bookmark(selected);
    }
    function outside(event){if(!event.target.closest('.anchor'))popup('')}
    document.addEventListener('keydown',key);document.addEventListener('pointerdown',outside);
    return ()=>{document.removeEventListener('keydown',key);document.removeEventListener('pointerdown',outside)}
  });
  const title=navigation[mode][0];
  const openMenu=name=>()=>popup(pop===name?'':name);
  const toggleLevel=level=>change({levels:toggle(query.levels,level)});
  const launch=()=>input.current.click();
  const brand=<div className="brand"><img src={mark} alt=""/>HappyLog</div>;
  const nav=(preview?[0,4,1,2,3]:[0,1,2,3]).map(index=>{
    const [label,Icon]=navigation[index];
    return <button key={label} className={mode===index?'chosen':''} onClick={()=>navigate(index)}>
    <Icon/>{label}{index===3&&<small>{marks.length}</small>}</button>;
  });
  const settings=<><Button label="键盘快捷键" icon={IconKeyboard} onClick={()=>modal('键盘快捷键')}/><Button label={dark?'浅色模式':'深色模式'} icon={dark?IconSun:IconMoon} onClick={()=>theme(!dark)}/></>;
  const sidebar=<aside className={'sidebar '+(drawer?'expanded':'')}>
    <header>{brand}<Button label="收起侧栏" icon={IconLayoutSidebar} onClick={()=>{if(drawer)expand(false);else collapse(true)}}/></header>
    <div className="side-scroll">
      <nav>{nav}</nav>
      <section><h4>日志来源 <small>{files.length}</small><Button icon={IconPlus} label="添加日志" onClick={launch}/></h4>
        {files.map(file=>{
          const Icon=sourceIcon(file);
          return <button key={file} className={'source '+(query.hidden.includes(file)?'off':'')} onClick={()=>change({hidden:toggle(query.hidden,file)})} aria-pressed={!query.hidden.includes(file)}>
            <Icon/><span>{file}</span><i>{!query.hidden.includes(file)&&<IconCheck/>}</i>
          </button>
        })}
      </section>
      <section><h4>快捷筛选</h4>
        {quick.map(([name,Icon],index)=><button key={name} className={'shortcut '+(query.quick===index?'chosen':'')} onClick={()=>{
          const value=query.quick===index?null:index;navigate(0);apply({...empty,hidden:query.hidden,quick:value});
        }} title={['ERROR','耗时 ≥ 500 ms','耗时 ≥ 1000 ms'][index]}><Icon/>{name}<small>{fmt(totals[index])}</small></button>)}
      </section>
      <section><h4>已存查询<Button icon={IconPlus} label="保存当前查询" onClick={()=>modal('保存查询')}/></h4>
        {saved.map(item=><button key={item.name} onClick={()=>{navigate(0);apply(item.query)}}><IconStar/><span>{item.name}</span></button>)}
        {!saved.length&&<button className="save-link" onClick={()=>modal('保存查询')}><IconStar/>保存当前查询</button>}
      </section>
    </div>
    <footer><button onClick={()=>modal('阅读设置')}><IconSettings2/>设置</button>{settings}</footer>
  </aside>;

  const chips=[
    cluster&&['返回异常聚类',()=>navigate(1)],
    query.quick!=null&&[quick[query.quick][0],()=>change({quick:null})],
    query.range&&[short(range[0])+' – '+short(range[1]),()=>change({range:null})],
    query.match&&[labels[query.match[0]]+' = '+query.match[1],()=>change({match:null})],
    query.service&&[query.service,()=>change({service:''})],
    query.slow&&['≥ '+query.slow+' ms',()=>change({slow:''})],
    ...query.levels.map(level=>[level,()=>toggleLevel(level)]),
    query.hidden.length>0&&['已隐藏 '+query.hidden.length+' 个来源',()=>change({hidden:[]})]
  ].filter(Boolean);
  const toolbar=<div className="search-tools">
    <div className="search anchor">
      <IconSearch/><input ref={search} value={query.text} aria-label="搜索日志" placeholder="搜索日志内容、服务或 Trace ID…" onChange={event=>change({text:event.target.value})} onBlur={saveQuery} onKeyDown={event=>{if(event.key==='Enter'){event.currentTarget.blur();close()}}}/>
      {query.text?<Button icon={IconX} label="清空搜索" onClick={()=>change({text:''})}/>:<kbd>{navigator.platform.includes('Mac')?'⌘':'Ctrl'} K</kbd>}
      <Button icon={IconHistory} label="查询历史" onClick={openMenu('history')}/>
      {pop==='history'&&<div className="menu"><h4>最近搜索</h4>{history.length?history.map(text=><button key={text} onClick={()=>{change({text});close()}}><IconHistory/>{text}</button>):<p>搜索后按回车保留记录</p>}<button onClick={()=>{close();modal('保存查询')}}><IconStar/>保存当前查询</button></div>}
    </div>
    <div className="anchor"><button className="outline" aria-label="筛选" onClick={openMenu('filter')}><IconFilter/><span>筛选</span><IconChevronDown/></button>
      {pop==='filter'&&<div className="menu filters"><h4>日志级别</h4><div>{Object.keys(counts).map(level=><button className={query.levels.includes(level)?'chosen':''} key={level} onClick={()=>toggleLevel(level)}><Level level={level}/></button>)}</div>
        <label>服务<select value={query.service} onChange={event=>change({service:event.target.value})}><option value="">全部服务</option>{services.map(name=><option key={name}>{name}</option>)}</select></label>
        <label>最小耗时（ms）<input type="number" min="0" placeholder="不限" value={query.slow} onChange={event=>change({slow:event.target.value})}/></label>
        <footer><button onClick={clear}>重置</button><button className="primary" onClick={close}>查看 {fmt(filtered.length)} 条</button></footer>
      </div>}
    </div>
    <div className="anchor"><button className="outline" aria-label="时间范围" disabled={!domain} onClick={openMenu('time')}><IconClock/><span>{query.range?'选定时段':'全部时间'}</span><IconChevronDown/></button>
      {pop==='time'&&<div className="menu"><h4>以日志末尾为准</h4>{[0,5,15,30,60].map(value=><button key={value} onClick={()=>{change({range:value?[Math.max(domain[0],domain[1]-value*60000),domain[1]]:null});close()}}>{value?'最后 '+value+' 分钟':'全部时间'}</button>)}</div>}
    </div>
  </div>;
  const controls=<div className="view-bar">
    <nav className="tabs">{views.map(([label,Icon],index)=><button key={label} className={view===index?'on':''} onClick={()=>display(index)}><Icon/>{label}</button>)}</nav>
    <em/><span className="row-count">{fmt(filtered.length)} 条记录</span>
    <div className="row-tools">
      <div className="error-nav"><IconAlertCircle/>错误<Button label="上一个错误 (Shift+F8)" icon={IconChevronUp} onClick={()=>nextError(-1)}/><Button label="下一个错误 (F8)" icon={IconChevronDown} onClick={()=>nextError(1)}/></div>
      <em/><Button label="跳转到记录 (Ctrl+G)" icon={IconFocus2} onClick={()=>modal('跳转到记录')}/>
      <Button label="紧凑行高" active={compact} icon={IconLineHeight} onClick={()=>density(!compact)}/>
      {view===0&&<div className="anchor"><Button label="显示列" icon={IconColumns} onClick={openMenu('columns')}/>
        {pop==='columns'&&<div className="menu cols"><h4>表格列</h4>{Object.entries(labels).filter(([name])=>name!=='message').map(([name,label])=><Choice key={name} checked={visible.includes(name)} onClick={()=>show(toggle(visible,name))}>{label}</Choice>)}<button onClick={()=>show(columns)}>恢复默认列</button></div>}
      </div>}
    </div>
  </div>;
  function cell(row,key){
    if(key==='ts')return clock(row.ts);
    if(key==='ms')return <span className={row.ms>=3000?'red':row.ms>=1000?'gold':''}>{duration(row.ms)}</span>;
    if(key==='level')return <Level level={row.level}/>;
    if(key==='trace'&&row.trace)return <button onClick={event=>{event.stopPropagation();inspect(row,'同请求')}}>{row.trace}</button>;
    return <Syntax value={row[key]} query={query.text}/>;
  }
  const table=<div className={'records view'+view} ref={list}>
    <div className="grid-area" style={{'--cols':displayed.map(key=>'var(--'+key+')').join(' ')+' 32px'}}>
      {view===0&&<div className="thead">{displayed.map(key=><button className={key} key={key} onClick={()=>{reset();order({key,desc:sort.key!==key||!sort.desc})}}>
        {labels[key]}{sort.key===key&&(sort.desc?<IconArrowDown/>:<IconArrowUp/>)}</button>)}</div>}
      {items.map((row,index)=><div className={'record '+(row===selected?'selected ':'')+row.level} data-pos={index} key={row.id} onClick={()=>inspect(row)} tabIndex={index===0?0:-1} onKeyDown={event=>{if(event.key==='Enter'&&event.target===event.currentTarget)inspect(row)}}>
        {view===0?displayed.map(key=><span key={key} className={key==='level'?'severity':key} title={String(row[key]??'')}>{cell(row,key)}</span>):view===1?
          <><small>{row.line}</small><code><Syntax query={query.text} value={raw(row)}/></code></>:
          <div className="kv">{Object.keys(labels).filter(key=>row[key]!=null).map(key=><span key={key}><small>{key}=</small>{cell(row,key)}</span>)}</div>}
        <Bookmark active={marks.includes(row.id)} toggle={()=>bookmark(row)}/>
      </div>)}
    </div>
    {!items.length&&<div className="empty">{mode===3&&!marks.length?'点选日志右侧的书签，稍后在这里查看':'没有符合条件的日志'}{active&&<button className="outline" onClick={clear}>清空筛选</button>}</div>}
  </div>;
  function turn(delta){paginate(current+delta);select(null);list.current?.scrollTo(0,0)}
  const detail=selected&&<Inspector row={selected} all={all} inspect={inspect} tab={tab} setTab={setTab} close={()=>select(null)}
    step={mode!==1&&filtered.includes(selected)?delta=>go(filtered.indexOf(selected)+delta):null}
    active={marks.includes(selected.id)} save={()=>bookmark(selected)} notes={notes[selected.id]} note={value=>annotate({...notes,[selected.id]:value})} copy={copy}
    filter={(key,value)=>{navigate(0);apply({...empty,match:[key,value]})}}
    column={key=>{if(!visible.includes(key))show([...visible,key]);if(mode===1)navigate(0);display(0);select(null);notify('已显示「'+labels[key]+'」列')}}/>;
  return <div className={'wb variant-'+variant+(dark?' dark':'')+(compact?' compact':'')+(collapsed?' mini':'')+(selected?' inspecting':'')}
    onDragOver={event=>{event.preventDefault();drop(true)}} onDrop={event=>{event.preventDefault();drop(false);open([...event.dataTransfer.files])}}>
    <input ref={input} type="file" hidden multiple accept=".log,.txt,.json,.jsonl,.ndjson" onChange={event=>{open([...event.target.files]);event.target.value=''}}/>
    {drawer&&<button className="mask" aria-label="关闭侧栏" onClick={close}/>}
    {sidebar}
    <main>
      <header className="top">
        <button className="reopen icon" aria-label="展开侧栏" onClick={()=>{if(variant==='A'&&innerWidth>980)collapse(false);else expand(true)}}><IconLayoutSidebar/></button>
        {variant!=='A'&&<>{brand}<nav>{nav}</nav></>}
        <h1>{title}</h1>
        <div className="actions">
          {demoMode?<button className={'live '+(live?'chosen':'')} aria-label="实时跟随" title="模拟日志流" onClick={()=>{if(!live){navigate(0);apply(empty)}follow(!live)}}>
            {live?<IconPlayerPause/>:<IconActivityHeartbeat/>}<span>{live?'暂停跟随':'实时跟随'}</span></button>:<button onClick={()=>replace(example)}>返回示例</button>}
          <em/>{mode===4?<button className="outline" onClick={()=>navigate(0)}><IconListDetails/>原始列表</button>:<button className="outline" aria-label="导出" disabled={!filtered.length} onClick={()=>modal('导出日志')}><IconDownload/><span>导出</span></button>}
          <button className="primary" aria-label="打开日志" onClick={launch}><IconFolderOpen/><span>打开日志</span></button>
        </div>
      </header>
      <div className="surface">
        <div className="central">
          {toolbar}
          {chips.length>0&&<div className="chips">{chips.map(([label,remove])=><button key={label} onClick={remove}>{label}<IconX/></button>)}<button onClick={clear}>清空</button></div>}
          {mode===0&&range&&variant!=='B'&&<Timeline rows={filtered} counts={counts} selected={query.levels} toggle={toggleLevel} domain={range} choose={value=>change({range:value})}/>}
          {mode===2&&<><nav className="calls">{[['sql','SQL 分析',IconDatabase],['http','接口分析',IconRoute]].map(([key,name,Icon])=><button className={kind===key?'chosen':''} key={key} onClick={()=>{analyze(key);reset()}}><Icon/>{name}</button>)}</nav><Statistics rows={filtered} kind={kind}/></>}
          {mode===4?<Dedup rows={filtered} inspect={inspect} clear={clear} domain={range} choose={range=>change({range})}/>:mode===1?<Clusters rows={filtered} inspect={inspect} open={members=>{navigate(0);group(new Set(members.map(row=>row.id)))}}/>:<>{controls}{table}</>}
        </div>
        {detail}
      </div>
      <footer className="status">
        <span className="state"><i/>{live?'跟随中':'就绪'}</span><em/><span>{files.length-query.hidden.length} 个来源</span>
        {demoMode&&<small>示例数据</small>}{range&&<time>{date(range[0])}　{time(range[0],false)} – {time(range[1],false)}</time>}
        {mode!==1&&mode!==4&&<div className="paging">
          <button onClick={()=>modal('跳转到记录')}>{filtered.length?fmt(current*pageSize+1):0}–{fmt(current*pageSize+items.length)} / {fmt(filtered.length)}</button>
          <Button label="上一页" icon={IconChevronLeft} disabled={!current} onClick={()=>turn(-1)}/>
          <Button label="下一页" icon={IconChevronRight} disabled={current===pages-1} onClick={()=>turn(1)}/>
        </div>}
      </footer>
    </main>
    {dialog&&<Modal title={dialog} onClose={close}>
      {dialog==='键盘快捷键'&&[['聚焦搜索','Ctrl / ⌘ K'],['跳转到记录','Ctrl / ⌘ G'],['上一条 / 下一条','↑  ↓'],['下一个错误','F8'],['上一个错误','Shift F8'],['切换书签','B'],['关闭详情','Esc']].map(([label,key])=><div className="pair" key={key}>{label}<kbd>{key}</kbd></div>)}
      {dialog==='阅读设置'&&<><Choice checked={dark} onClick={()=>theme(!dark)}>深色模式</Choice><Choice checked={compact} onClick={()=>density(!compact)}>紧凑行高</Choice><p>原型仅在本次打开期间保留设置、书签及查询。</p></>}
      {dialog==='保存查询'&&<form onSubmit={event=>{
        event.preventDefault();const name=event.target.elements.name.value.trim();if(!name)return;
        save([{name,query},...saved.filter(item=>item.name!==name)]);close();notify('已保存到侧栏');
      }}><input required autoFocus name="name" placeholder="查询名称" maxLength={32}/><p>保存当前搜索词、来源和筛选条件，仅本次打开有效。</p><button className="primary">保存查询</button></form>}
      {dialog==='跳转到记录'&&<form onSubmit={jump}><input required name="target" autoFocus placeholder="结果序号或时间，如 10:59:59" onInput={event=>event.target.setCustomValidity('')}/><p>在当前 {fmt(filtered.length)} 条结果中定位，序号从 1 开始。</p><button className="primary">跳转</button></form>}
      {dialog==='导出日志'&&<><p>导出当前范围的 {fmt(filtered.length)} 条日志。文件包含原始内容，分享前请核对敏感字段。</p><footer><button className="outline" onClick={()=>download('txt')}>导出 TXT</button><button className="primary" onClick={()=>download('jsonl')}>导出 JSONL</button></footer></>}
    </Modal>}
    {drag&&<div className="drop" onDragLeave={()=>drop(false)}>拖入日志文件 · 合计不超过 5 MB</div>}
    {notice&&<div className="notice" role="status">{notice}</div>}
    {showSwitcher&&<nav className="switcher" aria-label="原型布局"><Button label="上一种布局" icon={IconChevronLeft} onClick={()=>cycle(-1)}/><span>{variant}　{layouts[variant]}</span><Button label="下一种布局" icon={IconChevronRight} onClick={()=>cycle(1)}/></nav>}
  </div>
}
