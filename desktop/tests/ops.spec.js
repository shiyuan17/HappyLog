import {menu,sources} from './menus'
import {test,expect} from '@playwright/test'
import {preview} from 'vite'
import {describeSources} from '../src/sourceLabels'

let server
test.beforeAll(async()=>{server=await preview({preview:{host:'127.0.0.1',port:0}})})
test.afterAll(async()=>server.close())
const button=(page,name)=>page.getByRole('button',{name,exact:true})
async function command(page,name){
  await page.keyboard.press('Control+Shift+P')
  const input=page.locator('.phase-panel input').first()
  await input.fill(name)
  await input.press('Enter')
}
async function launch(page,live=false,large=false,alerts={}){
  page.setDefaultTimeout(5000)
  await page.addInitScript(({live,large,alerts})=>{
    const queries=new Map()
    const files=['gateway','database'].map((name,index)=>({id:index+1,name:'api.log',path:'/logs/'+name+'/api.log',
      encoding:'UTF-8',size:1200,count:index?2:1,done:true,rule:{format:'lines',fields:{}},
      live:live?{fileFollow:!!alerts.fileFollow,received:3,retained:3,unseen:0,evicted:0,nextLine:4,firstLine:1,revision:1}:null}))
    const rows=['504 timeout','SQL query','SQL finish'].map((raw,index)=>({id:index?2:1,line:index||1,end:index||1,raw,message:raw,
      level:index?'INFO':'ERROR',time:'2026-01-02T10:21:07Z',stamp:1767349267000000+index*1000,trace:'A002',service:index?'db':'api',fields:{}}))
    if(large)files[1].size=3000000
    files[0].effectiveZone='+08:00'
    files[0].appended=alerts.appended
    if(alerts.decode)rows[1].issue='解码异常，请检查编码'
    if(alerts.raw)rows[0].raw=alerts.raw
    window.appendBytes=bytes=>{files[0].appended=bytes}
    window.calls=[]
    const invoke=async(command,args={})=>{
      window.calls.push({command,...args})
      const query=queries.get(args.token)
      const list=query?.ids?rows.filter(row=>query.ids.includes(row.id)):rows
      switch(command){
        case 'status':return {files,warnings:[]}
        case 'context':{
          if(alerts.unavailable)throw Error('记录已变化')
          return rows.filter(row=>row.id===args.id&&row.line===args.line)
        }
        case 'validate_expression':return {ok:!args.expression.endsWith('=')}
        case 'mask_timeline':return args.entries.map(entry=>entry.map(text=>text.replace(/token=\S+/g,'token=••••')))
        case 'list_providers':return [{id:'ssh',available:true,description:'OpenSSH'}]
        case 'discover_provider':return args.options.dir==='/var/log'?['nginx/']:['error.log']
        case 'attach_provider':return 1
        case 'preview':return rows.filter(row=>row.id===args.id)
        case 'change':{
          const file=files.find(file=>file.id===args.id)
          if(args.action==='remove')files.splice(files.indexOf(file),1)
          if(args.action==='reload'||args.action==='reencode'){
            file.appended=0
            if(args.rule)file.rule=args.rule
            file.encoding=file.rule.encoding?.toUpperCase()||'UTF-8'
          }
          return
        }
        case 'list_sessions':return {active:1,sessions:[{id:1,title:'test'}]}
        case 'view_window':case 'view':
          if(args.rawList)return rows.filter(row=>args.ids.includes(row.id)).map(row=>({...row,message:undefined,partial:true,detailIndex:row.line-1}))
          if(args.limit===1)return rows.filter(row=>row.id===args.ids[0]).slice(args.start,args.start+1)
          return rows.filter(row=>args.ids.includes(row.id))
        case 'search':queries.set(args.token,args.query);return
        case 'poll_query':return {summary:{count:list.length,hits:query.find?1:0,firstStamp:list[0].stamp,lastStamp:list.at(-1).stamp,facets:{},bins:[],errors:[],
          ...(query.related?{instances:[{anchor:[1,1],count:3}],source_ids:[1,2]}:{})}}
        case 'query_window':case 'query_page':return {start:0,rows:list,focus:args.hit===0?0:null}
        case 'compare_logs':{
          const lane=step=>({bins:[1],events:Array.from({length:60},(_,index)=>({...rows[0],rel_ms:index*step}))})
          return {left:{},right:{},deltas:{},pattern_diff:[],timeline:{left:lane(100),right:lane(310)}}
        }
        case 'prepare_export':return {version:1,total:3,first:rows[0]}
        case 'write_export':return 3
        case 'privacy_config':return args.config||{custom_keys:[],custom_patterns:[]}
        case 'list_rule_templates':return []
        case 'locate':return 0
        case 'prepare_pack':return {matched:3,context:0,total:3,samples:[{source:'api',line:1,text:'safe'}]}
        case 'choose':{
          const id=files.length+1
          const name=id===3?'backend.log.2026-12-09.0.gz':'selected.log'
          files.push({...files[0],id,name,path:'/logs/'+name,count:1})
          rows.push({...rows[0],id,raw:name,message:name})
          return [id]
        }
      }
    }
    window.__TAURI__={core:{invoke:async(...args)=>structuredClone(await invoke(...args))}}
  },{live,large,alerts})
  await page.goto(server.resolvedUrls.local[0])
  await expect(page.locator('.event').first()).toBeVisible()
}
async function selectText(page,locator,text){
  const point=await locator.evaluate((element,text)=>{
    const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT)
    while(walker.nextNode()){
      const node=walker.currentNode,start=node.data.indexOf(text)
      if(start<0)continue
      const range=document.createRange()
      range.setStart(node,start)
      range.setEnd(node,start+text.length)
      window.getSelection().removeAllRanges()
      window.getSelection().addRange(range)
      const rect=range.getBoundingClientRect()
      return {x:rect.left+4,y:rect.top+rect.height/2}
    }
    throw Error('未找到文本：'+text)
  },text)
  await page.mouse.click(point.x,point.y,{button:'right'})
}
test('原文模式右键标明字段，列表选区包含、排除和高亮不丢失已有条件',async({page})=>{
  const special='tag="a|b\\c"'
  await launch(page,false,false,{raw:'504 timeout '+special})
  const message=page.locator('.event .msg').first()
  await message.click({button:'right'})
  const item=name=>page.getByRole('menuitem',{name,exact:true})
  await expect(page.locator('.context-menu').getByText('仅看服务 · api',{exact:true})).toBeVisible()
  await expect(page.locator('.context-menu').getByText('排除服务 · api',{exact:true})).toBeVisible()
  await page.keyboard.press('Escape')
  await selectText(page,message,'timeout')
  await expect(page.locator('.context-menu button').first()).toHaveText('包含选中文本')
  for(const name of ['排除选中文本','在当前结果中查找','添加为高亮规则','在新标签页搜索','复制选中文本'])await expect(item(name)).toBeVisible()
  await item('添加为高亮规则').click()
  await expect(message.locator('.hl-rule')).toHaveText('timeout')
  const query=()=>page.evaluate(()=>window.calls.filter(call=>call.command==='search').at(-1).query)
  await selectText(page,message,'timeout')
  await item('包含选中文本').click()
  await expect.poll(query).toMatchObject({text:'timeout',regex:false})
  await selectText(page,message,'504')
  await item('包含选中文本').click()
  await expect.poll(query).toMatchObject({text:'timeout',within:[{text:'504',regex:false}]})
  await selectText(page,message,special)
  await item('排除选中文本').click()
  await expect.poll(query).toMatchObject({text:'timeout',expression:`NOT (raw ICONTAINS ${JSON.stringify(special)})`})
})
test('选区排除保留手写条件中的竖线与末尾统计管道',async({page})=>{
  await launch(page)
  await page.locator('.filter-toggle').click()
  await page.getByText('自定义条件表达式').click()
  await page.getByLabel('条件表达式',{exact:true}).fill('service = "a|b" | stats count() by service')
  await page.getByTitle('关闭筛选').click()
  await expect(page.locator('.tag')).toHaveCount(1)
  await selectText(page,page.locator('.event .msg').first(),'timeout')
  await page.getByRole('menuitem',{name:'排除选中文本'}).click()
  await expect.poll(()=>page.evaluate(()=>window.calls.filter(call=>call.command==='search').at(-1)?.query.expression))
    .toBe('(service = "a|b") AND (NOT (raw ICONTAINS "timeout")) | stats count() by service')
})
test('详情仅拦截实际选区，查找立即跳转并可在新标签页搜索',async({page})=>{
  await launch(page)
  await page.locator('.event').first().click()
  const raw=page.locator('.details .formatted-preview').first()
  await expect(raw).toContainText('timeout')
  expect(await raw.evaluate(element=>element.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true})))).toBe(true)
  await selectText(page,raw,'timeout')
  await page.getByRole('menuitem',{name:'在当前结果中查找'}).click()
  await expect(page.locator('.finder input').first()).toHaveValue('timeout')
  await expect.poll(()=>page.evaluate(()=>window.calls.some(call=>call.command==='query_window'&&call.hit===0))).toBe(true)
  expect(await page.evaluate(()=>window.calls.find(call=>call.query?.find)?.query)).toMatchObject({text:'timeout',regex:false})
  await selectText(page,raw,'timeout')
  await page.getByRole('menuitem',{name:'在新标签页搜索'}).click()
  await expect.poll(()=>page.evaluate(()=>window.calls.find(call=>call.command==='fork_session')?.query.text)).toBe('timeout')
})
test('并排各栏独立多选级别和正则，选中记录可展开完整详情',async({page})=>{
  const raw='504 timeout '+'detail '.repeat(100)+'last line'
  await launch(page,false,false,{raw})
  await command(page,'并排阅读')
  const lane=page.locator('.ops-lane').first()
  await lane.getByLabel('筛选日志').fill('time.*')
  await button(lane,'ERROR').click()
  await button(lane,'WARN').click()
  await button(lane,'.*').click()
  const latest=()=>page.evaluate(()=>window.calls.filter(call=>call.query?.lane===0).at(-1)?.query)
  await expect.poll(latest).toMatchObject({include:{level:['ERROR','WARN']},regex:true,text:'time.*'})
  await button(lane,'WARN').click()
  await expect.poll(latest).toMatchObject({include:{level:['ERROR']},regex:true})
  await lane.locator('.ops-record').first().click()
  const detail=page.locator('.lane-detail')
  await expect(detail).toContainText('api.log #1')
  await expect(detail).toContainText('A002')
  await expect(detail.locator('.formatted-preview')).toHaveText(raw)
  await detail.locator('summary').click()
  await expect(detail.locator('.formatted-preview')).toBeHidden()
})
test('双栏按最近相对时间双向同步，不按高度比例或回弹',async({page})=>{
  await launch(page)
  await command(page,'日志对比')
  await button(page,'开始对比').click()
  const lanes=page.locator('.compare-lane')
  const move=(lane,index)=>lane.evaluate((node,index)=>node.scrollTop=node.children[index].offsetTop+3,index)
  const offset=(lane,index)=>lane.evaluate((node,index)=>node.scrollTop-node.children[index].offsetTop,index)
  await move(lanes.first(),20)
  await expect.poll(()=>offset(lanes.last(),6)).toBe(0)
  expect(await offset(lanes.first(),20)).toBe(3)
  await move(lanes.last(),9)
  await expect.poll(()=>offset(lanes.first(),28)).toBe(0)
  expect(await offset(lanes.last(),9)).toBe(3)
})
test('RAW 纯净原文导出传递格式，本机参数遮盖默认开启并可关闭',async({page})=>{
  await launch(page)
  await menu(page,'more','导出与存储')
  const dialog=page.locator('dialog.export')
  await dialog.getByText('脱敏设置',{exact:true}).click()
  const params=dialog.getByLabel(/本机阅读时遮盖参数字段/)
  await expect(params).toBeChecked()
  await params.uncheck()
  await button(dialog,'应用脱敏设置').click()
  await expect(dialog.getByRole('status')).toContainText('脱敏设置已保存')
  expect(await page.evaluate(()=>window.calls.find(call=>call.config)?.config.mask_params)).toBe(false)
  await dialog.getByLabel('格式').selectOption('raw')
  await dialog.getByRole('button',{name:/脱敏导出/}).click()
  expect(await page.evaluate(()=>window.calls.find(call=>call.command==='write_export'))).toMatchObject({format:'raw',jsonl:false,original:false})
})
test('仅校时保留书签备注，修改编码时按来源提醒并清除',async({page})=>{
  await launch(page)
  await page.locator('.event').first().click()
  await page.keyboard.press('b')
  await page.getByLabel('书签备注').fill('超时记录')
  async function edit(){
    await sources(page)
    await page.locator('.library-source').first().hover()
    await page.getByTitle('解析规则').first().click()
  }
  const dialog=page.locator('dialog.rules')
  const warning=dialog.getByText(/清除本来源的 1 条书签/)
  await edit()
  await expect(dialog.getByLabel('缺省时区')).toHaveAttribute('placeholder','继承全局默认 (+08:00)')
  await dialog.getByLabel('时钟偏移').fill('240')
  await expect(warning).toHaveCount(0)
  await button(page,'应用并重新解析').click()
  await page.locator('.library-source .library-open').first().click()
  await expect(page.getByLabel('有书签',{exact:true})).toHaveAttribute('title','书签：超时记录')
  await expect(page.locator('.bookmark-note')).toHaveText('超时记录')
  await edit()
  await expect(dialog.getByLabel('时钟偏移')).toHaveValue('240')
  await dialog.getByLabel('编码').selectOption('utf8')
  await expect(warning).toBeVisible()
  await dialog.getByLabel('日志来源').selectOption('2')
  await dialog.getByRole('combobox',{name:'格式',exact:true}).selectOption('text')
  await expect(warning).toHaveCount(0)
  await dialog.getByLabel('日志来源').selectOption('1')
  await expect(warning).toBeVisible()
  await button(page,'应用并重新解析').click()
  await page.locator('.library-source .library-open').first().click()
  await expect(page.locator('.event').first()).toBeVisible()
  await expect(page.getByLabel('有书签',{exact:true})).toHaveCount(0)
  await expect(page.locator('.bookmark-note')).toHaveCount(0)
})

