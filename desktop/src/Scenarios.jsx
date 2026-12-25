import React,{useState,useEffect} from 'react'
import {Panel,copyToClipboard} from './Tools'
import {HIGHLIGHT_COLORS} from './tokens'
import {initial} from './Search'
import {baseLayouts} from './Reading'
import {useT} from './i18n'
import {compileRules} from './Highlights'

const invoke=window.__TAURI__.core.invoke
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
function options(item){
  if(!['http','general'].includes(item.layout)||
    typeof item.highlight!=='boolean'||!Number.isInteger(item.threshold)||item.threshold<0||item.threshold>86400000)throw Error('模板参数无效')
  return {layout:item.layout,threshold:item.threshold,highlight:item.highlight}
}
function portable(item){
  if(!Number.isInteger(item.scene)||!names[item.scene])throw Error('模板参数无效')
  return {version:1,scene:item.scene,...options(item)}
}
function customItem(item){
  const {name,customExpression,customHighlight,highlightRegex}=item
  if(item.custom!==true||typeof name!=='string'||!name.trim()||name.length>80||
    typeof customExpression!=='string'||customExpression.length>4096||
    typeof customHighlight!=='string'||customHighlight.length>512||typeof highlightRegex!=='boolean')throw Error('模板参数无效')
  if(highlightRegex&&customHighlight&&!compileRules([{enabled:true,text:customHighlight,regex:true}]).length)throw Error('高亮正则无效')
  return {custom:true,name:name.trim(),customExpression,customHighlight,highlightRegex,...options(item)}
}
async function validate(item){
  const checked=customItem(item)
  const filter=expression(checked)
  if(filter){
    const result=await invoke('validate_expression',{expression:filter})
    if(!result?.ok||result.has_pipeline)throw Error(result?.message||'请输入有效筛选条件，不支持统计管道')
  }
  return checked
}
function load(){
  try{return JSON.parse(localStorage.opsScenarios||'[]').filter(item=>{
    try{return typeof item.name==='string'&&!!(item.custom?customItem(item):portable(item))}catch{return false}
  })}catch{return []}
}
function expression({scene,threshold,custom,customExpression}){
  if(custom){
    const text=customExpression.trim()
    if(!text)return ''
    if(!/[=<>!()"|]|\b(?:AND|OR|NOT|IN|CONTAINS|ICONTAINS|EXISTS)\b/i.test(text))return 'raw ICONTAINS '+JSON.stringify(text)
    return text.replaceAll('{threshold}',threshold)
  }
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
  useEffect(()=>{invoke('list_rule_templates').then(items=>list(items||[])).catch(()=>{})},[])
  const choose=item=>{edit(item);write('');warn('')}
  const change=patch=>{edit({...draft,...patch});warn('');write('')}
  function persist(next){
    localStorage.opsScenarios=JSON.stringify(next)
    store(next)
  }
  function remove(){
    try{
      persist(custom.filter(item=>item.name!==draft.name))
      choose(builtins[0])
    }catch(reason){warn(reason.message)}
  }
  async function save(copy){
    try{
      const name=draft.name.trim()+(copy?' · 副本 '+(custom.length+1):'')
      if(!name||names.includes(name))throw Error('请更改名称或复制内置模板')
      const base=draft.custom?await validate({...draft,name}):portable(draft)
      const item={...base,name,parser:draft.parser,query:draft.query}
      const next=[...custom.filter(entry=>entry.name!==name),item]
      persist(next);choose(item);warn('已保存')
    }catch(reason){warn(reason.message)}
  }
  async function run(){
    try{
      const {scene,layout,highlight}=draft.custom?await validate(draft):portable(draft)
      const parser=rules.find(item=>item.name===draft.parser)
      const extra=saved.find(item=>item.name===draft.query)
      if(draft.parser&&(!parser||!canParse)||draft.query&&!extra)throw Error('请重新选择本地解析模板或收藏查询')
      const query={...initial,...extra?.query}
      const filter=expression(draft)
      query.expression=draft.custom&&!query.expression?filter:[query.expression,filter].filter(Boolean).map(part=>'('+part+')').join(' AND ')
      if(draft.custom)query.manualExpression=query.expression
      query.rolling=null
      const text=draft.custom?draft.customHighlight:patterns[scene]
      await apply({query,parser,layout,compare:scene===5,order:baseLayouts[layout],
        highlights:highlight&&text?[{enabled:true,text,regex:draft.custom?draft.highlightRegex:true,sensitive:false,color:HIGHLIGHT_COLORS[0]}]:[]})
    }catch(reason){warn(reason.message||String(reason))}
  }
  async function transfer(version){
    try{
      if(version){
        let value
        if(version===1)value=portable(draft)
        else{
          const item=await validate(draft.custom?draft:{...draft,custom:true,customExpression:expression(draft),customHighlight:patterns[draft.scene],highlightRegex:true})
          value={version:2,name:item.name,...options(item),custom:true,expression:item.customExpression,highlightText:item.customHighlight,highlightRegex:item.highlightRegex}
        }
        const json=JSON.stringify(value,null,2)
        write(json);copyToClipboard(json).catch(()=>{})
      }else{
        const value=JSON.parse(data)
        if(value?.version===1)edit({...portable(value),name:names[value.scene]+' · 导入'})
        else if(value?.version===2)edit(await validate({...value,customExpression:value.expression,customHighlight:value.highlightText}))
        else throw Error('不支持的模板版本')
        write('')
      }
      warn('')
    }catch(reason){warn(reason.message||String(reason))}
  }
  return <Panel wide title={t('排障模板')} close={close}><div className="ops-form">
    <div className="ops-inline">{[...builtins,...custom].map(item=><button key={item.name} aria-pressed={draft.name===item.name} onClick={()=>choose(item)}>{item.custom?item.name:t(item.name)}</button>)}
      <button className="btn" onClick={()=>choose({custom:true,name:'',layout:'general',threshold:500,highlight:true,customExpression:'',customHighlight:'',highlightRegex:false})}>{t('新建自定义场景')}</button></div>
    {draft.custom?<div className="scenario-fields">
      <label>{t('筛选表达式或关键词')}<input maxLength={4096} placeholder="duration >= {threshold}ms" value={draft.customExpression} onChange={event=>change({customExpression:event.target.value})}/></label>
      <label>{t('高亮关键词或正则')}<input maxLength={512} value={draft.customHighlight} onChange={event=>change({customHighlight:event.target.value})}/></label>
      <label><input type="checkbox" checked={draft.highlightRegex} onChange={()=>change({highlightRegex:!draft.highlightRegex})}/>{t('正则')}</label>
    </div>:<p>{patterns[draft.scene]}{draft.scene===5?' · '+t('保留全部样本并打开对比，核对升级前后失败率、耗时和异常模式。'):''}</p>}
    <div className="ops-inline">
      <input aria-label={t('模板名称')} placeholder={t('模板名称')} value={draft.name} maxLength={80} onChange={event=>change({name:event.target.value})}/>
      <select aria-label={t('表格布局')} value={draft.layout} onChange={event=>change({layout:event.target.value})}><option value="general">{t('通用')}</option><option value="http">HTTP</option></select>
      {(draft.custom||[2,3].includes(draft.scene))&&<label>{t('慢调用 ms')} <input type="number" min="0" max="86400000" value={draft.threshold} onChange={event=>change({threshold:Number(event.target.value)})}/></label>}
      <label><input type="checkbox" checked={draft.highlight} onChange={()=>change({highlight:!draft.highlight})}/>{t('高亮')}</label>
    </div>
    <div className="ops-inline">{[['query','叠加收藏查询',saved],['parser','应用解析模板（仅单个静态来源）',rules]].map(([key,label,items])=>
      <label key={key}>{t(label)} <select disabled={key==='parser'&&!canParse} value={draft[key]||''} onChange={event=>change({[key]:event.target.value})}>
        <option value="">{t('不使用')}</option>{items.map(item=><option key={item.name}>{item.name}</option>)}</select></label>)}</div>
    <p>{t('应用将更新当前查询、高亮和表格。选择解析模板会重新载入并清除该来源书签。')}</p>
    <div className="ops-inline"><button className="btn primary" onClick={run}>{t('应用场景')}</button><button onClick={()=>save(false)}>{t('保存编辑')}</button><button onClick={()=>save(true)}>{t('复制模板')}</button>
      {custom.some(item=>item.name===draft.name)&&<button onClick={remove}>{t('删除模板')}</button>}</div>
    <details><summary>{t('导入 / 导出 JSON')}</summary><p>{t('v1 只迁移内置规则编号、阈值、布局和高亮开关，不迁移名称、本地收藏、解析模板或日志。')}</p>
      <p>{t('v2 模板包含名称与自定义筛选规则，分享前请确认不含敏感业务数据')}</p>
      <textarea aria-label={t('模板 JSON')} rows={7} value={data} onChange={event=>write(event.target.value)}/>
      <div className="ops-inline"><button disabled={draft.custom} onClick={()=>transfer(1)}>{t('导出 JSON')}</button>
        <button onClick={()=>transfer(2)}>{t('导出完整自定义模板 (v2)')}</button><button onClick={()=>transfer()}>{t('导入 JSON')}</button></div>
    </details>
    {error&&<p role="status">{t(error)}</p>}
  </div></Panel>
}
