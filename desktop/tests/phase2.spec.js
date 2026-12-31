import {menu as workspaceMenu,sources} from './menus'
import {test,expect} from '@playwright/test'
import {preview} from 'vite'

let server
test.beforeAll(async()=>{server=await preview({preview:{host:'127.0.0.1',port:0}})})
test.afterAll(async()=>{await server.close()})
test.use({viewport:{width:1540,height:920},timezoneId:'UTC'})
test.beforeEach(async({page})=>{
  await page.addInitScript(()=>{
    const data={request:{id:'alpha',details:{code:200}},message:'alpha beta',wrapped:JSON.stringify({err:500})}
    const stack='Error: alpha\n    at app.run\n    at java.lang.Thread\n    at node:internal/test\n    at app.done'
    const fields={epoch:'1700000000',millis:'1700000000123',micros:'1700000000123456',encoded:'a%20b',base:'SGVsbG8=',jwt:'eyJhbGciOiJub25lIn0.eyJzdWIiOiJhYmMifQ.test',stack}
    const rows=Array.from({length:400},(_,index)=>{
      const raw=[JSON.stringify(data),stack,'prefix… [超过 1 MiB，仅显示前缀]','<root><child>val</child></root>','SGVsbG8='][index]||'record '+(index+1)
      return {id:1,line:index+1,end:index+1,offset:100*index,time:'12:01:00',stamp:1700000000000000+index*420000,
        shift_ms:500,service:'orders',trace:'T1',level:index===1?'ERROR':'INFO',fields:index?{}:fields,raw,message:raw}
    })
    const file={id:1,name:'test.log',path:'test.log',encoding:'UTF-8',size:5000000,count:rows.length,done:false,rule:{fields:{}}}
    window.calls=[]
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}})
    const invoke=async(command,args)=>{
      window.calls.push({command,args})
      if(command==='status')return {files:window.testFiles??[file],warnings:[]}
      if(command==='search')window.query=args.query
      if(command==='poll_query'&&window.partialTest&&!window.sentReady){
        window.sentReady=true
        window.onQueryReady({payload:args.token})
        return {progress:{count:1}}
      }
      if(command==='poll_query')return {summary:{count:rows.length,hits:window.query.find?2:0,levels:{INFO:399,ERROR:1},facets:{},bins:[{INFO:20},{ERROR:1}],origin:1700000000000000,width:1000000}}
      if(command==='view_window')return rows.slice(args.start,args.start+args.limit)
      if(command==='query_window'){
        if(window.partialTest&&args.columns){
          return {start:args.start,rows:rows.slice(args.start,args.start+args.limit).map(row=>({...row,message:undefined,sameRaw:true,sameField:true,fields:{},partial:true}))}
        }
        const position=[0,210][args.hit]
        const start=position==null?args.start:Math.floor(position/64)*64
        return {start,focus:position==null?null:position-start,rows:rows.slice(start,start+args.limit).map(row=>({...row,matched:window.query.find&&[1,211].includes(row.line)}))}
      }
      if(command==='tail_preview')return rows.slice(-3)
      if(command==='locate')return args.target.line-1
      if(command==='read_raw_slice')return {text:args.byteStart===8192?'first':'last',next_start:73728,has_more:args.byteStart===8192}
      if(command==='preview')return rows.slice(0,1)
      if(command==='change')file.rule=args.rule
      if(command==='workspace')return args.view?(window.saved=args.view,{name:'demo'}):{name:'demo',view:window.saved,status:{files:[file],warnings:[]}}
    }
    window.__TAURI__={core:{invoke}}
    if(sessionStorage.checkPartial){
      window.partialTest=true
      window.__TAURI__.event={listen:async(name,listener)=>{
        if(name==='happylog://query-ready')window.onQueryReady=listener
        return ()=>{}
      }}
    }
  })
  await page.goto(server.resolvedUrls.local[0])
  await workspaceMenu(page,'view','自动选择预设')
  await expect(page.locator('.event')).toHaveCount(64)
})
const cell=(page,field,index=0)=>page.locator('.event').nth(index).locator('[data-field="'+field+'"]')
const menu=async(page,field,label,index=0)=>{
  await cell(page,field,index).click({button:'right'})
  await page.getByRole('menuitem',{name:label,exact:true}).click()
}

