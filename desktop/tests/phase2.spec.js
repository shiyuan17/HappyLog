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
      if(command==='status')return {files:[file],warnings:[]}
      if(command==='search')window.query=args.query
      if(command==='poll_query')return {summary:{count:rows.length,hits:window.query.find?2:0,levels:{INFO:399,ERROR:1},facets:{},bins:[{INFO:20},{ERROR:1}],origin:1700000000000000,width:1000000}}
      if(command==='view_window')return rows.slice(args.start,args.start+args.limit)
      if(command==='query_window'){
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
  })
  await page.goto(server.resolvedUrls.local[0])
  await expect(page.locator('.event')).toHaveCount(64)
})
const cell=(page,field,index=0)=>page.locator('.event').nth(index).locator('[data-field="'+field+'"]')
const menu=async(page,field,label,index=0)=>{
  await cell(page,field,index).click({button:'right'})
  await page.getByRole('menuitem',{name:label,exact:true}).click()
}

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
  await sources(page);await page.locator('.source').first().hover();await page.getByTitle('解析规则').first().click()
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
  await list.evaluate(node=>node.scrollTop=0)
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{window.resumeRead();resolve()}))))
  await expect(list).toHaveAttribute('aria-busy','false')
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
