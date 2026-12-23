import { chromium } from '@playwright/test'
import { preview } from 'vite'
const server = await preview({ root: process.cwd(), preview: { host: '127.0.0.1', port: 0 } })
const browser = await chromium.launch({headless:true})
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
page.on('pageerror', error => console.log('PAGEERROR', error.stack || error.message))
page.on('console', message => { if(message.type()==='error') console.log('CONSOLE', message.text()) })
await page.addInitScript(() => {
  const files=[{id:1,name:'app.log',path:'/demo/app.log',encoding:'UTF-8',size:3000000,count:5212,done:true,cached:true}]
  const rows=[{id:1,line:1,end:1,raw:'DEBUG sample',message:'DEBUG sample',level:'DEBUG',time:'10:00:00',stamp:1780000000000000,fields:{}}]
  let query={}
  window.__TAURI__={core:{invoke:async(command,args)=>{
    if(command==='status') return {files,warnings:[]}
    if(command==='view') return rows
    if(command==='search'){query=args.query;return}
    if(command==='poll_query') {
      const levels=query.include?.level?.length?query.include.level:['DEBUG','INFO']
      return {summary:{count:levels.includes('DEBUG')?5056:5212,levelTotal:5212,levels:{DEBUG:5056,INFO:156},facets:{level:[['DEBUG',5056],['INFO',156]]},bins:[{DEBUG:1}],origin:1,width:1,missing:0,errors:[],columns:{service:true,trace:true,duration:true}}}
    }
    if(command==='query_page') return {rows}
    if(command==='cancel_query') return
  }}}
})
await page.goto(server.resolvedUrls.local[0])
await page.waitForTimeout(500)
const strip=page.locator('.level-strip')
console.log('initial strip', await strip.count(), await strip.innerText().catch(()=>''))
await strip.getByText('DEBUG', {exact:true}).click()
await page.waitForTimeout(300)
console.log('after debug', await strip.innerText().catch(()=>''))
await strip.getByText(/^全部/).click()
await page.waitForTimeout(300)
console.log('after all', await strip.innerText().catch(()=>''))
await strip.getByText('DEBUG', {exact:true}).click()
await page.waitForTimeout(500)
console.log('after debug again', (await page.locator('body').innerText()).slice(0,400))
await browser.close(); await server.close()
