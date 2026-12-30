import React,{useState} from 'react'
import {Panel} from './Tools'
import {Privacy} from './Export'
import {useT} from './i18n'

export const defaults={windows_font_mode:false,font_family:'',font_size:13,timezone:'local',default_parse_zone:'local',language:'zh-CN',cache_dir:'',cache_quota_mib:2048,live_max_rows:50000,live_max_bytes:16777216,
  ai:{enabled:false,provider:'ollama',endpoint:'http://127.0.0.1:11434',model:'qwen2.5-coder:7b',timeout_secs:30}}
const fontChoices=['JetBrains Mono','Consolas','Cascadia Mono','Courier New','Microsoft YaHei UI','Microsoft YaHei','Segoe UI','Menlo','DejaVu Sans Mono']
export function fontStyle({windows_font_mode,font_family,font_size}){
  const family=font_family==='JetBrains Mono'?'Jet':font_family
  return {
    '--log-size':font_size+'px',
    '--log-font':family?family+', var(--mono)':'var(--mono)',
    '--hl-font-sans':windows_font_mode?'"Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif':'var(--standard-sans)',
    '--mono':windows_font_mode?'Consolas, "Microsoft YaHei UI", "Microsoft YaHei", Jet, monospace':'var(--hl-font-mono)',
    fontFamily:'var(--hl-font-sans)',letterSpacing:windows_font_mode?'normal':'.01em',textRendering:windows_font_mode?'auto':'optimizeLegibility'
  }
}
export const zoneHours=Array.from({length:27},(_,index)=>index-12)
const zones=zoneHours.map(n=>'UTC'+(n>0?'+'+n:n||''))
export function normalized(value){
  const {api_key,...ai}=value?.ai??{}
  return {...defaults,...value,ai:{...defaults.ai,...ai}}
}
export default function Settings({settings,save,refresh,close}){
  const t=useT()
  const {privacy,...preferences}=settings
  const [draft,set]=useState(preferences),[error,warn]=useState('')
  const {ai}=draft
  function bind(key,nested=false,scale=1){
    const value=(nested?ai:draft)[key]
    return {value:scale===1?value:value/scale,onChange:event=>{
      const next=event.target.type==='number'?Number(event.target.value)*scale:event.target.value
      set(nested?{...draft,ai:{...ai,[key]:next}}:{...draft,[key]:next})
    }}
  }
  async function submit(patch){
    try{
      await save(patch)
      if(!patch)refresh()
      close()
    }catch(reason){warn(String(reason))}
  }
  return <Panel title={t('全局设置')} close={close} className="phase-panel">
    <form id="preferences" onSubmit={event=>{event.preventDefault();submit(draft)}}>
      <h3>{t('外观与字体')}</h3>
      <div className="preferences">
        <label>{t('字体模式')}<select value={draft.windows_font_mode?'windows':'standard'} onChange={event=>{
          const enabled=event.target.value==='windows'
          set({...draft,windows_font_mode:enabled,font_size:enabled&&draft.font_size===defaults.font_size?14:draft.font_size})
        }}>
          <option value="standard">{t('标准模式')}</option>
          <option value="windows">{t('Windows 兼容模式')}</option>
        </select></label>
        <label>{t('字体族')}<select {...bind('font_family')}>
          <option value="">{t('跟随模式')} · {draft.windows_font_mode?'Consolas':'JetBrains Mono'}</option>
          {fontChoices.map(name=><option key={name}>{name}</option>)}
          {preferences.font_family&&!fontChoices.includes(preferences.font_family)&&<option>{preferences.font_family}</option>}
        </select></label>
        <label>{t('字号')}<input type="number" required min="11" max="18" {...bind('font_size')}/></label>
        <label>{t('语言')}<select {...bind('language')}><option value="zh-CN">简体中文 (zh-CN)</option><option value="en-US">English (en-US)</option></select></label>
        <label>{t('时区')}<select {...bind('timezone')}><option value="local">{t('本地')}</option>
          {zones.map(zone=><option key={zone}>{zone}</option>)}
        </select></label>
        <label>{t('无时区日志默认解析时区')}<select aria-label={t('默认解析偏移')} {...bind('default_parse_zone')}>
          <option value="local">{t('跟随本机')}</option>
          {zones.map(zone=><option key={zone}>{zone}</option>)}
          {draft.default_parse_zone!=='local'&&!zones.includes(draft.default_parse_zone)&&<option>{draft.default_parse_zone}</option>}
        </select></label>
        <div className="font-preview" style={fontStyle(draft)}>
          <strong>{t('字体预览')}</strong>
          <div>09:08:07 INFO · {t('请求成功')} · 0O 1Il</div>
        </div>
      </div>
      <h3>{t('存储与实时流')}</h3>
      <div className="preferences">
        <label>{t('缓存目录')}<input {...bind('cache_dir')} placeholder="Temp"/></label>
        <label>{t('缓存配额 (MiB)')}<input type="number" required min="256" max="65536" {...bind('cache_quota_mib')}/></label>
        <label>{t('实时最大行数')}<input type="number" required min="50000" max="500000" {...bind('live_max_rows')}/></label>
        <label>{t('实时内存上限 (MiB)')}<input type="number" required min="16" max="256" step="any" {...bind('live_max_bytes',false,1048576)}/></label>
      </div>
      <h3>{t('AI 排障助手')}</h3>
      <label><input type="checkbox" checked={ai.enabled} onChange={()=>set({...draft,ai:{...ai,enabled:!ai.enabled}})}/> {t('启用 AI 排障助手')}</label>
      <small>{t('只在确认后发送脱敏文本。密钥保存在本机，请仅使用可信端点。')}</small>
      <div className="preferences">
        <label>{t('服务商')}<select {...bind('provider',true)}><option value="ollama">Ollama</option><option value="openai_compat">OpenAI Compatible · BYOK</option></select></label>
        <label>{t('端点')}<input type="url" required {...bind('endpoint',true)}/></label>
        <label>{t('模型')}<input required {...bind('model',true)}/></label>
        <label>{t('超时（秒）')}<input required type="number" min="1" max="300" {...bind('timeout_secs',true)}/></label>
        {ai.provider==='openai_compat'&&<label>API Key<input type="password" autoComplete="new-password" placeholder={ai.has_api_key?t('留空保留已保存密钥'):''} value={ai.api_key??''} onChange={event=>set({...draft,ai:{...ai,api_key:event.target.value||undefined}})}/></label>}
        {ai.has_api_key&&<button type="button" onClick={()=>set({...draft,ai:{...ai,api_key:'',has_api_key:false}})}>{t('清除密钥')}</button>}
      </div>
    </form>
    <small>{t('脱敏设置单独应用，无需再点「保存设置」。')}</small>
    <Privacy refresh={refresh}/>
    <div role="alert">{error}</div>
    <div className="phase-actions"><small>v1.0.0</small><button className="btn push" onClick={()=>submit(null)}>{t('恢复默认')}</button><button form="preferences" className="btn primary">{t('保存设置')}</button></div>
  </Panel>
}
