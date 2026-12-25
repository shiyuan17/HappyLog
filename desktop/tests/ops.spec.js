import {menu} from './menus'
import {test,expect} from '@playwright/test'
import {preview} from 'vite'

let server
test.beforeAll(async()=>{server=await preview({preview:{host:'127.0.0.1',port:0}})})
test.afterAll(async()=>server.close())
const button=(page,name)=>page.getByRole('button',{name,exact:true})
async function command(page,name){
  await page.keyboard.press('Control+Shift+P')
  const input=page.locator('.phase-panel input').first()
  await input.fill(name)
  await input.press('Enter')
}
async function launch(page,live=false,large=false){
  page.setDefaultTimeout(5000)
  await page.addInitScript(({live,large})=>{
    const queries=new Map()
    const files=['gateway','database'].map((name,index)=>({id:index+1,name:'api.log',path:'/logs/'+name+'/api.log',
      encoding:'UTF-8',size:1200,count:index?2:1,done:true,rule:{format:'lines',fields:{}},
      live:live?{received:3,retained:3,unseen:0,evicted:0,nextLine:4,firstLine:1,revision:1}:null}))
    const rows=['504 timeout','SQL query','SQL finish'].map((raw,index)=>({id:index?2:1,line:index||1,end:index||1,raw,message:raw,
      level:index?'INFO':'ERROR',time:'2026-01-02T10:21:07Z',stamp:1767349267000000+index*1000,trace:'A002',service:index?'db':'api',fields:{}}))
    if(large)files[1].size=3000000
    window.calls=[]
    const invoke=async(command,args={})=>{
      window.calls.push({command,...args})
      const query=queries.get(args.token)
      const list=query?.lane!=null?rows.filter(row=>query.ids.includes(row.id)):rows
      switch(command){
        case 'status':return {files,warnings:[]}
        case 'list_sessions':return {active:1,sessions:[{id:1,title:'test'}]}
        case 'view_window':case 'view':
          if(args.rawList)return rows.map(row=>({...row,message:undefined,partial:true,detailIndex:row.line-1}))
          if(args.limit===1)return rows.filter(row=>row.id===args.ids[0]).slice(args.start,args.start+1)
          return rows
        case 'search':queries.set(args.token,args.query);return
        case 'poll_query':return {summary:{count:list.length,firstStamp:list[0].stamp,lastStamp:list.at(-1).stamp,facets:{},bins:[],errors:[],
          ...(query.related?{instances:[{anchor:[1,1],count:3}],source_ids:[1,2]}:{})}}
        case 'query_window':case 'query_page':return {start:0,rows:list}
        case 'list_rule_templates':return []
        case 'locate':return 0
        case 'prepare_pack':return {matched:3,context:0,total:3,samples:[{source:'api',line:1,text:'safe'}]}
        case 'choose':
        case 'choose_folder':{
          const id=files.length+1
          const name=command==='choose'?'selected.log':'backend.log.2026-12-09.0.gz'
          files.push({...files[0],id,name,path:'/logs/'+name,count:1})
          rows.push({...rows[0],id,raw:name,message:name})
          return [id]
        }
      }
    }
    window.__TAURI__={core:{invoke:async(...args)=>structuredClone(await invoke(...args))}}
  },{live,large})
  await page.goto(server.resolvedUrls.local[0])
  await expect(page.locator('.event').first()).toBeVisible()
}
test('默认原文不启动逐文件的表格采样',async({page})=>{
  await launch(page)
  await expect(page.locator('.view-menu .menu-trigger')).toHaveText('原文')
  await expect(page.locator('.event').first()).toContainText('504 timeout')
  const samples=()=>page.evaluate(()=>window.calls.filter(call=>call.command==='view_window'&&call.ids.length===1).length)
  expect(await samples()).toBe(0)
  await menu(page,'view','自动选择预设')
  await expect.poll(samples).toBe(2)
})

test('原文按来源内的位置补齐当前记录详情',async({page})=>{
  await launch(page,false,true)
  await page.locator('.event').last().click()
  await expect(page.locator('.details')).toBeVisible()
  const requests=await page.evaluate(()=>window.calls.filter(call=>call.command==='view_window'&&call.limit===1))
  expect(requests).toMatchObject([{ids:[2],start:1,chronological:false}])
})