test('同名来源省略公共尾目录，保留必要的环境、盘符或共享主机',()=>{
  const labels=(...paths)=>Object.values(describeSources(paths.map((path,index)=>({id:index+1,path,name:'api.log'})))).map(origin=>origin.tag)
  expect(labels('D:/Prod/Order/Logs/api.log','D:/Test/Order/Logs/api.log','D:/Prod/User/Logs/api.log')).toEqual(['Prod / Order','Test / Order','User'])
  expect(labels(String.raw`\\?\D:\Logs\api.log`,'E:/Logs/api.log')).toEqual(['D:','E:'])
  expect(labels(String.raw`\\?\UNC\nas01\share\api.log`,String.raw`\\nas02\share\api.log`)).toEqual(['//nas01','//nas02'])
  expect(labels('api.log','api.log')).toEqual(['#1','#2'])
  expect(labels('/logs/gateway/api.log')).toEqual([''])
})

test('同名文件在来源列表、顶栏和详情中显示一致的目录，关闭其他来源后恢复单行',async({page})=>{
  await launch(page)
  const picker=page.locator('.source-picker')
  await expect(picker).toHaveText('全部日志')
  await page.locator('.event').first().click()
  const directory=page.locator('.details .source-directory')
  await expect(directory.locator('b')).toHaveText('gateway')
  await expect(directory).toHaveAttribute('title','/logs/gateway/api.log')
  await directory.click({button:'right'})
  await page.getByRole('menuitem',{name:'打开所在目录'}).click()
  expect(await page.evaluate(()=>window.calls.filter(call=>call.command==='open_source_directory'))).toEqual([{command:'open_source_directory',id:1}])
  await sources(page)
  await expect(page.locator('.library-group').filter({hasText:'database'}).locator('.library-path')).toHaveText('/logs/database')
  await page.locator('.library-source .library-open').last().click()
  await expect(picker.locator('.source-tag')).toHaveText('database')
  await expect(picker).toHaveAttribute('title',/\/logs\/database\/api.log/)
  await page.locator('.event').first().click()
  await expect(directory).toHaveText('/logs/database')
  await page.setViewportSize({width:440,height:600})
  for(const item of await picker.locator('span,.source-tag').all()){
    expect(await item.evaluate(element=>element.clientWidth>=element.scrollWidth)).toBe(true)
  }
  await picker.click({button:'right'})
  await page.getByRole('menuitem',{name:'关闭其他来源'}).click()
  await expect(picker).toHaveText('api.log')
  await expect(page.locator('.source-directory')).toHaveCount(0)
})

