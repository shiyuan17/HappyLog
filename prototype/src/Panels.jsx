import {useEffect, useMemo, useRef, useState} from 'react';
import {IconX,IconChevronUp,IconChevronDown,IconCopy,IconChartHistogram,IconArrowRight,IconArrowUpRight,IconBookmark,IconBookmarkFilled,IconAlertCircle,IconChevronRight,IconFilter,IconColumns,IconCheck} from '@tabler/icons-react';
import {time,date,duration,raw,formatNumber as fmt} from './data';

export function Button({icon:Icon,label,onClick,active,children,...rest}){
  return <button title={label} aria-label={label} onClick={onClick} className={'icon'+(active?' active':'')} {...rest}><Icon/>{children}</button>
}
export function Level({level}){
  return <span className={'level '+level}>{level}</span>
}
export function Bookmark({active,toggle}){
  return <Button icon={active?IconBookmarkFilled:IconBookmark} label={active?'移除书签':'添加书签'} active={active} onClick={event=>{event.stopPropagation();toggle()}}/>
}
export function Modal({title,onClose,children}){
  const ref=useRef();
  useEffect(()=>{const dialog=ref.current;dialog.showModal();return ()=>dialog.close()},[]);
  return <dialog ref={ref} onCancel={onClose} onClick={event=>{if(event.target===ref.current)onClose()}}>
    <article><header><h3>{title}</h3><Button icon={IconX} label="关闭" onClick={onClose}/></header>{children}</article>
  </dialog>
}

const mins=60000;
const tick=stamp=>time(stamp,false);
export function Timeline({rows,domain,counts,selected,toggle,choose}){
  const [fold,collapse]=useState(false);
  const [hover,point]=useState(null),[drag,start]=useState(null);
  const [size,setSize]=useState(0);
  const [from,to]=domain;
  const step=size*mins||Math.max(1000,Math.ceil((to-from)/120/1000)*1000);
  const buckets=useMemo(()=>{
    const bins=Array.from({length:Math.ceil((to-from)/step)},()=>({total:0}));
    for(const row of rows){
      if(row.ts==null)continue;
      const bin=bins[Math.floor((row.ts-from)/step)];
      if(bin){bin.total++;bin[row.level]=(bin[row.level]||0)+1}
    }
    return bins;
  },[rows,from,to,step]);
  const max=Math.max(1,...buckets.map(bin=>bin.total));
  const unit=Math.pow(10,Math.floor(Math.log10(max)));
  const scale=Math.ceil(max/unit*2)*unit/2;
  const levels=Object.keys(counts);
  const stack=['INFO','DEBUG','WARN','ERROR',...levels.filter(level=>!['INFO','DEBUG','WARN','ERROR'].includes(level))];
  const position=event=>{
    const bounds=event.currentTarget.getBoundingClientRect();
    return Math.max(0,Math.min(buckets.length-1,Math.floor((event.clientX-bounds.left)/bounds.width*buckets.length)));
  }
  const at=index=>from+index*step;
  const stamp=value=>to-from<mins*5?time(value).slice(0,8):to-from>86400000?date(value).slice(5)+' '+tick(value):tick(value);
  const active=hover!=null&&buckets[hover];
  const left=Math.min(drag,hover),right=Math.max(drag,hover);
  return <section className="timeline">
    <div className="chart-title">
      <strong><IconChartHistogram/>日志分布</strong>
      <div className="legend">{levels.map(level=><button key={level} onClick={()=>toggle(level)} aria-pressed={selected.includes(level)} className={selected.length&&!selected.includes(level)?'dim':''}>
        <i className={'dot '+level}/>{level}<span>{fmt(counts[level])}</span></button>)}</div>
      <label className="unit">{size?size+' 分钟':'自动'}<IconChevronDown/>
        <select aria-label="时间粒度" value={size} onChange={event=>setSize(+event.target.value)}>
          <option value="0">自动</option>{[1,5,15,30].map(value=><option key={value} value={value} disabled={(to-from)/mins/value>400}>{value} 分钟</option>)}
        </select>
      </label>
      <Button icon={fold?IconChevronDown:IconChevronUp} label={fold?'展开时间图':'收起时间图'} onClick={()=>collapse(!fold)}/>
    </div>
    {!fold&&<div className="plot">
      {[0,.5,1].map(part=><div key={part} className="gridline" style={{top:part*100+'%'}}><span>{fmt(Math.round(scale*(1-part)))}</span></div>)}
      <div className="bars" onPointerDown={event=>{event.currentTarget.setPointerCapture(event.pointerId);point(position(event));start(position(event))}}
        onPointerMove={event=>point(position(event))} onPointerLeave={()=>point(null)} onPointerCancel={()=>start(null)}
        onPointerUp={event=>{
          if(drag==null)return;
          const end=position(event);
          choose([at(Math.min(drag,end)),Math.min(to,at(Math.max(drag,end)+1))]);start(null);point(null);
        }}>
        {buckets.map((bin,index)=><div key={index} className={'bar '+(index===hover||drag!=null&&index>=left&&index<=right?'over':'')}>
          {stack.map(level=>bin[level]?<i key={level} className={'dot '+level} style={{height:bin[level]/scale*100+'%'}}/>:null)}
        </div>)}
        {active&&<div className={'hint '+(hover>buckets.length/2?'reverse':'')} style={{left:(hover+.5)/buckets.length*100+'%'}}>
          <b>{stamp(at(hover))} – {stamp(Math.min(to,at(hover+1)))}</b>
          {levels.map(level=><div key={level}><i className={'dot '+level}/>{level}<b>{active[level]||0}</b></div>)}<small>点击或拖选时间段</small>
        </div>}
      </div>
      <div className="ticks">{Array.from({length:9},(_,index)=><span key={index}>{stamp(from+(to-from)*index/8)}</span>)}</div>
    </div>}
  </section>
}

