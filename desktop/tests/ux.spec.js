import {chart,menu,sources,theme as setTheme} from './menus'
import {test,expect} from '@playwright/test'
import {preview} from 'vite'

let server
test.beforeAll(async()=>{server=await preview({preview:{host:'127.0.0.1',port:0}})})
test.afterAll(async()=>{await server.close()})
test.use({viewport:{width:1360,height:850},timezoneId:'America/Los_Angeles'})

async function launch(page,options={}){
  await page.addInitScript(({sources=1,live=false,windows=false,size=1024})=>{
    Object.defineProperty(navigator,'platform',{value:windows?'Win32':'Linux'})
    const files=Array.from({length:sources},(_,index)=>({
      id:index+1,name:`api${index}.log`,path:`/logs/api${index}.log`,encoding:'UTF-8',
      size,count:index?0:130,done:true,rule:{format:'lines',fields:{}},
      live:live?{received:130,retained:130,evicted:0,unseen:0,ended:true}:null
    }))
    const samples=[
      '{"提示":"超时","详情":["超时",9007199254740993]}',
      '<root><item>超时</item></root>',
      '- ordinary **log**\n- more',
      '# Title\n超时',
      '# Report\n**done**',
      'long '+ 'x'.repeat(2000)
    ]
    const rows=Array.from({length:130},(_,index)=>{
      const raw=samples[index]??`日志 ${index+1}`
      const start=new TextEncoder().encode(raw.slice(0,raw.lastIndexOf('超时'))).length
      return {id:1,line:index+1,end:index+1,raw,message:raw,level:'INFO',service:'api',
        time:'',trace:'abc',fields:{service:'api'},marks:raw.includes('超时')?[[start,start+6]]:[]}
    })
    window.calls=[]
    const queries=new Map()
    let attempts=0,maximized=false
    const appWindow={
      isMaximized:async()=>maximized,toggleMaximize:async()=>{maximized=!maximized},
      onCloseRequested:async callback=>{window.requestClose=callback;return ()=>{}},
      destroy:()=>{window.destroyed=true}
    }
    const invoke=async(command,args)=>{
      window.calls.push({command,args})
      if(command==='status')return {files,warnings:[]}
      if(command==='change'&&args.rule){
        const index=files.findIndex(file=>file.id===args.id)
        files[index]={...files[index],rule:args.rule}
      }
      if(command==='view')return rows.slice(args.start,args.start+64)
      if(command==='search'){queries.set(args.token,args.query);window.query=args.query}
      if(command==='poll_query'){
        const query=queries.get(args.token)
        if(window.delayStats)await new Promise(resolve=>{window.finishStats=resolve})
        if(window.noTime)return {summary:{count:130,bins:[],missing:130}}
        return {summary:{count:query.text?10:130,levels:{INFO:130},facets:{service:[['api',130]]},
          bins:[{INFO:1},{INFO:2}],origin:Date.parse('2020-01-01T08:00Z')*1000,width:60000000}}
      }
      if(command==='query_page'){
        if(args.start===64&&queries.get(args.token)?.related)await new Promise(resolve=>{window.nextPage=resolve})
        return {rows:rows.slice(args.start,args.start+64)}
      }
      if(command==='context'){
        if(window.delayContext)await new Promise(resolve=>{window.finishContext=resolve})
        return rows.slice(0,args.radius+1)
      }
      if(command==='preview'){
        if(args.rule.pattern==='abc')await new Promise(resolve=>{window.finishPreview=resolve})
        return rows.slice(0,3)
      }
      if(command==='choose'&&window.delayPicker)await new Promise(resolve=>{window.finishPicker=resolve})
      if(command==='locate'){
        if(args.target.line===7)return 6
        throw '当前结果中未找到目标'
      }
      if(command==='workspace')return {name:'订单.happylog'}
      if(command==='storage')return {indexes:1,queries:1,documents:0}
      if(command==='prepare_export')return {version:42,total:1,first:{raw:'脱敏结果'}}
      if(command==='write_export'){
        if(!attempts++)throw '文件已存在，请更换名称'
        return 1
      }
    }
    window.__TAURI__={core:{invoke},window:{getCurrentWindow:()=>appWindow},event:{
      listen:async(name,callback)=>{if(name==='happylog://drag')window.drag=state=>callback({payload:{state}});return ()=>{}}
    }}
  },options)
  await page.goto(server.resolvedUrls.local[0])
  await expect(page.locator('.event').first()).toBeVisible()
}