test('单来源主机分组和多来源环境分组在顶栏明确显示且可清除',async({page})=>{
  await launch(page)
  await command(page,'来源分组')
  await page.getByPlaceholder('主机').first().fill('edge')
  await page.getByPlaceholder('环境').first().fill('prod')
  await page.getByPlaceholder('环境').last().fill('prod')
  await button(page,'主机 · edge').click()
  const title=page.locator('.source-picker span')
  await expect(title).toHaveText('主机 · edge (1)')
  await command(page,'来源分组')
  await button(page,'环境 · prod').click()
  await expect(title).toHaveText('环境 · prod (2)')
  await button(page,'清除分组').click()
  await expect(title).toHaveText('全部日志')
})

test('静态追加提示按新增大小忽略，继续增长后可重新载入',async({page})=>{
  await launch(page,false,false,{appended:20})
  const alert=page.locator('.source-alert')
  await expect(alert).toContainText('gateway/api.log')
  await expect(alert).toContainText('新增 20 B')
  await button(alert,'忽略').click()
  await expect(alert).toHaveCount(0)
  await page.evaluate(()=>window.appendBytes(40))
  await expect(alert).toContainText('新增 40 B')
  await button(alert,'重新载入').click()
  await expect(alert).toHaveCount(0)
  expect(await page.evaluate(()=>window.calls.find(call=>call.command==='change'))).toMatchObject({id:1,action:'reload'})
})

