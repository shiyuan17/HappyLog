import {test,expect} from '@playwright/test'
import {preview} from 'vite'

let server
test.beforeAll(async()=>{server=await preview({preview:{host:'127.0.0.1',port:0}})})
test.afterAll(async()=>{await server.close()})

test.beforeEach(async({page})=>{
  await page.addInitScript(()=>{
    localStorage.sidebarCollapsed='false'
    localStorage.happylogLibraryGroup='date'
    const now=Date.now()
    const files=Array.from({length:40},(_,index)=>({
      id:index+1,
      name:`202412${String(index+1).padStart(2,'0')}.log`,
      path:`D:\\logs\\2024\\12\\202412${String(index+1).padStart(2,'0')}.log`,
      encoding:'UTF-8',
      size:(index+1)*1024,
      count:100+index,
      done:true,
      modified:now-index*43200000,
      ...(index===39?{done:false,cancelled:true}:{}),
      ...(index===0?{live:{received:120,retained:120,unseen:0,revision:1,evicted:0,last:now}}:{})
    }))
    window.__TAURI__={core:{invoke:async(command,args={})=>{
      if(command==='status')return{files:structuredClone(files),warnings:[]}
      if(command==='view_window'||command==='view')return[]
      if(command==='search'||command==='cancel_query'||command==='change'||command==='stream')return
      if(command==='poll_query')return{progress:null}
      return
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await expect(page.locator('aside')).toBeVisible()
})

test('全部日志是独立管理页，侧边栏只保留导航且没有嵌套滚动',async({page})=>{
  await page.setViewportSize({width:1240,height:800})
  const aside=page.locator('aside')
  await expect(aside.locator('.library-source,.source,.sources,.source-filter')).toHaveCount(0)
  await aside.getByRole('button',{name:/^全部日志/}).click()
  await expect(page.locator('main.library-view')).toBeVisible()
  await expect(page.locator('.library-source')).toHaveCount(40)
  await expect(page.locator('.library-title h1')).toHaveText('全部日志')
  await expect(aside.locator('.library-source')).toHaveCount(0)
  expect(await page.locator('.sidebar-nav').evaluate(node=>node.scrollHeight<=node.clientHeight)).toBe(true)
  expect(await page.locator('.library-scroll').evaluate(node=>node.scrollHeight>node.clientHeight)).toBe(true)
  expect(await page.locator('main').evaluate(node=>node.scrollHeight<=node.clientHeight+1)).toBe(true)
  await expect(page.locator('.sidebar-monitor')).toContainText('1/1')
  await expect(page.locator('.library-source').last()).toContainText('已取消')
})

test('默认按目录归类，组内收起重复路径并显示文件元数据',async({page})=>{
  await page.setViewportSize({width:1240,height:800})
  await page.getByRole('button',{name:/^全部日志/}).click()
  await expect(page.getByLabel('分组方式')).toHaveValue('directory')
  const group=page.locator('.library-group').first()
  await expect(group).toHaveAttribute('data-mode','directory')
  await expect(group.locator('.library-group-copy strong')).toHaveText('12')
  await expect(group.locator('.library-group-copy small')).toHaveText('D:/logs/2024')
  await expect(group.locator('.library-group-count')).toHaveText('40')
  await expect(group.locator('.library-path').first()).toBeHidden()
  const row=group.locator('.library-source').first()
  await expect(row.locator('.library-summary')).toContainText('100 条记录')
  await expect(row.locator('.library-summary')).toContainText('1.0 KB')
  await expect(row.locator('.library-updated')).toContainText('更新于')
  await expect(row.locator('.library-open')).toHaveAttribute('title',/D:\\logs\\2024\\12\\20241201\.log/)

  await page.getByLabel('分组方式').selectOption('date')
  await expect(page.locator('.library-group').first()).toHaveAttribute('data-mode','date')
  await expect(page.locator('.library-path').first()).toBeVisible()
  await expect(page.locator('.library-path').first()).toHaveText('…/logs/2024/12')
})

test('搜索、固定、筛选和分组都在管理页完成，并从列表进入阅读页',async({page})=>{
  await page.getByRole('button',{name:/^全部日志/}).click()
  const search=page.getByLabel('搜索日志来源')
  await search.fill('20241207')
  await expect(page.locator('.library-source')).toHaveCount(1)
  await expect(page.locator('.library-source')).toContainText('20241207.log')
  await page.getByLabel('清除搜索').click()
  await expect(page.locator('.library-source')).toHaveCount(40)

  const first=page.locator('.library-source').first()
  await first.hover()
  await first.getByLabel('固定日志').click()
  await expect(page.locator('.library-group').filter({hasText:'已固定'}).locator('.library-source')).toHaveCount(1)
  await page.locator('.library-tabs').getByRole('button',{name:/^已固定/}).click()
  await expect(page.locator('.library-source')).toHaveCount(1)
  await expect(page.locator('.library-source')).toContainText('20241201.log')

  await search.fill('不存在')
  await expect(page.getByText('没有匹配的日志')).toBeVisible()
  await page.getByRole('button',{name:'清除筛选'}).click()
  await expect(page.locator('.library-source')).toHaveCount(40)
  await page.getByLabel('分组方式').selectOption('none')
  await expect(page.locator('.library-group-head')).toHaveCount(0)

  await page.locator('.library-source').filter({hasText:'20241203.log'}).locator('.library-open').click()
  await expect(page.locator('main.library-view')).toHaveCount(0)
  await expect(page.locator('.reader-quick-links')).toBeVisible()
  await expect(page.locator('.reader-quick-links .sql')).toBeVisible()
  await page.locator('.source-picker').click()
  await expect(page.locator('main.library-view')).toBeVisible()
  await expect(page.locator('.library-source.current')).toContainText('20241203.log')
  await expect(page.locator('.library-source.current time')).toHaveText('刚刚')
})

test('窄面板通过抽屉进入导航，管理页不产生横向溢出',async({page})=>{
  await page.setViewportSize({width:440,height:600})
  await page.locator('.source-picker').click()
  await expect(page.locator('main.library-view')).toBeVisible()
  await expect(page.locator('aside')).toBeHidden()
  await expect(page.getByRole('button',{name:'返回日志浏览'})).toBeVisible()
  await expect(page.getByRole('button',{name:'打开导航菜单'})).toBeVisible()
  await page.locator('.library-nav-toggle').click()
  await expect(page.locator('aside.drawer')).toBeVisible()
  await expect(page.locator('main.library-view')).toBeVisible()
  await page.locator('aside.drawer').getByRole('button',{name:/^全部日志/}).click()
  await expect(page.locator('aside.drawer')).toHaveCount(0)
  await expect(page.locator('.library-page')).toBeVisible()
  expect(await page.locator('main').evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true)
  expect(await page.locator('.library-page').evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true)
})

test('返回日志浏览和打开导航菜单是两个独立操作',async({page})=>{
  await page.setViewportSize({width:1240,height:800})
  await page.locator('aside').getByRole('button',{name:/^全部日志/}).click()
  await expect(page.locator('main.library-view')).toBeVisible()
  await expect(page.getByRole('button',{name:'返回日志浏览'})).toBeVisible()
  await expect(page.locator('.library-nav-toggle')).toHaveCount(0)
  await page.getByRole('button',{name:'返回日志浏览'}).click()
  await expect(page.locator('main.library-view')).toHaveCount(0)
  await expect(page.locator('.workspace-header')).toBeVisible()

  await page.setViewportSize({width:440,height:600})
  await page.locator('.source-picker').click()
  await expect(page.locator('main.library-view')).toBeVisible()
  const back=page.getByRole('button',{name:'返回日志浏览'})
  const nav=page.getByRole('button',{name:'打开导航菜单'})
  await expect(back).toBeVisible()
  await expect(nav).toBeVisible()
  await nav.click()
  await expect(page.locator('aside.drawer')).toBeVisible()
  await expect(page.locator('main.library-view')).toBeVisible()
  await page.locator('aside.drawer').getByTitle('关闭侧栏').click()
  await expect(page.locator('aside.drawer')).toHaveCount(0)
  await back.click()
  await expect(page.locator('main.library-view')).toHaveCount(0)
  await expect(page.locator('.workspace-header')).toBeVisible()
})

test('监控中筛选与标签计数一致，并排除非监控来源',async({page})=>{
  await page.getByRole('button',{name:/^全部日志/}).click()
  const monitoring=page.locator('.library-tabs').getByRole('button',{name:/^监控中/})
  await expect(monitoring).toContainText('1')
  await monitoring.click()
  await expect(page.locator('.library-source')).toHaveCount(1)
  await expect(page.locator('.library-source')).toContainText('20241201.log')
  await expect(page.locator('.library-result-count')).toContainText('1 / 40')
})