for(const dark of [false,true]){
  test(`Windows 首屏就绪后只显示一次窗口：${dark?'深色，绘制暂停':'默认浅色'}`,async({page})=>{
    await page.addInitScript(dark=>{
      Object.defineProperty(navigator,'platform',{value:'Win32'})
      if(dark){
        localStorage.theme='dark'
        window.requestAnimationFrame=()=>0
      }
      window.reveals=[]
      window.__TAURI__={window:{getCurrentWindow:()=>({})},core:{invoke:async(command,args)=>{
        if(command==='status')return {files:[],warnings:[]}
        if(command==='ui_ready'){
          const welcome=document.querySelector('.welcome h1')
          window.reveals.push({
            dark:args.dark,
            title:welcome?.textContent,
            background:getComputedStyle(document.documentElement).backgroundColor
          })
        }
      }}}
    },dark)
    await page.goto(server.resolvedUrls.local[0])
    const firstFrame={dark,title:'拖入日志文件或文件夹',background:dark?'rgb(16, 20, 28)':'rgb(246, 248, 252)'}
    await expect.poll(()=>page.evaluate(()=>window.reveals)).toEqual([firstFrame])
    await page.getByTitle(dark?'切换浅色':'切换深色').click()
    await page.waitForTimeout(300)
    expect(await page.evaluate(()=>window.reveals)).toEqual([firstFrame])
  })
}

test('未命名会话纯阅读可直接关闭，书签或收藏触发保护',async({page})=>{
  await launch(page,{sources:2})
  const dirty=page.getByLabel('有未保存变更')
  const closeBlocked=()=>page.evaluate(()=>{
    let prevented=false
    window.requestClose({preventDefault(){prevented=true}})
    return prevented
  })
  await expect(dirty).toHaveCount(0)
  await page.locator('.event').first().click()
  await menu(page,'view','紧凑行高')
  await expect(page.getByRole('menuitemcheckbox',{name:'紧凑行高'})).not.toBeChecked()
  await page.keyboard.press('Escape')
  expect(await closeBlocked()).toBe(false)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByTitle('切换书签 (B)').click()
  await expect(dirty).toBeVisible()
  expect(await closeBlocked()).toBe(true)
  await page.getByRole('dialog').getByText('取消').click()
  await page.getByTitle('切换书签 (B)').click()
  await expect(dirty).toHaveCount(0)
  await page.getByLabel('查询内容').click()
  await page.getByText('已存查询与历史',{exact:true}).click()
  await page.getByLabel('查询名称').fill('订单查询')
  await page.getByText('收藏当前查询').click()
  await page.keyboard.press('Escape')
  await expect(dirty).toBeVisible()
  expect(await closeBlocked()).toBe(true)
  await expect(page.getByRole('dialog')).toContainText('未保存的变更')
})

test('未命名会话恢复默认列宽和初始解析规则后清除标记',async({page})=>{
  await launch(page)
  await menu(page,'view','自动选择预设')
  const dirty=page.getByLabel('有未保存变更')
  await menu(page,'view','表格列')
  const width=page.getByLabel('service 宽度')
  await width.fill('240')
  await expect(dirty).toBeAttached()
  await width.clear()
  await expect(dirty).toHaveCount(0)
  await page.keyboard.press('Escape')
  for(const pattern of ['first','second','']){
    await sources(page);await page.locator('.library-source').first().hover();await page.getByTitle('解析规则').first().click()
    await page.getByLabel('字段提取正则').fill(pattern)
    await page.getByText('应用并重新解析').click()
    await expect(page.locator('dialog.rules')).toHaveCount(0)
    await page.locator('.library-source .library-open').first().click()
    await expect(dirty).toHaveCount(pattern?1:0)
  }
})

