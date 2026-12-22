import { useEffect, useRef } from 'react';
import { IconX, IconBookmark, IconBookmarkFilled, IconCopy, IconChevronUp, IconChevronDown, IconArrowRight, IconFileText, IconArrowLeft } from '@tabler/icons-react';
import { duration, time, date, raw } from './data';
import { Waterfall } from './Chart';

export function Modal({title,close,children,drawer=false,tools}) {
  const ref=useRef();
  useEffect(()=>{
    const dialog=ref.current;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  return <dialog ref={ref} className={drawer?'drawer':''} onCancel={e=>{e.preventDefault();close()}} onClick={e=>{if(e.target===ref.current)close()}}>
    <div className="modal-body"><header><h2>{title}</h2>{tools}<button className="icon" onClick={close} aria-label="关闭"><IconX/></button></header>{children}</div>
  </dialog>
}

export function Level({value}) {
  return <span className={'level '+value}>{value}</span>;
}

export function Highlight({text,query}) {
  if(!query || !text.toLowerCase().includes(query.toLowerCase()))return text;
  const i=text.toLowerCase().indexOf(query.toLowerCase());
  return <>{text.slice(0,i)}<mark>{text.slice(i,i+query.length)}</mark>{text.slice(i+query.length)}</>;
}
export function Message({row,query=''}) {
  const msg=row.message;
  if(query&&msg.toLowerCase().includes(query.toLowerCase()))return <Highlight text={msg} query={query}/>;
  const match=msg.match(/^(GET|POST|PUT|PATCH|DELETE) (\S+) +(\d+ .*)$/);
  if(match)return <><b className={match[1]==='GET'?'mint':'blue'}>{match[1]}</b> {match[2]}　<span className={+match[3][0]<4?'mint':'red'}>{match[3]}</span></>;
  if(row.kind==='sql')return msg.split(/(\b(?:SELECT|UPDATE|INSERT|FROM|INTO|SET|WHERE|AND|ORDER BY|LIMIT)\b)/gi).map((s,i)=>i%2?<span key={i} className="purple">{s}</span>:s);
  return msg;
}

export function Inspect({row,rows,results,tab,setTab,setRow,close,saved,toggleSave,light,notify,filterTrace}){
  const related=rows.filter(r=>r.trace&&r.trace===row.trace).sort((a,b)=>a.ts-b.ts);
  const spans=related.filter(r=>r.ts!=null&&r.ms!=null).sort((a,b)=>(a.ts-a.ms)-(b.ts-b.ms));
  const nearby=rows.filter(r=>r.file===row.file&&Math.abs(r.line-row.line)<=5).sort((a,b)=>a.line-b.line);
  const i=results.indexOf(row);
  const original=raw(row);
  const copy=async value=>{
    try{ await navigator.clipboard.writeText(value); notify('已复制到剪贴板'); }
    catch{notify('请选中文本后手动复制');}
  };
  const props={'时间':row.ts==null?'—':date(row.ts)+' '+time(row.ts),'服务':row.service,'耗时':duration(row.ms),'Trace ID':row.trace,'请求':row.route,'状态码':row.status};
  const isTrace=tab==='同请求';
  const sql=related.filter(r=>r.kind==='sql');
  return <Modal drawer title="日志详情" close={close} tools={<>
    <button title="上一条" className="icon" disabled={i<1} onClick={()=>setRow(results[i-1])}><IconChevronUp/></button>
    <button title="下一条" className="icon" disabled={i<0||i===results.length-1} onClick={()=>setRow(results[i+1])}><IconChevronDown/></button>
    <button className="icon" title={saved?'取消收藏':'收藏记录'} onClick={()=>toggleSave(row.id)}>{saved?<IconBookmarkFilled className="amber"/>:<IconBookmark/>}</button>
    <button title="复制原文" className="icon" onClick={()=>copy(original)}><IconCopy/></button><i className="vline"/>
  </>}>
    <div className="detail-top">
      <div className="inline"><Level value={row.level}/><span className="mono">{row.service}</span><span className="push mono">{duration(row.ms)}</span></div>
      <h3><Message row={row}/></h3>
      <div className="detail-location"><IconFileText size={16}/> {row.file} · 第 {row.line} {row.file.endsWith('evtx')?'条':'行'}</div>
    </div>
    <div className="detail-tabs tabs">{['详情','原文','上下文','同请求'].map(t=><button key={t} disabled={t==='同请求'&&!row.trace} className={tab===t?'active':''} onClick={()=>setTab(t)}>{t}{t==='同请求'&&!!row.trace&&' ('+related.length+')'}</button>)}</div>
    <section className="detail-content" key={tab+row.id}>
      {tab==='详情'&&<>
        <dl>{Object.entries(props).filter(([,v])=>v!=null).map(([key,value])=><div key={key}><dt>{key}</dt><dd>{key==='Trace ID'?<button className="link" onClick={()=>setTab('同请求')}>{value} <IconArrowRight size={15}/></button>:value}</dd></div>)}</dl>
        {sql.length>0&&<><h4>关联 SQL <button className="link" onClick={()=>setTab('同请求')}>查看时间线 <IconArrowRight size={14}/></button></h4>
          {sql.map(s=><div className="code" key={s.id}><div className="code-head"><span className="purple">SQL</span><span className={s.ms>=500?'amber':''}>{duration(s.ms)}</span><button title="复制 SQL" className="icon push" onClick={()=>copy(s.message)}><IconCopy/></button></div><pre><Message row={{...s,message:s.message.replace(/ (FROM|WHERE|SET) /gi,'\n$1 ')}}/></pre></div>)}</>}
      </>}
      {(tab==='原文'||tab==='详情')&&<><h4>原始记录<button title="复制原始记录" className="icon" onClick={()=>copy(original)}><IconCopy/></button></h4><pre className="code">{original}</pre></>}
      {isTrace&&<>
        <h4>调用时间线 <span className="subtle mono">{row.trace}</span></h4>
        {spans.length>0?<Waterfall rows={spans} light={light}/>:<p>当前记录缺少可用的时间区间。</p>}
        <p>包含所有来源中 Trace ID 相同的记录，暂时忽略列表筛选。</p>
        <button className="btn wide" onClick={()=>filterTrace(row.trace)}>在列表查看此请求 <IconArrowRight/></button>
      </>}
      {(tab==='上下文'||isTrace)&&<>
        <h4>{isTrace?'关联事件':'同一文件 · 前后各 5 条'}</h4>
        {(isTrace?related:nearby).map(r=><button key={r.id} className={'context-row '+(r===row?'current':'')} onClick={()=>{setRow(r);if(isTrace)setTab('详情')}}>
          <div className="inline"><span className="mono">{r.ts!=null?time(r.ts):'#'+r.line}</span><Level value={r.level}/>{r.service}</div>
          <div><Message row={r}/></div>
        </button>)}
      </>}
    </section>
  </Modal>
}
