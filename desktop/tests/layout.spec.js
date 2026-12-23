import {test,expect} from '@playwright/test'
import {readFileSync} from 'node:fs'
import {preview} from 'vite'
let server
test.beforeAll(async()=>{server=await preview({preview:{host:'127.0.0.1',port:0}})})
test.afterAll(async()=>{await server.close()})
test('重新载入相同行数的文件会刷新原文',async({page})=>{
  await page.addInitScript(()=>{
    let raw='before'
    const file={id:1,name:'app.log',path:'/demo/app.log',count:1,encoding:'UTF-8',cached:true,done:true}
    window.__TAURI__={core:{invoke:async cmd=>{
      if(cmd==='status')return {files:[file],warnings:[]}
      if(cmd==='change')raw='after'
      if(cmd==='view')return [{id:1,line:1,end:1,raw,message:raw,fields:{},time:''}]
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await expect(page.locator('.event')).toContainText('before')
  await page.getByTitle('重新载入').click()
  await expect(page.locator('.event')).toContainText('after')
})
test('阅读、复制和窄窗口保留定位',async({page,context})=>{
  await context.grantPermissions(['clipboard-read','clipboard-write'])
  await page.setViewportSize({width:1240,height:800})
  const raw=readFileSync('examples/database.log','utf8').split('\n').slice(0,2).join('\n')
  await page.addInitScript(raw=>{
    const files=[]
    const event={id:1,line:1,end:2,raw,level:'INFO',message:raw.split('sql=')[1],fields:{service:'db',trace:'A002',sql:raw.split('sql=')[1]},trace:'A002',service:'db',ms:4200,time:'10:21:06.300'}
    window.__TAURI__={core:{invoke:async(cmd)=>{
      if(cmd==='sample') files.push({id:1,name:'database.log',path:'/demo/database.log',count:1,encoding:'UTF-8',cached:true,done:true})
      if(cmd==='status')return {files:structuredClone(files),warnings:[]}
      if(cmd==='view')return [event]
    }}}
  },raw)
  await page.goto(server.resolvedUrls.local[0])
  await expect(page.getByText('拖入日志文件或文件夹')).toBeVisible()
  await expect(page.getByText('打开文件夹')).toBeVisible()
  await page.screenshot({path:'test-results/start.png'})
  await page.getByText('查看示例').click()
  await page.locator('.select').click()
  await page.locator('.event').press('Enter')
  await page.getByText('复制原文').click()
  expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe(raw)
  await page.getByTitle('切换浅色').click()
  await page.setViewportSize({width:440,height:540})
  await page.getByTitle('管理来源').click()
  await expect(page.getByTitle('重新载入')).toBeInViewport()
  await page.keyboard.press('Escape')
  await expect(page.locator('aside')).toBeHidden()
  for(const view of ['原文','键值','表格']){
    await page.getByText(view,{exact:true}).click()
    await expect(page.locator('.event.selected')).toBeInViewport()
    await expect(page.locator('.content pre')).toHaveText(raw)
    expect(await page.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true)
  }
  await page.screenshot({path:'test-results/narrow.png'})
  await page.setViewportSize({width:440,height:480})
  await page.getByTitle('时间范围').click()
  await expect(page.locator('main>footer')).toBeInViewport({ratio:1})
  expect(await page.locator('.list').evaluate(list=>list.clientHeight)).toBeGreaterThanOrEqual(42)
  await page.keyboard.press('Escape')
  await expect(page.locator('.range')).toHaveCount(0)
  await expect(page.locator('.details')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.event')).toBeFocused()
})

test('文件夹导入后切换来源并取消时不能按未生效的条件导出',async({page})=>{
  await page.addInitScript(()=>{
    const files=[]
    const rows=['ERROR','INFO'].map((level,index)=>({level,id:index+1,line:1,end:1,time:'',fields:{},message:'app',raw:level}))
    let query
    window.__TAURI__={core:{invoke:async(cmd,args)=>{
      if(cmd==='choose_folder')files.push(...rows.map(row=>({id:row.id,name:row.id+'.log',encoding:'UTF-8',size:100,count:1,done:true})))
      if(cmd==='status')return {files,warnings:[]}
      if(cmd==='search')query=args.query
      if(cmd==='view')return rows.filter(row=>args.ids.includes(row.id))
      if(cmd==='poll_query'){
        if(query.ids.length===1)return {progress:{total:10,read:1}}
        return {summary:{count:query.include.level?1:2,facets:{level:[['ERROR',1]]},bins:[],errors:[]}}
      }
      if(cmd==='query_page')return {rows:query.include.level?rows.slice(0,1):rows}
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await page.getByText('打开文件夹').click()
  const input=page.getByLabel('查询内容')
  await input.fill('A002')
  await page.locator('.facet span').click()
  await expect(page.locator('.event')).toHaveCount(1)
  await expect(input).toHaveValue('A002')
  await page.locator('.select').first().click()
  await page.getByText('取消查询').click()
  await expect(page.getByText('重新查询')).toBeVisible()
  await expect(page.getByTitle('导出与存储')).toBeDisabled()
  await expect(page.locator('.event')).toHaveCount(0)
})

test('关键词、级别多选、空列和悬浮统计随查询同步',async({page})=>{
  await page.setViewportSize({width:1240,height:800})
  await page.addInitScript(()=>{
    const raw='文Document document'
    const marks=[[3,11],[12,20]]
    const files=[{id:1,name:'app.log',encoding:'UTF-8',size:120,count:2,done:true}]
    let query
    window.__TAURI__={core:{invoke:async(command,args)=>{
      if(command==='status')return {files,warnings:[]}
      if(command==='search')query=args.query
      if(command==='view')return []
      if(!query)return
      const levels=query.include.level??['INFO','DEBUG']
      if(command==='poll_query')return {summary:{count:levels.length,levelTotal:2,levels:{INFO:1,DEBUG:1},
        columns:{service:false,trace:levels.includes('DEBUG'),duration:false},facets:{type:[['http',2]]},
        bins:[{INFO:1,WARN:1,FATAL:1,ERROR:1,TRACE:1},{DEBUG:1}],origin:0,width:1000000,missing:0,errors:[]}}
      if(command==='query_page')return {rows:levels.map((level,index)=>({id:1,line:index+1,end:index+1,level,
        time:'',fields:{message:raw},raw,message:raw,...(query.text?{matched:true,marks,fieldMarks:{message:marks}}:{})}))}
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  const input=page.getByLabel('查询内容')
  await input.fill('Document')
  await input.press('Enter')
  const strip=page.locator('.level-strip')
  await strip.getByText('INFO').click()
  await expect(page.locator('.event')).toHaveCount(1)
  await expect(page.locator('.head button')).toHaveCount(3)
  for(const mode of ['表格','原文','键值']){
    await page.getByText(mode,{exact:true}).click()
    await expect(page.locator('.event mark')).toHaveText(['Document','document'])
  }
  await strip.getByText('DEBUG').click()
  await expect(page.locator('.event')).toHaveCount(2)
  await strip.getByText(/全部/).click()
  await expect(page.locator('.query-tags .tag')).toHaveText(['筛选 Document'])
  await page.locator('.bars>div').first().hover()
  await expect(page.getByRole('tooltip')).toContainText('INFO')
  await expect(page.getByRole('tooltip')).toBeInViewport({ratio:1})
  await page.locator('.bars>div').last().hover()
  await expect(page.getByRole('tooltip')).toContainText('DEBUG')
  await expect(page.getByRole('tooltip')).toBeInViewport({ratio:1})
  await page.mouse.down()
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await page.mouse.up()
  await page.setViewportSize({width:440,height:480})
  await page.getByLabel('级别和字段筛选').click()
  await expect(page.locator('.filter-menu')).toBeInViewport({ratio:1})
  await page.locator('.filter-menu').getByText('http').click()
  await expect(page.locator('.query-tags')).toContainText('类型 · type · http')
  await page.keyboard.press('Escape')
  await expect(page.locator('.filter-menu')).toHaveCount(0)
})

test('单框筛选、查找跳转和高级筛选保留当前范围',async({page})=>{
  await page.addInitScript(()=>{
    const files=[{id:1,name:'test.log',encoding:'UTF-8',size:200,count:3,done:true}]
    const rows=['INFO request','INFO request end','INFO start'].map((raw,index)=>({
      id:1,line:index+1,end:index+1,raw,message:raw,fields:{},time:'',level:'INFO'
    }))
    window.__TAURI__={core:{invoke:async(command,args)=>{
      if(command==='status')return {files,warnings:[]}
      if(command==='view')return rows
      if(command==='search')window.lastQuery=args.query
      if(command==='poll_query')return {summary:{count:3,hits:2,facets:{level:[['INFO',3]]},bins:[],errors:[]}}
      if(command==='query_page')return {rows,start:0,focus:args.hit}
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await expect(page.locator('.search input')).toHaveCount(1)
  await expect(page.locator('.search select')).toHaveCount(0)
  const input=page.getByLabel('查询内容')
  await input.fill('INFO')
  await input.press('Enter')
  await expect(page.locator('.tag')).toHaveText('筛选 INFO')
  await page.keyboard.press('Control+f')
  const find=page.getByLabel('查找内容')
  await expect(find).toBeFocused()
  await find.fill('request')
  await find.press('Enter')
  await expect(page.locator('.finder small')).toHaveText('1 / 2')
  await expect(page.locator('.event.selected')).toHaveAttribute('data-key','1-1')
  expect(await page.evaluate(()=>window.lastQuery)).toMatchObject({text:'request',find:true,within:[{text:'INFO'}]})
  await find.press('Enter')
  await expect(page.locator('.event.selected')).toHaveAttribute('data-key','1-2')
  await find.press('Shift+Enter')
  await expect(page.locator('.event.selected')).toHaveAttribute('data-key','1-1')
  await find.press('Escape')
  await expect(find).toHaveCount(0)
  await expect(input).toHaveValue('INFO')
  await page.setViewportSize({width:440,height:480})
  await page.getByLabel('查找',{exact:true}).click()
  await find.fill('request')
  await find.press('Enter')
  await expect(page.locator('.finder')).toBeInViewport({ratio:1})
  await page.getByTitle('仅显示命中项').click()
  await expect(page.locator('.tag')).toHaveText(['筛选 INFO','筛选 request'])
  await page.getByTitle('高级筛选',{exact:true}).click()
  const panel=page.locator('.advanced')
  await expect(panel).toBeInViewport({ratio:1})
  await panel.getByLabel('搜索范围').selectOption('message')
  await panel.getByText('INFO',{exact:true}).click()
  await panel.getByLabel('服务',{exact:true}).fill('api')
  await panel.getByLabel('Trace ID',{exact:true}).fill('A002')
  await panel.getByText('自定义条件表达式').click()
  await panel.getByLabel('条件表达式',{exact:true}).fill('status = 200')
  await panel.getByText('应用筛选').click()
  await expect(panel).toHaveCount(0)
  expect(await page.evaluate(()=>window.lastQuery)).toMatchObject({text:'request',field:'message',expression:'status = 200',
    include:{level:['INFO'],service:['api'],trace:['A002']},within:[{text:'INFO'}]})
  await page.getByText('清空',{exact:true}).click()
  await expect(input).toHaveValue('')
  await expect(page.locator('.tag')).toHaveCount(0)
})

test('来源卡片信息和空白都能选择，操作按钮独立',async({page})=>{
  await page.addInitScript(()=>{
    const files=[1,2].map(id=>({id,name:id+'.log',encoding:'UTF-8',size:3000000,count:1,done:true}))
    window.__TAURI__={core:{invoke:async command=>{
      if(command==='status')return {files,warnings:[]}
      if(command==='view')return []
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  const sources=page.locator('.source')
  await sources.first().locator('small').click()
  await expect(page.locator('main h1')).toHaveText('1.log')
  await sources.last().getByTitle('重新载入').click()
  await expect(page.locator('main h1')).toHaveText('1.log')
  await sources.last().click({position:{x:3,y:3}})
  await expect(page.locator('main h1')).toHaveText('2.log')
})

test('跨页方向键保持焦点，表格用本地时间',async({browser})=>{
  const page=await browser.newPage({timezoneId:'UTC'})
  await page.addInitScript(()=>{
    const time='2026-01-02T10:21:07+08:00'
    const rows=Array.from({length:65},(_,index)=>({id:1,line:index+1,end:index+1,raw:'text',message:'text',fields:{},time,stamp:Date.parse(time)*1000}))
    window.__TAURI__={core:{invoke:async(cmd,args)=>{
      if(cmd==='status')return {files:[{id:1,name:'app.log',size:3000000,count:65,done:true}],warnings:[]}
      if(cmd==='view')return rows.slice(args.start,args.start+64)
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await expect(page.getByText('生成时间图和字段统计')).toBeVisible()
  await expect(page.locator('.event').first()).toContainText('02:21:07.000')
  await page.locator('.event').last().press('ArrowDown')
  await expect(page.locator('[data-key="1-65"]')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(page.locator('[data-key="1-64"]')).toBeFocused()
  await page.close()
})