test('Shift 连选、Ctrl 切换、复制、全选和 Esc 清除',async({page})=>{
  const rows=page.locator('.event')
  await rows.nth(5).click()
  await rows.nth(8).click({modifiers:['Shift']})
  await expect(page.locator('.selection-bar')).toContainText('已选 4 条')
  await expect(page.locator('.details')).toHaveCount(0)
  await rows.nth(6).click({modifiers:['Control']})
  await expect(page.locator('.event.selected')).toHaveCount(3)
  await page.keyboard.press('Control+c')
  await expect.poll(()=>page.evaluate(()=>window.copied)).toBe('record 6\nrecord 8\nrecord 9')
  await page.keyboard.press('Control+a')
  await expect(page.locator('.selection-bar')).toContainText('已选 400 条')
  await page.keyboard.press('Escape')
  await expect(page.locator('.event.selected')).toHaveCount(0)
  await rows.nth(7).click()
  await page.keyboard.press('Shift+ArrowDown')
  await expect(page.locator('.event.selected')).toHaveCount(2)
  await page.keyboard.press('Shift+ArrowUp')
  await expect(page.locator('.event.selected')).toHaveCount(1)
})
test('跨页选区按当前顺序复制并传递导出范围',async({page})=>{
  await page.locator('.event').nth(5).click()
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Control+c')
  await expect.poll(()=>page.evaluate(()=>window.copied?.endsWith('record 400'))).toBe(true)
  await page.getByText('导出选中',{exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>window.calls.find(item=>item.command==='prepare_export')?.args.ranges)).toEqual([[0,400]])
})
test('Shift 方向键跨页扩展并批量标记，切换筛选清除选区',async({page})=>{
  await page.locator('.event').last().focus()
  await page.keyboard.press('Shift+ArrowDown')
  await expect(page.locator('.selection-bar')).toContainText('已选 2 条')
  await expect(page.locator('.event.selected')).toHaveAttribute('data-key','1-65')
  await page.keyboard.press('Control+c')
  await expect.poll(()=>page.evaluate(()=>window.copied)).toBe('record 64\nrecord 65')
  await page.getByLabel('批量操作选项').selectOption('add')
  await expect(page.locator('.event.selected .line-number')).toHaveAttribute('aria-pressed','true')
  await page.getByLabel('批量操作选项').selectOption('only')
  await expect.poll(()=>page.evaluate(()=>window.query?.pins)).toEqual([[1,64],[1,65]])
  await expect(page.locator('.selection-bar')).toHaveCount(0)
})
test('查询通知后只为选中的行补齐详情',async({page})=>{
  await page.evaluate(()=>{sessionStorage.checkPartial='1'})
  await page.reload()
  await workspaceMenu(page,'view','自动选择预设')
  await menu(page,'service','仅看此值')
  await expect.poll(()=>page.evaluate(()=>window.calls.some(call=>call.command==='query_window'&&call.args.columns))).toBe(true)
  await expect.poll(()=>page.evaluate(()=>window.sentReady)).toBe(true)
  const detailCalls=()=>page.evaluate(()=>window.calls.filter(call=>call.command==='query_window'&&call.args.limit===1).map(call=>call.args.start))
  expect(await detailCalls()).toEqual([])
  await expect(cell(page,'message')).toContainText('alpha beta')
  await cell(page,'message').click()
  await expect(page.locator('.details')).toBeVisible()
  await expect.poll(detailCalls).toEqual([0])
  await cell(page,'message',1).click()
  await expect.poll(detailCalls).toEqual([0,1])
})