test('鼠标翻页不抢焦点、不自动选中首行',async({page})=>{
  await launch(page)
  await menu(page,'view','自动选择预设')
  const next=page.locator('.virtual-list')
  await page.locator('.event').first().press('ArrowDown')
  await expect(page.locator('.event.selected')).toHaveCount(1)
  await next.hover()
  await page.mouse.wheel(0,80*32)
  await expect(page.locator('.event').first()).toHaveAttribute('data-key','1-65')
  await expect(page.locator('.event').first()).not.toBeFocused()
  await expect(page.locator('.event.selected,.details')).toHaveCount(0)
  await next.evaluate(node=>node.scrollTop=0)
  await expect(page.locator('.event').first()).toHaveAttribute('data-key','1-1')
  await expect(page.locator('.event.selected,.details')).toHaveCount(0)
})

test('Windows 最窄详情标题单行显示，避开窗口控件',async({page})=>{
  await page.setViewportSize({width:1240,height:800})
  await launch(page,{windows:true})
  await page.locator('.event').first().click()
  const handle=page.getByLabel('调整详情宽度')
  for(let step=0;step<7;step++)await handle.press('ArrowRight')
  await expect(page.locator('.details')).toHaveCSS('width','320px')
  const controls=await page.locator('.window-controls').boundingBox()
  expect(controls.height).toBe(48)
  const header=page.locator('.details>header')
  const box=await header.boundingBox()
  expect(box.y).toBeGreaterThanOrEqual(controls.y+controls.height)
  expect(await header.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true)
  const children=await header.locator(':scope > *').all()
  expect(children).toHaveLength(6)
  for(const child of children){
    const rect=await child.boundingBox()
    expect(rect.width).toBeGreaterThan(0)
    expect(rect.x+rect.width).toBeLessThanOrEqual(box.x+box.width)
    expect(rect.y+rect.height/2).toBeCloseTo(box.y+box.height/2,0)
  }
})

test('全屏上下文缺少剪贴板 API 时在弹窗内复制并恢复焦点',async({page})=>{
  await launch(page)
  await page.evaluate(()=>{
    Object.defineProperty(navigator,'clipboard',{value:undefined})
    document.execCommand=command=>{
      const input=document.activeElement
      if(command!=='copy'||!input.matches('dialog[open] textarea'))return false
      window.copied=input.value.slice(input.selectionStart,input.selectionEnd)
      return true
    }
  })
  await page.locator('.event').first().click()
  await page.getByText('上下文',{exact:true}).click()
  await page.getByTitle('全屏查看上下文').click()
  const dialog=page.getByRole('dialog')
  const copy=dialog.locator('.context-toolbar .push')
  await copy.click()
  await expect(copy).toHaveText('已复制')
  await expect(copy.locator('.tabler-icon-check')).toBeVisible()
  await expect(copy).toBeFocused()
  await expect(page.locator('textarea')).toHaveCount(0)
  expect(await page.evaluate(()=>window.copied)).toBe([
    '{"提示":"超时","详情":["超时",9007199254740993]}','<root><item>超时</item></root>',
    '- ordinary **log**\n- more','# Title\n超时'
  ].join('\n'))
})

test('划选不打开详情，方向键与翻页分别保留浏览、阅读模式',async({page})=>{
  await launch(page)
  const first=page.locator('.event').first()
  const box=await first.locator('.msg').boundingBox()
  await page.mouse.move(box.x+2,box.y+10)
  await page.mouse.down()
  await page.mouse.move(box.x+60,box.y+10,{steps:8})
  await page.mouse.up()
  expect(await page.evaluate(()=>getSelection().toString())).not.toBe('')
  await expect(page.locator('.details')).toHaveCount(0)
  await first.press('ArrowDown')
  await expect(page.locator('.event.selected')).toBeFocused()
  await page.keyboard.press('PageDown')
  await expect(page.locator('[data-key="1-66"]')).toBeFocused()
  await expect(page.locator('.details')).toHaveCount(0)
  await page.keyboard.press('PageDown')
  await expect(page.locator('.page-range')).toContainText('130 条记录')
  await expect(page.locator('[data-key="1-130"]')).toBeFocused()
  await page.keyboard.press('Enter')
  await page.locator('.details .tabs').getByText('原文').click()
  await expect(page.locator('.content pre')).toHaveText('日志 130')
  await page.locator('.event.selected').focus()
  await page.keyboard.press('ArrowUp')
  await expect(page.locator('.content pre')).toHaveText('日志 129')
  await page.keyboard.press('ArrowUp')
  await expect(page.locator('.content pre')).toHaveText('日志 128')
  await page.keyboard.press('PageUp')
  await expect(page.locator('.content pre')).toHaveText('日志 64')
  await expect(page.locator('.truncated')).toHaveText('…')
})