test('静态追加可转为实时跟随并读取已有内容',async({page})=>{
  await launch(page,false,false,{appended:8})
  await button(page,'转为实时跟随').click()
  expect(await page.evaluate(()=>window.calls.find(call=>call.command==='start_monitor'))).toMatchObject({ids:[1],mode:'history',discover:false})
})

test('解码异常仅为对应来源以 GB18030 重新载入',async({page})=>{
  await launch(page,false,false,{decode:true})
  await expect(page.locator('.source-alert')).toContainText('检测到解码异常，可能是 GB18030/GBK 编码')
  await button(page,'以 GB18030 重新载入').click()
  await expect(page.locator('.source-alert')).toHaveCount(0)
  expect(await page.evaluate(()=>window.calls.find(call=>call.command==='change'))).toMatchObject({
    id:2,action:'reload',rule:{format:'lines',encoding:'gb18030'}
  })
})

test('状态栏显示实际编码，单来源可手动选择或恢复自动探测',async({page})=>{
  await launch(page)
  const picker=page.getByLabel('切换编码')
  await expect(picker).toHaveCount(0)
  await sources(page)
  await page.locator('.library-source .library-open').last().click()
  await expect(picker.locator('option:checked')).toContainText('自动探测 · UTF-8')
  await picker.selectOption('euc-kr')
  await expect(picker).toHaveValue('euc-kr')
  await picker.selectOption('')
  await expect(picker).toHaveValue('')
  expect(await page.evaluate(()=>window.calls.filter(call=>call.command==='change'))).toMatchObject([
    {id:2,action:'reload',rule:{format:'lines',encoding:'euc-kr'}},
    {id:2,action:'reload',rule:{format:'lines',encoding:''}}
  ])
})