test('键盘翻页预取一页，复用须经校验，失效时显示新内容',async({page})=>{
  await menu(page,'service','仅看此值')
  await expect.poll(()=>page.evaluate(()=>window.calls.some(call=>call.command==='query_window'&&call.args.columns))).toBe(true)
  await page.evaluate(()=>{
    const core=window.__TAURI__.core
    const original=core.invoke
    window.requests=[]
    core.invoke=async(command,args)=>{
      if(command!=='query_window')return original(command,args)
      window.requests.push([args.start,!!args.reuseEpoch])
      if(args.reuseEpoch&&args.start===128)return {reuse:true}
      const data=await original(command,args)
      if(args.reuseEpoch)data.rows[0].message='重新读取'
      return {...data,pageEpoch:[1,0]}
    }
  })
  const requests=()=>page.evaluate(()=>window.requests)
  await page.keyboard.press('PageDown')
  await expect(page.locator('.event').first()).toHaveAttribute('data-key','1-65')
  await expect.poll(requests).toEqual([[64,false],[128,false]])
  await page.keyboard.press('PageDown')
  await expect(page.locator('.event').first()).toHaveAttribute('data-key','1-129')
  await expect.poll(requests).toEqual([[64,false],[128,false],[128,true],[192,false]])
  await page.keyboard.press('PageDown')
  await expect(cell(page,'message')).toHaveText('重新读取')
  await expect(page.locator('.event').first()).toBeFocused()
})

test('连续翻页保留首行焦点和可见位置，并刷新变化的单元格',async({page})=>{
  await menu(page,'service','仅看此值')
  await expect.poll(()=>page.evaluate(()=>window.calls.some(call=>call.command==='query_window'&&call.args.columns))).toBe(true)
  await page.evaluate(()=>{
    const core=window.__TAURI__.core
    const original=core.invoke
    core.invoke=async(command,args)=>{
      const data=await original(command,args)
      if(command==='query_window'&&args.start>0){
        data.rows[0].service='service-'+args.start
        data.rows[0].level=args.start===128?'ERROR':'INFO'
      }
      return data
    }
  })
  const first=page.locator('.event').first()
  for(const [key,start] of [['PageDown',64],['PageDown',128],['PageUp',64]]){
    await page.keyboard.press(key)
    await expect(first).toHaveAttribute('data-key','1-'+(start+1))
    await expect(first).toBeFocused()
    await expect(first).toBeInViewport()
    await expect(cell(page,'service')).toHaveText('service-'+start)
    await expect(cell(page,'level')).toHaveText(start===128?'ERROR':'INFO')
  }
})

test('键盘翻页先填满视口，滚动和放大窗口补齐行且不移动锚点',async({page})=>{
  await menu(page,'service','仅看此值')
  await expect.poll(()=>page.evaluate(()=>window.calls.some(call=>call.command==='query_window'&&call.args.columns))).toBe(true)
  const list=page.locator('.virtual-list')
  const events=list.locator('.event')
  await page.keyboard.press('PageDown')
  await expect(events.first()).toHaveAttribute('data-key','1-65')
  const initial=await list.evaluate(node=>({
    height:node.scrollHeight,top:node.scrollTop,rendered:node.childElementCount,
    filled:node.lastElementChild.offsetTop+node.lastElementChild.offsetHeight>=node.scrollTop+node.clientHeight
  }))
  expect(initial.filled).toBe(true)
  expect(initial.rendered).toBeLessThan(64)
  await list.evaluate(node=>{node.scrollTop+=120})
  await expect(events).toHaveCount(64)
  expect(await list.evaluate(node=>[node.scrollHeight,node.scrollTop])).toEqual([initial.height,initial.top+120])
  await page.keyboard.press('PageDown')
  await expect(events.first()).toHaveAttribute('data-key','1-129')
  await page.setViewportSize({width:1540,height:1450})
  await expect(events).toHaveCount(64)
  await expect(events.first()).toBeInViewport()
})

test('同帧连续翻页不读取中间页',async({page})=>{
  await menu(page,'service','仅看此值')
  await expect.poll(()=>page.evaluate(()=>window.calls.some(call=>call.command==='query_window'&&call.args.columns))).toBe(true)
  await page.evaluate(()=>{
    for(let press=0;press<3;press++){
      document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'PageDown',bubbles:true}))
    }
  })
  await expect(page.locator('.event').first()).toHaveAttribute('data-key','1-193')
  expect(await page.evaluate(()=>window.calls.filter(call=>call.command==='query_window'&&call.args.start>0)
    .map(call=>call.args.start))).toEqual([64,192])
})

