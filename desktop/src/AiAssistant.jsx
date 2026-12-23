import React,{useState} from 'react'
import {Panel,copyToClipboard} from './Tools'
import {useT} from './i18n'

const tasks={generate_rule:'生成解析规则',nl_to_query:'自然语言转查询',explain_issue:'异常与堆栈解读'}
const invoke=window.__TAURI__.core.invoke
export default function AiAssistant({close,settings,configure,sample,apply,filter}){
  const t=useT()
  const [task,select]=useState('explain_issue'),[text,edit]=useState(sample)
  const [preview,show]=useState(null),[result,display]=useState(null)
  const [busy,wait]=useState(false),[error,warn]=useState('')
  function reset(value){edit(value);show(null);display(null);warn('')}
  async function run(action){
    wait(true);warn('')
    try{
      if(action==='prepare'){
        const data=await invoke('ai_prepare',{request:{task,text}})
        if(data?.masked_preview)show(data)
      }else if(action==='send'){
        show(null)
        display(await invoke('ai_execute',{request:{preview_id:preview.preview_id,confirmed:true}}))
      }else if(task==='generate_rule')await apply(result.rule)
      else if(task==='nl_to_query')filter(result.query)
      else if(await copyToClipboard(result.advice))warn(t('已复制'))
    }catch(reason){warn(String(reason))}finally{wait(false)}
  }
  return <Panel title={t('AI 排障助手')} close={close} className="phase-panel">
    {!settings.ai.enabled?<><p>{t('默认关闭 · 零强制联网')}</p><button className="btn primary" onClick={configure}>{t('全局设置')}</button></>:<>
      <div className="phase-actions">{Object.entries(tasks).map(([id,title])=><button key={id} disabled={busy} className="btn" aria-pressed={id===task}
        onClick={()=>{select(id);reset(id==='nl_to_query'?'':sample)}}>{t(title)}</button>)}</div>
      {!preview&&!result&&<><textarea rows={7} aria-label={t('样本或问题')} disabled={busy} value={text} onChange={event=>reset(event.target.value)}/>
        <button className="btn primary" disabled={!text.trim()||busy} onClick={()=>run('prepare')}>{t('生成脱敏预览')}</button></>}
      {preview&&<>
        <p>{preview.endpoint} · {preview.model}</p>
        <strong>{t('已遮盖 {count} 处 · 裁剪 {clip} 字符',{count:preview.redactions,clip:preview.clipped})}</strong>
        <p>{t('请核对下方文本不含敏感信息。')}</p>
        <pre>{preview.system}</pre><pre>{preview.masked_preview}</pre>
        <button className="btn primary" disabled={busy} onClick={()=>run('send')}>{t('确认发送至模型')}</button>
      </>}
      {result&&<>
        <pre>{result.query??result.advice??JSON.stringify(result.rule,null,2)}</pre>
        <button className="btn primary" disabled={busy||(task==='generate_rule'&&!apply)} onClick={()=>run('apply')}>
          {t({nl_to_query:'填入查询并筛选',generate_rule:'应用为解析规则',explain_issue:'复制建议'}[task])}
        </button>
      </>}
      {(preview||result)&&<button className="btn" disabled={busy} onClick={()=>reset(text)}>{t('取消')}</button>}
      <div role="status">{error}</div>
    </>}
  </Panel>
}