test('自动格式保留 UTF-8 命中位置、大整数和原始文本',async({page})=>{
  await launch(page)
  const rows=page.locator('.event'),content=page.locator('.content')
  await rows.first().click()
  await page.locator('.details .tabs').getByText('原文').click()
  await expect(content.locator('mark')).toHaveText('超时')
  expect(await content.locator('pre').textContent()).toContain('\n  "详情": [\n    "超时",\n    9007199254740993')
  expect(await content.locator('mark').evaluate(element=>element.offsetTop>element.parentElement.offsetTop+30)).toBe(true)
  await content.getByText('原始文本').click()
  expect(await content.locator('pre').textContent()).toBe('{"提示":"超时","详情":["超时",9007199254740993]}')
  await rows.nth(1).click()
  expect(await content.locator('pre').textContent()).toContain('\n  <item>超时</item>')
  await expect(content.locator('mark')).toHaveText('超时')
  await rows.nth(2).click()
  await expect(content.locator('pre')).toHaveText('- ordinary **log**\n- more')
  await rows.nth(3).click()
  await expect(content.locator('mark')).toHaveText('超时')
  await rows.nth(4).click()
  await expect(content.locator('h1')).toHaveText('Report')
})

test('分隔条拖动、键盘调节与持久化，窄屏消除自定义空列',async({page})=>{
  await launch(page)
  await menu(page,'view','自动选择预设')
  await menu(page,'view','表格列')
  for(const name of ['service','trace'])await page.getByLabel(name+' 宽度').fill('400')
  await page.keyboard.press('Escape')
  await page.locator('.event').first().click()
  const detail=page.locator('.details')
  for(const [width,axis,key] of [[1360,'width','ArrowLeft'],[980,'height','ArrowUp']]){
    await page.setViewportSize({width,height:850})
    const handle=page.locator('.details-resizer')
    await expect(handle).toHaveAttribute('aria-orientation',axis==='width'?'vertical':'horizontal')
    const before=(await detail.boundingBox())[axis]
    const {x,y}=await handle.boundingBox()
    await page.mouse.move(x+4,y+4)
    await page.mouse.down()
    await page.mouse.move(x+4-(axis==='width'?30:0),y+4-(axis==='height'?30:0))
    await page.mouse.up()
    await handle.press(key)
    expect((await detail.boundingBox())[axis]).toBeCloseTo(before+40,0)
    await page.reload()
    await menu(page,'view','自动选择预设')
    await page.locator('.event').first().click()
    expect((await detail.boundingBox())[axis]).toBeCloseTo(before+40,0)
  }
  await page.setViewportSize({width:1090,height:800})
  await expect(page.locator('.view-menu')).toBeVisible()
  await expect(page.locator('.page-range')).toBeVisible()
  expect(await page.locator('.search').evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true)
  await page.setViewportSize({width:710,height:760})
  await expect(page.locator('.head .trace,.head .service')).toHaveCount(0)
  expect(await page.locator('.event .msg').first().evaluate(node=>node.clientWidth)).toBeGreaterThan(300)
})

test('草稿随快捷、级别、详情字段提交，重复快捷筛选可取消',async({page})=>{
  await launch(page)
  const input=page.getByLabel('查询内容')
  await input.fill('book')
  await page.getByTitle('正则表达式').click()
  await page.getByTitle('区分大小写').click()
  for(const expression of ['kind = sql AND duration >= 500ms','']){
    await page.getByLabel('筛选',{exact:true}).click()
    await page.locator('.advanced').getByText('慢 SQL',{exact:true}).click()
    await expect.poll(()=>page.evaluate(()=>window.query)).toMatchObject({text:'book',regex:true,sensitive:true,expression})
    await expect(page.locator('.draft')).toHaveCount(0)
  }
  await chart(page)
  await input.fill('log')
  await page.keyboard.press('Escape')
  await page.locator('.filter-strip .legend .INFO').click()
  await expect.poll(()=>page.evaluate(()=>window.query)).toMatchObject({text:'log',include:{level:['INFO']}})
  await page.locator('.event').first().click()
  await page.getByText('字段',{exact:true}).click()
  await input.fill('api')
  await page.locator('.field-row').filter({hasText:'service'}).first().hover()
  await page.getByTitle('排除字段 service').click()
  await expect.poll(()=>page.evaluate(()=>window.query)).toMatchObject({text:'api',exclude:{service:['api']}})
  await page.getByLabel('筛选',{exact:true}).click()
  await page.locator('.advanced').getByText('重置').click()
  await expect(page.locator('.advanced [role=status]')).toContainText('匹配')
  await page.getByTitle('关闭筛选').click()
  await expect(page.locator('.tag')).toHaveCount(1)
  await expect(page.locator('.tag')).toContainText('api')
})

