import {menu,sources} from './menus'
import {test,expect} from '@playwright/test'
import {preview} from 'vite'

let server
test.beforeAll(async()=>{server=await preview({preview:{host:'127.0.0.1',port:0}})})
test.afterAll(async()=>server.close())
test.use({viewport:{width:1440,height:940},timezoneId:'UTC',colorScheme:'dark'})
const button=(page,name)=>page.getByRole('button',{name,exact:true})
async function palette(page,term){
  await page.keyboard.press('Control+Shift+P')
  const input=page.locator('.phase-panel input').first()
  await input.fill(term)
  await input.press('Enter')
}
test.beforeEach(async({page})=>{
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'platform',{value:'Win32'})
    let settings={language:'zh-CN',ai:{enabled:false},...JSON.parse(sessionStorage.getItem('settingsFixture'))}
    let active=1,serial=1
    const sessions=[{id:1,title:'标签页 1',count:0}]
    let recent=JSON.parse(sessionStorage.getItem('recentFixture'))??[{path:'a.log',name:'a.log',kind:'file'},{path:'b.happylog',name:'b.happylog',kind:'workspace'}]
    const files={1:[]}
    const add=(name,live)=>{
      const file={id:1,name,path:name,encoding:'UTF-8',size:50,count:1,done:true,rule:{fields:{}},live}
      files[active]=[file]
      sessions.find(tab=>tab.id===active).count=1
      return file.id
    }
    const status=()=>({files:files[active],warnings:[]})
    const rows=()=>files[active].map(file=>({id:1,line:1,end:1,time:'00:00:00',stamp:1767225600000000,raw:'ERROR password=secret',level:'ERROR',message:file.name,fields:{},trace:'',service:''}))
    window.calls=[]
    let task
    window.__TAURI__={core:{invoke:async(command,args={})=>{
      window.calls.push({command,args})
      switch(command){
        case 'create_session':active=++serial;files[active]=[];sessions.push({id:active,title:'标签页 '+active,count:0});break
        case 'switch_session':active=args.id;break
        case 'rename_session':sessions.find(tab=>tab.id===args.id).title=args.title;break
        case 'close_session':sessions.splice(sessions.findIndex(tab=>tab.id===args.id),1);active=sessions[0].id;break
        case 'list_sessions':break
        case 'get_settings':return settings
        case 'save_settings':settings={...settings,...args.patch};return settings
        case 'recent_items':return recent
        case 'remove_recent':recent=recent.filter(item=>item.path!==args.path);return
        case 'clear_recent':recent=[];return
        case 'open_recent':add(args.path);return args.kind==='workspace'?{status:status(),view:{},name:args.path}:[1]
        case 'choose':return [add('chosen.log')]
        case 'status':return status()
        case 'view_window':return rows()
        case 'search':window.lastQuery=args.query;return
        case 'poll_query':return {summary:{count:1,errors:[]}}
        case 'query_window':return {rows:rows(),start:0}
        case 'list_providers':return ['docker','kubernetes','ssh','system'].map(id=>({id,available:true,description:id}))
        case 'discover_provider':return args.provider==='ssh'?['staging']:[{name:'api-1',containers:args.provider==='kubernetes'?['proxy']:[]}]
        case 'attach_provider':return add(args.provider,{received:1,retained:1,unseen:0,revision:1,evicted:0})
        case 'ai_prepare':task=args.request.task;return {preview_id:2,masked_preview:'ERROR password=••••',redactions:1,clipped:0}
        case 'ai_execute':return task==='nl_to_query'?{query:'level = ERROR'}:{rule:{format:'text'}}
        case 'change':window.changed=args;return
        default:return
      }
      return structuredClone({active,sessions})
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await expect(button(page,'新建标签页')).toBeVisible()
})

test('标签页保持独立来源、查询与换行，可重命名和关闭',async({page})=>{
  await button(page,'打开日志').click()
  await menu(page,'view','自动选择预设')
  await page.locator('.search input').first().fill('ERROR')
  await page.locator('.search input').first().press('Enter')
  await expect.poll(()=>page.evaluate(()=>window.lastQuery?.text)).toBe('ERROR')
  await menu(page,'view')
  await page.getByRole('menuitemcheckbox',{name:'自动换行'}).click()
  await menu(page,'more')
  await button(page,'新建标签页').click()
  await expect(page.locator('.welcome')).toBeVisible()
  await page.getByText('a.log',{exact:true}).click()
  await expect(page.locator('.view-menu .menu-trigger')).toHaveText('原文')
  await menu(page,'view')
  await expect(page.getByRole('menuitemcheckbox',{name:'自动换行'})).toHaveAttribute('aria-checked','false')
  await page.getByTitle('标签页 1',{exact:true}).click()
  await expect(page.locator('.event').first()).toContainText('chosen.log')
  await menu(page,'view')
  await expect(page.getByRole('menuitemcheckbox',{name:'自动换行'})).toHaveAttribute('aria-checked','true')
  await expect.poll(()=>page.evaluate(()=>window.lastQuery?.text)).toBe('ERROR')
  await page.getByTitle('标签页 2',{exact:true}).dblclick()
  await page.getByLabel('标签页',{exact:true}).fill('secondary')
  await button(page,'确定').click()
  await button(page,'关闭标签页 secondary').click()
  await expect(page.locator('.session-strip')).toHaveCount(0)
})
test('系统为深色时首次仍为浅色，重启沿用显式选择',async({page})=>{
  const app=page.locator('.app')
  await expect(app).toHaveClass(/light/)
  await page.getByTitle('切换深色').click()
  await page.reload()
  await expect(page.getByTitle('切换浅色')).toBeVisible()
  await expect(app).not.toHaveClass(/light/)
  await page.getByTitle('切换浅色').click()
  await page.reload()
  await expect(app).toHaveClass(/light/)
})
test('欢迎页插画完整，近期记录按高度预览并可查看全部',async({page})=>{
  await page.evaluate(()=>{
    const name='very-long-backend-service-'.repeat(4)+'2026-12-18.log.gz'
    const items=Array.from({length:20},(_,index)=>({kind:'file',name,path:'/var/'+'nested/'.repeat(30)+index+'/'+name,opened_at:Date.now()-300000}))
    sessionStorage.setItem('recentFixture',JSON.stringify(items))
  })
  await page.reload()
  await expect(page.locator('.recent-count')).toHaveText('20')
  await page.evaluate(()=>document.fonts.ready)
  for(const [width,height,count] of [[1240,800,4],[992,640,3],[827,533,2],[440,480,2]]){
    await page.setViewportSize({width,height})
    await expect(page.locator('.recent-row:visible')).toHaveCount(count)
    await expect(page.locator('.art div').first()).toBeInViewport({ratio:1})
    await expect(page.locator('.recent-row:visible').last()).toBeInViewport({ratio:1})
    expect(await page.locator('.welcome-scroll').evaluate(node=>node.scrollWidth<=node.clientWidth&&node.scrollHeight<=node.clientHeight)).toBe(true)
  }
  await expect(page.locator('.recent-open time').first()).toContainText('5')
  await page.locator('.recent-open').first().focus()
  await expect(page.locator('.recent-remove').first()).toHaveCSS('opacity','1')
  await button(page,'查看全部').click()
  const dialog=page.getByRole('dialog',{name:'最近打开'})
  await expect(dialog.locator('.recent-row')).toHaveCount(20)
  await dialog.getByRole('button',{name:'最近记录选项'}).click()
  await dialog.getByRole('button',{name:'清空记录'}).click()
  await button(page,'取消').click()
  await expect(dialog.locator('.recent-row')).toHaveCount(20)
  expect(await page.evaluate(()=>window.calls.some(call=>call.command==='clear_recent'))).toBe(false)
})
test('最近记录可打开工作区和文件、移除、清空',async({page})=>{
  await page.getByText('b.happylog',{exact:true}).click()
  await expect(page.locator('.workspace-name')).toHaveText('b.happylog')
  await menu(page,'more')
  await button(page,'新建标签页').click()
  await button(page,'移除 b.happylog').click()
  await expect(page.locator('.recent')).not.toContainText('b.happylog')
  await page.getByText('a.log',{exact:true}).click()
  await menu(page,'view','自动选择预设')
  await expect(page.locator('.event').first()).toContainText('a.log')
  await button(page,'更多操作').click()
  await button(page,'管理工作区').click()
  await button(page,'最近记录选项').click()
  await button(page,'清空记录').click()
  await button(page,'继续').click()
  await expect(page.locator('.recent')).toHaveCount(0)
})
test('设置实时应用到字号、字体、时区、缓冲与双语 UI',async({page})=>{
  await button(page,'全局设置').click()
  await page.getByLabel('字号').fill('17')
  await page.getByLabel('字体族').selectOption('Consolas')
  await page.getByLabel('语言').selectOption('en-US')
  await page.getByLabel('时区').selectOption('UTC+8')
  await page.getByLabel('实时最大行数').fill('90000')
  await button(page,'保存设置').click()
  await button(page,'Open Logs').click()
  await menu(page,'view','Auto detect')
  const row=page.locator('.event').first()
  await expect(row).toHaveCSS('font-size','17px')
  await expect(row).toHaveCSS('font-family',/^Consolas,/)
  await expect(row).toContainText('08:00:00')
  await menu(page,'more')
  await page.locator('.more-menu').getByRole('button',{name:'Global Settings',exact:true}).click()
  await expect(page.getByLabel('Live Row Limit')).toHaveValue('90000')
  await page.getByLabel('Language').selectOption('zh-CN')
  await button(page,'Save Settings').click()
  await sources(page)
  await expect(button(page.locator('main.library-view'),'打开日志')).toBeVisible()
})
test('字体下拉列表保留旧配置和非默认字号',async({page})=>{
  const legacy={font_family:'"My Mono", monospace',font_size:16}
  await page.evaluate(settings=>sessionStorage.setItem('settingsFixture',JSON.stringify(settings)),legacy)
  await page.reload()
  await button(page,'全局设置').click()
  const family=page.getByLabel('字体族')
  await expect(family).toHaveValue(legacy.font_family)
  await page.getByLabel('字体模式').selectOption('windows')
  await expect(page.getByLabel('字号')).toHaveValue('16')
  await family.selectOption('JetBrains Mono')
  await expect(page.locator('.font-preview div')).toHaveCSS('font-family',/^Jet,/)
  await family.selectOption(legacy.font_family)
  await button(page,'保存设置').click()
  await button(page,'打开日志').click()
  await expect(page.locator('.event').first()).toHaveCSS('font-family',/^"My Mono", monospace/)
})
test('Windows 兼容字体预览、保存与详情同步',async({page})=>{
  await button(page,'全局设置').click()
  const mode=page.getByLabel('字体模式')
  await expect(mode).toHaveValue('standard')
  await mode.selectOption('windows')
  await expect(page.getByLabel('字号')).toHaveValue('14')
  await expect(page.locator('.font-preview div')).toHaveCSS('font-family',/^Consolas,/)
  await expect(page.locator('.app')).toHaveCSS('font-family',/^Inter,/)
  await button(page,'保存设置').click()
  await button(page,'打开日志').click()
  await expect(page.locator('.app')).toHaveCSS('font-family',/^"Segoe UI",/)
  const row=page.locator('.event').first()
  await row.click()
  for(const target of [row,page.locator('.details .formatted-preview').first()]){
    await expect(target).toHaveCSS('font-family',/^Consolas,/)
    await expect(target).toHaveCSS('font-size','14px')
  }
  await palette(page,'全局设置')
  await expect(mode).toHaveValue('windows')
  await mode.selectOption('standard')
  await expect(page.locator('.font-preview div')).toHaveCSS('font-family',/^Jet,/)
})
test('命令面板键盘筛选和焦点恢复',async({page})=>{
  await button(page,'打开日志').focus()
  await page.keyboard.press('Control+Shift+P')
  const input=page.getByLabel('搜索命令')
  await input.fill('Open')
  await input.press('ArrowDown')
  await expect(page.locator('.phase-list button').first()).toContainText('打开日志')
  await expect(page.locator('.phase-list button').nth(1)).toHaveAttribute('aria-pressed','true')
  await expect(page.locator('.phase-list button').nth(1)).toContainText('打开工作区')
  await input.press('Escape')
  await expect(button(page,'打开日志')).toBeFocused()
  await palette(page,'Ctrl+O')
  await expect(page.locator('.event').first()).toBeVisible()
})
test('四类提供方按需发现，接入选中容器',async({page})=>{
  await button(page,'扩展日志源').click()
  for(const title of ['Kubernetes Pod','系统日志','SSH 远程','Docker 容器']){
    await button(page,title).click()
    await button(page,'刷新发现列表').click()
    await expect(page.locator('.phase-list')).toContainText(title==='SSH 远程'?'staging':'api-1')
  }
  await button(page,'api-1').click()
  await button(page,'接入实时流').click()
  await sources(page)
  await expect(page.locator('.library-source.current')).toContainText('docker')
  expect(await page.evaluate(()=>window.calls.find(call=>call.command==='attach_provider').args.target.container)).toBe('api-1')
})
test('AI 关闭、启用、预览确认、应用查询和规则',async({page})=>{
  await button(page,'打开日志').click()
  await palette(page,'AI 排障助手')
  await expect(page.getByText('默认关闭 · 零强制联网')).toBeVisible()
  await button(page.locator('dialog'),'全局设置').click()
  await page.getByLabel('启用 AI 排障助手').check()
  await button(page,'保存设置').click()
  let sent=0
  for(const title of ['自然语言转查询','生成解析规则']){
    await palette(page,'AI 排障助手')
    await button(page,title).click()
    await page.getByLabel('样本或问题').fill('ERROR password=secret')
    await button(page,'生成脱敏预览').click()
    await expect(page.locator('dialog')).toContainText('password=••••')
    await expect(page.locator('dialog')).not.toContainText('secret')
    expect(await page.evaluate(()=>window.calls.filter(call=>call.command==='ai_execute').length)).toBe(sent++)
    await button(page,'确认发送至模型').click()
    if(title==='自然语言转查询'){
      await button(page,'填入查询并筛选').click()
      await expect.poll(()=>page.evaluate(()=>window.lastQuery.expression)).toBe('level = ERROR')
    }else{
      await button(page,'应用为解析规则').click()
      await expect.poll(()=>page.evaluate(()=>window.changed?.rule.format)).toBe('text')
    }
  }
})
test('440px 深浅主题下标签栏与新增弹窗不溢出',async({page})=>{
  await page.setViewportSize({width:440,height:600})
  await button(page,'新建标签页').click()
  await expect(page.locator('.session-strip')).toBeVisible()
  for(const theme of ['深色','浅色']){
    const toggle=page.getByTitle('切换'+theme)
    if(await toggle.count())await toggle.click()
    for(const title of ['命令面板','全局设置','扩展日志源','AI 排障助手']){
      if(title==='命令面板')await button(page,title).click()
      else await palette(page,title)
      const dialog=page.getByRole('dialog',{name:title})
      await expect(dialog).toBeVisible()
      expect(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBeTruthy()
      await page.keyboard.press('Escape')
    }
    expect(await page.locator('.session-strip').evaluate(node=>node.scrollWidth<=node.clientWidth)).toBeTruthy()
  }
  await button(page,'打开日志').click()
  await expect(page.locator('main>header')).toBeVisible()
  for(const width of [440,980,1240,1440]){
    await page.setViewportSize({width,height:700})
    expect(await page.locator('main>header').evaluate(node=>{
      const action=node.querySelector('.more-menu')
      return node.scrollWidth<=node.clientWidth&&action.getBoundingClientRect().right<=innerWidth-120
    }),String(width)).toBeTruthy()
  }
})
