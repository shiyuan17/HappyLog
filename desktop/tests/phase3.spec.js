import {chart,menu,sources,theme as setTheme} from './menus'
import {test,expect} from '@playwright/test'
import {preview} from 'vite'

let server
test.beforeAll(async()=>{server=await preview({preview:{host:'127.0.0.1',port:0}})})
test.afterAll(async()=>{await server.close()})
test.use({viewport:{width:1440,height:940},timezoneId:'UTC',colorScheme:'dark'})
test.beforeEach(async({page})=>{
  await page.addInitScript(()=>{
    const origin=1767225600000000,width=1000000
    const rows=Array.from({length:40},(_,index)=>({
      id:1,line:index+1,end:index+1,service:['gateway','api','db'][index%3],time:'00:00:00',
      message:'message '+index,raw:'raw '+index,fields:{},call:{},trace:'trace-a',level:'INFO',stamp:origin+index*width,ms:100
    }))
    const file={id:1,name:'data.jsonl',path:'data.jsonl',encoding:'GB18030',size:100,count:40,done:true,rule:{fields:{}}}
    if(location.search)file.live={received:40,retained:40,revision:1,evicted:0,unseen:0}
    const queries={}
    window.calls=[]
    window.__TAURI__={core:{invoke:async(command,args)=>{
      window.calls.push({command,args})
      switch(command){
        case 'status':return {files:[file],warnings:[]}
        case 'view':case 'view_window':return rows
        case 'search':queries[args.token]=args.query;window.query=args.query;return
        case 'poll_query':{
          const query=queries[args.token]
          const summary={count:40,errors:[],origin,width,firstStamp:origin,lastStamp:origin+width*3,levels:{INFO:40},
            bins:[{INFO:1},{INFO:3},{INFO:4}],knownFields:['request.id','bytes'],facets:{service:[['api',12],['db',8]],level:[['INFO',40]]}}
          if(query.related)Object.assign(summary,{from:origin,until:origin+width,tree:rows.slice(0,3).map((row,index)=>({...row,
            depth:index,has_children:index!==2,start:origin+index*1000,ms:[100,60,20][index],self_ms:[40,40,20][index],clock_skew:index===2}))})
          if(query.facet_fields?.includes('request.id'))summary.facets['request.id']=[['first',1]]
          if(query.expression?.includes('| stats'))summary.statsTable={columns:['service','count'],rows:[['api',12],['db',8]],groups:2}
          if(query.analysis)Object.assign(summary,{groups:[],events:40,stats:{total:0}})
          if(query.cluster)summary.groups=0
          return {summary}
        }
        case 'query_window':case 'query_page':return {rows,start:0}
        case 'cluster_page':return []
        case 'locate':return args.target.line-1
        case 'validate_expression':return args.expression.includes('[')?{ok:false,message:'正则无效',start:6,end:9}:{ok:true,has_pipeline:args.expression.includes('| stats')}
        case 'facet_values':return args.field==='service'?[['api',12],['db',8]]:[['rare-42',1]]
        case 'query_metrics':return {origin,width,bins:[1,2,3].map(value=>({count:1,p50:value,p95:value*2,p99:value*3})),groups:[{label:'orders',p95:100,count:3}]}
        case 'compare_logs':{
          const side={total:40,total_ms:500,errors:1,error_rate:.025,p95_ms:50}
          const lane={bins:[1,3,8],events:rows.map((row,index)=>({...row,rel_ms:index}))}
          return {left:side,right:side,deltas:{total_ms:100,error_rate:0,p95_ms:2},
            stages:[{label:'订单查询',left_ms:10,right_ms:100,delta_ms:90,bottleneck:true,right_row:rows[1]}],
            pattern_diff:['new','surge','same'].map(status=>({status,label:status,left:1,right:2,right_row:rows[1]})),
            timeline:{left:lane,right:lane}}
        }
        case 'prepare_export':return {version:1,total:40,first:rows[0]}
        case 'export_report':return {count:40}
        case 'export_analysis':case 'write_export':return 40
        case 'live_config':return args
      }
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await expect(page.locator('.event').first()).toBeVisible()
})
const button=(page,name)=>page.getByRole('button',{name,exact:true}).first()
const last=(page,command)=>page.evaluate(command=>window.calls.filter(call=>call.command===command).at(-1)?.args,command)

test('字段、运算符与分面值键盘补全，Unicode 错误和管道排序',async({page})=>{
  await button(page,'筛选').click()
  await page.getByText('自定义条件表达式').click()
  const input=page.getByLabel('条件表达式',{exact:true})
  await input.fill('serv')
  await input.press('Tab')
  await expect(input).toHaveValue('service ')
  await input.press('Enter')
  await expect(input).toHaveValue('service = ')
  await input.press('ArrowDown')
  await input.press('Tab')
  await expect(input).toHaveValue('service = "db"')
  await input.fill('中文 =~ "["')
  await expect(page.locator('.query-editor mark')).toHaveText('"["')
  await input.fill('| stats count() by service')
  await expect(page.locator('.query-editor')).toContainText('管道聚合')
  await button(page,'应用筛选').click()
  await expect(page.locator('.stats-table tbody tr').first()).toContainText('api')
  await expect(page.locator('.stats-table')).toHaveCount(1)
  await button(page,'count').click()
  await expect(page.locator('.stats-table tbody tr').first()).toContainText('db')
})
test('添加、检索 Top 25 外的分面值与移除',async({page})=>{
  await button(page,'筛选').click()
  await button(page,'字段分面').click()
  await page.getByLabel('添加自定义分面').fill('request.id')
  await page.locator('.facet-add button').first().click()
  await page.getByLabel('搜索分面值 request.id').fill('rare')
  await expect(page.locator('.filter-menu')).toContainText('rare-42')
  await button(page,'移除分面 request.id').click()
  await expect.poll(async()=> (await last(page,'search')).query.facet_fields).toEqual([])
})
test('嵌套瀑布图、折叠、缩放、服务过滤和慢 Span',async({page})=>{
  await page.locator('.event').first().click()
  await page.getByTitle('同请求',{exact:true}).click()
  await page.getByTitle('放大查看').click()
  const tree=page.locator('.waterfall').first()
  const child=tree.locator('[data-depth="2"]')
  await expect(child).toContainText('时钟倒挂')
  await expect(child).toContainText('自耗时 20 ms')
  await button(tree,'折叠gateway').click()
  await expect(child).toHaveCount(0)
  await button(tree,'展开gateway').click()
  await button(tree,'放大 +').click()
  await expect(tree).toContainText('200%')
  await tree.locator('.service-key button').last().click()
  await expect(tree.locator('[data-depth]')).toHaveCount(1)
  await tree.locator('.service-key button').last().click()
  await tree.getByRole('spinbutton').fill('50')
  await expect(tree.locator('[data-depth]')).toHaveCount(2)
  await tree.getByText('gateway · message 0').click()
  await expect(tree.locator('.proof')).toContainText('raw 0')
})
test('指标图例和 Top-N，拖选时段',async({page})=>{
  await chart(page)
  await button(page,'指标趋势 (P50/P95/P99)').click()
  await expect(page.locator('.metrics-top')).toContainText('orders')
  for(const key of ['P50','P95','P99'])await expect(button(page,key)).toBeVisible()
  const box=await page.getByLabel('分位数趋势图').boundingBox()
  await page.mouse.move(box.x+box.width*.15,box.y+25)
  await page.mouse.down()
  await page.mouse.move(box.x+box.width*.6,box.y+40)
  await page.mouse.up()
  await expect.poll(async()=> (await last(page,'search')).query.range).toEqual([1767225600000000,1767225602000000])
})
test('来源、时段、Trace 对比及模式差异、滚动、原文',async({page})=>{
  await menu(page,'analysis')
  await button(page,'对比').click()
  for(const [mode,name] of [['sources','来源对比'],['ranges','时段对比'],['traces','Trace 对比']]){
    await button(page,name).click()
    if(mode==='traces'){
      await page.getByLabel('基准 A Trace').fill('a')
      await page.getByLabel('对比 B Trace').fill('b')
    }
    await button(page,'开始对比').click()
    await expect.poll(async()=> (await last(page,'compare_logs'))?.request.mode).toBe(mode)
  }
  for(const label of ['最大瓶颈','新增 NEW','激增 SURGE'])await expect(page.locator('.compare')).toContainText(label)
  await page.getByLabel('只看新增 / 激增').check()
  await expect(page.locator('.diff button')).toHaveCount(2)
  const lanes=page.locator('.compare-lane')
  await lanes.first().evaluate(element=>element.scrollTop=300)
  await expect.poll(()=>lanes.last().evaluate(element=>element.scrollTop)).toBeGreaterThan(150)
  await lanes.first().locator('button').nth(1).click()
  await expect.poll(async()=> (await last(page,'locate'))?.target.line).toBe(2)
})
test('实时缓冲预设',async({page})=>{
  await page.goto(server.resolvedUrls.local[0]+'?live')
  await sources(page)
  await page.getByTitle('实时跟随',{exact:true}).click()
  await page.getByRole('dialog').getByLabel('缓冲上限').selectOption('100000')
  expect(await last(page,'live_config')).toEqual({maxRows:100000,maxBytes:64*1048576})
})
test('日志、排障报告及分析与聚类导出',async({page})=>{
  for(const format of ['csv','tsv']){
    await menu(page,'more','导出与存储')
    const dialog=page.getByRole('dialog')
    await dialog.getByLabel('格式').selectOption(format)
    await button(dialog,'Markdown 报告').click()
    expect((await last(page,'export_report')).request.format).toBe('md')
    await button(dialog,'HTML 报告').click()
    expect((await last(page,'export_report')).request.format).toBe('html')
    await dialog.getByRole('button',{name:/脱敏导出/}).click()
    expect((await last(page,'write_export')).format).toBe(format)
    await page.keyboard.press('Escape')
  }
  for(const name of ['调用分析','异常聚类']){
    await menu(page,'analysis',name)

    for(const format of ['CSV','JSON']){
      await button(page,'导出 '+format).click()
      expect((await last(page,'export_analysis')).format).toBe(format.toLowerCase())
    }
    await page.keyboard.press('Escape')
  }
})
test('440px 深浅主题下对比与趋势面板不横向溢出',async({page})=>{
  await page.setViewportSize({width:440,height:860})
  for(const theme of ['浅色','深色']){
    await menu(page,'analysis')
    await button(page,'对比').click()
    await button(page,'开始对比').click()
    await expect(page.locator('.compare-lane').first()).toBeVisible()
    expect(await page.locator('.compare>section').evaluate(node=>node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(1)
    await button(page,'关闭对比').click()
    await chart(page)
    await button(page,'指标趋势 (P50/P95/P99)').click()
    await expect(page.locator('.metrics-top')).toBeVisible()
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(440)
    await setTheme(page,theme)
  }
})