test('文件跟随解码提醒需确认，取消不重读',async({page})=>{
  await launch(page,true,false,{decode:true,fileFollow:true})
  const retry=button(page,'以 GB18030 重新载入')
  await retry.click()
  await expect(page.getByText(/从当前文件开头重新跟随/)).toBeVisible()
  await button(page,'取消').click()
  expect(await page.evaluate(()=>window.calls.filter(call=>call.command==='change'))).toHaveLength(0)
  await retry.click()
  await button(page,'继续').click()
  await expect(retry).toHaveCount(0)
  expect(await page.evaluate(()=>window.calls.find(call=>call.command==='change'))).toMatchObject({
    id:2,action:'reencode',rule:{format:'lines',encoding:'gb18030'}
  })
})

test('默认原文不启动逐文件的表格采样',async({page})=>{
  await launch(page)
  await expect(page.locator('.view-menu .menu-trigger')).toHaveText('原文')
  await expect(page.locator('.event').first()).toContainText('504 timeout')
  const samples=()=>page.evaluate(()=>window.calls.filter(call=>call.command==='view_window'&&call.ids.length===1).length)
  expect(await samples()).toBe(0)
  await menu(page,'view','自动选择预设')
  await expect.poll(samples).toBe(2)
})

test('原文按来源内的位置补齐当前记录详情',async({page})=>{
  await launch(page,false,true)
  await page.locator('.event').last().click()
  await expect(page.locator('.details')).toBeVisible()
  const requests=await page.evaluate(()=>window.calls.filter(call=>call.command==='view_window'&&call.limit===1))
  expect(requests).toMatchObject([{ids:[2],start:1,chronological:false}])
})

