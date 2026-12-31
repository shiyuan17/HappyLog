import {test,expect} from '@playwright/test'
import {preview} from 'vite'
import {menu,sources} from './menus'

let server
test('筛选按钮对齐、时段悬浮不改变列表位置',async({page})=>{
  await start(page)
  for(const [width,height] of [[1440,900],[980,720],[440,480]]){
    await page.setViewportSize({width,height})
    const toolbar=page.locator('.search')
    await expect(toolbar).toHaveCSS('height','48px')
    for(const control of await toolbar.locator('.search-box,.filter-toggle,.time-toggle,.distribution-toggle,.menu-trigger').all()){
      await expect(control).toHaveCSS('height','34px')
      expect((await control.boundingBox()).y-(await toolbar.boundingBox()).y).toBe(7)
    }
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
    const textLeft=await page.locator('.range .panel-actions button').first().evaluate(button=>{
      const range=document.createRange()
      range.selectNodeContents(button)
      return range.getBoundingClientRect().left
    })
    expect(Math.abs(textLeft-(await page.locator('.range label').first().boundingBox()).x)).toBeLessThanOrEqual(1)
    expect(await top()).toBe(before)
    await page.keyboard.press('Escape')
    await expect(page.locator('.range')).toHaveCount(0)
  }
})
test('窄窗保留已选条件入口，可展开和移除',async({page})=>{
  await start(page)
  await page.setViewportSize({width:731,height:600})
  await page.locator('.time-toggle').click()
  await page.getByLabel('时间基准').selectOption('now')
  await page.getByText('15 分钟',{exact:true}).click()
  const tags=page.locator('.tag-list .tag')
  const more=page.getByRole('button',{name:'已选条件'})
  await expect(tags).toBeVisible()
  expect((await page.locator('.search input').boundingBox()).width).toBeGreaterThanOrEqual(160)
  await page.locator('.filter-toggle').click()
  await page.getByText('HTTP 5xx').click()
  await expect(more).toHaveText(/^\+1/)
  await page.setViewportSize({width:440,height:480})
  await expect(more).toContainText('已选条件 · 2')
  await more.click()
  await expect(tags.last()).toBeInViewport()
  await tags.last().click()
  await expect(more).toContainText('已选条件 · 1')
  await more.click()
  await tags.first().click()
  await expect(page.locator('.query-tags')).toHaveCount(0)
})
test('JSON 表头与换行数据在滚动条占位、横滚和详情切换后保持对齐',async({page})=>{
  await page.addInitScript(()=>{
    localStorage.happylogWrap='true'
    const files=[{id:1,name:'backend.log',size:40000,count:64,done:true}]
    const fields={'@timestamp':'2026-12-22T21:41:08.110502+08:00','@version':'1',message:'Long message '.repeat(10),logger_name:'com.example.App',thread_name:'main',level:'WARN',level_value:'30000'}
    const rows=Array.from({length:64},(_,index)=>({id:1,line:index+1234567,end:index+1234567,raw:JSON.stringify(fields),fields,message:fields.message,level:'WARN',time:'',matched:index===0}))
    window.__TAURI__={core:{invoke:async command=>{
      if(command==='status')return {files,warnings:[]}
      if(command==='view_window')return rows
      if(command==='context')return rows.slice(0,3)
    }}}
  })
  await page.setViewportSize({width:1440,height:900})
  await page.goto(server.resolvedUrls.local[0])
  await menu(page,'view','自动选择预设')
  await page.addStyleTag({content:'.virtual-list{scrollbar-gutter:stable}.virtual-list::-webkit-scrollbar{width:15px;height:15px}'})
  const row=page.locator('.event').first()
  await expect(row.locator('[data-field]')).toHaveCount(7)
  await page.evaluate(()=>document.fonts.ready)
  const aligned=async()=>expect.poll(()=>row.evaluate(element=>{
    const headings=document.querySelectorAll('.head button')
    return Math.max(...Array.from(element.querySelectorAll('[data-field]'),(cell,index)=>
      Math.abs(cell.getBoundingClientRect().left-headings[index].getBoundingClientRect().left)))
  })).toBeLessThanOrEqual(1)
  await aligned()
  expect((await row.locator('[data-field=message]').boundingBox()).width).toBeGreaterThan((await row.locator('[data-field="@version"]').boundingBox()).width)
  await row.hover()
  await expect(row.locator('.line-number span')).toBeVisible()
  expect(await row.locator('.line-number').evaluate(button=>button.querySelector('svg').getBoundingClientRect().right<=button.querySelector('span').getBoundingClientRect().left)).toBe(true)
  await expect(row.locator('.line-number')).toHaveCSS('background-color',await row.evaluate(element=>getComputedStyle(element).backgroundColor))
  await row.locator('[data-field=message]').click()
  await expect(page.locator('.details')).toBeVisible()
  await aligned()
  await page.keyboard.press('Escape')
  await page.setViewportSize({width:440,height:480})
  const list=page.locator('.virtual-list')
  await list.evaluate(element=>element.scrollLeft=element.scrollWidth)
  await expect(row.locator('[data-field=level_value]')).toBeInViewport()
  await aligned()
  await list.evaluate(element=>element.scrollLeft=0)
  await aligned()
})
test('智能摘要折叠堆栈，原文语义高亮，字段入口及预设',async({page})=>{
  await page.addInitScript(()=>{
    const data={level:'WARN',message:'清理失败',rootCauseType:'dm.jdbc.DMException',vendorCode:-5502,level_value:30000,stackFrames:['java.lang.Thread','app.cleanup:88'],service:'audit'}
    const rows=[{id:1,line:1,end:1,raw:JSON.stringify(data),time:'12:00:00',message:data.message,level:'WARN',fields:{message:data.message}}]
    window.__TAURI__={core:{invoke:async command=>{
      if(command==='status')return {files:[{id:1,name:'backend.jsonl',count:1,size:300,done:true}],warnings:[]}
      if(command==='view_window')return rows
      if(command==='poll_query')return {summary:{count:1,levels:{WARN:1},bins:[],facets:{}}}
      if(command==='query_window')return {rows,start:0}
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await menu(page,'view','自动选择预设')
  await page.getByRole('button',{name:'JSON 字段设置',exact:true}).click()
  await page.getByText('异常排查',{exact:true}).click()
  await page.getByText('保存为预设').click()
  await page.getByLabel('预设名称').fill('排查')
  await page.getByLabel('预设名称').press('Enter')
  await page.getByText('完成',{exact:true}).click()
  await expect(page.locator('.head button')).toHaveText(['level','message','rootCauseType','vendorCode'])
  await page.locator('.head button').first().click({button:'right'})
  await page.getByRole('menuitem',{name:'隐藏此列'}).click()
  await page.locator('.head-columns').click()
  await page.getByLabel('自定义预设').selectOption({label:'排查'})
  await page.getByText('完成',{exact:true}).click()
  await expect(page.locator('.head button')).toHaveCount(4)
  await menu(page,'view','智能摘要')
  await expect(page.locator('.summary-tags .json-error').first()).toContainText('DMException')
  await expect(page.locator('.summary-stack')).toHaveCount(0)
  await page.getByText('调用堆栈 (2)').click()
  await expect(page.locator('.summary-stack')).toContainText('app.cleanup:88')
  await expect(page.locator('.summary-stack')).not.toContainText('java.lang.Thread')
  await menu(page,'view','原文')
  await expect(page.locator('.event .json-number')).toHaveText('30000')
  await expect(page.locator('.event .json-error')).toHaveText(['"dm.jdbc.DMException"','-5502'])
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
  await menu(page,'view','自动选择预设')
  await expect(page.locator('.view-menu')).toContainText('JSON')
  const headers=page.locator('.head button')
  await expect(headers).toHaveText(['z','request','level','duration','service','trace','user'])
  await expect(page.locator('.event').first().locator('[data-field=request]')).toHaveText('req09')
  await menu(page,'view','JSON 字段设置')
  const panel=page.getByRole('dialog')
  await panel.getByLabel('搜索字段名称').fill('级别')
  await expect(panel.getByRole('checkbox')).toHaveCount(1)
  await panel.getByLabel('搜索字段名称').clear()
  await panel.getByRole('button',{name:/^未显示/}).click()
  await expect(panel.getByRole('spinbutton')).toHaveCount(0)
  await panel.getByRole('button',{name:/^全部/}).click()
  await panel.getByLabel('移动 request',{exact:true}).press('ArrowUp')
  await expect(headers.first()).toHaveText('request')
  await panel.getByLabel('移动 request',{exact:true}).dragTo(panel.getByLabel('移动 z',{exact:true}))
  await expect(headers.first()).toHaveText('z')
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
  await menu(page,'view','自动选择预设')
  await expect(page.locator('.event').first()).toBeVisible()
}
test('只有 INFO 的统计结果不收窄级别列表，全部和清空后仍可继续筛选',async({page})=>{
  await page.addInitScript(()=>{
    const rows=[{id:1,line:1,end:1,fields:{},level:'INFO',raw:'INFO ready',message:'ready'}]
    window.__TAURI__={core:{invoke:async(command,args)=>{
      if(command==='status')return {files:[{id:1,name:'app.log',count:1,size:3000000,done:true}],warnings:[]}
      if(command==='view_window')return rows
      if(command==='search')window.levels=args.query.include.level
      if(command==='poll_query')return {summary:{count:1,levels:{INFO:1}}}
      if(command==='query_window')return {rows,start:0}
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  const strip=page.locator('.filter-strip .legend')
  const allLevels=['TRACE','DEBUG','INFO','WARN','ERROR','FATAL']
  await strip.locator('.INFO').click()
  await expect(strip.locator('small')).toHaveText('1')
  await expect(strip.locator('i')).toHaveClass(allLevels)
  await strip.getByText('全部',{exact:true}).click()
  await expect(page.locator('.query-tags')).toHaveCount(0)
  await expect(strip.locator('i')).toHaveClass(allLevels)
  await strip.locator('.INFO').click()
  await page.locator('.clear-query').click()
  await expect(strip.locator('small')).toHaveCount(0)
  await expect(strip.locator('i')).toHaveClass(allLevels)
  await strip.locator('.WARN').click()
  await expect.poll(()=>page.evaluate(()=>window.levels)).toEqual(['WARN'])
})
test('快捷条件兼容旧图钉，可多项固定、重载和逐项取消',async({page})=>{
  await page.addInitScript(()=>{if(localStorage.quickPin==null)localStorage.quickPin='errors'})
  await start(page)
  const pins=page.locator('.quick-pin')
  const filter=page.locator('.filter-toggle')
  await expect(pins).toHaveText(['错误与异常'])
  await filter.click()
  for(const title of ['慢 SQL','慢接口','HTTP 5xx']){
    await page.getByRole('button',{name:'固定快捷条件 · '+title,exact:true}).click()
  }
  await expect(page.locator('.pin-filter[aria-pressed=true]')).toHaveCount(4)
  await expect(page.locator('.query-tags')).toHaveCount(0)
  await page.reload()
  await expect(pins).toHaveText(['错误与异常','慢 SQL','慢接口','HTTP 5xx'])
  await page.setViewportSize({width:440,height:600})
  for(const button of await pins.all())await expect(button).toBeInViewport({ratio:1})
  await pins.last().click()
  await expect(pins.last()).toHaveAttribute('aria-pressed','true')
  await filter.click()
  await page.getByRole('button',{name:'取消固定快捷条件 · 慢 SQL'}).click()
  await expect(pins).toHaveText(['错误与异常','慢接口','HTTP 5xx'])
  await expect(pins.last()).toHaveAttribute('aria-pressed','true')
  await page.reload()
  await expect(pins).toHaveText(['错误与异常','慢接口','HTTP 5xx'])
})
test('顶栏收图后快捷条件仍可组合，键值保留字段操作',async({page})=>{
  await start(page)
  await expect(page.locator('.workspace-header .distribution-toggle')).toBeVisible()
  const strip=page.locator('.filter-strip')
  await strip.getByText('GET',{exact:true}).click()
  await strip.getByText('POST',{exact:true}).click()
  await strip.getByText('5xx',{exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>window.calls.filter(call=>call.command==='search').at(-1).args.query)).toMatchObject({
    include:{method:['GET','POST']},expression:'(status >= 500 AND status < 600)'
  })
  await menu(page,'view','键值')
  const row=page.locator('.event').first()
  await expect(row.locator('.kv-group')).toHaveText('user {1}')
  await expect(row.locator('.kv .ERROR')).toHaveText('504')
  await row.locator('[data-field=path]').click({button:'right'})
  await expect(page.getByRole('menuitem',{name:'加入表格'})).toBeVisible()
})
test('工作区侧栏、阅读方式、耗时条和专注状态',async({page})=>{
  await start(page)
  await expect(page.locator('aside')).toBeHidden()
  await page.locator('.source-picker').click()
  await page.locator('.library-nav-toggle').click()
  await page.locator('aside').getByTitle('切换侧栏').click()
  await page.locator('aside').getByRole('button',{name:/^日志浏览/}).click()
  await expect(page.locator('.header-actions .primary')).toBeVisible()
  await expect(page.locator('.app')).toHaveCSS('background-color','rgb(255, 255, 255)')
  await page.locator('.reading-tabs').getByText('原文').click()
  await expect(page.locator('.event').first()).toHaveClass(/stream/)
  await page.locator('.reading-tabs').getByText('表格').click()
  const bar=page.locator('.event .duration i').first()
  await expect(bar).toBeHidden()
  await menu(page,'view','耗时条')
  await expect(bar).toBeVisible()
  await page.keyboard.press('Escape')
  await menu(page,'view','专注阅读')
  await expect(page.locator('aside')).toBeHidden()
  await expect(page.locator('.search-box')).toBeVisible()
  await expect(page.locator('.event').first()).toHaveClass(/table/)
  await page.reload()
  await page.getByTitle('退出专注').click()
  await expect(page.locator('aside')).toBeVisible()
  await page.locator('.reading-tabs').getByText('表格').click()
  await expect(bar).toBeVisible()
  await page.locator('.reader-quick-links .sql').click()
  await expect(page.locator('.tag')).toContainText('kind = sql')
  await page.locator('.reader-quick-links .sql').click()
  await expect(page.locator('.tag')).toHaveCount(0)
  await page.getByTitle('切换侧栏').click()
  await page.reload()
  await expect(page.locator('.source-picker')).toBeVisible()
  await expect(page.locator('aside')).toBeHidden()
})
test('UI-01/04/06/10/14/18 · HTTP 表格密度、模式和详情',async({page})=>{
  await start(page)
  await expect(page.locator('.view-menu')).toContainText('HTTP')
  await expect(page.locator('aside')).toBeHidden()
  await expect(page.locator('.timeline')).toHaveCount(0)
  await expect(page.locator('.request-cell').nth(6)).toHaveText('Request received')
  await expect(page.locator('.request-cell .log-path').first()).toHaveText('/api/orders/0')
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
  await expect(page.locator('.details .tabs [aria-pressed=true]')).toHaveText('原文')
  await page.locator('.details .tabs').getByText('字段',{exact:true}).click()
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
  await sources(page)
  await page.locator('.library-source .library-open').first().click()
  await expect(page.locator('.view-menu')).toContainText('HTTP')
  await expect(page.locator('.event')).toHaveCount(64)
})
test('UI-07 · 快捷条件和带管道的手写条件分别撤销',async({page})=>{
  await start(page)
  await page.locator('.filter-toggle').click()
  await page.getByText('自定义条件表达式').click()
  await page.locator('.query-editor textarea,.query-editor input').first().fill('service = "a|b" | stats count() by service')
  await page.getByTitle('关闭筛选').click()
  await expect(page.locator('.tag')).toHaveCount(1)
  await page.locator('.filter-toggle').click()
  await page.getByText('HTTP 5xx').click()
  await expect(page.locator('.tag')).toHaveCount(2)
  const expression=()=>page.evaluate(()=>window.calls.filter(entry=>entry.command==='search').at(-1).args.query.expression)
  expect(await expression()).toBe('(service = "a|b") AND (_http_status >= 500 AND _http_status < 600) | stats count() by service')
  await page.locator('.tag').last().click()
  await expect.poll(expression).toBe('service = "a|b" | stats count() by service')
})