const messageKey=row=>row.message.replace(/\b[a-f0-9]{8}-[a-f0-9-]{27}\b/gi,'<id>').replace(/\d{4,}/g,'<…>');
export function Clusters({rows,open,inspect}){
  const [chosen,select]=useState('');
  const groups=useMemo(()=>{
    const byKey=new Map();
    for(const row of rows){
      const key=row.service+' · '+messageKey(row);
      if(!byKey.has(key))byKey.set(key,[]);
      byKey.get(key).push(row);
    }
    return [...byKey].sort((first,second)=>second[1].length-first[1].length);
  },[rows]);
  if(!groups.length)return <div className="empty">当前范围内没有错误日志</div>;
  const [key,items]=groups.find(([name])=>name===chosen)||groups[0];
  const record=items[0];
  const times=items.map(row=>row.ts).filter(value=>value!=null);
  const max=Math.max(...times),min=Math.min(...times);
  const buckets=Array(42).fill(0);
  times.forEach(value=>buckets[Math.floor((value-min)/Math.max(max-min,1)*41)]++);
  return <div className="clusters">
    <section className="group-list">
      <header><strong>异常模式</strong><small>{groups.length} 组 · {fmt(rows.length)} 条</small></header>
      {groups.map(([name,list])=><button key={name} className={name===key?'chosen':''} onClick={()=>select(name)}>
        <span><IconAlertCircle/>{list[0].service}<b>{fmt(list.length)}</b></span>
        <strong>{messageKey(list[0])}</strong>
        <div className="meter"><i style={{width:list.length/groups[0][1].length*100+'%'}}/></div>
      </button>)}
    </section>
    <section className="evidence">
      <header><Level level="ERROR"/>{record.service}<button className="outline" onClick={()=>open(items)}>查看全部记录<IconArrowUpRight/></button></header>
      <h2>{messageKey(record)}</h2>
      <div className="metrics">{[['出现次数',fmt(items.length)],['异常占比',(items.length/rows.length*100).toFixed(1)+'%'],['关联请求',new Set(items.map(row=>row.trace).filter(Boolean)).size]].map(([label,value])=><div key={label}>{label}<b>{value}</b></div>)}</div>
      {times.length>0&&<><h4>出现趋势</h4><div className="trend">{buckets.map((count,index)=><i key={index} title={count+' 条'} style={{height:count/Math.max(...buckets)*100+'%'}}/>)}</div>
      <div className="between"><small>{time(min).slice(0,8)}</small><small>{time(max).slice(0,8)}</small></div></>}
      <h4>日志样本</h4>
      {items.slice(0,12).map(row=><button key={row.id} className="sample" onClick={()=>inspect(row)}>
        <time>{row.ts!=null&&time(row.ts)}</time><span>{row.trace||row.file}</span><b>{duration(row.ms)}</b><IconChevronRight/></button>)}
    </section>
  </div>
}

