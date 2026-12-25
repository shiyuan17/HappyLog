import React, {useEffect, useRef, useState} from 'react'
import {IconX, IconArrowBackUp} from '@tabler/icons-react'
import {useT} from './i18n'
import {zoneHours} from './Settings'

const invoke=window.__TAURI__.core.invoke
const titles={nginx_access:'Nginx / Apache',nginx_error:'Nginx 错误日志',iis_w3c:'IIS W3C 访问日志',redis:'Redis 服务日志',postgres:'PostgreSQL 数据库日志',
  log4j:'Log4j / Spring Boot',syslog:'Syslog',k8s_cri:'Kubernetes CRI',csv:'CSV',tsv:'TSV',mysql_slow:'MySQL 慢查询'}

function Templates({rule,setRule}){
  const [list,update]=useState([])
  const [name,setName]=useState('')
  const [glob,setGlob]=useState('*.log')
  const [text,edit]=useState('')
  const [message,notify]=useState('')
  async function load(){update(await invoke('list_rule_templates')||[])}
  useEffect(()=>{load().catch(reason=>notify(String(reason)))},[])
  async function run(action){
    try{
      const template={name:name.trim(),file_glob:glob,rule}
      if(action==='export'){edit(JSON.stringify(template,null,2));notify('已生成 JSON，可复制保存');return}
      if(action==='import'){
        const data=JSON.parse(text)
        if(!data.name||!data.file_glob||!data.rule)throw Error('模板需要 name、file_glob 和 rule')
        await invoke('save_rule_template',{template:data})
      }else if(action==='delete')await invoke('delete_rule_template',{name})
      else await invoke('save_rule_template',{template})
      await load()
      notify(action==='delete'?'模板已删除':'模板已保存')
    }catch(reason){notify(String(reason))}
  }
  const selected=list.find(item=>item.name===name)
  return <details className="templates">
    <summary>全局规则模板</summary>
    <label>已存模板<select value={selected?.name||''} onChange={event=>{
      const item=list.find(entry=>entry.name===event.target.value)
      setName(item?.name||'');setGlob(item?.file_glob||'*.log')
    }}><option value="">新建模板</option>{list.map(item=><option key={item.name}>{item.name}</option>)}</select></label>
    <div className="pair">
      <label>模板名称<input value={name} onChange={event=>setName(event.target.value)}/></label>
      <label>文件匹配<input value={glob} onChange={event=>setGlob(event.target.value)}/></label>
    </div>
    <div className="template-actions">
      <button className="btn" disabled={!selected} onClick={()=>setRule(selected.rule)}>套用模板</button>
      <button className="btn" disabled={!selected} onClick={()=>run('delete')}>删除模板</button>
      <button className="btn" disabled={!name.trim()||!glob.trim()} onClick={()=>run('save')}>保存为全局模板</button>
    </div>
    <textarea aria-label="模板 JSON" placeholder="模板 JSON" value={text} onChange={event=>edit(event.target.value)}/>
    <div className="template-actions">
      <button className="btn" onClick={()=>run('import')}>导入 JSON</button>
      <button className="btn" onClick={()=>run('export')}>导出 JSON</button>
    </div>
    <p role="status">{message}</p>
  </details>
}

import {useDialog} from './Tools'