test('原文切换记录时，详情补齐前后保持分栏宽度',async({page})=>{
  await page.setViewportSize({width:1440,height:900})
  await launch(page,false,true)
  const rows=page.locator('.event')
  await rows.first().click()
  await expect(page.locator('.details .content')).toContainText('504 timeout')
  const widths=()=>page.evaluate(()=>['.log-grid','.details'].map(selector=>document.querySelector(selector)?.offsetWidth??0))
  const before=await widths()
  expect(before[1]).toBeGreaterThan(0)
  await page.evaluate(()=>{
    const core=window.__TAURI__.core
    const invoke=core.invoke
    core.invoke=async(command,args)=>{
      if(command==='view_window'&&args.limit===1)await new Promise(resolve=>{window.finishDetail=resolve})
      return invoke(command,args)
    }
  })
  await rows.last().click()
  await page.waitForFunction(()=>!!window.finishDetail)
  expect(await widths()).toEqual(before)
  await page.evaluate(()=>window.finishDetail())
  await expect(page.locator('.details .content')).toContainText('SQL finish')
  expect(await widths()).toEqual(before)
})

test('多来源列、同请求证据预览和返回',async({page})=>{
  await launch(page)
  await menu(page,'view','自动选择预设')
  await expect(page.locator('.event').first()).toContainText('gateway/api.log')
  await page.locator('.event').first().click({button:'right'})
  await page.getByRole('menuitem',{name:'仅查看本次请求'}).click()
  await button(page,'导出本次请求').click()
  await expect(page.getByText(/已固定 3 条/)).toBeVisible()
  expect(await page.evaluate(()=>window.calls.find(call=>call.command==='prepare_pack').request.scope)).toBe('trace')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(page.locator('.event').first()).toBeVisible()
})
test('排障模板迁移只保留策略，应用后启动查询',async({page})=>{
  await launch(page)
  await command(page,'排障模板')
  await button(page,'数据库异常').click()
  await page.getByLabel('模板名称',{exact:true}).fill('订单123456')
  await button(page,'保存编辑').click()
  await page.getByText('导入 / 导出 JSON').click()
  await button(page,'导出 JSON').click()
  const data=JSON.parse(await page.getByLabel('模板 JSON').inputValue())
  expect(data).toEqual({version:1,scene:3,highlight:true,layout:'general',threshold:500})
  await button(page,'导入 JSON').click()
  await button(page,'应用场景').click()
  await expect.poll(()=>page.evaluate(()=>window.calls.filter(call=>call.command==='search').at(-1).query.expression)).toContain('deadlock')
})
test('并排独立窗口按时间定位，固定列不联动',async({page})=>{
  await launch(page)
  await command(page,'并排阅读')
  const lanes=page.locator('.ops-lane')
  await expect(lanes).toHaveCount(2)
  await expect(lanes.nth(1).locator('.ops-record')).toHaveCount(2)
  await lanes.first().locator('.ops-record').first().click()
  await expect(lanes.nth(1).locator('[aria-pressed=true].common-id')).toHaveCount(1)
  const calls=()=>page.evaluate(()=>window.calls.filter(item=>item.command==='locate'))
  expect((await calls())[0].target).toMatchObject({kind:'time',stamp:1767349267000000,lane:1})
  await button(lanes.nth(1),'固定').click()
  await lanes.first().locator('.ops-record').click()
  expect(await calls()).toHaveLength(1)
  await button(page,'添加第三栏').click()
  await expect(lanes).toHaveCount(3)
})
test('文件和文件夹直接显示新增日志，不需再次确认',async({page})=>{
  await launch(page)
  await command(page,'打开文件夹')
  await expect(page.locator('.event').last()).toContainText('backend.log.2026-12-09.0.gz')
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await page.keyboard.press('Control+o')
  await expect(page.locator('.event').last()).toContainText('selected.log')
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  expect(await page.evaluate(()=>window.calls.filter(item=>item.command==='choose')))
    .toEqual([{command:'choose'},{command:'choose'}])
})
test('复现标记按接收位置筛选，滚动窗口随时间前进',async({page})=>{
  await launch(page,true)
  await page.getByTitle('更多跟随操作').click()
  await page.getByLabel('滚动时间').selectOption('5')
  await page.keyboard.press('Escape')
  await expect.poll(()=>page.evaluate(()=>new Set(window.calls.filter(item=>item.query?.rolling===5).map(item=>item.query.range[1])).size)).toBeGreaterThan(1)
  await command(page,'复现标记')
  await button(page,'从现在开始标记').click()
  await button(page,'仅显示标记之后').click()
  await expect.poll(()=>page.evaluate(()=>window.calls.filter(call=>call.command==='search').at(-1).query.after_lines)).toEqual({'1':4,'2':4})
})

