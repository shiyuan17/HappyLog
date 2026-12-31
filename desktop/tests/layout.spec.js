import {chart,menu,sources,theme as setTheme} from './menus'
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
  await sources(page)
  await page.locator('.library-source').hover()
  await page.getByTitle('重新载入').click()
  await page.locator('.library-source .library-open').click()
  await expect(page.locator('.event')).toContainText('after')
})
test('阅读、复制和窄窗口保留定位',async({page,context})=>{
  await context.grantPermissions(['clipboard-read','clipboard-write'])
  await page.setViewportSize({width:1240,height:800})
  const raw=readFileSync('examples/database.log','utf8').split(/\r?\n/).slice(0,2).join('\n')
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
  await expect(page.getByRole('button',{name:'打开日志',exact:true})).toHaveCount(1)
  await expect(page.getByRole('button',{name:/^打开文件/})).toHaveCount(0)
  await expect(page.getByRole('button',{name:'粘贴日志'})).toBeVisible()
  await page.screenshot({path:'test-results/start.png'})
  await page.getByText('查看示例').click()
  await sources(page)
  await page.locator('.library-source .library-open').click()
  await page.locator('.event').press('Enter')
await page.getByTitle('复制原文').click()
  await page.locator('.details .tabs').getByText('原文').click()
  expect((await page.evaluate(()=>navigator.clipboard.readText())).replaceAll('\r\n','\n')).toBe(raw)
  await setTheme(page,'浅色')
  await page.setViewportSize({width:440,height:540})
  await page.getByTitle('管理来源').click()
  await page.locator('.library-source').hover()
  await expect(page.getByTitle('重新载入')).toBeInViewport()
  await page.locator('.library-nav-toggle').click()
  await expect(page.locator('aside.drawer')).toBeVisible()
  await page.locator('.drawer-backdrop').click({position:{x:430,y:3}})
  await expect(page.locator('.drawer-backdrop')).toHaveCount(0)
  await page.locator('.library-nav-toggle').click()
  await expect(page.locator('aside.drawer')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('aside')).toBeHidden()
  await page.locator('.library-nav-toggle').click()
  await page.locator('aside.drawer').getByRole('button',{name:/^日志浏览/}).click()
  for(const view of ['原文','键值','表格']){
    await menu(page,'view',view==='表格'?'表格 · 通用':view)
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

test('欢迎页品牌居中，全部日志使用单一滚动区域，阅读筛选不受来源数量影响',async({page})=>{
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'platform',{value:'MacIntel'})
    const files=[]
    const rows=[{id:1,line:1,end:1,raw:'ERROR',message:'ERROR',level:'ERROR',time:'',fields:{}}]
    window.__TAURI__={core:{invoke:async(command,args)=>{
      if(command==='status')return {files,warnings:[]}
      if(command==='sample')for(let id=1;id<=40;id++)files.push({id,name:id+'.log',size:120,count:1,done:true})
      if(command==='view')return rows
      if(command==='search')window.lastQuery=args.query
      if(command==='poll_query')return {summary:{count:1,levels:{ERROR:1},facets:{service:[['orders',1]],status:[['401',1]]}}}
      if(command==='query_page')return {rows}
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  const brand=page.locator('.welcome .brand')
  await expect(brand).toBeVisible()
  await page.evaluate(()=>document.fonts.ready)
  for(const width of [440,1240]){
    await page.setViewportSize({width,height:800})
    const box=await brand.boundingBox()
    expect(Math.abs(box.x+box.width/2-width/2)).toBeLessThan(1)
  }
  await page.getByText('查看示例').click()
  await sources(page)
  const side=page.locator('aside')
  const list=page.locator('.library-scroll')
  await expect(list.locator('.library-source')).toHaveCount(40)
  await expect(side.locator('.library-source')).toHaveCount(0)
  await expect(side.locator('footer,.facet,.shortcuts')).toHaveCount(0)
  await expect(list.locator('.library-source').last()).not.toBeInViewport()
  await list.locator('.library-source').last().scrollIntoViewIfNeeded()
  await expect(list.locator('.library-source').last()).toBeInViewport()
  await expect(list.locator('.library-source').first()).not.toBeInViewport()
  await expect(page.locator('.library-search')).toBeInViewport()
  await page.locator('.library-source .library-open').first().click()
  await page.getByLabel('筛选',{exact:true}).click()
  await page.locator('.advanced').getByText('慢 SQL',{exact:true}).click()
  await expect(page.locator('.tag')).toContainText('kind = sql AND duration >= 500ms')
  await page.getByLabel('筛选',{exact:true}).click()
  await page.getByText('字段分面',{exact:true}).click()
  const menu=page.locator('.filter-menu')
  await menu.getByText('orders').click()
  await expect(page.locator('.tag')).toHaveCount(2)
  await menu.getByTitle('排除 401').click()
  await expect(page.locator('.tag')).toHaveCount(3)
  expect(await page.evaluate(()=>window.lastQuery)).toMatchObject({include:{service:['orders']},exclude:{status:['401']},expression:'kind = sql AND duration >= 500ms'})
  await menu.getByText('服务',{exact:true}).click()
  await expect(menu.getByText('orders')).toBeHidden()
  await page.getByLabel('查询内容').click()
  await expect(menu).toBeHidden()
  await expect(page.locator('.reader-quick-links')).toBeVisible()
})

test('空进度和级别连续切换不会破坏界面',async({page})=>{
  await page.addInitScript(()=>{
    const files=[{id:1,name:'levels.log',path:'/demo/levels.log',encoding:'UTF-8',size:100,count:2,done:true,cached:true}]
    const rows=['DEBUG first','INFO second'].map((message,index)=>({id:1,line:index+1,end:index+1,level:message.split(' ')[0],message,raw:message,time:'',fields:{}}))
    let query
    let firstPoll=true
    window.__TAURI__={core:{invoke:async(command,args)=>{
      if(command==='status')return {files,warnings:[]}
      if(command==='view')return rows
      if(command==='search'){query=args.query;firstPoll=true;return}
      if(command==='poll_query'){
        if(firstPoll){firstPoll=false;return {progress:null}}
        const selected=query.include?.level||[]
        const visible=query.text==='none'?[]:selected.length?rows.filter(row=>selected.includes(row.level)):rows
        return {summary:{count:visible.length,levelTotal:rows.length,levels:{DEBUG:1,INFO:1},facets:{level:[['DEBUG',1],['INFO',1]]},bins:visible.length?[{DEBUG:1,INFO:1}]:[],origin:0,width:1000000,errors:[],columns:{service:false,trace:false,duration:false}}}
      }
      if(command==='query_page')return {rows:query.include?.level?.length?rows.filter(row=>query.include.level.includes(row.level)):rows}
      if(command==='cancel_query')return
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await menu(page,'view','自动选择预设')
  await chart(page)
  const strip=page.locator('.filter-strip .legend')
  await expect(strip).toBeVisible()
  await page.evaluate(async()=>{
    await document.fonts.ready
    window.headerPositions=new Set()
    const sample=()=>{
      window.headerPositions.add(document.querySelector('.head').getBoundingClientRect().top)
      window.sampleFrame=requestAnimationFrame(sample)
    }
    sample()
  })
  await strip.locator('.DEBUG').click()
  await expect(page.locator('.event')).toHaveCount(1)
  await strip.getByText(/^全部/).click()
  await expect(strip.getByRole('button',{name:/DEBUG/})).toBeEnabled()
  await strip.locator('.DEBUG').click()
  await expect(page.locator('.event')).toHaveCount(1)
  await expect(page.getByText('界面加载失败')).toHaveCount(0)
  await page.getByTitle('清空',{exact:true}).click()
  await expect(page.locator('.event')).toHaveCount(2)
  await expect(page.locator('main>.query-tags,main>.tabs .filter-toggle')).toHaveCount(0)
  await page.getByLabel('查询内容').click()
  await expect(page.getByTitle('撤销',{exact:true})).toBeVisible()
  await page.getByLabel('查询内容').fill('none')
  await page.getByLabel('查询内容').press('Enter')
  await expect(page.locator('.empty-chart')).toBeVisible()
  expect(await page.evaluate(()=>{
    cancelAnimationFrame(window.sampleFrame)
    return [...window.headerPositions]
  })).toHaveLength(2)
})

test('文件夹导入后切换来源并取消时不能按未生效的条件导出',async({page})=>{
  await page.addInitScript(()=>{
    const files=[]
    const rows=['ERROR','INFO'].map((level,index)=>({level,id:index+1,line:1,end:1,time:'',fields:{},message:'app',raw:level}))
    let query
    window.__TAURI__={core:{invoke:async(cmd,args)=>{
      if(cmd==='choose')files.push(...rows.map(row=>({id:row.id,name:row.id+'.log',encoding:'UTF-8',size:100,count:1,done:true})))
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
  await page.getByText('打开日志',{exact:true}).click()
  const input=page.getByLabel('查询内容')
  await input.fill('A002')
  await page.getByLabel('筛选',{exact:true}).click()
  await page.getByText('字段分面',{exact:true}).click()
  await page.locator('.filter-menu .facet span').click()
  await expect(page.locator('.event')).toHaveCount(1)
  await expect(input).toHaveValue('A002')
  await sources(page)
  await page.locator('.library-source .library-open').first().click()
  await page.getByText('取消查询').click()
  await expect(page.getByText('重新查询')).toBeVisible()
  await menu(page,'more')
  await expect(page.locator('.more-menu').getByText('导出与存储')).toBeDisabled()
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
  await menu(page,'view','自动选择预设')
  const input=page.getByLabel('查询内容')
  await input.fill('Document')
  await input.press('Enter')
  await chart(page)
  const strip=page.locator('.filter-strip .legend')
  await strip.locator('.INFO').click()
  await expect(page.locator('.event')).toHaveCount(1)
  await expect(page.locator('.head button')).toHaveCount(3)
  for(const mode of ['表格','原文','键值']){
    await menu(page,'view',mode==='表格'?'表格 · 通用':mode)
    await expect(page.locator('.event mark')).toHaveText(['Document','document'])
  }
  await strip.locator('.DEBUG').click()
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
  await page.getByLabel('筛选',{exact:true}).click()
  await page.getByText('字段分面',{exact:true}).click()
  await expect(page.locator('.advanced')).toBeInViewport({ratio:1})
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
  await menu(page,'more','查找')
  await find.fill('request')
  await find.press('Enter')
  await expect(page.locator('.finder')).toBeInViewport({ratio:1})
  await page.getByTitle('仅显示命中项').click()
  await expect(page.locator('.tag')).toHaveText(['筛选 INFO','筛选 request'])
  await page.getByLabel('搜索范围').click()
  await page.getByRole('option',{name:'消息',exact:true}).click()
  await page.getByTitle('筛选',{exact:true}).click()
  const panel=page.locator('.advanced')
  await expect(panel).toBeInViewport({ratio:1})
  await panel.getByText('INFO',{exact:true}).click()
  await panel.getByLabel('服务',{exact:true}).fill('api')
  await panel.getByLabel('Trace ID',{exact:true}).fill('A002')
  await panel.getByText('自定义条件表达式').click()
  await panel.getByLabel('条件表达式',{exact:true}).fill('status = 200')
  await expect.poll(()=>page.evaluate(()=>window.lastQuery.expression)).toBe('status = 200')
  await panel.getByTitle('关闭筛选').click()
  await expect(panel).toHaveCount(0)
  expect(await page.evaluate(()=>window.lastQuery)).toMatchObject({text:'request',field:'message',expression:'status = 200',
    include:{level:['INFO'],service:['api'],trace:['A002']},within:[{text:'INFO'}]})
  await page.getByRole('button',{name:'已选条件'}).click()
  await expect(page.locator('.tag-list .tag').last()).toBeVisible()
  await page.locator('.tag-list .tag').last().click()
  await expect(page.locator('.tag')).toHaveCount(5)
  await page.getByRole('button',{name:'清空',exact:true}).click()
  await expect(input).toHaveValue('')
  await expect(page.locator('.tag')).toHaveCount(0)
})

test('日志来源行悬浮和键盘聚焦显示工具条，移出后保持选中和行高',async({page})=>{
  await page.addInitScript(()=>{
    const files=[1,2].map(id=>({id,name:id+'.log',encoding:'UTF-8',size:3000000,count:1,done:true}))
    window.__TAURI__={core:{invoke:async command=>{
      if(command==='status')return {files,warnings:[]}
      if(command==='view')return []
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await sources(page,true)
  const sourceRows=page.locator('.library-source')
  await expect(sourceRows.first()).not.toContainText('UTF-8')
  await expect(sourceRows.first()).toContainText('1 条记录')
  await expect(sourceRows.first()).toContainText('2.9 MB')
  const first=sourceRows.first()
  const actions=first.locator('.library-actions')
  await expect(actions).toHaveCSS('opacity','0')
  const initial=await first.boundingBox()
  expect(initial.height).toBeGreaterThanOrEqual(42)
  expect(initial.height).toBeLessThan(48)
  await first.hover()
  await expect(actions.getByRole('button')).toHaveCount(6)
  await expect(actions).toHaveCSS('opacity','1')
  await expect(first.getByLabel('仅跟新增')).toBeVisible()
  await expect(first.getByLabel('从头跟随')).toBeVisible()
  expect(await first.boundingBox()).toEqual(initial)
  await first.locator('.library-open').click()
  await expect(page.locator('.source-picker span')).toHaveText('1.log')
  await page.locator('.source-picker').click()
  await expect(first).toHaveClass(/current/)
  await page.mouse.move(0,0)
  await sourceRows.last().hover()
  await expect(actions).toHaveCSS('opacity','0')
  await sourceRows.last().getByTitle('重新载入').click()
  await expect(first).toHaveClass(/current/)
  await page.locator('.library-title h1').click()
  await expect(sourceRows.last().locator('.library-actions')).toHaveCSS('opacity','0')
  await first.locator('.library-open').focus()
  await expect(actions).toHaveCSS('opacity','1')
  await page.keyboard.press('Tab')
  await expect(first.getByLabel('固定日志')).toBeFocused()
  await sourceRows.last().locator('.library-open').click()
  await expect(page.locator('.source-picker span')).toHaveText('2.log')
})

test('触屏直接显示来源操作，跟随命令使用对应文件',async({browser})=>{
  const page=await browser.newPage({hasTouch:true})
  await page.addInitScript(()=>{
    const files=[1,2].map(id=>({id,name:id+'.log',encoding:'UTF-8',size:3000000,count:0,done:true}))
    window.__TAURI__={core:{invoke:async(command,args)=>{
      if(command==='status')return {files,warnings:[]}
      if(command==='stream')window.follow=args
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await sources(page)
  const row=page.locator('.library-source').last()
  const actions=row.locator('.library-actions')
  await expect(actions).toHaveCSS('opacity','1')
  await expect(actions).toHaveCSS('position','static')
  await expect(row.getByTitle('移除来源')).toBeVisible()
  await row.getByLabel('从头跟随').tap()
  expect(await page.evaluate(()=>window.follow)).toMatchObject({id:2,action:'history'})
  await page.close()
})

test('跨页方向键保持焦点，表格用本地时间',async({browser})=>{
  const page=await browser.newPage({timezoneId:'UTC'})
  await page.addInitScript(()=>{
    const time='2026-01-02T10:21:07+08:00'
    const rows=Array.from({length:65},(_,index)=>({id:1,line:index+1,end:index+1,raw:'text',message:'text',fields:{},time,stamp:Date.parse(time)*1000}))
    window.__TAURI__={core:{invoke:async(cmd,args)=>{
      if(cmd==='search'){window.searches=(window.searches||0)+1;return}
      if(cmd==='poll_query')return {summary:{count:65,origin:rows[0].stamp,width:1000,bins:[{INFO:65}],levels:{INFO:65}}}
      if(cmd==='query_window')return {start:args.start,rows:rows.slice(args.start,args.start+args.limit)}
      if(cmd==='status')return {files:[{id:1,name:'app.log',size:3000000,count:65,done:true}],warnings:[]}
      if(cmd==='view')return rows.slice(args.start,args.start+64)
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await menu(page,'view','自动选择预设')
  await chart(page)
  await expect(page.locator('.filter-strip .legend .INFO')).toBeVisible()
  await expect(page.getByText('生成时间图和字段统计')).toHaveCount(0)
  await page.getByTitle('收起图表').click()
  await chart(page)
  expect(await page.evaluate(()=>window.searches)).toBe(1)
  await expect(page.locator('.event').first()).toContainText('02:21:07.000')
  await page.locator('.event').last().press('ArrowDown')
  await expect(page.locator('[data-key="1-65"]')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(page.locator('[data-key="1-64"]')).toBeFocused()
  await page.close()
})

test('桌面工作区、书签、跳转和全局同请求',async({page})=>{
  await page.addInitScript(()=>{
    const entries=Array.from({length:65},(_,index)=>({
      id:1,line:index+1,end:index+1,level:index===64?'ERROR':'INFO',time:'10:00:00',service:'orders',trace:'request-one',stamp:1780000000000000+index*1000,
      fields:{trace:'request-one',service:'orders',kind:'http'},message:index===64?'订单查询超时':'GET /api/v1/orders/4821 200 OK',raw:'INFO sample '+index,ms:index===64?5000:18
    }))
    let query
    let workspace
    const files=[{id:1,name:'gateway.jsonl',encoding:'UTF-8',size:1500,count:65,done:true,rule:{format:'jsonl'}}]
    window.__TAURI__={core:{invoke:async(command,args)=>{
      if(command==='workspace'){
        if(args.action==='open')return {view:workspace,status:{files,warnings:[]}}
        workspace=args.view
        return true
      }
      if(command==='status')return {files,warnings:[]}
      if(command==='search')query=args.query
      if(command==='context')return entries.slice(-args.radius-1)
      if(command==='locate')return 64
      if(command==='view')return entries.slice(args.start,args.start+64)
      if(!query)return
      const rows=query.pins?entries.slice(-1):entries
      if(command==='poll_query')return {summary:{count:rows.length,levelTotal:65,levels:{INFO:64,ERROR:1},columns:{service:true,duration:true,trace:true},
        facets:{level:[['INFO',64],['ERROR',1]],service:[['orders',65]]},bins:Array.from({length:65},(_,index)=>index===64?{ERROR:1}:{INFO:1}),origin:1780000000000000,width:1000,errors:[],missing:0}}
      if(command==='query_page')return {rows:rows.slice(args.start,args.start+64)}
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await expect(page.locator('.event')).toHaveCount(64)
  await sources(page,true)
  await page.locator('aside').getByRole('button',{name:/^日志浏览/}).click()
  const sidebar=page.locator('aside')
  const resizeHandle=page.locator('.sidebar-resizer')
  const beforeWidth=await sidebar.evaluate(element=>element.getBoundingClientRect().width)
  const handleBox=await resizeHandle.boundingBox()
  await page.mouse.move(handleBox.x+4,handleBox.y+200)
  await page.mouse.down()
  await page.mouse.move(handleBox.x+64,handleBox.y+200)
  await page.mouse.up()
  expect(await sidebar.evaluate(element=>element.getBoundingClientRect().width)).toBeGreaterThan(beforeWidth)
  await page.keyboard.press('Control+k')
  await expect(page.getByLabel('查询内容')).toBeFocused()
  await page.keyboard.press('F8')
  await expect(page.locator('.event.selected')).toHaveAttribute('data-key','1-65')
  await page.keyboard.press('b')
  await page.getByLabel('书签备注').fill('超时')
  await menu(page,'more','管理工作区')
  await page.mouse.click(10,10)
  await expect(page.getByText('保存工作区',{exact:true})).toHaveCount(0)
  await menu(page,'more','管理工作区')
  await page.getByText('保存工作区',{exact:true}).click()
  await expect(page.locator('.toast')).toContainText('工作区已保存')
  await expect(page.locator('dialog')).toHaveCount(0)
  await page.keyboard.press('PageUp')
  await expect(page.locator('.event')).toHaveCount(64)
  await menu(page,'more','管理工作区')
  await page.getByText('打开工作区',{exact:true}).click()
  await page.getByText('继续',{exact:true}).click()
  await expect(page.locator('.event.selected')).toHaveAttribute('data-key','1-65')
  await expect(page.getByLabel('书签备注')).toHaveValue('超时')
  await page.getByTitle('同请求').click()
  await expect(page.locator('.trace-row')).toHaveCount(64)
  await page.locator('.trace-row').first().click()
  await page.getByText('查看原文与上下文',{exact:true}).click()
  await expect(page.locator('.evidence .near')).toHaveCount(11)
  await page.keyboard.press('Escape')
  await expect(page.locator('.evidence')).toHaveCount(0)
  await expect(page.locator('.trace-row')).toHaveCount(64)
  await page.locator('.details .tabs').getByText('原文').click()
  await expect(page.locator('.event.selected')).toHaveAttribute('data-key','1-65')
  await page.getByText('上下文',{exact:true}).click()
  await page.getByLabel('上下文范围').selectOption('20')
  await expect(page.locator('.near')).toHaveCount(21)
  await menu(page,'view','专注阅读')
  await expect(page.locator('.event.selected')).toHaveClass(/stream/)
  await page.getByTitle('退出专注').click()
  await page.getByTitle('关闭详情 (Esc)').click()
  await page.keyboard.press('PageUp')
  await expect(page.locator('.event')).toHaveCount(64)
  for(const [width,height] of [[1440,900],[1240,800],[980,720],[440,540]]){
    await page.setViewportSize({width,height})
    await setTheme(page,'浅色')
    for(const theme of ['light','dark']){
      if(theme==='dark')await setTheme(page,'深色')
      await page.mouse.move(0,0)
      await page.evaluate(()=>Promise.all(document.getAnimations().map(animation=>animation.finished.catch(()=>{}))))
      await page.screenshot({path:'test-results/workspace-'+width+'-'+theme+'.png'})
      await expect(page.locator('.event').first()).toBeInViewport()
      expect(await page.locator('main').evaluate(element=>element.scrollWidth<=element.clientWidth)).toBe(true)
    }
  }
})

test('聚类区分超长记录与失败，按需预览并定位疑似重复事件',async({page})=>{
  await page.addInitScript(()=>{
    const row={id:1,line:3,end:3,raw:'ERROR failed',level:'ERROR',fields:{},time:'',linkedLine:2}
    let selected=0
    window.__TAURI__={core:{invoke:async(command,args)=>{
      if(command==='status')return {files:[{id:1,name:'demo.log',size:3000000,count:3,done:true}],warnings:[]}
      if(command==='view_window')return [row]
      if(command==='search')selected=Number(args.query.cluster?.scope==='all')
      if(command==='poll_query')return {summary:{groups:1,count:2,linkedPairs:1,errors:[],truncations:{1:{total:1,selected,examples:[{id:1,line:1,offset:0,bytes:2097152,selected}]}}}}
      if(command==='cluster_page')return [{id:1,total:2,start:0,message:'failed',traces:0}]
      if(command==='query_page')return {rows:[row]}
      if(command==='context'){window.contextLine=args.line;return [row]}
      if(command==='read_raw_slice')return {text:args.reveal===false&&args.byteStart===2095104?'masked tail':'unexpected'}
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await menu(page,'analysis','异常聚类')
  const notice=page.locator('.scan-notice')
  await expect(notice).toContainText('均未纳入当前结果')
  await expect(notice).not.toHaveClass(/danger|affected/)
  await notice.locator('summary').click()
  await expect(notice).toContainText('2.00 MiB')
  await notice.getByText('预览末尾').click()
  await expect(notice.locator('pre')).toHaveText('masked tail')
  await expect(page.locator('.cluster-links')).toContainText('疑似重复 1 对')
  await page.locator('.members summary').click()
  await page.getByText('疑似同一事件 · 第 2 行').click()
  await expect.poll(()=>page.evaluate(()=>window.contextLine)).toBe(2)
})

test('聚类使用后端整数时段，失败时不读取旧成员并可重试和恢复',async({page})=>{
  await page.addInitScript(()=>{
    const row={id:1,line:1,end:1,message:'timeout',raw:'timeout',level:'ERROR',fields:{},time:''}
    const first=1780000000000000
    window.pages=[]
    window.ranges=[]
    window.__TAURI__={core:{invoke:async(command,args)=>{
      if(command==='status')return {files:[{id:1,name:'demo.log',size:3000000,count:1,done:true}],warnings:[]}
      if(command==='view_window')return [row]
      if(command==='search'){
        window.ranges.push(args.query.range)
        if(window.ranges.length===2)throw Error('invalid number')
      }
      if(command==='poll_query')return {summary:{groups:1,count:1}}
      if(['query_page','cluster_page'].includes(command))window.pages.push(args.token)
      if(command==='cluster_page')return args.group?
        [{count:1,from:first,until:first+25001},{count:0,from:first+25001,until:first+50002}]:
        [{id:1,total:1,start:0,message:'timeout',first,last:first+1000017,traces:1}]
      if(command==='query_page')return {rows:[row]}
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await menu(page,'analysis','异常聚类')
  await expect(page.locator('.members summary')).toBeVisible()
  await expect(page.locator('.trend button').last()).toBeDisabled()
  const pages=await page.evaluate(()=>window.pages)
  await page.locator('.trend button').first().click()
  await expect(page.getByText('聚类数据加载失败')).toBeVisible()
  expect(await page.evaluate(()=>window.pages)).toEqual(pages)
  await page.getByText('重新加载',{exact:true}).click()
  await expect(page.locator('.members summary')).toBeVisible()
  await page.getByText('清除时段').click()
  await expect(page.locator('.members summary')).toBeVisible()
  const range=[1780000000000000,1780000000025001]
  expect(await page.evaluate(()=>window.ranges)).toEqual([null,range,range,null])
  expect(await page.evaluate(()=>window.pages.every(Number.isSafeInteger))).toBe(true)
})

test('日志去重显示折叠比例、保留成员并可切换为完全相同',async({page})=>{
  await page.addInitScript(()=>{
    const files=[{id:1,name:'sync.log',size:200,count:2,done:true,encoding:'UTF-8'}]
    const rows=['sync trace=A','sync trace=B'].map((raw,index)=>({id:1,line:index+1,end:index+1,level:'INFO',fields:{},message:raw,time:'',raw}))
    const modes=new Map()
    window.__TAURI__={core:{invoke:async(command,args)=>{
      if(command==='status')return {files,warnings:[]}
      if(command==='view')return rows
      if(command==='search')modes.set(args.token,args.query.cluster?.dedup)
      const template=modes.get(args?.token)==='template'
      if(command==='poll_query')return {summary:{groups:template?1:2,repeated:template?1:0,count:2,errors:[]}}
      if(command==='cluster_page')return template?
        [{id:1,level:'INFO',service:'sync',message:'sync trace=<*>',total:2,traces:2,start:0}]:
        rows.map((row,index)=>({id:row.line,message:row.message,total:1,traces:1,start:index}))
      if(command==='query_page')return {rows:rows.slice(args.start)}
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await menu(page,'analysis','日志去重')
  const panel=page.getByRole('dialog',{name:'日志去重'})
  await expect(panel.locator('.dd-summary')).toContainText('已折叠 1 条 50.0%')
  await expect(panel.locator('.dd-items button')).toHaveCount(1)
  await panel.locator('.dd-events summary').last().click()
  await expect(panel.locator('.dd-events pre').last()).toHaveText('sync trace=B')
  await expect(panel.locator('.dd-events pre').last()).toBeVisible()
  await panel.getByRole('button',{name:'消息完全相同'}).click()
  await expect(panel.locator('.dd-summary')).toContainText('已折叠 0 条 0.0%')
  await expect(panel.locator('.dd-items button')).toHaveCount(2)
  await expect(panel.locator('.dd-events summary')).toHaveCount(1)
  await panel.getByLabel('仅看重复').check()
  await expect(panel.getByText('没有重复的消息')).toBeVisible()
  await panel.getByLabel('仅看重复').uncheck()
  await page.setViewportSize({width:390,height:800})
  await panel.locator('.dd-items button').last().click()
  await expect(panel.locator('.dd-events pre')).toHaveText('sync trace=B')
  await expect(panel.locator('.dd-events pre')).toBeVisible()
  expect(await panel.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true)
  await panel.getByText('全部分组',{exact:true}).click()
  await expect(panel.locator('.dd-list')).toBeVisible()
  await panel.getByTitle('关闭').click()
  await expect(page.locator('.event')).toHaveCount(2)
})

test('聚类样本回查、排除、恢复及窄窗口定位',async({page})=>{
  await page.addInitScript(()=>{
    const files=[{id:1,name:'service.log',size:3000000,count:2,done:true,encoding:'UTF-8'}]
    const rows=['E502','E504'].map((message,index)=>({id:1,line:index+1,end:index+1,level:'ERROR',fields:{},message,time:'',raw:message+' timeout'}))
    window.__TAURI__={core:{invoke:async(command,args)=>{
      if(command==='status')return {files,warnings:[]}
      if(command==='view'||command==='context')return rows
      if(command==='poll_query')return {summary:{groups:2,count:2,errors:[]}}
      if(command==='cluster_page'&&!args.group)await new Promise(resolve=>{window.finishGroups=resolve})
      if(command==='cluster_page')return args.group?[{count:1,from:1780000000000000,until:1780000000025001},{count:0,from:1780000000025001,until:1780000000050002}]:rows.map((row,index)=>({
        id:row.line,service:'gateway',message:row.message,total:1,traces:1,start:index,first:1780000000000000,last:1780000001000000
      }))
      if(command==='query_page'){
        if(!window.finishMembers)await new Promise(resolve=>{window.finishMembers=resolve})
        return {rows:rows.slice(args.start)}
      }
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await menu(page,'analysis')
  await page.locator('.analysis-menu').getByText('异常聚类',{exact:true}).click()
  await expect(page.getByText('分组加载中…')).toBeVisible()
  await page.evaluate(()=>window.finishGroups())
  await expect(page.getByText('成员加载中…')).toBeVisible()
  await page.evaluate(()=>window.finishMembers())
  await page.locator('.pattern').last().click()
  await page.locator('.members summary').click()
  await expect(page.locator('.members pre')).toHaveText('E504 timeout')
  await page.screenshot({path:'test-results/cluster.png'})
  await page.getByText('查看原文与上下文').click()
  await expect(page.locator('.evidence .selected')).toContainText('E504 timeout')
  await page.getByTitle('放大预览').click()
  await expect(page.getByLabel('预览缩放')).toHaveText('110%')
  await page.getByTitle('全屏显示').click()
  await page.getByTitle('退出全屏').click()
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}}))
  await page.getByText('复制上下文').click()
  expect(await page.evaluate(()=>window.copied)).toBe('E502 timeout\nE504 timeout')
  await page.keyboard.press('Escape')
  await expect(page.locator('.members h2')).toHaveText('E504')
  await page.getByText('排除此组').click()
  await expect(page.locator('.members h2')).toHaveText('E502')
  await expect(page.locator('.patterns strong')).toHaveText('1 组 · 1 条')
  await page.getByText('恢复已排除的 1 组').click()
  await expect(page.locator('.pattern')).toHaveCount(2)
  await page.keyboard.press('Escape')
  await page.setViewportSize({width:440,height:540})
  await menu(page,'more')
  await page.getByRole('button',{name:/跳转定位 Ctrl G/}).click()
  await page.getByLabel('定位数值').fill('2')
  await page.getByText('跳转',{exact:true}).click()
  await expect(page.locator('.event.selected')).toHaveAttribute('data-key','1-2')
  await expect(page.locator('.details pre')).toBeInViewport()
  await page.screenshot({path:'test-results/detail-440.png'})
})
