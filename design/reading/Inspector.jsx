import {useState, useEffect, useRef} from 'react'
import {
  IconX, IconMaximize, IconMinimize, IconCopy, IconBraces, IconBookmark, IconBookmarkFilled,
  IconDots, IconChevronRight, IconChevronDown, IconPlus, IconMinus, IconColumns3, IconAlertCircle,
  IconFileText, IconInfoCircle, IconDatabase, IconArrowRight, IconRoute, IconClock
} from '@tabler/icons-react'
import {display, elapsed, clock, files, fileRows, statusTone, spansFor, valueOf, number} from './sample'

export function Tool({title, children, ...props}) {
  return <button className="icon" aria-label={title} title={title} {...props}>{children}</button>
}

const fields = [
  ['time','timestamp'], ['level','level'], ['service','service'], ['trace','trace_id'],
  ['method','method'], ['path','path'], ['status','status'], ['ms','duration_ms'],
  ['ip','client_ip'], ['size','bytes']
]
export function Status({code}) {
  return code ? <span className={'status ' + statusTone(code)}>{code}</span> : <span className="dim">—</span>
}
function Field({name, children, value, field, actions}) {
  return <div className="field">
    <dt>{name}</dt><dd>{children ?? value}</dd>
    {field && <Tool title={'操作 ' + name} onClick={event=>actions(event, field)}><IconDots/></Tool>}
  </div>
}
function Fields({row, actions}) {
  return <div className="fields">
    <div className={'message-title ' + row.level}>{row.level==='ERROR'&&<IconAlertCircle/>}{row.message}</div>
    <dl>{fields.map(([key, name]) => {
      if (valueOf(row, key) == null) return null
      return <Field key={key} name={name} field={key} actions={actions}>
        {key==='time' ? row.json.ts : key==='status' ? <Status code={row.status}/> :
          <span className={key==='level'?row.level:key==='trace'?'accent':''}>{valueOf(row,key)}</span>}
      </Field>
    })}</dl>
    {row.user&&<details open>
      <summary><IconChevronRight/>user <small>{'{2}'}</small></summary>
      <dl>{Object.entries(row.user).map(([key,value])=><Field key={key} name={key} value={value} field={'user.'+key} actions={actions}/>)}</dl>
    </details>}
    {row.tags&&<details>
      <summary><IconChevronRight/>tags <small>[{row.tags.length}]</small></summary>
      <dl>{row.tags.map((tag,index)=><Field key={index} name={'['+index+']'} value={tag}/>)}</dl>
    </details>}
  </div>
}
export function FieldMenu({row, field, copy, filter, toggleColumn, columns}) {
  const value = valueOf(row,field)
  return <>
    <h4 title={String(value)}>{field} · {String(value)}</h4>
    <button onClick={()=>copy(String(value))}><IconCopy/>复制值</button>
    <button onClick={()=>filter(field, value)}><IconPlus/>仅看此值</button>
    <button onClick={()=>filter(field, value, true)}><IconMinus/>排除此值</button>
    <hr/>
    <button onClick={()=>toggleColumn(field)}><IconColumns3/>{columns.includes(field)?'隐藏此列':'加入表格'}</button>
  </>
}
function Raw({row}) {
  const [format, setFormat] = useState(true)
  if (row.source===2) return <pre className="code">{row.raw}</pre>
  const text = format ? JSON.stringify(row.json,null,2) : row.raw
  return <>
    <div className="format"><span>JSON</span><button aria-pressed={format} onClick={()=>setFormat(!format)}>{format?'切换为单行':'格式化'}</button></div>
    <pre className="code">{text.split(/("[^"]+"(?=:)|"[^"]*"|\b\d+\b)/g).map((part,index,parts)=>
      <span key={index} className={part.startsWith('"')?(parts[index+1]?.startsWith(':')?'accent':'string'):/^\d+$/.test(part)?'number':''}>{part}</span>
    )}</pre>
  </>
}
function Context({row, results, select}) {
  const around = fileRows[row.source].slice(Math.max(0,row.line-5),row.line+4)
  return <div className="around">
    <small>原文件顺序 · {files[row.source]}</small>
    {around.map(item=><button key={item.id} disabled={!results.has(item.id)} onClick={()=>select(item)} aria-pressed={item.id===row.id}>
      <span className="dim">#{item.line}</span>
      <span>{clock(item.time)}</span>
      <span className={'context-level '+item.level}>{results.has(item.id)?item.level:'已过滤'}</span>
      <strong>{display(item,'request')}</strong>
    </button>)}
  </div>
}
function Waterfall({row, copy}) {
  const nodes = spansFor(row)
  const root = nodes[0]
  const total = root.ms
  const [selected,setSelected] = useState(nodes.length>1 && row.id===root.id && row.level==='ERROR' ? nodes.length-1 : nodes.findIndex(node=>node.id===row.id))
  const active = nodes[selected]
  const [folded, setFolded] = useState(false)
  const [hideSql, setHideSql] = useState(false)
  const hasChild = nodes.length>1
  const barColor = (node,index)=>index===0?'blue':node.level==='ERROR'?'red':['green','purple','cyan','gold','blue'][index-1]
  return <div className="waterfall">
    <div className="trace-title">
      <div className="trace-request"><b>{root.method}</b><strong>{root.path}</strong></div>
      <div className="trace-meta"><Status code={root.status}/><span className="divider"/><IconClock/>{elapsed(total)}<span className="divider"/>{nodes.length} 个调用</div>
      <div className="trace-id">Trace ID <code>{row.trace}</code><Tool title="复制 Trace ID" onClick={()=>copy(row.trace)}><IconCopy/></Tool></div>
    </div>
    <div className="water-chart">
      <div className="span-row scale"><span>调用</span><div className="ticks">{[0,0.5,1].map(ratio=><span key={ratio}>{number(Math.round(total*ratio))}</span>)}</div><span>耗时 (ms)</span></div>
      {nodes.map((node,index)=>{
        if ((folded && index>0) || (hideSql && node.depth===2)) return null
        const fold = index===0 ? folded : hideSql
        const toggle = index===0 ? setFolded : setHideSql
        const color = barColor(node,index)
        return <div key={node.id} className={'span-row timed color-'+color+(index===selected?' inspected':'')}>
          <div className={'branch depth-'+node.depth}>
            {hasChild&&(index===0||index===2) ? <Tool title={(fold?'展开':'折叠')+node.title} onClick={()=>{
              toggle(!fold)
              if(!fold&&(index===0||selected===3))setSelected(index)
            }}>{fold?<IconChevronRight/>:<IconChevronDown/>}</Tool>:<i/>}
            <button onClick={()=>setSelected(index)}>{node.title}</button>
          </div>
          <button className="span-track" aria-label={node.title+' · '+elapsed(node.ms)} title={`${node.title} · +${node.start} ms · ${elapsed(node.ms)}`} onClick={()=>setSelected(index)}>
            <span style={{left:(100*node.start/total)+'%',width:(100*node.ms/total)+'%'}}/>
          </button>
          <button className="span-value" onClick={()=>setSelected(index)}>{number(node.ms)}</button>
        </div>
      })}
      <div className="scope"><IconInfoCircle/>{hasChild?'全部来源 · 不受列表筛选限制':'未找到其他关联记录'}</div>
    </div>
    <section className="span-detail">
      <div className={'span-name color-'+barColor(active,selected)}>
        <span className="service-icon">{active.source===2?<IconDatabase/>:<IconRoute/>}</span>
        <strong>{active.title}</strong><span className="dim">{active.service}</span>
        <span className="spacer"/><code>{elapsed(active.ms)}</code>
      </div>
      <div className="interval">{clock(active.time-active.ms)}<IconArrowRight/>{clock(active.time)}</div>
      <div className={'span-note '+active.level}>{active.level==='ERROR'&&<IconAlertCircle/>}{active.message}</div>
      <div className="span-file"><IconFileText/>{files[active.source]} · 第 {active.line} 行<Tool title="复制调用原文" onClick={()=>copy(active.raw)}><IconCopy/></Tool></div>
    </section>
  </div>
}

