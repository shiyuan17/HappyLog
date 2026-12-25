import {useMemo,useState} from 'react';
import {IconArrowRight,IconArrowLeft,IconChevronRight,IconInfoCircle,IconDownload,IconArrowUpRight,IconLayersSubtract,IconClock,IconChartHistogram} from '@tabler/icons-react';
import {Level,Modal} from './Panels';
import {formatNumber as fmt,raw,time,duration} from './data';
import './dedup.css';

export function previewRows(rows){
  return rows.map(row=>{
    if(row.service!=='auth-service'||row.level!=='INFO')return row;
    const message=`身份校验通过  trace_id=${row.trace}  cost=${row.ms}ms`;
    return {...row,message,raw:`${time(row.ts)} INFO [auth-service] ${message}`};
  });
}

function template(message){
  return message.replace(/^\[?(?:\d{4}-\d\d-\d\d[T ])?\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)?\]?\s+/,'')
    .replace(/\b((?:trace(?:[_-]?id)?|request[_-]?id|span(?:[_-]?id)?)\s*[:=]\s*["']?)[\w.-]+/gi,'$1<*>')
    .replace(/((?:\b(?:duration|elapsed|took)(?:_?ms)?\b|耗时)\s*[:=]?\s*)\d+(?:\.\d+)?(?:ms|s|us|µs|ns|毫秒|秒)?|(\bcost\b\s*[:=]?\s*)\d+(?:\.\d+)?(?:ms|s|us|µs|ns|毫秒|秒)/gi,'$1$2<*>');
}
const percent=(count,total)=>`${(total?100*count/total:0).toFixed(1)}%`;
const clock=stamp=>stamp==null?'—':time(stamp);
const size=32;

function collect(rows,exact){
  const groups=new Map();
  for(const row of rows){
    const message=exact?row.message:template(row.message);
    const key=JSON.stringify([row.service,row.level,row.kind,row.route,row.status,row.diagnostics,message]);
    if(!groups.has(key))groups.set(key,{key,message,members:[],sample:row});
    groups.get(key).members.push(row);
  }
  return [...groups.values()].sort((left,right)=>right.members.length-left.members.length);
}

function Trend({members,domain,choose}){
  const buckets=Array(60).fill(0);
  const [start,end]=domain;
  const width=(end-start)/buckets.length;
  for(const row of members)if(row.ts!=null)buckets[Math.min(59,Math.floor((row.ts-start)/width))]++;
  const max=Math.max(...buckets,1);
  return <div className="dd-trend">
    <div><IconChartHistogram/>出现趋势<small>点击柱形筛选时段</small></div>
    <div className="dd-bars">{buckets.map((count,index)=>{
      const from=start+index*width;
      const title=`${time(from).slice(0,8)} – ${time(from+width).slice(0,8)} · ${count} 次`;
      return <button key={index} title={title} aria-label={title} disabled={!count} onClick={()=>choose([from,from+width])}>
        <span style={{height:`${100*count/max}%`}}/>
      </button>
    })}</div>
    <div>{[0,1,2,3,4].map(index=><time key={index}>{time(start+(end-start)*index/4).slice(0,end-start<600000?8:5)}</time>)}</div>
  </div>;
}

function Pager({page,setPage,total}){
  return <div className="dd-pager">
    <span>{fmt(page*size+1)}–{fmt(Math.min(total,(page+1)*size))} / {fmt(total)}</span>
    <button aria-label="上一页" disabled={!page} onClick={()=>setPage(page-1)}><IconArrowLeft/></button>
    <button aria-label="下一页" disabled={(page+1)*size>=total} onClick={()=>setPage(page+1)}><IconArrowRight/></button>
  </div>;
}

function Detail({group,total,inspect,domain,choose,back}){
  const {members,sample,message}=group;
  const [page,setPage]=useState(0);
  const requests=new Set(members.map(row=>row.trace).filter(Boolean)).size;
  const first=members.findLast(row=>row.ts!=null);
  return <section className="dd-detail">
    <button className="dd-back" onClick={back}><IconArrowLeft/>全部分组</button>
    <div className="dd-meta"><Level level={sample.level}/>{sample.service}<small>{fmt(members.length)} 次 · 占比 {percent(members.length,total)} · {fmt(requests)} 个请求</small></div>
    <h3>{message.split('<*>').map((part,index)=><span key={index}>{index>0&&<b>{'<*>'}</b>}{part}</span>)}</h3>
    {sample.diagnostics?.length>0&&<small>{sample.diagnostics.join(' · ')}</small>}
    {first&&<><div className="dd-time"><IconClock/>首次 {clock(first.ts)}<span/>末次 {clock(sample.ts)}</div>
      <Trend members={members} domain={domain} choose={choose}/></>}
    <div className="dd-subhead">原始记录<small>{fmt(members.length)} 条</small><Pager page={page} setPage={setPage} total={members.length}/></div>
    <div className="dd-row dd-head"><span/>时间<span>Trace ID</span><span>来源</span><span>耗时</span></div>
    <div key={page} className="dd-events">{members.slice(page*size,(page+1)*size).map((row,index)=>
      <details key={row.id} open={index===0}>
        <summary className="dd-row"><IconChevronRight/>{clock(row.ts)}<span>{row.trace||'—'}</span><span title={row.file}>{row.file}:{row.line}</span><span>{duration(row.ms)}</span></summary>
        <div className="dd-original"><pre>{raw(row)}</pre><button onClick={()=>inspect(row)}>查看详情与上下文<IconArrowUpRight/></button></div>
      </details>)}</div>
  </section>;
}

function Results({groups,rows,domain,choose,inspect,clear}){
  const [selected,select]=useState(null);
  const [page,setPage]=useState(0);
  const [repeatOnly,toggle]=useState(false);
  const visible=repeatOnly?groups.filter(group=>group.members.length>1):groups;
  const current=visible.find(group=>group.key===selected)||visible[page*size];
  return <div className={'dd-panels'+(selected?' dd-selected':'')}>
    <section className="dd-list">
      <div className="dd-subhead">消息分组<small>{fmt(visible.length)} 组</small>
        <label><input type="checkbox" checked={repeatOnly} onChange={()=>{toggle(!repeatOnly);select(null);setPage(0)}}/>仅看重复</label>
      </div>
      <div className="dd-items" key={page}>
        {visible.slice(page*size,(page+1)*size).map(group=>{
          const {sample,members,message}=group;
          return <button key={group.key} aria-pressed={group===current} onClick={()=>select(group.key)}>
            <div><Level level={sample.level}/>{sample.service}<strong>{fmt(members.length)} 次</strong></div>
            <div><span title={message}>{message}</span><small>{percent(members.length,rows.length)}</small></div>
          </button>
        })}
        {!current&&<div className="dd-empty">{repeatOnly?'没有重复的消息':'没有符合条件的日志'}<button onClick={repeatOnly?()=>toggle(false):clear}>{repeatOnly?'查看全部分组':'清空筛选'}</button></div>}
      </div>
      {visible.length>size&&<Pager page={page} setPage={next=>{select(null);setPage(next)}} total={visible.length}/>}
    </section>
    {current&&<Detail key={current.key} group={current} total={rows.length} domain={domain} choose={choose} inspect={inspect} back={()=>select(null)}/>}
  </div>;
}

export function Dedup({rows,domain,choose,inspect,clear}){
  const [exact,change]=useState(false);
  const [rules,explain]=useState(false);
  const groups=useMemo(()=>collect(rows,exact),[rows,exact]);
  const folded=rows.length-groups.length;
  function download(){
    const data=groups.map(({sample,message,members})=>({level:sample.level,service:sample.service,message,route:sample.route,status:sample.status,diagnostics:sample.diagnostics,count:members.length,first:members.findLast(row=>row.ts!=null)?.ts,last:sample.ts}));
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
    link.download='HappyLog-groups.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  }
  return <div className="dd">
    <div className="dd-tools">
      <div>{['按模板去重','消息完全相同'].map((label,index)=><button key={label} aria-pressed={exact===!!index} onClick={()=>change(!!index)}>{label}</button>)}</div>
      <button onClick={()=>explain(true)} aria-label="去重规则"><IconInfoCircle/><span>去重规则</span></button>
      <button disabled={!rows.length} onClick={download} aria-label="导出分组"><IconDownload/><span>导出分组</span></button>
    </div>
    <div className="dd-summary" role="status">
      <IconLayersSubtract/><span>原始日志 <strong>{fmt(rows.length)}</strong> 条</span><IconArrowRight/>
      <span>去重后 <strong>{fmt(groups.length)}</strong> 组</span>
      <span>已折叠 {fmt(folded)} 条 <b>{percent(folded,rows.length)}</b></span>
    </div>
    <Results key={JSON.stringify([exact,domain,rows.length,rows[0]?.id,rows.at(-1)?.id])} {...{groups,rows,domain,choose,inspect,clear}}/>
    {rules&&<Modal title="去重规则" onClose={()=>explain(false)}>
      <p>按模板去重：忽略行首时间、链路 ID 和耗时，使用 {'<*>'} 标记动态值。</p>
      <p>消息完全相同：比较解析后的消息，不忽略消息内部的动态值。</p>
      <p>两种模式都区分服务、级别和已识别的诊断字段。不同来源可合并，原始日志不会被删除。</p>
    </Modal>}
  </div>;
}
