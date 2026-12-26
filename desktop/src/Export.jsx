import {useT} from './i18n'
import React,{useEffect,useState} from 'react'
import {IconX} from '@tabler/icons-react'

import {useDialog} from './Tools'
const invoke=window.__TAURI__.core.invoke
const size=bytes=>bytes<1024?bytes+' B':bytes<1048576?(bytes/1024).toFixed(1)+' KiB':(bytes/1048576).toFixed(1)+' MiB'

export function Privacy({refresh}){
  const t=useT()
  const [config,setConfig]=useState(null)
  const [message,notify]=useState('')
  useEffect(()=>{
    invoke('privacy_config',{config:null}).then(setConfig).catch(reason=>notify(String(reason)))
  },[])
  async function save(){
    try{
      const lines=list=>list.map(value=>value.trim()).filter(Boolean)
      const saved=await invoke('privacy_config',{config:{...config,custom_keys:lines(config.custom_keys),custom_patterns:lines(config.custom_patterns)}})
      setConfig(saved)
      refresh(saved)
      notify(t('脱敏设置已保存并生效'))
    }catch(reason){notify(String(reason))}
  }
  return <details className="privacy">
    <summary>{t('脱敏设置')}</summary>
    {config&&<>
      <label className="check"><input type="checkbox" checked={!!config.mask_reading} onChange={event=>setConfig({...config,mask_reading:event.target.checked})}/>{t('本机阅读脱敏')}</label>
      <p>{t('关闭时，列表、详情和复制可能包含敏感原值。导出默认脱敏，AI、证据包和报告始终脱敏。')}</p>
      <label className="check"><input type="checkbox" checked={config.mask_params??true} onChange={event=>setConfig({...config,mask_params:event.target.checked})}/>{t('本机阅读时遮盖参数字段（params / bindings）')}</label>
      <div className="pair">{Object.entries({phone:'手机号',email:'邮箱',id_card:'身份证号',bank_card:'银行卡号',private_ip:'内网 IP'}).map(([key,title])=>
        <label className="check" key={key}><input type="checkbox" checked={config[key]} onChange={event=>setConfig({...config,[key]:event.target.checked})}/>{t(title)}</label>)}</div>
      <label>{t('自定义字段（逗号分隔）')}<input value={config.custom_keys.join(',')} onChange={event=>setConfig({...config,custom_keys:event.target.value.split(/[,，]/)})}/></label>
      <label>{t('自定义正则（每行一条）')}<textarea value={config.custom_patterns.join('\n')} onChange={event=>setConfig({...config,custom_patterns:event.target.value.split('\n')})}/></label>
      <button className="btn" onClick={save}>{t('应用脱敏设置')}</button>
    </>}
    {message&&<p role="status">{message}</p>}
  </details>
}

