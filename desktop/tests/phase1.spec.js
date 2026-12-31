import {menu,sources} from './menus'
import {test,expect} from '@playwright/test'
import {preview} from 'vite'
let server
test.beforeAll(async()=>{server=await preview({preview:{host:'127.0.0.1',port:0}})})
test.afterAll(async()=>{await server.close()})

async function start(page,empty=false){
  await page.addInitScript(empty=>{
    const rule={format:'',encoding:'',start:'',pattern:'',fields:{},time_format:'',zone:'',unit:''}
    const file={id:1,name:'demo.log',path:'/demo.log',count:2,size:100,done:true,cached:true,encoding:'UTF-8',rule}
    const files=empty?[]:[file]
    const rows=['\x1b[1;31;44mERROR\x1b[0m <img src=x> token=••••','INFO done'].map((raw,index)=>({
      id:1,line:index+1,end:index+1,raw,message:raw,level:index?'INFO':'ERROR',time:'',fields:{token:'••••'}
    }))
    let templates=[]
    const reports=new Set()
    window.calls=[]
    window.__TAURI__={core:{invoke:async(command,args)=>{
      window.calls.push({command,args})
      if(command==='get_settings')return {language:'zh-CN',privacy:{mask_reading:true}}
      if(command==='status')return {files:[...files],warnings:[]}
      if(command==='paste_log'){
        files.push({...file,name:args.title||'粘贴日志',id:files.length+1,temporary:true})
        return files.length
      }
      if(command==='view'||command==='preview')return rows
      if(command==='reveal_event')return {raw:'token=private',fields:{token:'private'}}
      if(command==='list_presets')return ['nginx_access','log4j','csv']
      if(command==='list_rule_templates')return templates
      if(command==='save_rule_template')templates=[args.template]
      if(command==='delete_rule_template')templates=[]
      if(command==='privacy_config')return args.config||{email:false,custom_keys:[],custom_patterns:[]}
      if(command==='prepare_export')return {version:1,total:2,first:rows[0]}
      if(command==='search'&&(args.query.analysis||args.query.cluster))reports.add(args.token)
      if(command==='poll_query'&&!reports.has(args.token))return {summary:{count:rows.length,errors:[]}}
      if(command==='poll_query')return {summary:{events:2,count:0,errors:[],stats:{total:0},groups:[]}}
      if(command==='cluster_page')return []
      if(command==='query_page')return {rows:reports.has(args.token)?[]:rows}
    }}}
  },empty)
  await page.goto(server.resolvedUrls.local[0])
}
const last=(page,command)=>page.evaluate(command=>window.calls.filter(call=>call.command===command).at(-1)?.args,command)
async function narrow(page){
  await page.setViewportSize({width:440,height:600})
  await expect.poll(()=>page.evaluate(()=>[document.documentElement,...document.querySelectorAll('main,dialog[open],dialog[open] .editor,.details')].every(node=>node.scrollWidth<=node.clientWidth))).toBe(true)
}

test('粘贴入口和快捷粘贴，输入框不会触发导入',async({page})=>{
  await start(page,true)
  await narrow(page)
  await page.getByText('粘贴日志',{exact:true}).click()
  await page.getByLabel('来源名称').fill('sample.log')
  await page.getByLabel('日志内容').fill('INFO demo')
  await page.getByText('打开粘贴内容').click()
  await expect(page.locator('.event')).toHaveCount(2)
  expect(await last(page,'paste_log')).toEqual({title:'sample.log',content:'INFO demo'})
  await page.evaluate(()=>{
    const clipboardData=new DataTransfer()
    clipboardData.setData('text/plain','INFO from clipboard')
    for(const node of [document.querySelector('main input'),document.body]){
      node.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}))
    }
  })
  await expect.poll(()=>last(page,'paste_log')).toEqual({title:null,content:'INFO from clipboard'})
  await sources(page)
  await expect(page.locator('.library-source')).toHaveCount(2)
  await expect(page.locator('.library-title small')).toContainText('2')
})

