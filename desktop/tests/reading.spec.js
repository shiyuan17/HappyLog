import {test,expect} from '@playwright/test'
import {preview} from 'vite'
import {menu,sources} from './menus'

let server
test('筛选按钮对齐、时段悬浮不改变列表位置',async({page})=>{
  await start(page)
  for(const [width,height] of [[1440,900],[980,720],[440,480]]){
    await page.setViewportSize({width,height})
    await page.locator('.filter-toggle').click()
    await expect(page.locator('.quick-row')).toHaveCount(4)
    for(const row of await page.locator('.quick-row').all()){
      const middle=await row.locator('button').evaluateAll(items=>items.map(item=>item.offsetTop+item.offsetHeight/2))
      expect(Math.max(...middle)-Math.min(...middle)).toBeLessThan(2)
    }
    const top=async()=> (await page.locator('.event').first().boundingBox()).y
    const before=await top()
    await page.locator('.time-toggle').click()
    await expect(page.locator('.advanced')).toHaveCount(0)
    await expect(page.locator('.time-panel')).toBeInViewport({ratio:.99})
    expect(await top()).toBe(before)
    await page.keyboard.press('Escape')
    await expect(page.locator('.range')).toHaveCount(0)
  }
})
test('JSON 原始列、嵌套字段、视图隔离及 A/B 多选',async({page})=>{
  await page.addInitScript(()=>{
    const files=Array.from({length:10},(_,index)=>({id:index+1,name:`server-${index+1}.jsonl`,count:1,size:300,done:true}))
    const data={z:1,request:'req09',level:'warn',duration:'2s',service:'app',trace:'trace03',user:{id:42},a:null}
    const rows=files.map(({id})=>({id,line:1,end:1,time:'',raw:JSON.stringify(data),fields:{z:'1',request:'req09',level:'warn',duration:'2s',service:'app',trace:'trace03','user.id':'42',a:'null'},level:'WARN',ms:2000,message:'event'}))
    window.__TAURI__={core:{invoke:async(command,args)=>{
      if(command==='status')return {files,warnings:[]}
      if(command==='view_window')return rows.filter(row=>args.ids.includes(row.id))
      if(command==='search')window.searched=true
      if(command==='compare_logs')window.compared=args.request
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await expect(page.locator('.view-menu')).toContainText('JSON')
  const headers=page.locator('.head button')
  await expect(headers).toHaveText(['z','request','level','duration','service','trace','user'])
  await expect(page.locator('.event').first().locator('[data-field=request]')).toHaveText('req09')
  await menu(page,'view','JSON 字段设置')
  const panel=page.getByRole('dialog')
  await panel.getByLabel('搜索字段名称').fill('user.id')
  await panel.getByRole('checkbox',{name:'user.id'}).check()
  await panel.getByText('完成').click()
  await expect(headers.last()).toHaveText('user.id')
  await menu(page,'view','表格 · 通用')
  await expect(headers).not.toHaveCount(8)
  await menu(page,'view','表格 · JSON')
  await page.setViewportSize({width:440,height:480})
  await expect(headers).toHaveCount(8)
  expect(await page.evaluate(()=>window.searched)).toBeFalsy()
  await menu(page,'analysis','对比')
  await panel.getByText('清空选择').click()
  await expect(panel.getByText('开始对比')).toBeDisabled()
  await panel.getByLabel('搜索日志来源').fill('server-1')
  await panel.getByLabel('全选 基准 A').check()
  await panel.getByLabel('搜索日志来源').fill('')
  await panel.getByLabel('对比 B server-2.jsonl').check()
  await panel.getByText('开始对比').click()
  await expect.poll(()=>page.evaluate(()=>window.compared)).toMatchObject({left_ids:[1,10],right_ids:[2]})
})
test.beforeAll(async()=>{server=await preview({preview:{host:'127.0.0.1',port:0}})})
test.afterAll(async()=>{await server.close()})

async function start(page,mixed=false){
  await page.setViewportSize({width:1440,height:900})
  await page.addInitScript(mixed=>{
    const files=[{id:1,name:'gateway.jsonl',size:40000,count:64,done:true}]
    if(mixed)files.push({id:2,name:'worker.log',size:500,count:4,done:true})
    window.calls=[]
    const rows=files.flatMap(file=>Array.from({length:file.count},(_,index)=>{
      const http=file.id===1&&index!==6
      const fields=http?{method:index%2?'POST':'GET',path:'/api/orders/'+index,status:index%9?'200':'504','user.id':'46877'}:{}
      return {fields,id:file.id,line:index+1,end:index+1,time:'10:24:18',stamp:1788575058317000+index*18000,service:'gateway',message:'Request received',raw:'Request received',level:'INFO',ms:http?index%9?index*5:1286:null}
    }))
    window.__TAURI__={core:{invoke:async(command,args)=>{
      window.calls.push({command,args})
      if(command==='status')return {files,warnings:[]}
      if(command==='view_window')return rows.filter(row=>args.ids.includes(row.id)).slice(args.start,args.start+args.limit)
      if(command==='query_window')return {rows:rows.slice(0,64),start:0}
      if(command==='poll_query')return {summary:{count:64,facets:{},errors:[],bins:[],columns:{service:true,duration:true}}}
    }}}
  },mixed)
  await page.goto(server.resolvedUrls.local[0])
  await expect(page.locator('.event').first()).toBeVisible()
}
test('UI-01/04/06/10/14/18 · HTTP 表格密度、模式和详情',async({page})=>{
  await start(page)
  await expect(page.locator('.view-menu')).toContainText('HTTP')
  await expect(page.locator('aside')).toBeHidden()
  await expect(page.locator('.timeline')).toHaveCount(0)
  await expect(page.locator('.request-cell').nth(6)).toHaveText('Request received')
  const dimensions=await page.evaluate(()=>{
    const rows=[...document.querySelectorAll('.event')].map(row=>row.getBoundingClientRect())
    const bottom=document.querySelector('.list').getBoundingClientRect().bottom
    return {top:rows[0].top,height:rows[0].height,complete:rows.filter(row=>row.bottom<=bottom).length}
  })
  console.log('1440x900',dimensions)
  expect(dimensions.top).toBeLessThanOrEqual(150)
  expect(dimensions.height).toBe(32)
  expect(dimensions.complete).toBeGreaterThanOrEqual(22)
  await page.screenshot({path:'src-tauri/target/checks/reading.png'})
  await page.locator('.event').first().click()
  await expect(page.locator('.details .tabs [aria-pressed=true]')).toHaveText('字段')
  const searches=()=>page.evaluate(()=>window.calls.filter(entry=>entry.command==='search').length)
  const before=await searches()
  for(const view of ['原文','键值','表格 · HTTP']){
    await menu(page,'view',view)
    await expect(page.locator('.event.selected')).toHaveAttribute('data-key','1-1')
  }
  expect(await searches()).toBe(before)
  await page.locator('.field-row').filter({hasText:'46877'}).hover()
  await page.getByTitle('加入表格 user.id').click()
  await expect(page.locator('.head')).toContainText('user.id')
  for(const [width,height,placement] of [[1920,1080,'side'],[1240,800,'side'],[980,720,'bottom'],[760,600,'overlay'],[440,540,'overlay'],[440,480,'overlay']]){
    await page.setViewportSize({width,height})
    await expect(page.locator('.reading-body')).toHaveClass(new RegExp(placement+'-detail'))
    await expect(page.locator('.details')).toBeInViewport({ratio:.99})
    await expect(page.locator('.view-menu')).toBeInViewport({ratio:.99})
  }
})
test('UI-02/05 · 混合来源使用通用列，单独选择后重新匹配',async({page})=>{
  await start(page,true)
  await expect(page.locator('.view-menu')).toContainText('通用')
  await sources(page)
  await page.locator('.source .select').first().click()
  await expect(page.locator('.view-menu')).toContainText('HTTP')
  await expect(page.locator('.event')).toHaveCount(64)
})
test('UI-07 · 快捷条件和带管道的手写条件分别撤销',async({page})=>{
  await start(page)
  await page.locator('.filter-toggle').click()
  await page.getByText('自定义条件表达式').click()
  await page.locator('.query-editor textarea,.query-editor input').first().fill('service = "a|b" | stats count() by service')
  await page.getByText('应用筛选').click()
  await expect(page.locator('.tag')).toHaveCount(1)
  await page.locator('.filter-toggle').click()
  await page.getByText('HTTP 5xx').click()
  await expect(page.locator('.tag')).toHaveCount(2)
  const expression=()=>page.evaluate(()=>window.calls.filter(entry=>entry.command==='search').at(-1).args.query.expression)
  expect(await expression()).toBe('(service = "a|b") AND (status >= 500 AND status < 600) | stats count() by service')
  await page.locator('.tag').last().click()
  await expect.poll(expression).toBe('service = "a|b" | stats count() by service')
})