export default function Export({range,close,clear,refresh,pack}){
  const translate=useT()
  const dialog=useDialog(cancel)
  const [one,setOne]=useState(!!(range.selected||range.ranges))
  const [partial,setPartial]=useState(false)
  const [format,setFormat]=useState('jsonl')
  const jsonl=format==='jsonl'
  async function report(format){
    const {token,ids,conditions,bookmarks}=range
    setSaving(true);setFailed(false);setMessage('')
    try{
      const result=await invoke('export_report',{request:{token,ids,conditions,bookmarks,format}})
      if(result)setMessage('排障报告已生成')
    }catch(reason){setFailed(true);setMessage(String(reason))}finally{setSaving(false)}
  }
  const [original,setOriginal]=useState(false)
  const [preview,setPreview]=useState(null)
  const [storage,setStorage]=useState(null)
  const [message,setMessage]=useState('')
  const [saving,setSaving]=useState(false)
  const [written,setWritten]=useState(0)
  const [attempt,retry]=useState(0)
  const [failed,setFailed]=useState(false)
  const blocked=range.incomplete&&!one&&!partial
  useEffect(()=>{

    invoke('storage').then(setStorage).catch(reason=>setMessage(String(reason)))
    return ()=>{invoke('export_progress',{cancel:true})}
  },[])
  useEffect(()=>{
    let stale=false
    setPreview(null);setOriginal(false);setMessage('');setFailed(false)
    if(blocked)return
    invoke('prepare_export',{request:{ids:range.ids,token:range.token,filtered:range.filtered,selected:one?range.selected:null,partial},
      ...(one&&range.ranges?{ranges:range.ranges,chronological:range.chronological}:{})})
      .then(data=>{if(!stale)setPreview(data)})
      .catch(reason=>{if(!stale){setMessage(String(reason));setFailed(true)}})
    return ()=>{stale=true}
  },[one,partial,attempt])
  async function save(){
    setSaving(true);setWritten(0);setMessage('');setFailed(false)
    const timer=setInterval(()=>invoke('export_progress',{cancel:false}).then(setWritten),180)
    try{
      const count=await invoke('write_export',{version:preview.version,jsonl,original,...(['csv','tsv','raw'].includes(format)?{format,columns:range.columns}:{})})
      if(count!=null){setMessage('导出完成 · '+count.toLocaleString()+' 条');setPreview(null)}
    }catch(reason){
      setMessage(String(reason)+'。请另选新文件名重试。')
      if(/重新预览|已取消导出/.test(String(reason)))setPreview(null)
      setFailed(true)
    }
    finally{clearInterval(timer);setSaving(false)}
  }
  function cancel(){
    if(saving)invoke('export_progress',{cancel:true})
    else close()
  }
  return <dialog {...dialog} aria-label="导出与存储" className="export">
    <header><h2>导出与存储</h2><button className="icon push" aria-label="关闭" onClick={cancel}><IconX/></button></header>
    <section className="editor">
      <fieldset disabled={saving}>
        <div className="ops-inline"><p>只写入新文件，不覆盖已有文件。</p><button className="btn" onClick={pack}>脱敏证据包 · ZIP</button></div>
        <label>导出范围<select value={one?'one':'all'} onChange={event=>setOne(event.target.value==='one')}>
          <option value="all">当前列表全部 {range.count.toLocaleString()} 条</option><option value="one" disabled={!range.selected&&!range.ranges}>当前选中记录 · {range.selectionCount||1} 条</option>
        </select></label>
        {range.conditions.length>0&&<p>当前条件　{range.conditions.join(' · ')}</p>}
        {range.hits!=null&&<p>查找命中 {range.hits.toLocaleString()} 条。「当前列表全部」也包含未命中项。仅导出命中项请返回列表切换为筛选。</p>}
        {range.incomplete&&!one&&<label className="check"><input type="checkbox" checked={partial} onChange={event=>setPartial(event.target.checked)}/>仅导出已处理部分，或关闭后等待来源就绪</label>}
        <label>格式<select value={format} onChange={event=>setFormat(event.target.value)}>
          <option value="jsonl">JSONL · 原文、字段、来源及位置</option>
          <option value="csv">CSV · 当前可见列</option><option value="tsv">TSV · 当前可见列</option>
          <option value="txt">TXT · 原文、来源及位置</option>
          <option value="raw">{translate('RAW · 纯净原文（不附来源与行号）')}</option>
        </select></label>
        <h3>生成排障报告 · 全部匹配记录与书签（强制脱敏）</h3>
        <div className="lineup"><button className="btn" onClick={()=>report('md')}>Markdown 报告</button><button className="btn" onClick={()=>report('html')}>HTML 报告</button></div>
        <Privacy refresh={config=>{refresh(config);retry(value=>value+1)}}/>
        {preview&&<>
          <h3>已固定 {preview.total.toLocaleString()} 条 · 首条脱敏预览</h3>
          <pre>{preview.first.raw.slice(0,800)}{preview.first.raw.length>800?'…':''}</pre>
          <p>默认遮盖常见凭据和参数。未识别的自由文本和文件路径仍可能含敏感信息。</p>
          <label className="check"><input type="checkbox" checked={original} onChange={event=>setOriginal(event.target.checked)}/>本次导出包含未脱敏原值</label>
          {original&&<strong className="danger">文件将包含原始内容，可能暴露凭据和参数。上方预览仍已脱敏。</strong>}
        </>}
      </fieldset>
      {message&&<p role={failed?'alert':'status'}>{message}</p>}
      {saving&&preview&&<progress max={preview.total} value={written}/>}
      {storage&&<section className="storage">
        <h3>本地存储</h3>
        <p>位置索引 {size(storage.indexes)} · 结构化副本 {size(storage.documents)} · 查询库 {size(storage.queries)}</p>
        {storage.estimated>0&&<p>按来源体积的四分之一粗估，全量字段查询需 {size(storage.estimated)} 临时空间。短行密集或排序时可能更多。</p>}
        <p>移除来源可释放它的索引和结构化副本。实时缓存可在侧栏单独清除。录制文件会保留。</p>
        <button className="btn" disabled={saving} onClick={clear}>清除查询结果及条件</button>
      </section>}
    </section>
    <footer><button onClick={cancel}>{saving?'取消导出':'关闭'}</button>
      {failed&&!preview?<button className="btn primary push" onClick={()=>retry(value=>value+1)}>重新预览并另存为</button>:
        <button className="btn primary push" onClick={save} disabled={!preview||saving||blocked}>{original?'导出原值':'脱敏导出'}{preview&&' '+preview.total.toLocaleString()+' 条'}</button>}</footer>
  </dialog>
}
