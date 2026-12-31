import {test,expect} from '@playwright/test'
import {preview} from 'vite'
import {sources} from './menus'

let server
test.beforeAll(async()=>{server=await preview({preview:{host:'127.0.0.1',port:0}})})
test.afterAll(()=>server.close())
test.beforeEach(async({page})=>{
  await page.addInitScript(()=>{
    const history=Array.from({length:16},(_,index)=>({
      id:index+1,name:`202612${16+index}.log`,path:`/logs/${index<12?'api':'db'}/202612${16+index}.log`,
      size:120,count:1,done:true,modified:Date.UTC(2026,11,16+index),encoding:'UTF-8',rule:{format:'lines',fields:{}},
      temporary:index===0,appended:index===15?234:0
    }))
    let active=1,streams=[]
    if(location.search==='?folders'){
      Object.defineProperty(navigator,'platform',{value:'Win32'})
      history.length=0
      for(const dir of ['logApi','logDebug','logError','logFatal','logInfo','logWarn']){
        for(let day=1;day<=31;day++){
          const name=`202612${String(day).padStart(2,'0')}.log`
          history.push({id:history.length+1,name,path:`D:\\Documents\\临时\\Log\\${dir}\\${name}`,size:10,count:1,done:true,rule:{format:'lines',fields:{}}})
        }
      }
    }
    const tabs=()=>({active,sessions:[{id:1,title:'历史'}].concat(streams.length?[{id:2,title:'实时日志'}]:[])})
    window.calls=[]
    window.__TAURI__={window:{getCurrentWindow:()=>({})},core:{invoke:async(command,args={})=>{
      window.calls.push({command,...args})
      const files=active===1?history:streams
      switch(command){
        case 'list_sessions':return tabs()
        case 'switch_session':active=args.id;return tabs()
        case 'start_monitor':
          streams=history.filter(file=>args.ids.includes(file.id)).map(file=>({...file,temporary:true,appended:0,
            live:{received:1,retained:1,unseen:0,evicted:0,revision:1,fileFollow:true,last:Date.now()}}))
          if(streams.length===186)for(const file of streams){
            if(file.id%31||file.id===62||file.id===124||file.id===186){
              file.count=0
              Object.assign(file.live,{received:0,retained:0,last:null})
            }
          }
          active=2
          return tabs()
        case 'status':return structuredClone({files,warnings:[]})
        case 'monitor_action':
          for(const file of streams){
            if(!args.all&&!args.ids.includes(file.id))continue
            if(args.action==='stop'||args.action==='read')file.live.stopped=args.action==='stop'
            if(args.action==='pause'||args.action==='resume')file.live.paused=args.action==='pause'
            if(args.action==='restart'||args.action==='show'){
              file.live.screenCleared=args.action==='restart'
              if(file.live.screenCleared)Object.assign(file.live,{paused:false,started:Date.now(),roundReceived:0,roundErrors:0})
              file.count=file.live.screenCleared?0:1
              file.live.revision++
            }
          }
          return
        case 'poll_query':return {summary:{count:files.length,facets:{},bins:[],errors:[]}}
        case 'query_window':case 'query_page':return {start:0,rows:await window.__TAURI__.core.invoke('view_window',{ids:files.map(file=>file.id)})}
        case 'view_window':case 'view':return files.filter(file=>file.count&&args.ids.includes(file.id)).map(file=>({
          id:file.id,raw:active===1?'history':'live',line:1,end:1,fields:{},message:'entry',level:'INFO'
        }))
      }
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await expect(page.getByTitle('跟随选项')).toBeVisible()
})

test('一键跟随全部普通文件，清屏可恢复，切回历史标签',async({page})=>{
  await page.getByTitle('从现在跟随',{exact:true}).click()
  const bar=page.locator('.live-bar')
  await expect(bar).toBeVisible()
  await expect(page.locator('.event .monitor-origin').first()).toHaveText('20261217.log')
  expect(await page.evaluate(()=>window.calls.find(item=>item.command==='start_monitor'))).toMatchObject({
    ids:Array.from({length:15},(_,index)=>index+2),mode:'new',discover:false
  })
  await bar.getByText('暂停显示',{exact:true}).click()
  await expect(bar).toContainText('显示已暂停')
  await bar.getByText('恢复显示').click()
  await bar.getByText('清屏',{exact:true}).click()
  await expect(page.locator('.event')).toHaveCount(0)
  await expect(bar).toContainText('新增 0 · 错误 0')
  await expect(page.locator('.monitor-since')).toContainText('开始接收')
  await bar.getByTitle('更多跟随操作').click()
  await bar.getByText('恢复清屏').click()
  await expect(page.locator('.event')).toHaveCount(15)
  await bar.getByTitle('更多跟随操作').click()
  await bar.getByText('停止跟随',{exact:true}).click()
  await bar.getByTitle('更多跟随操作').click()
  await bar.getByText('继续读取',{exact:true}).click()
  await bar.getByText(/监控管理/).click()
  await expect(page.locator('.monitor-manager .monitor-group')).toHaveCount(2)
  await expect(page.locator('.monitor-manager .folder-head [aria-expanded=false]')).toHaveCount(2)
  await page.locator('.monitor-manager input').fill('20261231')
  await expect(page.locator('.monitor-manager details')).toHaveCount(1)
  await page.locator('.session-tab').getByText('历史',{exact:true}).click()
  await expect(bar).toHaveCount(0)
  await expect(page.locator('.event')).toHaveCount(16)
})

test('单文件暂停时 Ctrl+L 重置全部监控文件并恢复自动跟随',async({page})=>{
  await page.getByRole('button',{name:'从现在跟随'}).click()
  await expect(page.locator('.live-bar')).toBeVisible()
  await sources(page)
  await page.locator('.library-source .library-open').first().click()
  const bar=page.locator('.live-bar')
  await bar.getByText('暂停显示',{exact:true}).click()
  await expect(bar).toContainText('显示已暂停')
  await page.keyboard.press('Control+l')
  await expect(bar).toContainText('自动跟随')
  await expect(page.locator('.event')).toHaveCount(0)
  expect(await page.evaluate(()=>window.calls.filter(call=>call.action==='restart'))).toEqual([{command:'monitor_action',ids:[],action:'restart',all:true}])
  await bar.getByTitle('更多跟随操作').click()
  await bar.getByText('恢复清屏').click()
  await expect(page.locator('.event')).toHaveCount(15)
})

test('按更新时间排序，勾选文件后读取最近 500 行',async({page})=>{
  await page.getByTitle('跟随选项').click()
  const dialog=page.getByRole('dialog')
  await expect(dialog.locator('article').first()).toHaveText('20261231.log')
  await dialog.getByLabel('全选当前列表').uncheck()
  await dialog.getByLabel('筛选日志来源').fill('20261230')
  await dialog.locator('.monitor-files input').check()
  await dialog.getByLabel('读取方式').selectOption('500')
  await dialog.getByText('开始跟随').click()
  await expect(page.locator('.live-bar')).toBeVisible()
  expect(await page.evaluate(()=>window.calls.find(item=>item.command==='start_monitor'))).toMatchObject({ids:[15],mode:'500',discover:false})
})

test('窄窗口选择监控目录，仅跟随同一个目录',async({page})=>{
  await page.setViewportSize({width:400,height:700})
  await sources(page)
  await page.locator('.library-nav-toggle').click()
  await page.locator('.sidebar-monitor').click()
  const dialog=page.getByRole('dialog')
  await dialog.getByRole('button',{name:'监控目录'}).click()
  await dialog.getByLabel('监控目录').selectOption('/logs/db')
  expect(await dialog.evaluate(element=>element.scrollWidth<=element.clientWidth)).toBe(true)
  await dialog.getByText('开始跟随').click()
  await expect(page.locator('.live-bar')).toBeVisible()
  expect(await page.evaluate(()=>window.calls.find(item=>item.command==='start_monitor'))).toMatchObject({ids:[13,14,15,16],discover:true})
})

test('186 个同名文件分为六组，双标签和窗口控件不重叠',async({page})=>{
  await page.goto(server.resolvedUrls.local[0]+'?folders')
  await page.getByTitle('从现在跟随',{exact:true}).click()
  const manager=page.locator('.monitor-manager')
  await page.locator('.live-bar').getByText('监控管理',{exact:true}).click()
  await expect(manager.locator('.monitor-group')).toHaveCount(6)
  await expect(manager.locator('.folder-head [aria-expanded=true]')).toHaveCount(3)
  await expect(page.locator('.event .folder-badge')).toHaveText(['API','ERROR','INFO'])
  for(const width of [440,1024,1280,1366,1920]){
    await page.setViewportSize({width,height:768})
    expect(await page.evaluate(()=>{
      const box=selector=>document.querySelector(selector).getBoundingClientRect()
      const track=document.querySelector('.session-track')
      return track.scrollWidth<=track.clientWidth&&box('.session-strip').top>=box('.window-controls').bottom&&
        box('.monitor-caption').top>=box('.session-strip').bottom&&box('.monitor-caption button').right<=innerWidth
    }),String(width)).toBe(true)
    if(width===1366)await page.screenshot({path:test.info().outputPath('manager.png')})
  }
  await manager.locator('.folder-head').first().getByTitle('暂停目录显示').click()
  await expect.poll(()=>page.evaluate(()=>window.calls.find(call=>call.action==='pause')?.ids.length)).toBe(31)
  await manager.getByTitle('收起监控管理').click()
  await expect(manager).toHaveCount(0)
  await page.getByText('监控管理',{exact:true}).click()
  await page.keyboard.press('Escape')
  await expect(manager).toHaveCount(0)
  await page.locator('.folder-badge[data-category=ERROR]').click()
  await expect(page.locator('.source-picker')).toContainText('logError')
  await expect(page.locator('.event')).toHaveCount(1)
})