test('翻页等待期间保留旧窗口，连续按键只提交最新页，反向可取消',async({page})=>{
  await menu(page,'service','仅看此值')
  await expect.poll(()=>page.evaluate(()=>window.calls.some(call=>call.command==='query_window'&&call.args.columns))).toBe(true)
  const first=page.locator('.event').first()
  const list=page.locator('.virtual-list')
  const before=await list.evaluate(node=>getComputedStyle(node,'::before').height)
  await page.evaluate(()=>{
    const core=window.__TAURI__.core
    const original=core.invoke
    window.reads=[]
    window.release={}
    core.invoke=async(command,args)=>{
      if(command==='query_window'&&args.start>0){
        window.reads.push(args.start)
        await new Promise(resolve=>{window.release[args.start]=resolve})
      }
      return original(command,args)
    }
  })
  const reads=()=>page.evaluate(()=>window.reads)
  await page.keyboard.press('PageDown')
  await expect.poll(reads).toEqual([64])
  await expect(first).toHaveAttribute('data-key','1-1')
  expect(await list.evaluate(node=>getComputedStyle(node,'::before').height)).toBe(before)
  await page.keyboard.press('PageDown')
  await expect.poll(reads).toEqual([64,128])
  await page.evaluate(()=>window.release[128]())
  await expect(first).toHaveAttribute('data-key','1-129')
  await expect(first).toBeFocused()
  await page.evaluate(()=>window.release[64]())
  await page.keyboard.press('PageDown')
  await expect.poll(reads).toEqual([64,128,192])
  await page.keyboard.press('PageUp')
  await page.evaluate(()=>window.release[192]())
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
  await expect(first).toHaveAttribute('data-key','1-129')
  await expect(first).toBeFocused()
  expect(await reads()).toEqual([64,128,192])
})

test('多规则高亮、校验、编辑、开关与详情',async({page})=>{
  await workspaceMenu(page,'view','高亮规则')
  const dialog=page.getByRole('dialog')
  const input=dialog.getByLabel('高亮关键词')
  await dialog.getByLabel('正则').check()
  await input.fill('[')
  await expect(dialog.getByRole('alert')).toContainText('正则表达式无效')
  await input.fill('alpha')
  await dialog.getByText('添加高亮').click()
  await input.fill('beta')
  await dialog.getByText('添加高亮').click()
  await expect(dialog.locator('.hl-entry').first()).toContainText('命中 3 次')
  await dialog.getByText('alpha',{exact:true}).click()
  await expect(cell(page,'message').locator('mark.hl-rule')).toHaveCount(1)
  await dialog.getByText('alpha',{exact:true}).click()
  await dialog.getByText('编辑').last().click()
  await input.fill('BETA')
  await dialog.getByText('保存修改').click()
  await page.keyboard.press('Escape')
  await expect(cell(page,'message').locator('mark.hl-rule')).toHaveCount(3)
  await cell(page,'message').click()
  await page.locator('.details .tabs').getByText('原文').click()
  await expect(page.locator('.details .hl-rule')).toHaveCount(3)
  await page.reload()
  await workspaceMenu(page,'view','自动选择预设')
  await expect(cell(page,'message').locator('.hl-rule')).toHaveCount(3)
})

test('单元格菜单筛选、时间、复制、键盘及 Δt',async({page})=>{
  await menu(page,'service','仅看此值')
  await expect.poll(()=>page.evaluate(()=>window.query?.include.service)).toEqual(['orders'])
  await menu(page,'level','排除此值',1)
  await expect.poll(()=>page.evaluate(()=>window.query?.exclude.level)).toEqual(['ERROR'])
  await menu(page,'time','设为时间起点')
  await expect.poll(()=>page.evaluate(()=>window.query?.range?.[0])).toBe(1700000000000000)
  await menu(page,'service','复制单元格')
  expect(await page.evaluate(()=>window.copied)).toBe('orders')
  await menu(page,'time','设为 Δt 基准行',1)
  await expect(cell(page,'delta',1)).toHaveText('基准 0 ms')
  await expect(cell(page,'delta')).toHaveText('-420 ms')
  await menu(page,'time','清除 Δt 基准')
  await expect(cell(page,'delta',1)).toHaveText('+420 ms')
  await cell(page,'time').click({button:'right'})
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitem',{name:'排除此值'})).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
})

