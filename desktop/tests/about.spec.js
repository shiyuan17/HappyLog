import {test,expect} from '@playwright/test'
import {preview} from 'vite'

let server
test.beforeAll(async()=>{server=await preview({preview:{host:'127.0.0.1',port:0}})})
test.afterAll(async()=>{await server.close()})
test.use({viewport:{width:1240,height:800}})

async function launch(page,version='2.4.1',english=false){
  await page.addInitScript(({version,english})=>{
    Object.defineProperty(navigator,'platform',{value:'Linux'})
    window.__TAURI__={
      app:{getVersion:async()=>version},
      core:{invoke:async command=>{
        if(command==='status')return {files:[],warnings:[]}
        if(command==='get_settings'&&english)return {language:'en-US'}
      }}
    }
  },{version,english})
  await page.goto(server.resolvedUrls.local[0])
  await expect(page.locator('.welcome h1')).toBeVisible()
}

test('首页仅在右下角显示实际应用版本，并可打开和关闭关于',async({page})=>{
  await launch(page)
  await expect(page.getByText('仅在本机读取 · 离线可用')).toHaveCount(0)
  const version=page.getByRole('button',{name:'关于 HappyLog，版本 2.4.1'})
  await expect(version).toHaveText('v2.4.1')
  const box=await version.boundingBox()
  expect(box.x+box.width).toBeGreaterThan(1200)
  expect(box.height).toBeGreaterThanOrEqual(32)

  await version.click()
  const dialog=page.getByRole('dialog',{name:'关于 HappyLog'})
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('版本 2.4.1',{exact:true})).toBeVisible()
  await expect(dialog.locator('.about-release')).toHaveText(/^开发构建 · [0-9a-f]{7}$/)
  await expect(dialog.getByText('本地日志查看、检索与分析工具')).toBeVisible()
  await expect(dialog.getByText(/^© \d{4} HappyLog$/)).toBeVisible()
  const panel=await dialog.boundingBox()
  expect(Math.abs(panel.x+panel.width/2-620)).toBeLessThan(1)
  expect(Math.abs(panel.y+panel.height/2-400)).toBeLessThan(1)
  await page.screenshot({path:'test-results/about-light.png'})

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(version).toBeFocused()

  await version.click()
  await dialog.getByRole('button',{name:'确定'}).click()
  await expect(dialog).toHaveCount(0)
  await expect(version).toBeFocused()
})

test('关于弹窗沿用明暗主题并适配最小窗口',async({page})=>{
  await launch(page)
  const version=page.getByRole('button',{name:'关于 HappyLog，版本 2.4.1'})
  await version.click()
  const dialog=page.getByRole('dialog',{name:'关于 HappyLog'})
  await expect(dialog).toHaveCSS('background-color','rgb(255, 255, 255)')
  await page.keyboard.press('Escape')
  await page.getByTitle('切换深色').click()
  await version.click()
  await expect(dialog).toHaveCSS('background-color','rgb(24, 30, 41)')
  await page.setViewportSize({width:440,height:480})
  const panel=await dialog.boundingBox()
  expect(panel.x).toBeGreaterThanOrEqual(16)
  expect(panel.y).toBeGreaterThanOrEqual(16)
  expect(panel.x+panel.width).toBeLessThanOrEqual(424)
  expect(panel.y+panel.height).toBeLessThanOrEqual(464)
  await expect(dialog.getByRole('button',{name:'确定'})).toBeInViewport()
  await page.screenshot({path:'test-results/about-dark.png'})
})

test('关于入口和弹窗使用当前界面语言',async({page})=>{
  await launch(page,'2.4.1',true)
  const version=page.getByRole('button',{name:'About HappyLog, version 2.4.1'})
  await expect(version).toBeVisible()
  await version.click()
  const dialog=page.getByRole('dialog',{name:'About HappyLog'})
  await expect(dialog.getByText('Version 2.4.1',{exact:true})).toBeVisible()
  await expect(dialog.locator('.about-release')).toHaveText(/^Development build · [0-9a-f]{7}$/)
  await expect(dialog.getByText('Local log viewing, search, and analysis')).toBeVisible()
})
