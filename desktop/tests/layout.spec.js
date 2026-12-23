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
  await expect(page.getByText('把日志拖到这里')).toBeVisible()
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
  await page.keyboard.press('Escape')
  await expect(page.locator('.event')).toBeFocused()
})