const emptyRule={time_shift_ms:0,format:'',encoding:'',fields:{},start:'',pattern:'',unit:'',time_format:'',zone:''}
const mappings = {time:'时间',level:'级别',service:'服务',trace:'Trace ID',message:'消息',duration:'耗时',method:'请求方法',path:'请求路径',status:'状态码',ip:'客户端 IP',bytes:'响应大小'}
export default function Rules({files, initial, close, apply, previous, bookmarkCount, affectsLineBoundaries}) {
  const t=useT()
  const dialog=useDialog(close)
  const [file, setFile] = useState(initial)
  const [rule, setRule] = useState({...emptyRule,...file.rule})
  const count=bookmarkCount(file.id)
  const [presets,setPresets]=useState([])
  useEffect(()=>{invoke('list_presets').then(names=>setPresets(names||[])).catch(reason=>setError(String(reason)))},[])
  const drafts = useRef({})
  const [preview, setPreview] = useState(null)
  const [error, setError] = useState('')
  const [saving,setSaving] = useState(false)
  const [refreshing,setRefreshing] = useState(true)

  useEffect(()=>{
    let stale = false
    setError('')
    setRefreshing(true)
    const timer = setTimeout(()=>{
      window.__TAURI__.core.invoke('preview',{id:file.id,rule})
        .then(data=>{if(!stale){setPreview(data);setRefreshing(false)}})
        .catch(err=>{if(!stale){setError(String(err));setRefreshing(false)}})
    },180)
    return ()=>{clearTimeout(timer); stale=true}
  },[file,rule])
  function input(key) {
    return {value:rule[key],onChange:e=>setRule({...rule,[key]:e.target.value})}
  }
  async function submit() {
    setSaving(true)
    try { await apply(file,rule); close() }
    catch(e){setError(String(e)); setSaving(false)}
  }
  return <dialog {...dialog} className="rules" aria-label="解析规则">
    <header><h2>解析规则</h2><button className="icon push" aria-label="关闭" onClick={close}><IconX/></button></header>
    <section className="editor rules-editor">
      <div className="configuration"><label>日志来源<select value={file.id} onChange={e=>{
        const next=files.find(f=>f.id===Number(e.target.value))
        drafts.current[file.id]=rule
        setPreview(null);setFile(next);setRule(drafts.current[next.id]||{...emptyRule,...next.rule})
      }}>{files.map(f=><option key={f.id} value={f.id}>{f.path}</option>)}</select></label>
      <Templates rule={rule} setRule={setRule}/>
      <label>内置格式预设<select value={presets.includes(rule.format)?rule.format:''} onChange={event=>setRule({...rule,format:event.target.value,start:'',pattern:'',fields:{},time_format:'',unit:''})}>
        <option value="">自动识别</option>{presets.map(name=><option key={name} value={name}>{t(titles[name]||name)}</option>)}
      </select></label>
      <div className="pair">
        <label>格式<select {...input('format')}>
          <option value="">自动识别</option><option value="text">文本 · 多行合并</option>
          <option value="lines">文本 · 每行一条</option><option value="jsonl">JSON Lines</option>
          <option value="array">JSON 数组</option><option value="xml">XML</option>
          {presets.map(name=><option key={name} value={name}>{t(titles[name]||name)}</option>)}
          {file.rule.format==='evtx'&&<option value="evtx">Windows EVTX</option>}
        </select></label>
        <label>编码<select {...input('encoding')}>
          <option value="">自动探测</option><option value="utf8">UTF-8</option>
          <option value="big5">Big5</option><option value="shift_jis">Shift-JIS</option><option value="windows-1252">Windows-1252</option>
          <option value="gb18030">GB18030</option><option value="utf16le">UTF-16 LE</option><option value="utf16be">UTF-16 BE</option>
        </select></label>
      </div>
      <label>事件起始行正则<input {...input('start')} placeholder="留空按格式合并，例 ^\d{4}-"/></label>
      <label>字段提取正则<input {...input('pattern')} placeholder="命名捕获组，例 svc=(?P<service>\S+)"/></label>
      <h3>字段映射</h3><p>填写字段路径或捕获组名，留空沿用自动识别。</p>
      <div className="pair">{Object.entries(mappings).map(([key,label])=>
        <label key={key}>{label}<input value={rule.fields[key]||''} placeholder={key==='trace'?'例 request.id':'自动'} onChange={e=>setRule({...rule,fields:{...rule.fields,[key]:e.target.value}})}/></label>)}</div>
      <label>时钟偏移 (ms)<input type="number" step="1" value={rule.time_shift_ms??0} onChange={event=>setRule({...rule,time_shift_ms:Math.trunc(Number(event.target.value))})}/></label>
      <label>时间格式<input {...input('time_format')} placeholder="%Y-%m-%d %H:%M:%S"/></label>
      <div className="pair">
        <label>{t('缺省时区')}<input list="zone-presets" {...input('zone')} placeholder={t('继承全局默认 ({zone})',{zone:file.effectiveZone||'+00:00'})}/>
          <datalist id="zone-presets">{zoneHours.map(n=><option key={n} value={(n<0?'-':'+')+String(Math.abs(n)).padStart(2,'0')+':00'}/>)}</datalist>
        </label>
        <label>无单位耗时<select {...input('unit')}><option value="">按字段推断</option>
          {['s','ms','us','ns'].map(v=><option key={v}>{v}</option>)}</select></label>
      </div>
      </div><div className="trial"><h3>试读预览 {preview && <small>前 {preview.length} 条 · {preview.filter(r=>r.issue).length} 条异常</small>}</h3>
      {refreshing&&<p role="status">{preview?'正在刷新预览…':'正在试读…'}</p>}
      {preview?.map(r=><article key={r.line}><b>第 {r.line} 行</b>　{r.level} {r.service} {r.trace} {r.ms!=null && r.ms+' ms'}
        <p>{r.time} {r.message.slice(0,150)}</p>{r.issue && <strong className="danger">{r.issue}</strong>}
        <pre>{r.raw.slice(0,350)}{r.raw.length>350?'…':''}</pre></article>)}
      </div>
    </section>
    {error && <pre role="alert">{error}</pre>}
    {count>0&&affectsLineBoundaries(file.rule,rule)&&<small className="danger" role="alert">{t('变更格式/起始正则/编码将清除本来源的 {count} 条书签',{count})}</small>}
    <footer>{previous[file.id] && <button onClick={()=>setRule(previous[file.id])}><IconArrowBackUp/>上次规则</button>}
      <button onClick={()=>setRule({...emptyRule,format:file.rule?.format==='evtx'?'evtx':''})}><IconArrowBackUp/>恢复默认</button><button className="btn push" onClick={close}>取消</button><button className="btn primary" disabled={!preview||refreshing||saving||!!error} onClick={submit}>应用并重新解析</button></footer>
  </dialog>
}
