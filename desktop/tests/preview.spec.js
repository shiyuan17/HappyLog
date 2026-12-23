import {test,expect} from '@playwright/test'
import {preview} from 'vite'

let server
test.beforeAll(async()=>{server=await preview({preview:{host:'127.0.0.1',port:0}})})
test.afterAll(async()=>{await server.close()})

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
  await expect(page.locator('.content pre[data-format="json"]')).toContainText('"level": "INFO"')
  await page.getByText('字段',{exact:true}).click()
  await page.getByTitle('包含 service').click()
  await expect(page.locator('.details')).toBeVisible()
  await expect(page.locator('.query-tags')).toContainText('服务 · api')
  await page.getByTitle('包含 message').click()
  await expect(page.locator('.details')).toBeVisible()
  await expect(page.locator('.query-tags')).toContainText('消息 · hello')
})
