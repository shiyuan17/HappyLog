import React,{useId,useRef,useState} from 'react'
import * as Popover from '@radix-ui/react-popover'
import {IconCheck,IconChevronDown} from '@tabler/icons-react'

export default function FieldPicker({label,value,options,onChange,placeholder='',editable=true,live=false}){
  const [open,setOpen]=useState(false)
  const [text,setText]=useState(null)
  const [index,select]=useState(-1)
  const input=useRef(null)
  const id=useId()
  const entries=options.map(item=>typeof item==='string'?[item,item]:item)
  const shown=entries.find(([key])=>key===value)?.[1]??value
  const matches=entries.filter(([,name])=>!text||name.toLowerCase().includes(text.toLowerCase()))
  function close(){
    setText(null);select(-1);setOpen(false)
  }
  function commit(next){
    if(next!==value||live)onChange(next,true)
    close()
  }
  function keydown(event){
    if(event.nativeEvent.isComposing)return
    if(!editable&&!open&&(event.key==='Enter'||event.key===' ')){
      event.preventDefault();setOpen(true);return
    }
    if(['ArrowDown','ArrowUp'].includes(event.key)){
      event.preventDefault()
      setOpen(true)
      const next=event.key==='ArrowDown'?Math.min(index+1,matches.length-1):Math.max(0,index-1)
      select(next)
      document.getElementById(id+'-'+next)?.scrollIntoView({block:'nearest'})
    }else if(event.key==='Enter'){
      event.preventDefault()
      commit(matches[index]?.[0]??(editable?text?.trim()||value:value))
    }else if(event.key==='Escape'&&open){
      event.preventDefault();event.stopPropagation();close()
    }
  }
  return <Popover.Root open={open} onOpenChange={next=>next?setOpen(true):close()}>
    <Popover.Anchor className="field-picker">
      <input role="combobox" ref={input} aria-label={label} autoComplete="off" placeholder={placeholder} readOnly={!editable}
        aria-expanded={open} aria-controls={open?id:undefined} aria-activedescendant={open&&index>=0?id+'-'+index:undefined}
        value={text??shown} onFocus={event=>{if(editable)event.target.select()}} onClick={()=>setOpen(true)}
        onBlur={()=>{if(editable&&text?.trim()&&!live)commit(text.trim());else close()}}
        onKeyDown={keydown} onChange={event=>{
          setText(event.target.value);select(-1);setOpen(true)
          if(live)onChange(event.target.value,false)
        }}/>
      <IconChevronDown aria-hidden="true"/>
    </Popover.Anchor>
    <Popover.Portal container={input.current?.closest('dialog,.app')??undefined}>
      <Popover.Content id={id} role="listbox" className="field-options" align="start" collisionPadding={8} sideOffset={4}
        onOpenAutoFocus={event=>event.preventDefault()} onCloseAutoFocus={event=>event.preventDefault()}
        onInteractOutside={event=>{if(event.target===input.current)event.preventDefault()}}
        onMouseDown={event=>event.preventDefault()}>
        {matches.map(([key,name],position)=><button type="button" role="option" tabIndex={-1} id={id+'-'+position}
          key={key} aria-selected={key===value} data-highlighted={position===index} onClick={()=>commit(key)}>
          {name}{key===value&&<IconCheck/>}
        </button>)}
        {!matches.length&&<small>{live?'没有匹配项':'按回车使用自定义字段'}</small>}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
}