test('大文件打开时间范围自动统计一次，保留手填值并与图表共用结果',async({page})=>{
  await launch(page,{size:3000000})
  const searches=()=>page.evaluate(()=>window.calls.filter(call=>call.command==='search').length)
  expect(await searches()).toBe(0)
  await page.evaluate(()=>{window.delayStats=true})
  const toggle=page.getByTitle('时间范围')
  const panel=page.locator('.range')
  await toggle.click()
  await expect(panel.getByRole('status')).toHaveText('正在统计…')
  await expect(panel.getByText('15 分钟')).toBeDisabled()
  await panel.getByText('关闭').click()
  await toggle.click()
  await expect(panel.getByRole('status')).toHaveText('正在统计…')
  await panel.locator('[name=from]').fill('2019-12-31T23:55')
  await page.evaluate(()=>{window.delayStats=false;window.finishStats()})
  await expect(panel.getByText('15 分钟')).toBeEnabled()
  await expect(panel.locator('[name=from]')).toHaveValue('2019-12-31T23:55')
  await expect(panel.locator('[name=to]')).toHaveValue('2020-01-01T00:02')
  await expect(page.locator('.distribution-toggle')).toHaveAttribute('aria-expanded','false')
  await panel.getByText('关闭').click()
  await toggle.click()
  await expect(panel.locator('[name=from]')).toHaveValue('2020-01-01T00:00')
  await panel.getByText('关闭').click()
  await chart(page)
  await expect(page.locator('main>.chart-switch')).toBeVisible()
  expect(await searches()).toBe(1)
})

test('大文件统计后无有效时间不重复扫描，仍可选当前时间',async({page})=>{
  await launch(page,{size:3000000})
  await page.evaluate(()=>{window.noTime=true})
  const toggle=page.getByTitle('时间范围')
  await toggle.click()
  await expect(page.locator('.range [role=status]')).toContainText('暂无时间统计')
  await page.locator('.range').getByText('关闭').click()
  await toggle.click()
  await page.getByLabel('时间基准').selectOption('now')
  await expect(page.getByText('15 分钟',{exact:true})).toBeEnabled()
  expect(await page.evaluate(()=>window.calls.filter(call=>call.command==='search').length)).toBe(1)
})

test('实时日志打开时间范围使用当前时间，不启动全量统计',async({page})=>{
  await launch(page,{live:true})
  await page.getByTitle('时间范围').click()
  await expect(page.getByLabel('时间基准')).toHaveValue('now')
  await expect(page.getByText('15 分钟',{exact:true})).toBeEnabled()
  expect(await page.evaluate(()=>window.calls.some(call=>call.command==='search'))).toBe(false)
})

test('历史日志时段按本地时间回填、末尾快捷范围与显式关闭',async({page})=>{
  await launch(page)
  const toggle=page.getByTitle('时间范围')
  await toggle.click()
  await expect(page.locator('[name=from]')).toHaveValue('2020-01-01T00:00')
  await expect(page.locator('[name=to]')).toHaveValue('2020-01-01T00:02')
  await expect(page.getByLabel('时间基准')).toHaveValue('log')
  await page.getByText('15 分钟',{exact:true}).click()
  const end=Date.parse('2020-01-01T08:02Z')*1000
  await expect.poll(()=>page.evaluate(()=>window.query.range)).toEqual([end-900000000,end])
  await toggle.click()
  await expect(page.locator('[name=from]')).toHaveValue('2019-12-31T23:47')
  await page.locator('.range').getByText('关闭').click()
  await expect(page.locator('.range')).toHaveCount(0)
})