export function Inspector({row, tab, setTab, expanded, setExpanded, close, copy, bookmark, marked, actions, results, select}) {
  const body = useRef(null)
  useEffect(()=>{body.current.scrollTop=0},[tab,row.id])
  return <aside aria-label="事件详情" className={expanded?'expanded':''}>
    <div className="detail-header">
      {row.source===2?<IconFileText/>:<IconBraces/>}
      <b>{files[row.source]}</b><span className="line-no">第 {row.line} 行</span>
      <span className="spacer"/>
      <Tool title={marked?'移除书签':'添加书签'} onClick={bookmark}>{marked?<IconBookmarkFilled className="marked"/>:<IconBookmark/>}</Tool>
      <Tool title="复制原文" onClick={()=>copy(row.raw)}><IconCopy/></Tool>
      <Tool title={expanded?'还原大小':'放大详情'} onClick={()=>setExpanded(!expanded)}>{expanded?<IconMinimize/>:<IconMaximize/>}</Tool>
      <Tool title="关闭详情" onClick={close}><IconX/></Tool>
    </div>
    <nav className="detail-tabs">{Object.entries({fields:'字段',raw:'原文',context:'上下文',trace:'同请求'}).map(([id,label])=>
      <button key={id} aria-pressed={tab===id} onClick={()=>setTab(id)}>{label}</button>)}</nav>
    <div className="detail-body" ref={body}>
      {tab==='fields' && <Fields row={row} actions={actions}/>}
      {tab==='raw' && <Raw row={row}/>}
      {tab==='context' && <Context row={row} results={results} select={select}/>}
      {tab==='trace' && <Waterfall key={row.id} row={row} copy={copy}/>}
    </div>
  </aside>
}