test('原文切换记录时，详情补齐前后保持分栏宽度',async({page})=>{
  await page.setViewportSize({width:1440,height:900})
  await launch(page,false,true)
  const rows=page.locator('.event')
  await rows.first().click()
  await expect(page.locator('.details .content')).toContainText('504 timeout')
  const widths=()=>page.evaluate(()=>['.log-grid','.details'].map(selector=>document.querySelector(selector)?.offsetWidth??0))
  const before=await widths()
  expect(before[1]).toBeGreaterThan(0)
  await page.evaluate(()=>{
    const core=window.__TAURI__.core
    const invoke=core.invoke
    core.invoke=async(command,args)=>{
      if(command==='view_window'&&args.limit===1)await new Promise(resolve=>{window.finishDetail=resolve})
      return invoke(command,args)
    }
  })
  await rows.last().click()
  await page.waitForFunction(()=>!!window.finishDetail)
  expect(await widths()).toEqual(before)
  await page.evaluate(()=>window.finishDetail())
  await expect(page.locator('.details .content')).toContainText('SQL finish')
  expect(await widths()).toEqual(before)
})

test('多来源列、同请求证据预览和返回',async({page})=>{
  await launch(page)
  await menu(page,'view','自动选择预设')
  await expect(page.locator('.event').first()).toContainText('gateway/api.log')
  await page.locator('.event').first().click({button:'right'})
  await page.getByRole('menuitem',{name:'仅查看本次请求'}).click()
  await button(page,'导出本次请求').click()
  await expect(page.getByText(/已固定 3 条/)).toBeVisible()
  expect(await page.evaluate(()=>window.calls.find(call=>call.command==='prepare_pack').request.scope)).toBe('trace')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(page.locator('.event').first()).toBeVisible()
})
test('排障模板迁移只保留策略，应用后启动查询',async({page})=>{
  await launch(page)
  await command(page,'排障模板')
  await button(page,'数据库异常').click()
  await page.getByLabel('模板名称',{exact:true}).fill('订单123456')
  await button(page,'保存编辑').click()
  await page.getByText('导入 / 导出 JSON').click()
  await button(page,'导出 JSON').click()
  const data=JSON.parse(await page.getByLabel('模板 JSON').inputValue())
  expect(data).toEqual({version:1,scene:3,highlight:true,layout:'general',threshold:500})
  await button(page,'导入 JSON').click()
  await button(page,'应用场景').click()
  await expect.poll(()=>page.evaluate(()=>window.calls.filter(call=>call.command==='search').at(-1).query.expression)).toContain('deadlock')
})
test('并排独立窗口按时间定位，固定列不联动',async({page})=>{
  await launch(page)
  await command(page,'并排阅读')
  const lanes=page.locator('.ops-lane')
  await expect(lanes).toHaveCount(2)
  await expect(lanes.nth(1).locator('.ops-record')).toHaveCount(2)
  await lanes.first().locator('.ops-record').first().click()
  await expect(lanes.nth(1).locator('[aria-pressed=true].common-id')).toHaveCount(1)
  const calls=()=>page.evaluate(()=>window.calls.filter(item=>item.command==='locate'))
  expect((await calls())[0].target).toMatchObject({kind:'time',stamp:1767349267000000,lane:1})
  await button(lanes.nth(1),'固定').click()
  await lanes.first().locator('.ops-record').click()
  expect(await calls()).toHaveLength(1)
  await button(page,'添加第三栏').click()
  await expect(lanes).toHaveCount(3)
})
test('文件和文件夹直接显示新增日志，不需再次确认',async({page})=>{
  await launch(page)
  await command(page,'打开文件夹')
  await expect(page.locator('.event').last()).toContainText('backend.log.2026-12-09.0.gz')
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await page.keyboard.press('Control+o')
  await expect(page.locator('.event').last()).toContainText('selected.log')
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  expect(await page.evaluate(()=>window.calls.filter(item=>['choose','choose_folder'].includes(item.command))))
    .toEqual([{command:'choose_folder'},{command:'choose'}])
})
test('复现标记按接收位置筛选，滚动窗口随时间前进',async({page})=>{
  await launch(page,true)
  await page.getByLabel('滚动时间').selectOption('5')
  await expect.poll(()=>page.evaluate(()=>new Set(window.calls.filter(item=>item.query?.rolling===5).map(item=>item.query.range[1])).size)).toBeGreaterThan(1)
  await command(page,'复现标记')
  await button(page,'从现在开始标记').click()
  await button(page,'仅显示标记之后').click()
  await expect.poll(()=>page.evaluate(()=>window.calls.filter(call=>call.command==='search').at(-1).query.after_lines)).toEqual({'1':4,'2':4})
})
