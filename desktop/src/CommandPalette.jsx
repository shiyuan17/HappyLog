import React,{useEffect,useState,useRef} from 'react'
import {Panel} from './Tools'
import {useT,messages} from './i18n'

export default function CommandPalette({commands,close}){
  const t=useT()
  const [term,setTerm]=useState(''),[index,select]=useState(0)
  const input=useRef(),active=useRef()
  const matches=commands.filter(([title,run,shortcut='',keywords=''])=>[title,messages['en-US'][title],shortcut,keywords].join(' ').toLowerCase().includes(term.trim().toLowerCase()))
  useEffect(()=>{input.current.focus()},[])
  useEffect(()=>{active.current?.scrollIntoView({block:'nearest'})},[index,term])
  function execute(run){if(run){close();run()}}
  return <Panel className="phase-panel" title={t('命令面板')} close={close}>
    <input ref={input} value={term} aria-label={t('搜索命令')} placeholder={t('搜索命令')} onChange={event=>{setTerm(event.target.value);select(0)}}
      onKeyDown={event=>{
        if(event.isComposing)return
        if(event.key==='Enter'){event.preventDefault();execute(matches[index]?.[1])}
        if(['ArrowUp','ArrowDown'].includes(event.key)&&matches.length){
          event.preventDefault();select((index+matches.length+(event.key==='ArrowDown'?1:-1))%matches.length)
        }
      }}/>
    <div className="phase-list">{matches.map(([title,run,shortcut],position)=><button key={title} ref={position===index?active:null}
      aria-pressed={position===index} onClick={()=>execute(run)}>{t(title)}{shortcut&&<kbd className="push">{shortcut}</kbd>}</button>)}
      {!matches.length&&<small>{t('无匹配命令')}</small>}</div>
  </Panel>
}
