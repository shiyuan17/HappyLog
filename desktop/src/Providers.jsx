import React,{useState,useEffect} from 'react'
import {Panel} from './Tools'
import {useT} from './i18n'

const invoke=window.__TAURI__.core.invoke
const names={docker:'Docker 容器',kubernetes:'Kubernetes Pod',system:'系统日志',ssh:'SSH 远程'}
const fields={docker:{container:'容器'},kubernetes:{namespace:'命名空间',pod:'Pod',container:'容器'},ssh:{host:'主机别名',dir:'远程目录',path:'远程路径'},system:/Mac/i.test(navigator.platform)?{predicate:'Predicate'}:{unit:'Unit'}}

function Target({provider,info,attached}){
  const t=useT()
  const [target,set]=useState({tail:200,dir:'/var/log'})
  const [items,list]=useState([]),[remote,browsing]=useState(false)
  const [busy,wait]=useState(false),[error,warn]=useState('')
  async function run(action){
    wait(true);warn('')
    try{
      if(action==='attach'){
        const id=await invoke('attach_provider',{provider,target})
        if(id!=null)await attached(id)
      }else{
        const options=action==='browse'?{host:target.host,dir:target.dir}:{namespace:target.namespace}
        const data=await invoke('discover_provider',{provider,options})
        browsing(action==='browse')
        list(Array.isArray(data)?data:[])
      }
    }catch(reason){warn(String(reason))}finally{wait(false)}
  }
  function choose(name,container){
    if(provider==='docker')set({...target,container:name})
    if(provider==='kubernetes')set({...target,pod:name,container})
    if(provider==='ssh'){
      if(!remote)set({...target,host:name})
      else{
        const path=target.dir.replace(/\/$/,'')+'/'+name
        set({...target,[name.endsWith('/')?'dir':'path']:path})
      }
    }
  }
  return <>
    <p><strong>{t(info?.available?'可用':'不可用')}</strong> · {t(info?.description??'当前版本不支持此功能')}</p>
    <div className="preferences">
      {Object.entries(fields[provider]).map(([key,label])=><label key={key}>{t(label)}
        <input value={target[key]??''} onChange={event=>{set({...target,[key]:event.target.value});list([])}}/></label>)}
      <label>{t('尾部行数')}<input type="number" min="0" max="500000" value={target.tail} onChange={event=>set({...target,tail:Number(event.target.value)})}/></label>
    </div>
    <div className="phase-actions">
      <button className="btn" disabled={!info?.available||busy} onClick={()=>run('discover')}>{t('刷新发现列表')}</button>
      {provider==='ssh'&&<button className="btn" disabled={!info?.available||busy||!target.host} onClick={()=>run('browse')}>{t('浏览目录')}</button>}
    </div>
    <div className="phase-list">{items.flatMap((item,index)=>{
      const name=item.name??item.id??item
      return (item.containers?.length?item.containers:['']).map(container=><button key={index+':'+container} onClick={()=>choose(name,container)}>{[name,container,item.image,item.status].filter(Boolean).join(' · ')}</button>)
    })}</div>
    <div role="alert">{error}</div>
    <button className="btn primary" disabled={!info?.available||busy} onClick={()=>run('attach')}>{t('接入实时流')}</button>
  </>
}
export default function Providers({close,attached}){
  const t=useT()
  const [provider,select]=useState('docker'),[providers,set]=useState([])
  useEffect(()=>{invoke('list_providers').then(data=>{if(Array.isArray(data))set(data)}).catch(()=>{})},[])
  return <Panel title={t('扩展日志源')} close={close} className="phase-panel">
    <div className="phase-actions">{Object.entries(names).map(([id,label])=>
      <button key={id} className="btn" aria-pressed={provider===id} onClick={()=>select(id)}>{t(label)}</button>)}</div>
    <Target key={provider} provider={provider} info={providers.find(item=>item.id===provider)} attached={attached}/>
  </Panel>
}