test('底栏跳转按筛选总数验证，失败保留输入，重试成功后关闭',async({page})=>{
  await launch(page)
  await page.getByLabel('查询内容').fill('abc')
  await page.getByLabel('查询内容').press('Enter')
  await page.locator('.page-range').click()
  const dialog=page.getByRole('dialog')
  await expect(dialog).toContainText('1 – 10')
  const input=dialog.getByLabel('定位数值')
  await input.fill('11')
  await input.press('Enter')
  await expect(dialog.getByRole('alert')).toContainText('范围')
  await dialog.getByLabel('定位方式').selectOption('line')
  await input.fill('999')
  await input.press('Enter')
  await expect(dialog.getByRole('alert')).toHaveText('当前结果中未找到目标')
  await expect(input).toHaveValue('999')
  await input.fill('7')
  await input.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.event.selected')).toHaveAttribute('data-key','1-7')
})

test('书签撤销恢复备注，工作区保存清除脏标记，关闭可取消',async({page})=>{
  await launch(page)
  await menu(page,'view','自动选择预设')
  await page.locator('.event').first().click()
  await page.keyboard.press('b')
  await page.getByLabel('书签备注').fill('超时')
  await expect(page.locator('.has-mark')).toHaveAttribute('title','书签：超时')
  await menu(page,'more','管理工作区')
  await page.getByText('保存工作区',{exact:true}).click()
  await expect(page.locator('.workspace-name')).toHaveText('订单.happylog')
  await page.locator('.toast .icon').click()
  await page.getByTitle('切换书签 (B)').click()
  await expect(page.getByLabel('有未保存变更')).toBeVisible()
  await page.locator('.toast').getByText('撤销').click()
  await expect(page.getByLabel('书签备注')).toHaveValue('超时')
  await expect(page.locator('.bookmark-note')).toHaveText('超时')
  await page.keyboard.press('b')
  await expect(page.locator('.toast')).toContainText('撤销')
  await page.evaluate(()=>window.requestClose({preventDefault(){window.prevented=true}}))
  await page.getByRole('dialog').getByText('取消').click()
  expect(await page.evaluate(()=>window.prevented&&!window.destroyed)).toBe(true)
})

test('快捷键帮助、CapsLock、无错误提示及来源搜索',async({page})=>{
  await launch(page,{sources:5})
  await sources(page)
  const filter=page.getByLabel('搜索日志来源')
  await filter.fill('API3')
  await expect(page.locator('.library-source')).toHaveCount(1)
  await expect(page.locator('.library-source')).toHaveAttribute('title',/\/logs\/api3.log.*1\.0 KB.*UTF-8/)
  await filter.press('?')
  await expect(page.locator('dialog')).toHaveCount(0)
  await filter.fill('API3')
  await page.locator('.library-open').click()
  await page.locator('.event').first().press('?')
  await expect(page.locator('.shortcuts')).toContainText('PageDown')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+Shift+o')
  await expect.poll(()=>page.evaluate(()=>window.calls.some(call=>call.command==='choose'))).toBe(true)
  await page.keyboard.press('Shift+F8')
  await expect(page.locator('.toast[role=status]')).toHaveText('当前结果中没有 ERROR 或 FATAL 记录')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.locator('.toast')).toHaveCount(0,{timeout:5500})
})

test('收藏与历史摘要、更新、转存、清空互不影响',async({page})=>{
  await launch(page)
  const open=page.getByText('已存查询与历史',{exact:true})
  await page.getByLabel('查询内容').click();await open.click()
  await expect(page.locator('dialog .empty')).toHaveCount(2)
  await page.keyboard.press('Escape')
  await page.getByLabel('查询内容').fill('api')
  await page.getByTitle('正则表达式').click()
  await page.getByTitle('区分大小写').click()
  await page.locator('.filter-toggle').click()
  await page.getByText('字段分面',{exact:true}).click()
  await page.getByTitle('排除 api').click()
  await page.getByLabel('查询内容').click();await open.click()
  await expect(page.locator('.history-row').first()).toContainText('正则 · 区分大小写 · 排除 service=api')
  for(const message of ['已收藏当前查询','已更新收藏']){
    await page.getByLabel('查询名称').fill('接口')
    await page.getByText('收藏当前查询').click()
    await expect(page.getByLabel('查询名称')).toHaveValue('')
    await expect(page.locator('.toast')).toContainText(message)
    await page.locator('.toast .icon').click()
  }
  await page.locator('.history-row .push').first().click()
  await page.getByText('清空历史').click()
  await expect(page.getByText('暂无查询历史')).toBeVisible()
  await expect(page.getByText('删除',{exact:true})).toHaveCount(2)
})