test('可选列、拖拽宽度与排序、固定、换行、时钟偏移',async({page})=>{
  await expect(cell(page,'delta')).toHaveCount(0)
  await workspaceMenu(page,'view','表格列')
  await page.getByLabel('Δt',{exact:true}).check()
  await page.getByTitle('固定列').first().click()
  await page.keyboard.press('Escape')
  await expect(cell(page,'time')).toHaveCSS('position','sticky')
  await expect(cell(page,'time')).toHaveAttribute('title',/偏移 \+500 ms/)
  await workspaceMenu(page,'view','自动换行')
  await expect(cell(page,'message')).toHaveCSS('white-space','pre-wrap')
  const handle=page.locator('.head .time .col-resize')
  const box=await handle.boundingBox()
  await page.mouse.move(box.x+3,box.y+5)
  await page.mouse.down()
  await page.mouse.move(box.x+63,box.y+5,{steps:6})
  await page.mouse.up()
  await expect(cell(page,'time')).toHaveCSS('width','188px')
  await page.locator('.head .service').dragTo(page.locator('.head .level'))
  await expect(page.locator('.head button').nth(1)).toHaveClass('service')
  await sources(page);await page.locator('.library-source').first().hover();await page.getByTitle('解析规则').first().click()
  await page.getByLabel('时钟偏移 (ms)').fill('-500')
  await expect.poll(()=>page.evaluate(()=>window.calls.filter(item=>item.command==='preview').at(-1)?.args.rule.time_shift_ms)).toBe(-500)
})

test('JSON/XML 树、内嵌解析、字段与划选解码、堆栈及续读',async({page})=>{
  await cell(page,'message').click()
  await page.locator('.details .tabs').getByText('原文').click()
  await page.getByText('树形视图').click()
  await page.getByText('展开全部').click()
  await expect(page.locator('.json-tree')).toContainText('code: 200')
  await page.getByText('折叠至第 2 层').click()
  await expect(page.locator('.json-tree')).not.toContainText('code: 200')
  const path=page.locator('[title="$.request.id"]')
  await path.locator('../..').hover()
  await path.click()
  expect(await page.evaluate(()=>window.copied)).toBe('$.request.id')
  await page.getByText('解析内嵌 JSON').click()
  await expect(page.locator('.json-tree')).toContainText('err: 500')
  await page.locator('.details .tabs').getByText('字段',{exact:true}).click()
  await expect(page.getByText('解码 Unix Epoch')).toHaveCount(3)
  for(const [label,expected] of [['Unix Epoch','2023-11'],['URL','a b'],['Base64','Hello'],['JWT','Payload']]){
    const summary=page.getByText('解码 '+label).first()
    await summary.click()
    await expect(summary.locator('..').locator('pre')).toContainText(expected)
  }
  await expect(page.getByText('展开堆栈 · 4 行')).toBeVisible()
  await cell(page,'message',1).click()
  await page.getByText('展开堆栈 · 4 行').click()
  await expect(page.locator('.frame-framework')).toHaveCount(2)
  await cell(page,'message',2).click()
  await page.locator('.details .tabs').getByText('原文').click()
  const more=page.getByText('加载后续 64 KiB')
  await more.click()
  await more.click()
  await expect(more).toHaveCount(0)
  await expect(page.locator('.formatted-preview')).toHaveText('prefixfirstlast')
  await cell(page,'message',3).click()
  await page.getByText('树形视图').click()
  await expect(page.locator('.json-tree')).toContainText('val')
  await cell(page,'message',4).click()
  await page.locator('.formatted-preview').evaluate(node=>{
    getSelection().selectAllChildren(node)
    node.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}))
  })
  await expect(page.getByText('解码 Base64')).toBeVisible()
})

test('快速跨窗后保留首条可见记录，切换摘要、原文、键值和表格填满视口',async({page})=>{
  const list=page.locator('.virtual-list')
  const top=()=>list.evaluate(node=>[...node.children].find(row=>row.offsetTop+row.offsetHeight>node.scrollTop)?.dataset.key)
  await page.locator('.event').first().click()
  await list.evaluate(node=>{node.scrollTop=200*32+4})
  await expect.poll(top).toBe('1-201')
  for(const name of ['智能摘要','原文','键值','表格 · 通用','自动换行','紧凑行高']){
    await workspaceMenu(page,'view',name)
    await page.keyboard.press('Escape')
    await expect.poll(top).toBe('1-201')
    await expect.poll(()=>list.evaluate(node=>node.lastElementChild.offsetTop+node.lastElementChild.offsetHeight>=node.scrollTop+node.clientHeight)).toBe(true)
  }
})

