import {chart,menu,sources,theme as setTheme} from './menus'
import {test,expect} from '@playwright/test'
import {preview} from 'vite'

let server
test.beforeAll(async()=>{server=await preview({preview:{host:'127.0.0.1',port:0}})})
test.afterAll(async()=>{await server.close()})
test.use({viewport:{width:1440,height:940},timezoneId:'UTC',colorScheme:'dark'})
test.beforeEach(async({page})=>{
  page.on('pageerror',error=>console.error('PAGEERROR',error.message))
  page.on('console',message=>{if(message.type()==='error')console.error('CONSOLE',message.text())})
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
          if(window.holdQuery)return {progress:{read:1,total:40}}
          const query=queries[args.token]
          const summary={count:40,errors:[],origin,width,firstStamp:origin,lastStamp:origin+width*3,levels:{INFO:40},
            bins:[{INFO:1},{INFO:3},{INFO:4}],knownFields:['request.id','bytes'],facets:{service:[['api',12],['db',8]],level:[['INFO',40]]}}
          if(query.related){const tree=location.search.includes('perf')?Array.from({length:2000},(_,index)=>({
            id:1,line:index+1,span:'S'+index,service:['gateway','api','db','cache'][index%4],message:'span '+index,raw:'raw '+index,level:'INFO',record_type:'span',
            depth:index<24?index:index%24,has_children:index<23,start:origin+(index%900)*1000,finish:origin+(index%900+1+(index%99))*1000,ms:1+(index%99),self_ms:index%17,self_coverage_complete:true
          })):rows.slice(0,3).map((row,index)=>({...row,
            span:'R'+index,record_type:'span',depth:index,has_children:index!==2,start:origin+index*1000,finish:origin+index*1000+[100000,60000,20000][index],ms:[100,60,20][index],self_ms:[40,40,20][index],clock_skew:index===2}))
            if(window.singleTrace){
              tree.length=1
              Object.assign(tree[0],{service:'bl-cnas-server',message:'POST HTTP request completed',ms:2046,has_children:false})
            }
            const trace_analysis={elapsed_ms:tree.length>3?1000:100,coverage:tree.length>3?[]:[{service:'gateway',spans:2,timed:2,total_ms:160,union_ms:100,self_ms:80,coverage_pct:100},{service:'db',spans:1,timed:1,total_ms:20,union_ms:20,self_ms:20,coverage_pct:20}],quality:{timed:tree.length,events:0,annotations:0,orphan:0,clock_skew:tree.length>3?0:1}}
            Object.assign(summary,{from:origin,until:origin+width,tree,trace_analysis})}
          if(query.facet_fields?.includes('request.id'))summary.facets['request.id']=[['first',1]]
          if(window.facetFixture)Object.assign(summary.facets,window.facetFixture)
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
        case 'query_metrics':return {origin,width,field:args.field,group_by:args.groupBy,
          bins:[1,2,3].map((value,index)=>({count:1,p50:value,p95:value*2,p99:value*3,stamp:origin+index*width})),
          groups:[{label:'orders',p95:100,count:3,avg:50,p99:90,approximate:false}],
          sample:{matched:40,valid:38,invalid:0,missing:2,approximate:false,incomplete:true,sample_limit:2048},
          histogram:{max:2,buckets:[{label:'≤1 ms',upper:1,count:2},{label:'1–5 ms',upper:5,count:1},{label:'5–10 ms',upper:10,count:1}]},
          heatmap:{bands:['<25 ms','25–100 ms','100 ms–1 s','≥1 s'],max:2,cells:[[1,0,0,0],[0,1,0,0],[0,0,0,2]]},
          operations:{truncated:false,http:[{label:'GET /orders/{id}',p95:100,count:30,approximate:false}],sql:[{label:'SELECT total FROM reports',p95:60,count:8,approximate:false}]},
          outcomes:{total:{failed:3,known:40,errors:1,client:1,server:1},untimed:0,bins:[1,2,3].map((value,index)=>({stamp:origin+index*width,total:10,known:10,failed:index,errors:index?1:0,client:0,server:index?1:0,failure_rate:index/10}))},
          slowest:[{id:1,line:1,service:'gateway',kind:'http',status:500,value:5000,trace:'trace-a',stamp:origin}]}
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
  const before=await last(page,'search')
  await input.fill('中文 =~ "["')
  await expect(page.locator('.query-editor mark')).toHaveText('"["')
  await page.waitForTimeout(420)
  expect(await last(page,'search')).toEqual(before)
  await input.fill('| stats count() by service')
  await expect(page.locator('.query-editor')).toContainText('管道聚合')
  await expect(page.locator('.stats-table')).toBeVisible()
  await expect(input).toBeFocused()
  await page.getByTitle('关闭筛选').click()
  await expect(page.locator('.stats-table tbody tr').first()).toContainText('api')
  await expect(page.locator('.stats-table')).toHaveCount(1)
  await button(page,'count').click()
  await expect(page.locator('.stats-table tbody tr').first()).toContainText('db')
})
test('输入防抖，组合输入不查询，回车不重复提交，关闭筛选保留条件',async({page})=>{
  const input=page.getByLabel('查询内容')
  const calls=()=>page.evaluate(()=>window.calls.filter(call=>call.command==='search').length)
  await expect(page.locator('.event').first()).toBeVisible()
  const count=await calls()
  await input.dispatchEvent('compositionstart')
  await input.fill('pin')
  await page.waitForTimeout(420)
  expect(await calls()).toBe(count)
  await input.dispatchEvent('compositionend')
  await input.fill('拼')
  await input.fill('拼音')
  await expect.poll(async()=> (await last(page,'search')).query.text).toBe('拼音')
  await input.fill('api')
  await input.press('Enter')
  await page.waitForTimeout(420)
  expect(await calls()).toBe(count+2)
  await button(page,'筛选').click()
  const panel=page.locator('.advanced')
  await panel.getByLabel('服务',{exact:true}).click()
  await page.getByRole('option',{name:'db',exact:true}).click()
  await panel.getByLabel('Trace ID',{exact:true}).fill('abc')
  await panel.getByTitle('关闭筛选').click()
  await expect.poll(async()=> (await last(page,'search')).query.include).toEqual({service:['db'],trace:['abc']})
})

