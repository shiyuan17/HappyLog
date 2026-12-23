import React,{useEffect,useState} from 'react'
const palette=['mint','blue','amber','purple','red','debug']
const color=name=>'var(--'+palette[Array.from(name).reduce((sum,char)=>(sum*31+char.codePointAt(0))>>>0,0)%palette.length]+')'
function Evidence({node,files,Proof,rows}){
  const [record,set]=useState(rows.find(row=>row.id===node.id&&row.line===node.line))
  useEffect(()=>{
    if(record)return
    let valid=true
    async function fetch(){
      try{
        const records=await window.__TAURI__.core.invoke('context',{id:node.id,line:node.line,radius:2})
        if(valid)set(records?.find(row=>row.line===node.line))
      }catch{}
    }
    fetch()
    return ()=>{valid=false}
  },[])
  return <Proof event={record??{...node,raw:node.message,fields:{}}} files={files}/>
}
export default function Waterfall({summary,files,rows,Proof,compact}){
  const [zoom,scale]=useState(1)
  const [selected,pick]=useState(null)
  const [service,filter]=useState('')
  const [min,slow]=useState('')
  const [collapsed,fold]=useState({})
  const {tree,from,until}=summary
  const span=Math.max(until-from,1)
  const services=[...new Set(tree.map(node=>node.service||'未知'))]
  let hidden=-1
  const node=tree[selected]
  return <section className={compact?"waterfall compact-trace":"waterfall"}>
    <div className="lineup">
      <button onClick={()=>scale(Math.min(8,zoom*2))}>放大 +</button><button onClick={()=>scale(Math.max(.5,zoom/2))}>缩小 -</button>
      <button onClick={()=>scale(1)}>重置 100%</button><small>{zoom*100}%</small>
      <label>慢 Span ≥ <input type="number" min="0" value={min} onChange={event=>slow(event.target.value)}/> ms</label>
    </div>
    <div className="service-key">{services.map(name=><button key={name} aria-pressed={service===name} style={{color:color(name)}} onClick={()=>filter(service===name?'':name)}>● {name}</button>)}</div>
    {summary.tree_truncated&&<small>仅展示前 2000 个节点</small>}
    <div className="water-scroll"><div style={{width:compact?'100%':zoom*100+'%',minWidth:compact?0:540}}>
      <div className="water-row"><span>服务 / 操作</span><small>{(compact?[0,.5,1]:[0,.25,.5,.75,1]).map(step=><span key={step}>{+(step*span/1000).toFixed(2)}</span>)}</small><span>{compact?'耗时':'总耗时 / 自耗时'}</span></div>
      {tree.map((node,index)=>{
        if(index<hidden)return null
        const name=node.service||'未知'
        if(!compact&&(service&&service!==name||min&&node.ms<Number(min)))return null
        if(collapsed[index]){
          hidden=index+1
          while(hidden<tree.length&&tree[hidden].depth>node.depth)hidden++
        }
        const toggle=()=>pick(index===selected?null:index)
        return <div key={index} data-depth={node.depth} aria-current={selected===index}>
          <div className="water-row">
            <div style={{paddingLeft:Math.min(node.depth,8)*14}}>
              {node.has_children&&<button aria-expanded={!collapsed[index]} aria-label={(collapsed[index]?'展开':'折叠')+name} onClick={()=>fold({...collapsed,[index]:!collapsed[index]})}>{collapsed[index]?'▸ '+(hidden-index-1):'▾'}</button>}
              <button onClick={toggle} title={node.message}>{compact?node.message||node.kind||name:name+' · '+(node.kind||node.message)}</button>
            </div>
            <button className="track" onClick={toggle}>{node.start!=null&&<i style={{background:color(name),left:(node.start-from)*100/span+'%',width:(node.ms||0)*100000/span+'%'}}/>}</button>
            <button onClick={toggle}>{node.ms??'—'} ms{!compact&&' · 自耗时 '+node.self_ms+' ms'}
              {node.clock_skew&&<strong>时钟倒挂</strong>}{node.cycle?'环路':node.orphan?'父调用缺失':node.multiple_parents?'父调用不唯一':''}</button>
          </div>

        </div>
      })}
    </div></div>
    <small>全部来源 · 不受列表筛选限制</small>
    {node&&<article><strong>{node.service} · {node.ms??'—'} ms</strong>
      {node.start!=null&&<p>{new Date(node.start/1000).toISOString()}{node.ms!=null&&' → '+new Date(node.start/1000+node.ms).toISOString()}</p>}
      <Evidence key={selected} {...{node,files,rows,Proof}}/></article>}
  </section>
}