test('滚动缓存预读并校验版本，跨窗读取落后时只提交最后一次定位',async({page})=>{
  await menu(page,'service','仅看此值')
  await page.waitForFunction(()=>window.calls.some(call=>call.command==='query_window'&&call.args.columns))
  await page.evaluate(()=>{
    const core=window.__TAURI__.core
    const original=core.invoke
    window.bufferReads=[]
    core.invoke=async(command,args)=>{
      if(command!=='query_window'||!args.buffered)return original(command,args)
      window.bufferReads.push(args)
      if(args.reuseEpoch)return {reuse:true}
      if(args.start>=128&&!window.finishScroll)await new Promise(resolve=>{window.finishScroll=resolve})
      return {...await original(command,args),pageEpoch:[1,0]}
    }
  })
  const list=page.locator('.virtual-list')
  const scroll=index=>list.evaluate((node,index)=>{node.scrollTop=index*32},index)
  await scroll(21)
  await page.waitForFunction(()=>window.bufferReads.length>0)
  await scroll(39)
  await page.waitForFunction(()=>window.bufferReads.some(read=>read.reuseEpoch))
  await expect(list).toHaveAttribute('aria-busy','false')
  await scroll(230)
  await page.waitForFunction(()=>window.finishScroll)
  expect(await page.evaluate(()=>window.bufferReads.at(-1).limit)).toBe(64)
  await scroll(350)
  await page.waitForTimeout(60)
  await scroll(90)
  await page.waitForTimeout(60)
  await page.evaluate(()=>window.finishScroll())
  await expect(list).toHaveAttribute('aria-busy','false')
  await expect(list.locator('[data-key="1-91"]')).toBeInViewport()
  expect(await page.evaluate(()=>window.bufferReads.some(read=>read.start>=300))).toBe(false)
})

test('预读不阻塞主动跳转，取消慢请求后恢复并忽略过期结果',async({page})=>{
  await menu(page,'service','仅看此值')
  await page.waitForFunction(()=>window.calls.some(call=>call.command==='query_window'&&call.args.columns))
  await page.evaluate(()=>{
    const core=window.__TAURI__.core
    const invoke=core.invoke
    core.invoke=async(command,args)=>{
      if(command==='query_window'&&args.buffered){
        if(args.limit>64)await new Promise(resolve=>{window.releaseWarm=resolve})
        else if(args.start>250)await new Promise(resolve=>{window.releaseSlow=resolve})
      }
      return invoke(command,args)
    }
  })
  const list=page.locator('.virtual-list')
  const scroll=index=>list.evaluate((node,index)=>{node.scrollTop=index*32},index)
  await scroll(21)
  await page.waitForFunction(()=>!!window.releaseWarm)
  await scroll(180)
  await expect(list.locator('[data-key="1-181"]')).toBeInViewport()
  await scroll(330)
  await expect(page.locator('.scroll-position')).toContainText('目标位置')
  await page.getByText('取消定位').click()
  await expect(list).toHaveAttribute('aria-busy','false')
  await page.evaluate(()=>{window.releaseWarm();window.releaseSlow()})
  await expect(list.locator('[data-key="1-181"]')).toBeInViewport()
})