test('字段分面在宽窄窗口纵向排列，长值和计数不挤压操作区',async({page})=>{
  const longName='gateway-'.repeat(30)
  await page.evaluate(name=>{window.facetFixture={service:[[name,30],['api',10]],status:Array.from({length:10},(_,index)=>[String(400+index),10-index])}},longName)
  await page.getByLabel('查询内容').fill('gateway')
  await page.getByLabel('查询内容').press('Enter')
  await button(page,'筛选').click()
  await button(page,'字段分面').click()
  const panel=page.locator('.advanced')
  await expect(panel.locator('.facet')).toHaveCount(3)
  for(const width of [1440,440]){
    await page.setViewportSize({width,height:width===440?480:900})
    await expect(panel).toBeInViewport({ratio:.99})
    expect(await panel.evaluate(node=>{
      const groups=[...node.querySelectorAll('.facet')].map(item=>item.getBoundingClientRect())
      return node.scrollWidth<=node.clientWidth&&groups.every((box,index)=>box.width>node.clientWidth*.8&&(!index||box.top>=groups[index-1].bottom))
    })).toBe(true)
    const value=panel.getByTitle(longName,{exact:true})
    await expect(value).toContainText('30')
    expect(await value.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true)
  }
  await panel.getByText('显示更多').click()
  await panel.getByTitle('排除 409').click()
  await expect(panel.getByTitle('排除 409')).toHaveAttribute('aria-pressed','true')
  await panel.getByLabel('清空 状态码').click()
  await expect.poll(async()=> (await last(page,'search')).query.exclude).toEqual({})
})