test('实时跟随排除临时来源，混合工作区只列出可跟随文件',async({page})=>{
  await start(page)
  await page.getByTitle('实时跟随').click()
  await expect(page.locator('dialog article')).toHaveText(['demo.log'])
  await page.keyboard.press('Escape')
  await sources(page)
  await page.locator('.library-add .menu-trigger').click()
  await page.locator('.library-add').getByText('粘贴日志',{exact:true}).click()
  await page.getByLabel('日志内容').fill('INFO demo')
  await page.getByText('打开粘贴内容').click()
  await expect(page.getByTitle('实时跟随')).toBeDisabled()
  await sources(page)
  const pasted=page.locator('.library-source').filter({hasText:'粘贴日志'})
  await expect(pasted.getByLabel('仅跟新增')).toHaveCount(0)
  await expect(pasted.getByLabel('从头跟随')).toHaveCount(0)
  const regular=page.locator('.library-source:not(.current)')
  await regular.hover()
  await expect(regular.getByLabel('仅跟新增')).toBeVisible()
})

test('ANSI 安全渲染，单条揭盲随选择和关闭复位',async({page})=>{
  await start(page)
  await narrow(page)
  await menu(page,'view','原文')
  await expect(page.locator('.event .ansi-31.ansi-bold.ansi-44')).toHaveText('ERROR')
  await page.locator('.event').first().click()
  await page.locator('.details .tabs').getByText('原文').click()
  await expect(page.locator('.details .ansi-31')).toHaveText('ERROR')
  await expect(page.locator('.details img')).toHaveCount(0)
  await page.getByText('显示原值').click()
  await expect(page.locator('.content pre')).toHaveText('token=private')
  await page.getByText('字段',{exact:true}).click()
  await expect(page.locator('.details dd')).toHaveText('private')
  await page.getByText('恢复脱敏').click()
  await expect(page.locator('.details dd')).toHaveText('••••')
  await page.getByText('显示原值').click()
  await page.setViewportSize({width:1240,height:800})
  await page.locator('.event').last().click()
  await expect(page.getByText('显示原值')).toBeVisible()
  await page.getByText('显示原值').click()
  await page.getByTitle('关闭详情 (Esc)').click()
  await page.locator('.event').last().click()
  await expect(page.locator('.details')).not.toContainText('private')
  await narrow(page)
})

test('预设、规则模板 JSON 和全局脱敏设置',async({page})=>{
  await start(page)
  await sources(page);await page.locator('.library-source').first().hover();await page.getByTitle('解析规则').first().click()
  await page.getByLabel('内置格式预设').selectOption('nginx_access')
  await page.locator('dialog').getByLabel('编码').selectOption('big5')
  await page.getByText('全局规则模板',{exact:true}).click()
  await page.getByLabel('模板名称').fill('web')
  await page.getByLabel('文件匹配').fill('nginx-*.log')
  await page.getByText('保存为全局模板').click()
  await expect(page.getByText('套用模板')).toBeEnabled()
  await page.getByText('导出 JSON').click()
  expect(JSON.parse(await page.getByLabel('模板 JSON').inputValue()).rule.encoding).toBe('big5')
  await page.getByText('删除模板').click()
  await expect(page.getByText('套用模板')).toBeDisabled()
  await page.getByText('导入 JSON').click()
  await page.getByText('套用模板').click()
  await narrow(page)
  await page.keyboard.press('Escape')
  await page.locator('.library-source .library-open').first().click()
  await menu(page,'more','导出与存储')
  await page.getByText('脱敏设置',{exact:true}).click()
  await page.getByLabel('邮箱').check()
  await page.getByLabel('自定义字段').fill('account,phone2')
  await page.getByLabel('自定义正则').fill('ticket-\\d+')
  await page.getByText('应用脱敏设置').click()
  expect((await last(page,'privacy_config')).config).toMatchObject({email:true,custom_keys:['account','phone2'],custom_patterns:['ticket-\\d+']})
  await narrow(page)
})

test('聚类范围、相似度和路径归并控制查询',async({page})=>{
  await start(page)
  await menu(page,'analysis')
  await page.locator('.analysis-menu').getByText('异常聚类',{exact:true}).click()
  await page.getByLabel('聚类范围').click()
  await page.getByRole('option',{name:'当前筛选全部日志'}).click()
  await page.getByRole('slider').press('ArrowRight')
  await expect.poll(async()=>(await last(page,'search'))?.query.cluster).toEqual({scope:'all',normalize:true,similarity:0.55})
  await page.keyboard.press('Escape')
  await menu(page,'analysis')
  await page.locator('.analysis-menu').getByText('调用分析',{exact:true}).click()
  await page.getByText('HTTP 接口',{exact:true}).click()
  await expect(page.getByLabel('归并路径参数')).toBeChecked()
  await page.getByLabel('归并路径参数').uncheck()
  await expect.poll(async()=>(await last(page,'search'))?.query.analysis?.normalize_route).toBe(false)
  await narrow(page)
})