test('多来源原文预读命中立即填充视口，校验后复制完整长行',async({page})=>{
  await page.evaluate(async()=>{
    const core=window.__TAURI__.core
    const invoke=core.invoke
    const [file]=(await invoke('status')).files
    window.testFiles=Array.from({length:10},(_,index)=>({...file,id:index+1,count:40,done:true}))
    window.fullLine='正文'.repeat(3000)+' END'
    core.invoke=async(command,args)=>{
      if(command!=='view_window')return invoke(command,args)
      if(args.reuseEpoch){
        await new Promise(resolve=>{window.validate=resolve})
        return {reuse:true}
      }
      const rows=await invoke(command,args)
      if(!args.rawList||!args.buffered){
        if(args.limit===1&&args.start===39)rows[0]={...rows[0],raw:window.fullLine}
        return rows
      }
      if(args.limit>64)window.warmed=args.limit
      return {start:args.start,pageEpoch:[1,0],rows:rows.map(row=>({
        ...row,raw:row.line===40?window.fullLine.slice(0,2048):row.raw,
        message:undefined,partial:true,detailIndex:row.line-1,previewOnly:row.line===40
      }))}
    }
  })
  await page.waitForFunction(()=>window.calls.some(call=>call.command==='view_window'&&call.args.ids.length===10))
  await workspaceMenu(page,'view','原文')
  const list=page.locator('.virtual-list')
  await expect(list.locator('[data-key="1-40"] .truncated')).toHaveCount(1)
  await list.evaluate(node=>{node.scrollTop=21*32})
  await page.waitForFunction(()=>window.warmed)
  await list.evaluate(node=>{node.scrollTop=39*32})
  await page.waitForFunction(()=>window.validate)
  await expect(list).toHaveAttribute('aria-busy','true')
  await expect(list.locator('[data-key="1-75"]')).toHaveCount(1)
  const row=list.locator('[data-key="1-40"]')
  await expect(row).toBeInViewport()
  await expect(row).toHaveCSS('pointer-events','none')
  await page.evaluate(()=>window.validate())
  await expect(list).toHaveAttribute('aria-busy','false')
  await row.click({button:'right'})
  await page.getByRole('menuitem',{name:'复制整行',exact:true}).click()
  await page.waitForFunction(()=>window.copied===window.fullLine)
})

for(const sources of [1,20]){
  test(`${sources===1?'索引中':'多来源'}连续拖动时只读取在途窗口和最终落点`,async({page})=>{
    const list=page.locator('.virtual-list')
    await page.evaluate(async sources=>{
      const core=window.__TAURI__.core
      const invoke=core.invoke
      const [file]=(await invoke('status')).files
      window.testFiles=Array.from({length:sources},(_,index)=>({
        ...file,id:index+1,name:`${index}.log`,path:`/${index}.log`,done:sources>1,
        count:Math.floor(25673/sources)+Number(index<25673%sources)
      }))
      window.reads=[]
      core.invoke=async(command,args)=>{
        if(command!=='view_window')return invoke(command,args)
        if(args.start>0){
          window.reads.push(args.start)
          if(window.reads.length===1)await new Promise(resolve=>{window.releaseWindow=resolve})
        }
        const rows=await invoke(command,{...args,start:0})
        return rows.map((row,index)=>({...row,line:args.start+index+1}))
      }
    },sources)
    await expect(list).toHaveAttribute('aria-rowcount','25673')
    await list.evaluate(node=>{node.scrollTop=5000*32})
    await page.waitForFunction(()=>!!window.releaseWindow)
    await expect(page.locator('.scroll-position')).toBeVisible()
    await expect(page.locator('.scroll-position')).toContainText(/5,?001/)
    await expect(list).toHaveAttribute('data-held','')
    expect(await list.evaluate(node=>{
      const top=node.getBoundingClientRect().top
      return node.firstElementChild.getBoundingClientRect().top<=top
        &&node.lastElementChild.getBoundingClientRect().bottom>=top+node.clientHeight
        &&getComputedStyle(node,'::after').backgroundImage==='none'
    })).toBe(true)
    await list.evaluate(async node=>{
      for(const index of [10000,18000,13000,25673]){
        node.scrollTop=index*32
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
      }
    })
    await page.evaluate(()=>window.releaseWindow())
    await expect(list).toHaveAttribute('aria-busy','false')
    await expect(list.locator('[data-key="1-25673"]')).toBeInViewport()
    await expect(page.locator('.scroll-position')).toBeHidden()
    await expect(list).not.toHaveAttribute('data-held','')
    await expect(page.locator('footer .window-status')).toHaveCount(0)
    expect(await page.evaluate(()=>window.reads)).toEqual([5000-16,25673-64])
  })
}