export function Inspector({row,all,active,save,notes,note,close,inspect,tab,setTab,filter,column,copy,step}){
  const [radius,extend]=useState(3);
  const records=useMemo(()=>all.filter(item=>item.file===row.file).sort((first,second)=>first.line-second.line),[all,row.file]);
  const index=records.indexOf(row);
  const linked=useMemo(()=>row.trace?all.filter(item=>row.trace===item.trace).sort((first,second)=>first.ts-second.ts):[],[row.trace,all]);
  const timed=linked.filter(item=>item.ts!=null);
  const first=Math.min(...timed.map(item=>item.ts-(item.ms||0)));
  const last=Math.max(...timed.map(item=>item.ts));
  const fields=[['服务','service'],['级别','level'],['Trace ID','trace'],['耗时 (ms)','ms'],['来源','file'],['请求','route'],['状态码','status']].filter(([,name])=>row[name]!=null);
  const current=tab==='同请求'&&!row.trace?'详情':tab;
  return <aside className="inspector">
    <header><h3>日志详情</h3>
      {step&&<><Button label="上一条" icon={IconChevronUp} onClick={()=>step(-1)}/><Button label="下一条" icon={IconChevronDown} onClick={()=>step(1)}/><em/></>}
      <Bookmark active={active} toggle={save}/>
      <Button label="复制原文" icon={IconCopy} onClick={()=>copy(raw(row))}/>
      <Button label="关闭详情" icon={IconX} onClick={close}/>
    </header>
    <section className="summary">
      <div><Level level={row.level}/><span>{row.service}</span><time>{row.ts!=null&&time(row.ts)}</time></div>
      <h3>{row.message}</h3>
      <small>{row.file} · 第 {row.line} 行</small>
    </section>
    <nav className="tabs">{['详情','字段','上下文',...(row.trace?['同请求']:[])].map(name=><button key={name} className={current===name?'on':''} onClick={()=>setTab(name)}>{name}{name==='同请求'&&<small>{linked.length}</small>}</button>)}</nav>
    <div className="details">
      {current==='详情'&&<>
        {row.trace&&<button className="link-box" onClick={()=>setTab('同请求')}>Trace ID <b>{row.trace}</b><span>同请求</span><IconArrowRight/></button>}
        {fields.filter(([,name])=>['ms','route','status'].includes(name)).map(([label,name])=><div key={name} className="pair"><small>{label}</small><code>{row[name]}</code></div>)}
        <h4>完整原文<Button label="复制" icon={IconCopy} onClick={()=>copy(raw(row))}/></h4><pre>{raw(row)}</pre>
        {active&&<><h4>书签备注</h4><textarea value={notes||''} placeholder="记录排查线索…" onChange={event=>note(event.target.value)}/></>}
      </>}
      {current==='字段'&&fields.map(([label,name])=><div className="field" key={name}>
        <small>{label}</small><code>{row[name]}</code>
        <Button icon={IconFilter} label={'筛选 '+label} onClick={()=>filter(name,row[name])}/>
        <Button icon={IconColumns} label={'显示列 '+label} onClick={()=>column(name)}/>
        <Button icon={IconCopy} label={'复制 '+label} onClick={()=>copy(String(row[name]))}/>
      </div>)}
      {current==='同请求'&&<>
        <div className="between"><b>{row.trace}</b><small>跨来源 · {linked.length} 条</small></div>
        {timed.length>0&&<div className="scale"><small>0 ms</small><small>{duration(last-first)}</small></div>}
        {linked.map(item=><button key={item.id} className={'span-row '+(row===item?'focus':'')} onClick={()=>inspect(item,'详情')}>
          <div className="between"><b>{item.service}</b><code>{duration(item.ms)}</code></div>
          {item.ts!=null&&<div className="track"><i className={'dot '+item.level} style={{left:100*(item.ts-(item.ms||0)-first)/(last-first||1)+'%',width:100*(item.ms||0)/(last-first||1)+'%'}}/></div>}
          <p>{item.message}</p></button>)}
        <small>时间条按结束时间和耗时绘制，重叠区间不重复计时。</small>
      </>}
      {current==='上下文'&&<>
        <div className="between"><small>{row.file}</small><select aria-label="上下文范围" value={radius} onChange={event=>extend(+event.target.value)}>{[3,10,30,100].map(value=><option key={value} value={value}>前后各 {value} 条</option>)}</select></div>
        {records.slice(Math.max(0,index-radius),index+radius+1).map(item=><button key={item.id} className={'context '+(item===row?'focus':'')} ref={node=>{if(node&&item===row)node.scrollIntoView({block:'nearest'})}} onClick={()=>inspect(item,'上下文')}>
          <small>{item.line}</small><code>{raw(item)}</code></button>)}
      </>}
    </div>
  </aside>
}

export function Choice({checked,children,onClick}){
  return <button className="choice" aria-pressed={checked} onClick={onClick}><i>{checked&&<IconCheck/>}</i>{children}</button>
}