test('导出重名保留固定预览和格式，重试不再取样，清除需要确认',async({page})=>{
  await launch(page)
  const trigger=page.locator('.more-menu .menu-trigger')
  await menu(page,'more','导出与存储')
  const dialog=page.locator('dialog.export')
  await dialog.locator('select').last().selectOption('txt')
  await dialog.getByRole('checkbox').check()
  await dialog.locator('.primary').click()
  await expect(dialog.getByRole('alert')).toContainText('文件已存在')
  await expect(dialog.locator('pre')).toHaveText('脱敏结果')
  await expect(dialog.getByRole('checkbox')).toBeChecked()
  await dialog.locator('.primary').click()
  await expect(dialog.getByRole('status')).toContainText('导出完成 · 1 条')
  const calls=await page.evaluate(()=>window.calls)
  expect(calls.filter(call=>call.command==='prepare_export')).toHaveLength(1)
  expect(calls.filter(call=>call.command==='write_export').map(call=>call.args)).toEqual(Array(2).fill({version:42,jsonl:false,original:true}))
  await dialog.locator('.storage button').click()
  await page.getByText('取消',{exact:true}).click()
  await expect(dialog).toBeVisible()
  await page.mouse.click(5,5)
  await expect(trigger).toBeFocused()
})

test('解析规则保留旧预览、禁用过期应用、重置和遮罩恢复焦点',async({page})=>{
  await launch(page)
  await sources(page)
  const trigger=page.getByTitle('解析规则').first()
  await page.locator('.library-source').first().hover()
  await trigger.click()
  const dialog=page.locator('dialog.rules')
  await expect(dialog.locator('article')).toHaveCount(3)
  expect((await dialog.locator('.trial').boundingBox()).x).toBeGreaterThan((await dialog.locator('.configuration').boundingBox()).x)
  await dialog.getByLabel('字段提取正则').fill('abc')
  await expect(dialog.getByRole('status')).toHaveText('正在刷新预览…')
  await expect(dialog.locator('article')).toHaveCount(3)
  await expect(dialog.locator('.primary')).toBeDisabled()
  await page.waitForFunction(()=>!!window.finishPreview)
  await dialog.getByText('恢复默认').click()
  await page.evaluate(()=>window.finishPreview())
  await expect(dialog.getByLabel('字段提取正则')).toHaveValue('')
  await expect(dialog.locator('.primary')).toBeEnabled()
  await page.mouse.click(6,6)
  await expect(trigger).toBeFocused()
})

test('拖入、打开日志和 Ctrl+O 都有扫描提示，窗口按钮随最大化切换',async({page})=>{
  await launch(page,{windows:true})
  await page.evaluate(()=>window.drag('enter'))
  await expect(page.locator('.drop-overlay')).toBeVisible()
  await page.evaluate(()=>window.drag('leave'))
  await expect(page.locator('.drop-overlay')).toHaveCount(0)
  await page.evaluate(()=>{window.drag('over');window.drag('drop')})
  await expect(page.locator('.scanning')).toBeVisible()
  await page.evaluate(()=>window.drag('done'))
  await expect(page.locator('.scanning')).toHaveCount(0)
  await sources(page)
  await page.evaluate(()=>{window.delayPicker=true})
  await page.locator('.library-open-action').click()
  await expect(page.locator('.scanning')).toBeVisible()
  await page.evaluate(()=>window.finishPicker())
  await expect(page.locator('.scanning')).toHaveCount(0)
  await page.keyboard.press('Control+o')
  await expect(page.locator('.scanning')).toBeVisible()
  await page.evaluate(()=>window.finishPicker())
  await expect(page.locator('.scanning')).toHaveCount(0)
  await page.getByTitle('最大化',{exact:true}).click()
  await expect(page.getByTitle('还原',{exact:true}).locator('svg')).toHaveClass(/icon-copy/)
  await sources(page)
  await page.locator('.library-add .menu-trigger').click()
  await page.locator('.library-add').getByText('事件订阅').click()
  await expect(page.locator('dialog.channels')).toBeVisible()
  await page.mouse.click(5,5)
  await expect(page.locator('dialog.channels')).toHaveCount(0)
  await expect(page.locator('.library-add .menu-trigger')).toBeFocused()
})