test('故障时间线按 T0 显示书签偏移、复制脱敏 Markdown 并定位',async({page})=>{
  await launch(page)
  await page.context().grantPermissions(['clipboard-read','clipboard-write'])
  const events=page.locator('.event')
  await events.first().click({button:'right'})
  await page.getByRole('menuitem',{name:'设为故障时间'}).click()
  await events.nth(1).click()
  await page.keyboard.press('b')
  await page.getByLabel('书签备注').fill('检查订单 token=hidden')
  await menu(page,'analysis','故障时间线')
  const dialog=page.getByRole('dialog',{name:'故障时间线'})
  const nodes=dialog.locator('.timeline-node')
  await expect(nodes.first()).toContainText('T0')
  await expect(nodes.nth(1)).toContainText('T+1ms')
  await expect(nodes.nth(1)).toContainText('检查订单')
  await button(dialog,'复制为 Markdown 时间线').click()
  await expect(dialog.getByRole('status')).toHaveText('已复制')
  const text=await page.evaluate(()=>navigator.clipboard.readText())
  for(const value of ['T0','T+1ms','database/api.log:1','检查订单','SQL query','token=••••'])expect(text).toContain(value)
  expect(text).not.toContain('hidden')
  await nodes.nth(1).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(()=>page.evaluate(()=>window.calls.find(call=>call.command==='locate')?.target)).toMatchObject({kind:'line',id:2,line:1})
})

test('SSH 直接主机与端口在子目录、上级和接入时保持一致',async({page})=>{
  await launch(page)
  await command(page,'扩展日志源')
  await button(page,'SSH 远程').click()
  const host='user@10.0.0.1'
  await page.getByLabel('主机别名或 user@host').fill(host)
  await page.getByPlaceholder('22',{exact:true}).fill('2222')
  await button(page,'浏览目录').click()
  await button(page,'nginx/').click()
  await expect(page.getByLabel('远程目录')).toHaveValue('/var/log/nginx')
  await button(page,'error.log').click()
  await expect(page.getByLabel('远程路径')).toHaveValue('/var/log/nginx/error.log')
  await button(page,'上级目录 (..)').click()
  await expect(button(page,'nginx/')).toBeVisible()
  await expect(page.getByLabel('远程目录')).toHaveValue('/var/log')
  expect(await page.evaluate(()=>window.calls.filter(call=>call.command==='discover_provider').map(call=>call.options)))
    .toEqual(['/var/log','/var/log/nginx','/var/log'].map(dir=>({host,port:2222,dir})))
  await button(page,'接入实时流').click()
  expect(await page.evaluate(()=>window.calls.find(call=>call.command==='attach_provider'))).toMatchObject({provider:'ssh',target:{host,port:2222,path:'/var/log/nginx/error.log'}})
})

test('自定义排障模板 v2 可保存、删除、校验导入和应用',async({page})=>{
  await launch(page)
  await command(page,'排障模板')
  const dialog=page.getByRole('dialog',{name:'排障模板'})
  const name='订单慢请求',expression='service = "api" AND duration >= {threshold}ms'
  await button(dialog,'新建自定义场景').click()
  await dialog.getByLabel('模板名称').fill(name)
  await dialog.getByLabel('筛选表达式或关键词').fill(expression)
  await dialog.getByLabel('高亮关键词或正则').fill('timeout|504')
  await dialog.getByLabel('正则',{exact:true}).check()
  await dialog.getByLabel('表格布局').selectOption('http')
  await dialog.getByLabel('慢调用 ms').fill('765')
  await button(dialog,'保存编辑').click()
  await expect(button(dialog,name)).toBeVisible()
  await page.keyboard.press('Escape')
  await command(page,'排障模板')
  await button(dialog,name).click()
  await dialog.getByText('导入 / 导出 JSON').click()
  await button(dialog,'导出完整自定义模板 (v2)').click()
  const data=dialog.getByLabel('模板 JSON')
  await expect(data).not.toHaveValue('')
  const value=JSON.parse(await data.inputValue())
  expect(value).toEqual({version:2,name,layout:'http',threshold:765,highlight:true,custom:true,expression,highlightText:'timeout|504',highlightRegex:true})
  await button(dialog,'删除模板').click()
  await expect(button(dialog,name)).toHaveCount(0)
  for(const patch of [{expression:'service ='},{name:'a'.repeat(81)},{highlightRegex:1},{highlightText:'['}]){
    await data.fill(JSON.stringify({...value,...patch}))
    await button(dialog,'导入 JSON').click()
    await expect(dialog.getByRole('status')).toBeVisible()
    await expect(dialog.getByLabel('模板名称')).toHaveValue('系统启动失败')
  }
  await data.fill(JSON.stringify(value))
  await button(dialog,'导入 JSON').click()
  await expect(dialog.getByLabel('模板名称')).toHaveValue(name)
  await expect(dialog.getByLabel('筛选表达式或关键词')).toHaveValue(expression)
  await expect(dialog.getByLabel('高亮关键词或正则')).toHaveValue('timeout|504')
  await button(dialog,'应用场景').click()
  await expect.poll(()=>page.evaluate(()=>window.calls.filter(call=>call.command==='search').at(-1)?.query.expression))
    .toBe('service = "api" AND duration >= 765ms')
  await expect(dialog).toHaveCount(0)
})

