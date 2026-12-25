import React,{useState,useEffect} from 'react'
import {Panel,copyToClipboard} from './Tools'
import {HIGHLIGHT_COLORS} from './tokens'
import {initial} from './Search'
import {baseLayouts} from './Reading'
import {useT} from './i18n'

const names=['系统启动失败','登录异常','接口超时','数据库异常','服务通信异常','版本升级验证']
const patterns=[
  'ERROR|FATAL|Exception|Caused by|Address already in use|端口冲突|启动失败',
  '登录失败|认证异常|login failed|unauthorized|forbidden|authentication failed|401|403',
  'timeout|timed out|超时|5[0-9]{2} ',
  'slow query|慢 SQL|死锁|deadlock|pool exhausted|连接池耗尽|too many connections',
  'connection refused|连接拒绝|连接超时|服务不可用|connect timeout|unavailable',
  'ERROR|FATAL|Exception|失败|升级|upgrade'
]
const builtins=names.map((name,scene)=>({scene,name,highlight:true,layout:scene===1||scene===2?'http':'general',threshold:scene===2?1000:500}))
function portable(item){
  if(!Number.isInteger(item.scene)||!names[item.scene]||!['http','general'].includes(item.layout)||
    typeof item.highlight!=='boolean'||!Number.isInteger(item.threshold)||item.threshold<0||item.threshold>86400000)throw Error('模板参数无效')
  return {version:1,scene:item.scene,layout:item.layout,threshold:item.threshold,highlight:item.highlight}
}
function load(){
  try{return JSON.parse(localStorage.opsScenarios||'[]').filter(item=>portable(item)&&typeof item.name==='string')}catch{return []}
}
function expression({scene,threshold}){
  const base='raw =~ "(?i)('+patterns[scene]+')"'
  if(scene===2)return base+' OR (status >= 500 AND status < 600) OR duration >= '+threshold+'ms'
  if(scene===3)return base+' OR ((kind = "sql" OR raw ICONTAINS "sql") AND duration >= '+threshold+'ms)'
  if(scene===5)return ''
  return base
}
export default function Scenarios({saved,apply,close,canParse}){
  const [custom,store]=useState(load)
  const [draft,edit]=useState(builtins[0])
  const [rules,list]=useState([])
  const [data,write]=useState('')
  const [error,warn]=useState('')
  const t=useT()
  useEffect(()=>{window.__TAURI__.core.invoke('list_rule_templates').then(items=>list(items||[])).catch(()=>{})},[])
  const change=patch=>{edit({...draft,...patch});warn('');write('')}
  function save(copy){
    try{
      const name=draft.name.trim()+(copy?' · 副本 '+(custom.length+1):'')
      if(!name||names.includes(name))throw Error('请更改名称或复制内置模板')
      const item={...portable(draft),name,parser:draft.parser,query:draft.query}
      const next=[...custom.filter(entry=>entry.name!==name),item]
      localStorage.opsScenarios=JSON.stringify(next)
      store(next);edit(item);warn('已保存')
    }catch(reason){warn(String(reason))}
  }
  async function run(){
    try{
      const {scene,layout,highlight}=portable(draft)
      const parser=rules.find(item=>item.name===draft.parser)
      const extra=saved.find(item=>item.name===draft.query)
      if(draft.parser&&(!parser||!canParse)||draft.query&&!extra)throw Error('请重新选择本地解析模板或收藏查询')
      const query={...initial,...extra?.query}
      query.expression=[query.expression,expression(draft)].filter(Boolean).map(part=>'('+part+')').join(' AND ')
      query.rolling=null
      await apply({query,parser,layout,compare:scene===5,order:baseLayouts[layout],
        highlights:highlight?[{enabled:true,text:patterns[scene],regex:true,sensitive:false,color:HIGHLIGHT_COLORS[0]}]:[]})
    }catch(reason){warn(String(reason))}
  }
  function transfer(importing){
    try{
      if(!importing){
        const json=JSON.stringify(portable(draft),null,2)
        write(json);copyToClipboard(json).catch(()=>{})
      }else{
        const value=JSON.parse(data)
        if(value.version!==1)throw Error('不支持的模板版本')
        edit({...portable(value),name:names[value.scene]+' · 导入'})
        write('')
      }
      warn('')
    }catch(reason){warn(String(reason))}
  }
  return <Panel wide title={t('排障模板')} close={close}><div className="ops-form">
    <div className="ops-inline">{[...builtins,...custom].map(item=><button key={item.name} aria-pressed={draft.name===item.name} onClick={()=>{edit(item);write('');warn('')}}>{t(item.name)}</button>)}</div>
    <p>{patterns[draft.scene]}{draft.scene===5?' · 保留全部样本并打开对比，核对升级前后失败率、耗时和异常模式。':''}</p>
    <div className="ops-inline">
      <input aria-label="模板名称" value={draft.name} maxLength={80} onChange={event=>change({name:event.target.value})}/>
      <select aria-label="表格布局" value={draft.layout} onChange={event=>change({layout:event.target.value})}><option value="general">通用</option><option value="http">HTTP</option></select>
      {[2,3].includes(draft.scene)&&<label>慢调用 ms <input type="number" min="0" value={draft.threshold} onChange={event=>change({threshold:Number(event.target.value)})}/></label>}
      <label><input type="checkbox" checked={draft.highlight} onChange={()=>change({highlight:!draft.highlight})}/>高亮</label>
    </div>
    <div className="ops-inline">{[['query','叠加收藏查询',saved],['parser','应用解析模板（仅单个静态来源）',rules]].map(([key,label,items])=>
      <label key={key}>{label} <select disabled={key==='parser'&&!canParse} value={draft[key]||''} onChange={event=>change({[key]:event.target.value})}>
        <option value="">不使用</option>{items.map(item=><option key={item.name}>{item.name}</option>)}</select></label>)}</div>
    <p>应用将更新当前查询、高亮和表格。选择解析模板会重新载入并清除该来源书签。</p>
    <div className="ops-inline"><button className="btn primary" onClick={run}>应用场景</button><button onClick={()=>save(false)}>保存编辑</button><button onClick={()=>save(true)}>复制模板</button></div>
    <details><summary>导入 / 导出 JSON</summary><p>只迁移内置规则编号、阈值、布局和高亮开关，不迁移名称、本地收藏、解析模板或日志。</p>
      <textarea aria-label="模板 JSON" rows={7} value={data} onChange={event=>write(event.target.value)}/>
      <div className="ops-inline"><button onClick={()=>transfer(false)}>导出 JSON</button><button onClick={()=>transfer(true)}>导入 JSON</button></div>
    </details>
    {error&&<p role="status">{error}</p>}
  </div></Panel>
}