test('搜索范围支持实际字段与自定义路径，空关键词不发起查询',async({page})=>{
  const scope=button(page,'搜索范围')
  const initial=await last(page,'search')
  await scope.click()
  await expect(page.getByRole('option',{name:'级别'})).toHaveCount(0)
  await page.getByRole('option',{name:'request.id'}).click()
  await expect(scope).toHaveText('request.id')
  expect(await last(page,'search')).toEqual(initial)
  await page.getByLabel('查询内容').fill('abc')
  await page.getByLabel('查询内容').press('Enter')
  await expect.poll(async()=> (await last(page,'search')).query).toMatchObject({text:'abc',field:'request.id'})
  await scope.click()
  const paths=page.getByLabel('搜索字段或输入路径')
  await expect(paths).toBeFocused()
  await paths.fill('metadata.client.id')
  await paths.press('Enter')
  await expect.poll(async()=> (await last(page,'search')).query).toMatchObject({text:'abc',field:'metadata.client.id'})
  await scope.click()
  await page.getByRole('option',{name:'全部原文'}).click()
  await expect.poll(async()=> (await last(page,'search')).query).toMatchObject({text:'abc',field:''})
})

test('查询进行中切换空关键词范围不重复扫描，完成后保留范围',async({page})=>{
  await page.evaluate(()=>{window.holdQuery=true})
  await button(page,'筛选').click()
  await page.locator('.advanced').getByText('INFO',{exact:true}).click()
  await page.getByTitle('关闭筛选').click()
  await expect(page.locator('.query-state')).toBeVisible()
  const before=await last(page,'search')
  await button(page,'搜索范围').click()
  await page.getByRole('option',{name:'消息',exact:true}).click()
  await page.evaluate(()=>{window.holdQuery=false})
  await expect(page.locator('.query-state')).toHaveCount(0)
  expect(await last(page,'search')).toEqual(before)
  await expect(button(page,'搜索范围')).toHaveText('消息')
  await page.getByLabel('查询内容').fill('hello')
  await page.getByLabel('查询内容').press('Enter')
  await expect.poll(async()=> (await last(page,'search')).query).toMatchObject({text:'hello',field:'message',include:{level:['INFO']}})
})

