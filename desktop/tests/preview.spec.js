import {} from './menus'
import {test,expect} from '@playwright/test'
import {preview} from 'vite'

let server
test.beforeAll(async()=>{server=await preview({preview:{host:'127.0.0.1',port:0}})})
test.afterAll(async()=>{await server.close()})

test('快捷筛选编辑只保存参数，重新打开后按需查询',async({page})=>{
  await page.setViewportSize({width:440,height:540})
  await page.addInitScript(()=>{
    const file={id:1,name:'api.log',count:1,encoding:'UTF-8',cached:true,done:true}
    window.queries=[]
    window.__TAURI__={core:{invoke:async(command,args)=>{
      if(command==='status')return {files:[file],warnings:[]}
      if(command==='view')return []
      if(command==='search')window.queries.push(args.query.expression)
      if(command==='poll_query')return {summary:{count:0}}
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  const open=page.getByLabel('筛选',{exact:true})
  const menu=page.locator('.quick-options')
  const save=menu.getByText('保存',{exact:true})
  const threshold=menu.getByLabel('耗时阈值',{exact:true})
  await open.click()
  await expect(menu.getByTitle('编辑慢 SQL')).toBeVisible()
  await menu.getByTitle('编辑慢 SQL').click()
  await expect(menu).toBeInViewport({ratio:1})
  expect((await save.boundingBox()).width).toBeGreaterThanOrEqual(64)
  await expect(save).toHaveCSS('height','32px')
  await expect(menu.getByTitle('返回快捷筛选')).toHaveCSS('height','28px')
  expect((await page.locator('.conditions').boundingBox()).width).toBe((await menu.boundingBox()).width)
  await menu.getByLabel('时间单位').click()
  await page.getByRole('option',{name:'s',exact:true}).click()
  await expect(threshold).toHaveValue('0.5')
  await threshold.fill('0')
  await expect(save).toBeDisabled()
  await threshold.press('Enter')
  await threshold.fill('1.25')
  await menu.getByLabel('比较符').click()
  await page.getByRole('option',{name:'>',exact:true}).click()
  await save.click()
  await expect(menu).toContainText('> 1.25 s')
  await menu.getByTitle('编辑慢接口').click()
  await menu.getByLabel('时间单位').click()
  await page.getByRole('option',{name:'ms',exact:true}).click()
  await expect(threshold).toHaveValue('1000')
  await menu.getByText('取消').click()
  await expect(menu).toContainText('≥ 1 s')
  await menu.getByTitle('编辑错误与异常').click()
  for(const level of ['ERROR','FATAL'])await menu.getByText(level,{exact:true}).click()
  await expect(save).toBeDisabled()
  await menu.getByText('WARN',{exact:true}).click()
  await save.click()
  expect(await page.evaluate(()=>window.queries)).toEqual([])
  await page.reload()
  await open.click()
  await expect(menu).toContainText('> 1.25 s')
  await menu.getByText('慢 SQL',{exact:true}).click()
  await expect(page.locator('.tag')).toContainText('kind = sql AND duration > 1.25s')
  await open.click()
  await menu.getByTitle('编辑慢 SQL').click()
  await menu.getByText('恢复默认').click()
  await save.click()
  await expect(menu).toContainText('≥ 500 ms')
  await menu.getByText('错误与异常',{exact:true}).click()
  await expect(page.locator('.tag')).toContainText('level IN (WARN)')
  expect(await page.evaluate(()=>window.queries)).toEqual(['kind = sql AND duration > 1.25s','level IN (WARN)'])
})

test('混合响应：日志头、内嵌 JSON、原始文本与菜单导航',async({page})=>{
  await page.addInitScript(()=>{
    const inner=JSON.stringify([{Id:'alpha',Value:JSON.stringify({options:[1,2]})}],null,2)
    const raw='2026-12-24 15:38:25,813 INFO ID:5 Time:17 Res:'+JSON.stringify({StatusCode:200,Data:{DicVal:inner}})
    const rows=[raw,'INFO Res:'+JSON.stringify({items:Array.from({length:2000},(_,index)=>({index,caption:'sample item for paging'}))})]
      .map((raw,index)=>({id:1,line:index+1,end:index+1,raw,stamp:1000000,level:'INFO',time:'',message:raw,fields:{StatusCode:'200'}}))
    const file={id:1,name:'mixed.log',path:'mixed.log',count:2,size:100000,encoding:'GB18030',cached:true,done:true,rule:{format:''}}
    window.original=raw
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}})
    let filtered=false
    window.__TAURI__={core:{invoke:async(command,args)=>{
      if(command==='status')return {files:[file],warnings:[]}
      if(command==='view'||command==='view_window')return rows.slice(args.start,args.start+(args.limit??64))
      if(command==='search')filtered=!!args.query.expression
      if(command==='validate_expression')return {ok:true}
      if(command==='poll_query')return {summary:filtered?{count:0,missingFields:['Typo']}:{count:2}}
      if(command==='query_page'||command==='query_window')return {rows:filtered?[]:rows.slice(args.start,args.start+(args.limit??64))}
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  const row=page.locator('.event').first()
  await row.click()
  const details=page.locator('.details')
  await expect(details.locator('.tabs button')).toHaveText(['原文','字段','上下文'])
  await expect(details.locator('.payload-header')).toContainText('Time:17 Res:')
  await expect(details.locator('.embedded-json').first()).toContainText('"alpha"')
  const summary=details.locator('.embedded-json .embedded-json summary')
  const options=details.getByText('"options"',{exact:true})
  await expect(options).toHaveCount(1)
  await expect(options).toBeHidden()
  await summary.click()
  await expect(options).toBeVisible()
  await details.getByText('复制格式化内容').click()
  expect(await page.evaluate(()=>JSON.parse(window.copied.split('Res:')[1]).Data.DicVal[0].Value.options)).toEqual([1,2])
  await details.getByText('原始文本').click()
  expect(await details.locator('.formatted-preview').textContent()).toBe(await page.evaluate(()=>window.original))
  await details.getByText('树形视图').click()
  await expect(details.locator('.json-tree')).toContainText('StatusCode: 200')
  await details.getByText('自动格式化').click()
  await page.locator('.event').nth(1).click()
  await expect(details.locator('.json-tree')).toContainText('加载更多')
  await details.locator('.tabs').getByText('字段').click()
  await row.click()
  await expect(details.locator('.tabs [aria-pressed=true]')).toHaveText('字段')
  await row.click({button:'right'})
  const first=page.getByRole('menuitem',{name:'仅看此值'})
  const second=page.getByRole('menuitem',{name:'排除此值'})
  await second.hover()
  await expect(second).toBeFocused()
  const background=button=>button.evaluate(element=>getComputedStyle(element).backgroundColor)
  await expect.poll(()=>background(second)).not.toBe('rgba(0, 0, 0, 0)')
  await expect.poll(()=>background(first)).toBe('rgba(0, 0, 0, 0)')
  await page.keyboard.press('ArrowUp')
  await expect(first).toBeFocused()
  await page.keyboard.press('Escape')
  await page.locator('.filter-toggle').click()
  await page.getByText('自定义条件表达式').click()
  await page.getByLabel('条件表达式',{exact:true}).fill('Typo=200')
  await expect(page.locator('.query-editor')).toContainText('未识别字段 Typo')
})

test('内嵌 JSON 首次按需挂载，折叠保留节点和分页，切换记录后重置',async({page})=>{
  await page.addInitScript(()=>{
    const small='{"id":9007199254740993123}'
    const medium=JSON.stringify({caption:'x'.repeat(2500)})
    const list=JSON.stringify(Array.from({length:401},(_,index)=>index))
    const raw='INFO Res:'+JSON.stringify({data:JSON.stringify({small,medium,list})})
    const rows=[1,2].map(line=>({id:1,line,end:line,raw,level:'INFO',message:'',time:'',fields:{}}))
    const file={id:1,name:'nested.log',path:'nested.log',count:2,encoding:'UTF-8',cached:true,done:true}
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}})
    const parse=JSON.parse
    window.parses=0
    JSON.parse=(text,...args)=>{
      if([small,medium,list].includes(text))window.parses++
      return parse(text,...args)
    }
    window.__TAURI__={core:{invoke:async(command,args)=>{
      if(command==='status')return {files:[file],warnings:[]}
      if(command==='view'||command==='view_window')return rows.slice(args.start,args.start+(args.limit??64))
      if(command==='poll_query')return {summary:{count:2}}
      if(command==='query_page'||command==='query_window')return {rows}
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await page.locator('.event').first().click()
  const parent=page.locator('.details .embedded-json').first()
  const nested=parent.locator('.embedded-json')
  const small=nested.nth(0),medium=nested.nth(1),list=nested.nth(2)
  const number=small.locator('.json-number')
  const caption=medium.locator('.json-string')
  await expect(number).toHaveText('9007199254740993123')
  await expect(number).toBeHidden()
  await expect(caption).toHaveCount(0)
  await expect(list.locator('.json-number')).toHaveCount(0)
  const before=await page.evaluate(()=>window.parses)
  await small.locator('summary').click()
  await expect(number).toBeVisible()
  await medium.locator('summary').press('Enter')
  await expect(caption).toBeVisible()
  const firstCaption=await caption.elementHandle()
  await medium.locator('summary').click()
  await expect(caption).toBeHidden()
  await medium.locator('summary').click()
  await expect(caption).toBeVisible()
  expect(await caption.evaluate((node,first)=>node===first,firstCaption)).toBe(true)
  await list.locator('summary').click()
  const numbers=list.locator('.json-number')
  await expect(numbers.first()).toBeVisible()
  expect(await numbers.count()).toBeLessThan(401)
  const more=list.getByRole('button',{name:/加载更多/})
  await more.click()
  await expect(numbers.last()).toHaveText('398')
  await parent.locator(':scope > summary').click()
  await expect(number).toBeHidden()
  await parent.locator(':scope > summary').click()
  await expect(number).toBeVisible()
  await expect(numbers.last()).toHaveText('398')
  expect(await page.evaluate(()=>window.parses)).toBe(before)
  await page.getByText('复制格式化内容').click()
  const copied=await page.evaluate(()=>window.copied)
  expect(copied).toContain('9007199254740993123')
  expect(JSON.parse(copied.split('Res:')[1]).data.list).toHaveLength(401)
  await more.click()
  expect(await numbers.allTextContents()).toEqual(Array.from({length:401},(_,index)=>String(index)))
  await expect(more).toHaveCount(0)
  await page.locator('.event').nth(1).click()
  await expect(number).toBeHidden()
  await expect(caption).toHaveCount(0)
  await expect(numbers).toHaveCount(0)
})

async function openXmlLogs(page,samples){
  await page.addInitScript(samples=>{
    const rows=samples.map((raw,index)=>({id:1,line:index+1,end:index+1,raw,level:'INFO',message:'',time:'',fields:{}}))
    const file={id:1,name:'mixed.log',path:'mixed.log',count:rows.length,encoding:'UTF-8',cached:true,done:true}
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}})
    window.__TAURI__={core:{invoke:async(command,args)=>{
      if(command==='status')return {files:[file],warnings:[]}
      if(command==='view'||command==='view_window')return rows.slice(args.start,args.start+(args.limit??64))
      if(command==='poll_query')return {summary:{count:rows.length}}
      if(command==='query_page'||command==='query_window')return {rows}
    }}}
  },samples)
  await page.goto(server.resolvedUrls.local[0])
  await page.locator('.event').first().click()
  return page.locator('.details')
}

test('混合响应内嵌 XML：保留文本、属性和外层 JSON，可单独复制',async({page})=>{
  const report='<REPORT NAME="测试 > A &amp; B"><ITEM_0><TEXT>  中文\n第二行 </TEXT><EMPTY/></ITEM_0><NOTE>前<b/> 后</NOTE><!-- >< --><X><![CDATA[><\n]]></X><script>ignore()</script></REPORT>'
  const raw='2026-12-24 15:39:04,517 INFO ID:49 Time:66 Res:'+JSON.stringify({StatusCode:200,Data:report,ErrorCode:null})
  const details=await openXmlLogs(page,[raw,report])
  const xml=details.locator('.embedded-xml')
  await expect(details.locator('.payload-header')).toContainText('Time:66 Res:')
  await expect(xml.locator('summary')).toHaveText('"Data": 内嵌 XML · REPORT')
  await expect(xml.locator('pre')).toBeVisible()
  const expected=`<REPORT NAME="测试 > A &amp; B">
  <ITEM_0>
    <TEXT>  中文
第二行 </TEXT>
    <EMPTY/>
  </ITEM_0>
  <NOTE>前<b/> 后</NOTE>
  <!-- >< -->
  <X><![CDATA[><
]]></X>
  <script>ignore()</script>
</REPORT>`
  expect(await xml.locator('pre').textContent()).toBe(expected)
  await expect(xml.locator('.syntax-attribute')).toHaveText('"测试 > A &amp; B"')
  await expect(details.locator('script')).toHaveCount(0)
  await xml.getByText('复制 XML').click()
  expect(await page.evaluate(()=>window.copied)).toBe(expected)
  await details.getByText('复制格式化内容').click()
  expect(JSON.parse((await page.evaluate(()=>window.copied)).split('Res:')[1])).toEqual({StatusCode:200,Data:report,ErrorCode:null})
  await details.getByText('原始文本').click()
  expect(await details.locator('.formatted-preview').textContent()).toBe(raw)
  await details.getByText('树形视图').click()
  await xml.locator('summary').press('Enter')
  await expect(xml.locator('pre')).toBeVisible()
  await page.locator('.event').nth(1).click()
  expect(await details.locator('pre[data-format=xml]').textContent()).toBe(expected)
})

test('大响应的 XML 分页显示，复制包含尚未加载的末尾节点',async({page})=>{
  const items=Array.from({length:700},(_,i)=>`<ITEM id="${i}">${'位置'.repeat(42)}</ITEM>`)
  const report='<REPORT>'+items.join('')+'</REPORT>'
  const details=await openXmlLogs(page,['INFO Res:'+JSON.stringify({StatusCode:200,Data:report})])
  const xml=details.locator('.json-tree .embedded-xml')
  const pre=xml.locator('pre')
  await expect(pre).toBeVisible()
  await expect(pre).toContainText(items[198])
  await expect(pre).not.toContainText(items[199])
  await xml.getByRole('button',{name:/加载更多/}).click()
  await expect(pre).toContainText(items[398])
  await xml.locator('summary').click()
  await expect(pre).toBeHidden()
  await xml.locator('summary').click()
  await expect(pre).toContainText(items[398])
  await xml.getByText('复制 XML').click()
  expect(await page.evaluate(()=>window.copied)).toContain(items.at(-1)+'\n</REPORT>')
})

test('纯 JSON、转义标签、数组和嵌套字符串支持 XML，非完整文档保留原值',async({page})=>{
  const valid='<?xml version="1.0"?><r:root xmlns:r="urn:test"><节点/></r:root>'
  const invalid=['<a><b></a>','<REPORT>','<a/><b/>','x < y','<?xml version="1.0"?><!DOCTYPE a><a/>']
  const raw=JSON.stringify({Data:'\n'+valid}).replaceAll('<','\\u003C')
  const details=await openXmlLogs(page,[raw,JSON.stringify(['<ok/>',JSON.stringify({value:valid})]),JSON.stringify(invalid)])
  await expect(details.locator('.embedded-xml summary')).toContainText('r:root')
  await expect(details.locator('.embedded-xml pre')).toContainText('<节点/>')
  await page.locator('.event').nth(1).click()
  await expect(details.locator('.embedded-xml summary')).toHaveCount(2)
  const nested=details.locator('.embedded-json .embedded-xml')
  await nested.locator('summary').click()
  await expect(nested.locator('pre')).toBeVisible()
  await page.locator('.event').nth(2).click()
  await expect(details.locator('.embedded-xml')).toHaveCount(0)
  expect(JSON.parse(await details.locator('.formatted-preview').textContent())).toEqual(invalid)
})

test('格式化 JSON 并在连续字段筛选时保持详情',async({page})=>{
  await page.addInitScript(()=>{
    const row={id:1,line:1,end:1,raw:'{"level":"INFO","service":"api","message":"hello"}',level:'INFO',service:'api',message:'hello',time:'',fields:{service:'api',message:'hello'}}
    const file={id:1,name:'app.json',path:'/demo/app.json',count:1,size:100,encoding:'UTF-8',cached:true,done:true,rule:{format:'lines'}}
    let query={}
    window.__TAURI__={core:{invoke:async(command,args)=>{
      if(command==='status')return {files:[file],warnings:[]}
      if(command==='view')return [row]
      if(command==='search')query=args.query
      if(command==='poll_query')return {summary:{count:1,levels:{INFO:1},levelTotal:1,facets:{level:[['INFO',1]]},bins:[],errors:[],columns:{service:true,trace:false,duration:false}}}
      if(command==='query_page')return {rows:[row]}
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await page.locator('.event').click()
  await expect(page.locator('.details')).toBeVisible()
  await page.locator('.details .tabs').getByText('原文').click()
  await expect(page.locator('.content pre[data-format="json"]')).toContainText('"level": "INFO"')
  await page.getByText('字段',{exact:true}).click()
  const actions=page.locator('.field-actions').first().getByRole('button')
  await expect(actions).toHaveCount(4)
  expect(await actions.evaluateAll(buttons=>buttons.every(button=>button.querySelector('svg')&&!button.textContent&&button.offsetTop===buttons[0].offsetTop))).toBe(true)
  await page.locator('.field-row').filter({hasText:'service'}).first().hover()
  await page.getByTitle('包含 service').click()
  await expect(page.locator('.details')).toBeVisible()
  await expect(page.locator('.query-tags')).toContainText('服务 · api')
  await page.locator('.field-row').filter({hasText:'message'}).first().hover()
  await page.getByTitle('包含 message').click()
  await expect(page.locator('.details')).toBeVisible()
  await expect(page.locator('.query-tags')).toContainText('消息 · hello')
})

test('上下文单行操作、弹窗定位与返回',async({page,context})=>{
  await context.grantPermissions(['clipboard-read','clipboard-write'])
  await page.setViewportSize({width:1240,height:800})
  await page.addInitScript(()=>{
    const file={id:1,name:'backend.log',count:101,encoding:'UTF-8',cached:true,done:true}
    const rows=Array.from({length:101},(_,index)=>({id:1,line:index+1,end:index+1,raw:JSON.stringify({index}),message:String(index),time:'',fields:{}}))
    window.__TAURI__={core:{invoke:async(command,args)=>{
      if(command==='status')return {files:[file],warnings:[]}
      if(command==='view')return [rows[50]]
      if(command==='context')return rows.slice(50-args.radius,51+args.radius)
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  await page.locator('.event').first().click()
  await page.getByText('上下文',{exact:true}).click()
  const bar=page.locator('.details .context-toolbar').first()
  await bar.getByRole('combobox').selectOption('50')
  await expect(page.locator('.context-evidence .near')).toHaveCount(101)
  expect(await bar.evaluate(element=>element.scrollWidth<=element.clientWidth&&element.offsetHeight<=46)).toBe(true)
  await expect(bar.getByRole('button')).toHaveCount(2)
  await bar.getByTitle('全屏查看上下文').click()
  const dialog=page.getByRole('dialog')
  await expect(dialog.locator('.near.selected')).toBeInViewport()
  await expect(dialog.locator('.near.selected pre')).toContainText('"index": 50')
  await dialog.getByRole('combobox').selectOption('3')
  await expect(dialog.locator('.near')).toHaveCount(7)
  await dialog.getByText('复制上下文').click()
  expect((await page.evaluate(()=>navigator.clipboard.readText())).split('\n')).toHaveLength(7)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(bar.getByRole('combobox')).toHaveValue('3')
  await expect(bar.getByTitle('全屏查看上下文')).toBeFocused()
})

test('高级筛选按请求方法多选、组合级别并重置',async({page})=>{
  await page.addInitScript(()=>{
    const file={id:1,name:'api.log',count:1,size:100,encoding:'UTF-8',cached:true,done:true}
    window.__TAURI__={core:{invoke:async(command,args)=>{
      if(command==='status')return {files:[file],warnings:[]}
      if(command==='search')window.lastQuery=args.query
      if(command==='poll_query')return {summary:{count:0}}
      if(command==='view')return []
    }}}
  })
  await page.goto(server.resolvedUrls.local[0])
  const advanced=page.getByTitle('筛选',{exact:true})
  await advanced.click()
  const form=page.getByRole('form',{name:'高级筛选条件'})
  await expect(form.getByRole('group',{name:'请求方法'}).getByRole('button')).toHaveText(['GET','POST','PUT','PATCH','DELETE'])
  await expect(form.getByRole('group',{name:'日志级别'}).getByText('TRACE',{exact:true})).toBeVisible()
  for(const name of ['INFO','GET','POST'])await form.getByRole('button',{name,exact:true}).click({timeout:3000})
  await expect(form.getByText('应用筛选')).toHaveCount(0)
  await expect(page.locator('.query-tags')).toContainText('请求方法 · GET')
  expect(await page.evaluate(()=>window.lastQuery.include)).toEqual({level:['INFO'],method:['GET','POST']})
  await form.getByText('重置').click()
  await expect.poll(()=>page.evaluate(()=>window.lastQuery.include)).toEqual({})
})