test('来源右键复制完整路径、文件名并只关闭其他来源',async({page})=>{
  await launch(page)
  await page.context().grantPermissions(['clipboard-read','clipboard-write'])
  await sources(page)
  await page.locator('.library-source .library-open').last().click()
  await expect(page.locator('.event')).toHaveCount(2)
  await sources(page)
  const database=page.locator('.library-group').filter({hasText:'database'}).locator('.library-source')
  const action=async name=>{
    await database.click({button:'right'})
    await page.getByRole('menuitem',{name,exact:true}).click()
  }
  await action('复制完整路径')
  expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe('/logs/database/api.log')
  await action('复制文件名')
  expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe('api.log')
  await action('关闭其他来源')
  await expect(page.locator('.library-source')).toHaveCount(1)
  await page.locator('.library-source .library-open').click()
  await expect(page.locator('.event')).toHaveCount(2)
  expect(await page.evaluate(()=>window.calls.filter(call=>call.command==='change'))).toMatchObject([{id:1,action:'remove'}])
})

for(const unavailable of [false,true]){
  test(unavailable?'时间线读取失败时保留备注并标注无时间':'时间线补齐当前来源之外的书签',async({page})=>{
    await launch(page,false,false,{unavailable})
    await page.locator('.event').first().click()
    await page.keyboard.press('b')
    await page.getByLabel('书签备注').fill('跨来源书签')
    await sources(page)
    await page.locator('.library-source .library-open').last().click()
    await expect(page.locator('.event')).toHaveCount(2)
    await page.locator('.event').last().click({button:'right'})
    await page.getByRole('menuitem',{name:'设为 Δt 基准行'}).click()
    await command(page,'故障时间线')
    const nodes=page.locator('.timeline-node')
    const record=nodes.nth(unavailable?1:0)
    await expect(record).toContainText('跨来源书签')
    await expect(record).toContainText(unavailable?'无时间':'T-2ms')
    await expect(record).toContainText(unavailable?'记录不可用':'504 timeout')
    expect(await page.evaluate(()=>window.calls.find(call=>call.command==='context'&&call.radius===0))).toMatchObject({id:1,line:1})
  })
}

test('实时复现标记按来源展示接收行号，关闭其他实时来源需确认',async({page})=>{
  await launch(page,true)
  await command(page,'复现标记')
  await page.getByLabel('复现备注').fill('重试请求')
  await button(page,'从现在开始标记').click()
  await expect(page.getByLabel('标记备注')).toHaveValue('重试请求')
  await page.keyboard.press('Escape')
  await command(page,'故障时间线')
  const nodes=page.locator('.timeline-node')
  await expect(nodes).toHaveCount(2)
  await expect(nodes.first()).toContainText('T0')
  await expect(nodes.first()).toContainText('重试请求')
  await expect(nodes.last()).toContainText('database/api.log:4')
  await page.keyboard.press('Escape')
  await sources(page)
  await page.locator('.library-source').first().click({button:'right'})
  await page.getByRole('menuitem',{name:'关闭其他来源'}).click()
  await expect(page.getByRole('dialog')).toContainText('不会删除文件')
  await button(page,'取消').click()
  await expect(page.locator('.library-source')).toHaveCount(2)
})