test('换行列表在读取下一窗时快速回顶，不留下空白占位',async({page})=>{
  await workspaceMenu(page,'view','自动换行')
  await page.keyboard.press('Escape')
  await page.evaluate(()=>{
    const core=window.__TAURI__.core
    const invoke=core.invoke
    core.invoke=async(command,args)=>{
      if(['view_window','query_window'].includes(command)&&args.start>0&&!window.resumeRead){
        await new Promise(resolve=>{window.resumeRead=resolve})
      }
      return invoke(command,args)
    }
  })
  const list=page.locator('.virtual-list')
  await list.evaluate(node=>node.scrollTop=node.scrollHeight)
  await page.waitForFunction(()=>!!window.resumeRead)
  await expect(page.locator('footer .window-status')).toBeVisible()
  await expect(page.locator('.loading-window')).toHaveCount(0)
  await list.evaluate(node=>node.scrollTop=0)
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{window.resumeRead();resolve()}))))
  await expect(list).toHaveAttribute('aria-busy','false')
  await expect(page.locator('footer .window-status')).toHaveCount(0)
  await expect(list.locator('[data-key="1-1"]')).toBeInViewport()
  expect(await list.evaluate(node=>node.firstElementChild.getBoundingClientRect().top-node.getBoundingClientRect().top)).toBe(0)
})

test('滚动加载、标尺、尾部预览及跨窗书签定位',async({page})=>{
  await page.getByTitle('跳至末尾预览').click()
  await expect(page.getByRole('dialog')).toContainText('record 400')
  await page.keyboard.press('Escape')
  await menu(page,'time','添加或移除书签')
  await page.locator('.list').evaluate(list=>{list.scrollTop=200*32})
  await expect(page.locator('[data-key="1-201"]')).toBeVisible()
  const ruler=page.locator('.overview-ruler')
  await expect(ruler).toHaveCount(0)
  await workspaceMenu(page,'view','概览标尺')
  await page.keyboard.press('Escape')
  await expect(ruler).toBeVisible()
  await expect(ruler.locator('span')).toHaveCount(0)
  await ruler.click()
  await expect(page.locator('.event.selected')).toHaveCount(1)
  await workspaceMenu(page,'view','概览标尺')
  await page.keyboard.press('Escape')
  await expect(ruler).toHaveCount(0)
  await workspaceMenu(page,'view','分屏面板')
  await page.locator('.find-split').getByText('#1',{exact:true}).click()
  await expect(page.locator('.event.selected')).toHaveAttribute('data-key','1-1')
  await page.setViewportSize({width:440,height:650})
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(440)
})

test('结果内查找分屏切换命中批次、定位并收起',async({page})=>{
  await page.keyboard.press('Control+f')
  await page.getByLabel('查找内容').fill('alpha')
  await page.getByLabel('查找内容').press('Enter')
  await workspaceMenu(page,'view','分屏面板')
  const split=page.locator('.find-split')
  await split.getByText('下一批').click()
  await split.getByText('#211').click()
  await expect(page.locator('.event.selected')).toHaveAttribute('data-key','1-211')
  await split.getByText('收起').click()
  await expect(split).toHaveCount(0)
})

test('工作区恢复高亮、固定列和换行',async({page})=>{
  await workspaceMenu(page,'view','高亮规则')
  await page.getByLabel('高亮关键词').fill('alpha')
  await page.getByText('添加高亮').click()
  await page.keyboard.press('Escape')
  await workspaceMenu(page,'view','表格列')
  await page.getByTitle('固定列').first().click()
  await page.keyboard.press('Escape')
  await workspaceMenu(page,'view','自动换行')
  await workspaceMenu(page,'more','管理工作区')
  await page.getByText('保存工作区',{exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>window.saved?.layout.pinned)).toEqual(['time'])
  await workspaceMenu(page,'view','自动换行')
  await workspaceMenu(page,'view','高亮规则')
  await page.getByText('删除',{exact:true}).click()
  await page.keyboard.press('Escape')
  await workspaceMenu(page,'more','管理工作区')
  await page.getByText('打开工作区',{exact:true}).click()
  await page.getByText('继续',{exact:true}).click()
  await expect(cell(page,'message').locator('mark.hl-rule')).toHaveCount(2)
  await expect(cell(page,'time')).toHaveCSS('position','sticky')
  await workspaceMenu(page,'view')
  await expect(page.locator('.view-menu').getByText('自动换行')).toHaveAttribute('aria-checked','true')
})
