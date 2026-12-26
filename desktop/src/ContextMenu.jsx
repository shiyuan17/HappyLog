import {jsonCell} from './jsonColumns'
import React,{useLayoutEffect,useRef} from 'react'
import {cellValue} from './Events'
import {copyToClipboard} from './Tools'
import {useT} from './i18n'
import {invokeWindow} from './VirtualList'

export default function ContextMenu({viewIds,chronological,x,y,row={},field,json,extra,close,filter,range,baseline,clear,bookmark,hide,notify,actions,selection,includeText,excludeText,findText,highlight,searchTab}){
  const ref=useRef(null)
  const translate=useT()
  const value=field&&(json?jsonCell:cellValue)(row,field)
  const usable=field&&(json||field!=='delta')&&value!=null&&value!==''
  const key=usable?field:row.service?'service':'level'
  const target=json&&field&&!usable?null:usable?String(value):row[key]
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
  async function copy(text){notify(translate(await copyToClipboard(String(text))?'已复制':'复制失败'))}
  async function copyRow(){
    if(!row.previewOnly)return copy(row.raw)
    try{
      const [full]=row.detailToken!=null
        ?(await invokeWindow('query_window',{token:row.detailToken,start:row.detailRank,limit:1,hit:null})).rows
        :await invokeWindow('view_window',row.viewRank!=null?{ids:viewIds,start:row.viewRank,limit:1,chronological}:{ids:[row.id],start:row.detailIndex,limit:1,chronological:false})
      if(full?.id!==row.id||full.line!==row.line||full.partial)throw Error('记录位置失效，请重新查询')
      await copy(full.raw)
    }catch(reason){notify(String(reason))}
  }
  const timed=row.stamp!=null
  function filterItem(group,title,explicit){
    const action=target&&(()=>filter(group,key,target))
    if(field||!target)return [translate(title),action]
    const fieldName=translate(key==='service'?'服务':'级别')
    const short=target.length>24?target.slice(0,24)+'…':target
    return [translate(explicit,{field:fieldName,value:short}),action,false,translate(title)]
  }
  const selected=selection?[
    [translate('包含选中文本'),()=>includeText(selection)],
    [translate('排除选中文本'),()=>excludeText(selection)],
    [translate('在当前结果中查找'),()=>findText(selection)],
    [translate('添加为高亮规则'),()=>highlight(selection)],
    ...(searchTab?[[translate('在新标签页搜索'),()=>searchTab(selection)]]:[]),
    [translate('复制选中文本'),()=>copy(selection)]
  ]:[]
  const items=actions??[
    filterItem('include','仅看此值','仅看{field} · {value}'),
    filterItem('exclude','排除此值','排除{field} · {value}'),
    ['设为时间起点',timed&&(()=>range(true)),true],['设为时间终点',timed&&(()=>range(false))],
    [translate('设为 Δt 基准行'),timed&&!json&&baseline],[translate('清除 Δt 基准'),clear],
    ...(field?[['复制单元格',value!=null&&(()=>copy(value)),true]]:[]),
    ...(hide?[['隐藏此列',hide]]:[]),
    ['复制整行',copyRow,!field],...(row.trace?[['复制 Trace ID',()=>copy(row.trace)]]:[]),
    ['添加或移除书签',bookmark],...(extra?.(value)??[])
  ]
  return <div ref={ref} className="context-menu" role="menu" onKeyDown={navigate}>
    {[...selected,...items].map(([label,action,separator,alias],index)=><React.Fragment key={label}>
      {(separator||index>0&&index===selected.length)&&<div role="separator"/>}
      <button role="menuitem" aria-label={alias?`${label} · ${alias}`:undefined} disabled={!action} onPointerMove={event=>{
        if(action&&document.activeElement!==event.currentTarget)event.currentTarget.focus({preventScroll:true})
      }} onClick={()=>{action();close()}}>{label}</button>
    </React.Fragment>)}
  </div>
}
