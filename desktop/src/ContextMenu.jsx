import {jsonCell} from './jsonColumns'
import React,{useLayoutEffect,useRef} from 'react'
import {cellValue} from './Events'
import {copyToClipboard} from './Tools'

export default function ContextMenu({x,y,row={},field,json,extra,close,filter,range,baseline,clear,bookmark,hide,notify,actions}){
  const ref=useRef(null)
  const value=field&&(json?jsonCell:cellValue)(row,field)
  const usable=field&&(json||field!=='delta')&&value!=null&&value!==''
  const key=usable?field:row.service?'service':'level'
  const target=json&&!usable?null:usable?String(value):row[key]
  useLayoutEffect(()=>{
    const menu=ref.current
    const place=()=>{
      menu.style.left=Math.max(4,Math.min(x,innerWidth-menu.offsetWidth-4))+'px'
      menu.style.top=Math.max(4,Math.min(y,innerHeight-menu.offsetHeight-4))+'px'
    }
    place()
    menu.querySelector('button:enabled')?.focus({preventScroll:true})
    function dismiss(event){if(!menu.contains(event.target))close()}
    document.addEventListener('pointerdown',dismiss)
    window.addEventListener('resize',place)
    return ()=>{document.removeEventListener('pointerdown',dismiss);window.removeEventListener('resize',place)}
  },[x,y])
  function navigate(event){
    event.stopPropagation()
    if(event.key==='Escape'||event.key==='Tab'){close();return}
    if(!['ArrowUp','ArrowDown'].includes(event.key))return
    event.preventDefault()
    const items=[...ref.current.querySelectorAll('button:enabled')]
    items[(items.indexOf(document.activeElement)+(event.key==='ArrowUp'?-1:1)+items.length)%items.length].focus()
  }
  async function copy(text){notify(await copyToClipboard(String(text))?'已复制':'复制失败')}
  const timed=row.stamp!=null
  const items=actions??[
    ['仅看此值',target&&(()=>filter('include',key,target))],
    ['排除此值',target&&(()=>filter('exclude',key,target))],
    ['设为时间起点',timed&&(()=>range(true)),true],['设为时间终点',timed&&(()=>range(false))],
    ['设为 Δt 基准行',timed&&!json&&baseline],['清除 Δt 基准',clear],
    ...(field?[['复制单元格',value!=null&&(()=>copy(value)),true]]:[]),
    ...(hide?[['隐藏此列',hide]]:[]),
    ['复制整行',()=>copy(row.raw),!field],...(row.trace?[['复制 Trace ID',()=>copy(row.trace)]]:[]),
    ['添加或移除书签',bookmark],...(extra?.(value)??[])
  ]
  return <div ref={ref} className="context-menu" role="menu" onKeyDown={navigate}>
    {items.map(([label,action,separator])=><React.Fragment key={label}>
      {separator&&<div role="separator"/>}
      <button role="menuitem" disabled={!action} onPointerMove={event=>{
        if(action&&document.activeElement!==event.currentTarget)event.currentTarget.focus({preventScroll:true})
      }} onClick={()=>{action();close()}}>{label}</button>
    </React.Fragment>)}
  </div>
}
