import React,{createContext,useContext,useState} from 'react'
import {Panel} from './Tools'
import {HIGHLIGHT_COLORS} from './tokens.js'

const colors=HIGHLIGHT_COLORS
const blank={text:'',regex:false,sensitive:false,color:colors[0],enabled:true}
export const HighlightContext=createContext([])
function matcher(rule){
  return new RegExp(rule.regex?rule.text:rule.text.replace(/[.*+?^$()|[\]{}\\]/g,'\\$&'),rule.sensitive?'gu':'giu')
}
export function compileRules(rules){
  return rules.flatMap(rule=>{
    if(!rule.enabled||!rule.text)return []
    try{return [{color:colors.includes(rule.color)?rule.color:colors[0],pattern:matcher(rule)}]}catch{return []}
  })
}
export function Paint({text,render=value=>value}){
  const rules=useContext(HighlightContext)
  if(!rules.length||!text)return render(text)
  const hits=[]
  for(const {pattern,color} of rules){
    for(const {index,0:value} of text.matchAll(pattern)){
      if(value)hits.push({index,value,color})
      if(!value||hits.length>=2000)break
    }
  }
  if(!hits.length)return render(text)
  let pos=0
  const parts=[]
  for(const {index,value,color} of hits.sort((a,b)=>a.index-b.index)){
    if(index<pos)continue
    if(index>pos)parts.push(render(text.slice(pos,index)))
    parts.push(<mark key={index} className="hl-rule" style={{'--hl':color}}>{value}</mark>)
    pos=index+value.length
  }
  return [...parts,render(text.slice(pos))]
}
export default function Highlights({close,onChange,rules,rows}) {
  const [draft,setDraft]=useState(blank)
  const [editing,edit]=useState(-1)
  let error=''
  try{matcher(draft)}catch{error='正则表达式无效，请检查语法'}
  function reset(){edit(-1);setDraft({...blank,color:colors[(rules.length+1)%colors.length]})}
  function save(event){
    event.preventDefault()
    if(error||!draft.text.trim())return
    onChange(editing<0?[...rules,draft]:rules.map((item,index)=>index===editing?draft:item))
    reset()
  }
  return <Panel title="高亮规则" close={close}>
    <form onSubmit={save} className="highlight-form">
      <input aria-label="高亮关键词" autoFocus placeholder="关键词或正则" value={draft.text} onChange={e=>setDraft({...draft,text:e.target.value})}/>
      <label><input type="checkbox" checked={draft.regex} onChange={e=>setDraft({...draft,regex:e.target.checked})}/>正则</label>
      <label><input type="checkbox" checked={draft.sensitive} onChange={e=>setDraft({...draft,sensitive:e.target.checked})}/>区分大小写</label>
      <select aria-label="高亮颜色" style={{borderLeft:'12px solid '+draft.color}} value={draft.color} onChange={e=>setDraft({...draft,color:e.target.value})}>{colors.map((color,i)=><option key={color} value={color}>{['珊瑚红','橙色','金黄','草绿','天蓝','紫色'][i]}</option>)}</select>
      {error&&<small role="alert" className="danger">{error}</small>}
      <button disabled={!!error||!draft.text.trim()} className="btn primary">{editing<0?'添加高亮':'保存修改'}</button>
      {editing>=0&&<button type="button" onClick={reset}>取消编辑</button>}
    </form>
    {!rules.length?<p className="empty">暂无高亮规则</p>:rules.map((rule,index)=>{
      const [compiled]=compileRules([rule])
      const count=compiled?rows.reduce((sum,row)=>{
        for(const match of row.raw.matchAll(compiled.pattern))if(match[0])sum++
        return sum
      },0):0
      return <div className="lineup hl-entry" key={index}>
        <button aria-pressed={rule.enabled} style={{borderLeft:'4px solid '+rule.color}} onClick={()=>onChange(rules.map((item,i)=>i===index?{...item,enabled:!item.enabled}:item))}>{rule.text}</button>
        <small>{rule.enabled?'启用':'停用'} · 命中 {count} 次</small>
        <button className="push" onClick={()=>{edit(index);setDraft(rule)}}>编辑</button>
        <button onClick={()=>{onChange(rules.filter((_,i)=>i!==index));reset()}}>删除</button>
      </div>
    })}
  </Panel>
}