test('状态分组、耗时和 Request ID 与手写管道独立组合及移除',async({page})=>{
  await button(page,'筛选').click()
  const panel=page.locator('.advanced')
  await panel.getByText('自定义条件表达式').click()
  const manual='service = "db" | stats count() by service'
  await panel.getByLabel('条件表达式',{exact:true}).fill(manual)
  await panel.getByLabel('Request ID',{exact:true}).fill('req-1')
  await button(page,'4xx').click()
  await button(page,'5xx').click()
  await panel.getByLabel('最小耗时').fill('100')
  await panel.getByLabel('最大耗时').fill('50')
  await expect(panel.getByRole('alert')).toBeVisible()
  await panel.getByLabel('最大耗时').fill('300')
  await expect.poll(async()=> (await last(page,'search')).query).toMatchObject({
    include:{'request.id':['req-1']},manualExpression:manual,
    expression:'(service = "db") AND ((status >= 400 AND status < 500) OR (status >= 500 AND status < 600)) AND (duration >= 100ms) AND (duration <= 300ms) | stats count() by service'
  })
  await panel.getByTitle('关闭筛选').click()
  await button(page,'已选条件').click()
  await page.getByTitle('HTTP 4xx / 5xx').click()
  await expect.poll(async()=> (await last(page,'search')).query.expression).toBe('(service = "db") AND (duration >= 100ms) AND (duration <= 300ms) | stats count() by service')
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
test('窄侧栏单条 Trace 无滚动和重叠，展开使用完整详情区',async({page})=>{
  await page.evaluate(()=>{window.singleTrace=true})
  await page.locator('.event').first().click()
  await page.getByTitle('同请求',{exact:true}).click()
  await page.addStyleTag({content:'.side-detail:not(.overlay-detail) .details{width:320px!important;max-width:320px!important}'})
  const tree=page.locator('.waterfall').first()
  await expect(tree.locator('.water-item')).toHaveCount(1)
  expect(await tree.evaluate(element=>{
    const content=element.closest('.content'),scroll=element.querySelector('.water-scroll')
    const label=scroll.querySelector('.water-item .water-row>div'),track=scroll.querySelector('.track')
    return content.scrollWidth===content.clientWidth&&scroll.scrollHeight===scroll.clientHeight&&
      scroll.scrollWidth===scroll.clientWidth&&track.getBoundingClientRect().top>=label.getBoundingClientRect().bottom
  })).toBeTruthy()
  await button(tree,'展开 Trace 视图').click()
  await expect(page.locator('.overlay-detail .trace-toolbar')).toBeVisible()
  await expect(tree.locator('.service-key')).toHaveCount(0)
})
test('同一 Trace 数据切换真实时间轴、可排序列表和服务覆盖',async({page})=>{
  await setTheme(page,'深色')
  await page.locator('.event').first().click()
  await page.getByTitle('同请求',{exact:true}).click()
  const tree=page.locator('.waterfall').first()
  const metricCalls=await page.evaluate(()=>window.calls.filter(call=>call.command==='query_metrics').length)
  await button(tree,'展开 Trace 视图').click()
  await tree.getByRole('tab',{name:'真实时间轴',exact:true}).click()
  const canvas=tree.locator('canvas.flame-canvas')
  await expect(canvas).toHaveAttribute('data-span-count','3')
  await expect(canvas).toHaveAttribute('aria-label',/真实时间轴 Flame Chart/)
  await expect(canvas).toBeVisible()
  const darkPixel=await canvas.evaluate(element=>Array.from(element.getContext('2d').getImageData(0,0,1,1).data))
  await setTheme(page,'浅色')
  await expect.poll(()=>canvas.evaluate(element=>Array.from(element.getContext('2d').getImageData(0,0,1,1).data))).not.toEqual(darkPixel)
  await setTheme(page,'深色')
  await tree.getByLabel('搜索 Span').fill('db')
  await expect(canvas).toHaveAttribute('data-span-count','1')
  await tree.getByLabel('搜索 Span').fill('')
  await tree.getByRole('tab',{name:'Span 列表',exact:true}).click()
  await expect(tree.locator('.span-table-body [role=row]')).toHaveCount(3)
  const durationColumn=tree.getByRole('columnheader',{name:/^耗时/})
  await durationColumn.click()
  await durationColumn.click()
  await expect(tree.locator('.span-table-body [role=row]').first()).toContainText('gateway')
  await tree.getByRole('tab',{name:'服务覆盖',exact:true}).click()
  await expect(tree.locator('.coverage-view')).toContainText('gateway')
  await expect(tree.locator('.coverage-view')).toContainText('100%')
  await expect.poll(async()=>page.evaluate(()=>window.calls.filter(call=>call.command==='query_metrics').length)).toBe(metricCalls)
})
test('后台计算时可切回分布，反复切换和收起复用任务与结果',async({page})=>{
  await chart(page)
  await page.evaluate(()=>{
    const core=window.__TAURI__.core,invoke=core.invoke
    core.invoke=async(command,args)=>{
      const response=await invoke(command,args)
      if(command==='query_metrics')await new Promise(resolve=>window.finishMetrics=resolve)
      return response
    }
  })
  const calls=()=>page.evaluate(()=>window.calls.filter(call=>call.command==='query_metrics').length)
  await button(page,'指标趋势').click()
  await page.waitForFunction(()=>!!window.finishMetrics)
  await button(page,'日志分布').click()
  await expect(page.locator('.timeline')).toBeVisible()
  await button(page,'指标趋势').click()
  await expect(button(page,'取消计算')).toBeVisible()
  await page.waitForTimeout(250)
  expect(await calls()).toBe(1)
  await button(page,'日志分布').click()
  await page.evaluate(()=>window.finishMetrics())
  await expect(page.locator('.metric-ready')).toBeVisible()
  await expect(page.locator('.timeline')).toBeVisible()
  for(let index=0;index<10;index++){
    await button(page,'指标趋势').click()
    await expect(page.locator('.group-summary')).toBeVisible()
    await button(page,'日志分布').click()
  }
  await page.getByTitle('收起图表').click()
  await chart(page)
  await button(page,'指标趋势').click()
  await expect(page.locator('.group-summary')).toBeVisible()
  expect(await calls()).toBe(1)
  await page.getByTitle('刷新指标').click()
  await expect.poll(calls).toBe(2)
  const task=await last(page,'query_metrics')
  await button(page,'取消计算').click()
  expect(await last(page,'cancel_metrics')).toEqual({taskId:task.taskId})
  await page.evaluate(()=>window.finishMetrics())
  await expect(page.locator('.metrics-chart')).toContainText('已取消')
})
test('指标失败允许重试，字段变化重新计算，恢复字段命中缓存',async({page})=>{
  await chart(page)
  await page.evaluate(()=>{
    const core=window.__TAURI__.core,invoke=core.invoke
    let fail=true
    core.invoke=async(command,args)=>{
      if(command==='query_metrics'&&fail){fail=false;throw new Error('读取失败')}
      return invoke(command,args)
    }
  })
  await button(page,'指标趋势').click()
  await expect(page.locator('.metrics-chart')).toContainText('读取失败')
  await button(page,'重新计算').click()
  await expect(page.locator('.group-summary')).toBeVisible()
  await page.getByLabel('数值字段').fill('byt')
  await page.waitForTimeout(240)
  expect((await last(page,'query_metrics')).field).toBe('duration')
  await page.getByRole('option',{name:'bytes'}).click()
  await expect.poll(async()=> (await last(page,'query_metrics')).field).toBe('bytes')
  await page.getByLabel('数值字段').fill('duration')
  await page.getByLabel('数值字段').press('Enter')
  await expect(page.locator('.group-summary')).toBeVisible()
  await page.waitForTimeout(250)
  expect((await last(page,'query_metrics')).field).toBe('bytes')
})
test('多分组排行和曲线同高，缩放窗口不拉伸坐标文字或重复统计',async({page})=>{
  await page.evaluate(()=>{
    const invoke=window.__TAURI__.core.invoke
    window.__TAURI__.core.invoke=async(command,args)=>{
      const result=await invoke(command,args)
      if(command==='query_metrics')result.groups.push({...result.groups[0],label:'api'})
      return result
    }
  })
  await button(page,'指标趋势').click()
  const rank=page.locator('.metrics-top')
  const trend=page.locator('.metrics-trend')
  await expect(rank).toContainText('orders')
  for(const width of [1420,1030]){
    await page.setViewportSize({width,height:800})
    expect((await rank.boundingBox()).height).toBeCloseTo((await trend.boundingBox()).height,0)
    const matrix=await trend.locator('text').first().evaluate(node=>[node.getScreenCTM().a,node.getScreenCTM().d])
    expect(matrix).toEqual([1,1])
  }
  expect(await page.evaluate(()=>window.calls.filter(call=>call.command==='query_metrics').length)).toBe(1)
})

test('指标图例和 Top-N，拖选时段',async({page})=>{
  await chart(page)
  await button(page,'指标趋势').click()
  await expect(page.locator('.group-summary')).toContainText('orders')
  for(const key of ['P50','P95','P99'])await expect(button(page,key)).toBeVisible()
  const box=await page.getByLabel('分位数趋势图').boundingBox()
  await page.mouse.move(box.x+box.width*.15,box.y+25)
  await page.mouse.down()
  await page.mouse.move(box.x+box.width*.6,box.y+40)
  await page.mouse.up()
  await expect.poll(async()=> (await last(page,'search')).query.range).toEqual([1767225600000000,1767225602000000])
})
test('指标直方图、延迟热力、HTTP/SQL Top N、失败率和日志联动',async({page})=>{
  await button(page,'指标趋势').click()
  await page.getByTitle('统计说明').click()
  await expect(page.locator('.metric-info')).toContainText('有效样本 38 / 40')
  await page.keyboard.press('Escape')
  await expect(page.locator('.metrics-chart')).not.toContainText('不完整样本')
  await page.getByRole('tab',{name:'耗时分布',exact:true}).click()
  await expect(page.getByLabel('耗时直方图')).toBeVisible()
  await page.getByRole('button',{name:/≤1 ms/}).click()
  await expect.poll(async()=> (await last(page,'search')).query.manualExpression).toBe('duration >= 0ms AND duration <= 1ms')
  await page.getByRole('tab',{name:'延迟热力',exact:true}).click()
  await expect(page.locator('.heatmap-row button')).toHaveCount(12)
  await page.locator('.heatmap-row button').first().click()
  await expect.poll(async()=> (await last(page,'search')).query.range).toEqual([1767225600000000,1767225601000000])
  await page.getByRole('tab',{name:'HTTP / SQL Top N',exact:true}).click()
  await expect(page.locator('.operation-grid')).toContainText('GET /orders/{id}')
  await expect(page.locator('.operation-grid')).toContainText('SELECT total FROM reports')
  await expect(page.locator('.slowest-ranking')).toContainText('5,000 ms')
  await page.getByRole('tab',{name:'失败率',exact:true}).click()
  await expect(page.getByLabel('失败率趋势图')).toBeVisible()
  await expect(page.locator('.outcome-legend')).toContainText('失败 3 / 40')
  await page.getByRole('tab',{name:'HTTP / SQL Top N',exact:true}).click()
  await page.locator('.slowest-ranking button').first().click()
  await expect.poll(async()=> (await last(page,'search')).query.include.trace).toEqual(['trace-a'])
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
  for(const label of ['累计耗时增幅最大','新增 NEW','激增 SURGE'])await expect(page.locator('.compare')).toContainText(label)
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
  await page.locator('.library-nav-toggle').click()
  await page.locator('.sidebar-monitor').click()
  const manager=page.locator('.monitor-manager')
  await manager.locator('details summary').first().click()
  await manager.getByLabel('缓冲上限').selectOption('100000')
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
    await button(page,'指标趋势').click()
    await expect(page.locator('.group-summary')).toBeVisible()
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(440)
    await setTheme(page,theme)
  }
})
test('紧凑虚拟行高、密度切换与目标视口不发生页面溢出',async({page})=>{
  await page.setViewportSize({width:1440,height:900})
  await page.locator('.distribution-toggle').click()
  await expect(page.locator('.timeline')).toHaveCount(0)
  const tokens=await page.evaluate(()=>{
    const style=getComputedStyle(document.querySelector('.app'))
    return {comfortable:style.getPropertyValue('--hl-log-row-height-comfortable').trim(),compact:style.getPropertyValue('--hl-log-row-height-compact').trim(),canvas:style.getPropertyValue('--hl-color-canvas').trim()}
  })
  expect(tokens).toMatchObject({comfortable:'42px',compact:'32px'})
  const visibleRows=await page.locator('.event').evaluateAll(rows=>{
    const list=rows[0].closest('.list').getBoundingClientRect()
    return rows.filter(row=>{const box=row.getBoundingClientRect();return box.top>=list.top-1&&box.bottom<=list.bottom+1}).length
  })
  expect(visibleRows).toBeGreaterThanOrEqual(22)
  await menu(page,'view','紧凑行高')
  await expect(page.locator('.event').first()).toHaveCSS('height','42px')
  await menu(page,'view','紧凑行高')
  await expect(page.locator('.event').first()).toHaveCSS('height','32px')
  for(const [width,height] of [[440,480],[1240,800],[1440,900],[1920,1080]]){
    await page.setViewportSize({width,height})
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width)
  }
  await setTheme(page,'深色')
  const darkCanvas=await page.locator('.app').evaluate(element=>getComputedStyle(element).getPropertyValue('--hl-color-canvas').trim())
  expect(darkCanvas).not.toBe(tokens.canvas)
})
test('2000 Span 视图切换、绘制、悬停与缩放性能预算',async({page})=>{
  test.setTimeout(60000)
  await page.goto(server.resolvedUrls.local[0]+'?perf')
  await expect(page.locator('.event').first()).toBeVisible()
  await page.locator('.event').first().click()
  await page.getByTitle('同请求',{exact:true}).click()
  const tree=page.locator('.waterfall').first()
  await expect(tree.locator('[data-depth]').first()).toBeVisible()
  const waterfallDomRows=await tree.locator('[data-depth]').count()
  expect(waterfallDomRows).toBeGreaterThan(5)
  expect(waterfallDomRows).toBeLessThan(200)
  await button(tree,'展开 Trace 视图').click()
  const frame=button=>button.evaluate(element=>new Promise(resolve=>{
    const start=performance.now()
    element.click()
    requestAnimationFrame(()=>resolve(performance.now()-start))
  }))
  const viewSwitch=await frame(tree.getByRole('tab',{name:'真实时间轴',exact:true}))
  const canvas=tree.locator('canvas.flame-canvas')
  await expect(canvas).toHaveAttribute('data-span-count','2000')
  const spanDraw=viewSwitch
  const hoverResult=await canvas.evaluate(element=>new Promise(resolve=>{
    const start=performance.now()
    const box=element.getBoundingClientRect()
    element.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,pointerId:1,clientX:box.left+box.width*.5+1,clientY:box.top+474.5}))
    requestAnimationFrame(()=>resolve({ms:performance.now()-start,index:element.dataset.hoverIndex}))
  }))
  expect(hoverResult.index).toBe('500')
  const hover=hoverResult.ms
  const frames=[]
  for(const name of ['放大 +','放大 +','放大 +','缩小 -','缩小 -','缩小 -','放大 +','缩小 -'])frames.push(await frame(tree.getByRole('button',{name,exact:true})))
  const sorted=[...frames].sort((left,right)=>left-right),p95=sorted[Math.ceil(sorted.length*.95)-1]
  const waterfallSwitch=await frame(tree.getByRole('tab',{name:'瀑布',exact:true}))
  await expect(tree.locator('[data-depth]').first()).toBeVisible()
  expect(await tree.locator('[data-depth]').count()).toBeLessThan(200)
  const measured={viewSwitch,spanDraw,hover,zoomP95:p95,zoomFrames:frames,waterfallSwitch}
  console.log('chart-performance',JSON.stringify(measured))
  expect(viewSwitch).toBeLessThanOrEqual(100)
  expect(spanDraw).toBeLessThanOrEqual(300)
  expect(hover).toBeLessThanOrEqual(50)
  expect(p95).toBeLessThanOrEqual(20)
  const cdp=await page.context().newCDPSession(page)
  await cdp.send('Emulation.setDeviceMetricsOverride',{width:1440,height:940,deviceScaleFactor:2,mobile:false})
  await tree.getByRole('tab',{name:'真实时间轴',exact:true}).click()
  await expect(canvas).toHaveAttribute('data-span-count','2000')
  await expect.poll(()=>canvas.evaluate(element=>element.width/element.getBoundingClientRect().width)).toBeCloseTo(2,1)
})