test('实时缓存清理仅确认后执行',async({page})=>{
  await launch(page,{live:true})
  await expect(page.locator('.live-bar')).toHaveAttribute('title',/暂停显示.*停止读取/)
  await sources(page)
  await page.locator('.library-nav-toggle').click()
  await page.locator('.sidebar-monitor').click()
  const manager=page.locator('.monitor-manager')
  await manager.locator('details summary').first().click()
  await manager.getByText('清缓存').click()
  await page.getByText('取消',{exact:true}).click()
  const cleared=()=>page.evaluate(()=>window.calls.filter(call=>call.command==='stream'&&call.args.action==='clear').length)
  expect(await cleared()).toBe(0)
  await manager.getByText('清缓存').click()
  await page.getByText('继续',{exact:true}).click()
  await expect.poll(cleared).toBe(1)
})

test('上下文加载与缩放、放大同请求、分析分页反馈',async({page})=>{
  await launch(page)
  await page.evaluate(()=>{window.delayContext=true})
  await page.locator('.event').first().click()
  await page.getByText('上下文',{exact:true}).click()
  await expect(page.locator('.context-evidence')).toHaveText('加载中…')
  await page.evaluate(()=>window.finishContext())
  await page.getByTitle('放大预览').click()
  await expect(page.locator('.context-zoom output')).toHaveText('110%')
  await page.getByTitle('恢复预览大小').click()
  await expect(page.locator('.context-zoom output')).toHaveText('100%')
  await page.getByTitle('同请求').click()
  await page.getByTitle('放大查看').click()
  const dialog=page.locator('.details')
  await expect(dialog.locator('.trace-row')).toHaveCount(64)
  await dialog.getByTitle('下一页').click()
  await expect(dialog.getByRole('status')).toContainText('加载中')
  await page.evaluate(()=>window.nextPage())
  await expect(dialog.locator('.trace-row')).toHaveCount(64)
  await dialog.getByTitle('还原').click()
  await expect(page.getByTitle('放大查看')).toBeVisible()
})

test('深浅主题筛选菜单与面板同色，快捷保存使用蓝色状态，标题不染红',async({page})=>{
  await launch(page)
  for(const theme of ['深色','浅色']){
    await setTheme(page,theme)
    await page.getByLabel('搜索范围').click()
    const background=await page.locator('.scope-options').evaluate(node=>getComputedStyle(node).backgroundColor)
    await page.keyboard.press('Escape')
    await expect(page.locator('.scope-options')).toHaveCount(0)
    await page.locator('.filter-toggle').click()
    await expect(page.locator('.advanced')).toHaveCSS('background-color',background)
    await page.locator('.advanced').getByLabel('服务',{exact:true}).click()
    await expect(page.locator('.field-options')).toHaveCSS('background-color',background)
    await page.keyboard.press('Escape')
    await expect(page.locator('.advanced')).toBeVisible()

    await page.getByTitle('编辑慢 SQL').click()
    const save=page.locator('.quick-editor .primary')
    await expect(save).toHaveCSS('background-color',theme==='浅色'?'rgb(35, 95, 233)':'rgb(37, 99, 235)')
    await save.hover()
    await expect(save).toHaveCSS('background-color','rgb(29, 78, 216)')
    await page.getByLabel('耗时阈值').fill('0')
    await expect(save).toBeDisabled()
    await page.keyboard.press('Escape')
    await page.getByLabel('筛选',{exact:true}).click()
    await expect(page.locator('.advanced strong')).toHaveCSS('color',await page.locator('.search').evaluate(node=>getComputedStyle(node).color))
    await page.keyboard.press('Escape')
  }
})
