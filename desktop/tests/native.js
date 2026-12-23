(async () => {
  const invoke = window.__TAURI__.core.invoke
  const $ = s => document.querySelector(s)
  const all = s => [...document.querySelectorAll(s)]
  const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms))
  const check = (condition,reason) => {if(!condition) throw Error(reason)}
  async function until(fn) {
    const start=performance.now()
    while(!(await fn())){
      if(performance.now()-start>6000) throw Error('timeout '+fn+' '+document.body.innerText.slice(0,250))
      await sleep(10)
    }
  }
  const results=[]
  window.addEventListener('error',event=>results.push(String(event.error||event.message)))
  window.addEventListener('unhandledrejection',event=>results.push(String(event.reason)))
  try {
    await until(()=>$('.event'))
    const state = async () => (await invoke('status')).files[0]
    if((await state()).live){
      if($('.event').textContent.includes('HL-SOAK')){
        const delays=[]
        let last=0
        while(true){
          const line=$('.event:last-child')?.textContent||''
          const match=/HL-SOAK (\d+) (\d+)/.exec(line)
          if(match&&Number(match[1])!==last){
            last=Number(match[1])
            if(last<=18000000)delays.push(Date.now()-Number(match[2]))
          }
          if(line.includes('tail-marker'))break
          await sleep(60)
        }
        const snapshot=await state()
        delays.sort((left,right)=>left-right)
        check(last===snapshot.live.received,'last sequence')
        check(snapshot.live.retained+snapshot.live.evicted===last,'live accounting')
        await invoke('report',{result:JSON.stringify({last,samples:delays.length,p95:delays[Math.floor(delays.length*.95)]}),code:0})
        return
      }
      await until(()=>$('.live-bar')&&$('.event:last-child').innerText.includes('tail-marker'))
      const current=await state()
      check(current.live.received===1001,'pipe count')
      check(current.live.ended,'pipe EOF')
      results.push('pipe OK')
    }else if((await state()).rule.format==='xml'){
      await until(()=>all('.event').length===2)
      $('.event').click()
      await until(()=>$('.content pre')?.textContent.includes('延迟 > 2s'))
      results.push('XML OK')
    }else if((await state()).size<1e9){
      await until(()=>all('.event').length===6&&$('.tabs .push').textContent==='时间顺序')
      const key = $('.event:nth-child(4)').dataset.key
      $('.event:nth-child(4)').click()
      await until(()=>$('.content pre'))
      const raw=$('.content pre').innerText
      check(raw.includes('\n    FROM reports WHERE id=42'),'D1')
      for(const button of all('main>.tabs button').slice(0,3)){
        button.click()
        await sleep(100)
        check($('.event.selected')?.dataset.key===key&&$('.content pre').innerText===raw,'selection')
      }
      $('.details .tabs button:last-child').click()
      await until(()=>all('.near').length===3)
      $('main>header .push button').click()
      await sleep(80)
      check($('.event.selected').dataset.key===key,'theme')
      $('main>header .push button').click()
      document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))
      await until(()=>!$('.details')&&document.activeElement.dataset.key===key)
      $('button[title="解析规则"]').click()
      await until(()=>all('dialog article').length===3)
      results.push('A07 OK')
      $('dialog header button').click()
      await until(()=>$('.bars')&&!$('dialog'))
      const count=number=>until(()=>!$('.query-state')&&all('.event').length===number)
      const facet=async value=>{
        if(!$('.filter-menu')){
          $('.filter-toggle').click()
          await until(()=>$('.advanced'))
          $('.facets-toggle').click()
        }
        await until(()=>all('.filter-menu .facet span').some(span=>span.textContent===value))
        all('.filter-menu .facet span').find(span=>span.textContent===value).click()
      }
      await facet('report')
      await count(3)
      await facet('WARN')
      await count(1)
      await facet('ERROR')
      await count(2)
      $('button[title="排除 404"]').click()
      await count(1)
      check($('.event .ERROR'),'exclude 404')
      $('.filter-toggle').click()
      $('.query-tags button:last-child').click()
      await count(6)
      $('main>.tabs button').click()
      await until(()=>$('.head .duration'))
      $('.head .duration').click()
      await until(()=>$('.event .duration')?.textContent==='5000 ms')
      const input=$('input[type=search]')
      const type=value=>{
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value)
        input.dispatchEvent(new Event('input',{bubbles:true}))
      }
      type('FROM reports WHERE id=42')
      await sleep(50)
      $('.search button[type=submit]').click()
      await count(1)
      $('.event').click()
      await until(()=>$('.content mark')?.textContent==='FROM reports WHERE id=42')
      results.push('A04 A05 A06 OK')
      $('.query-tags button:last-child').click()
      await count(6)
      await until(()=>$('button[title="调用分析"]:enabled'))
      $('button[title="调用分析"]').click()
      await until(()=>all('.analysis .rank').length===3)
      check($('.analysis .rank').innerText.includes('4,200 ms'),'SQL ranking')
      $('.analysis .tabs button:nth-child(2)').click()
      await until(()=>$('.analysis .rank')?.innerText.includes('5,000 ms'))
      $('.analysis .rank').click()
      await until(()=>$('.analysis .proof .btn'))
      $('.analysis .proof .btn').click()
      await until(()=>all('.trace-row').length===3)
      check($('.analysis').innerText.includes('84.0%'),'duration ratio')
      $('button[title="返回分析"]').click()
      await until(()=>$('.analysis .rank[aria-expanded=true]'))
      $('button[title="关闭分析"]').click()
      await facet('ERROR')
      await count(1)
      $('.filter-toggle').click()
      $('.event').click()
      await until(()=>$('button[title="同请求"]'))
      $('button[title="同请求"]').click()
      await until(()=>all('.trace-row').length===3)
      $('.trace-row').click()
      await until(()=>$('.proof button.btn'))
      $('.proof button.btn').click()
      await until(()=>$('.evidence .selected'))
      check($('.evidence .selected').textContent.includes('A002'),'source proof')
      $('dialog.tools header button').click()
      await until(()=>!$('.evidence')&&all('.trace-row').length===3)
      $('button[title="关闭分析"]').click()
      await until(()=>!$('.analysis')&&all('.event').length===1&&$('.event.selected .ERROR'))
      results.push('A09 A10 A12 OK')
      $('button[title="导出与存储"]').click()
      await until(()=>$('dialog.export pre')?.textContent.includes('A002'))
      check($('dialog.export h3').textContent.includes('1 条'),'selected preview')
      $('dialog.export input[type=checkbox]').click()
      await until(()=>$('dialog.export .primary').textContent==='导出原值 1 条')
      const scope=$('dialog.export select')
      scope.value='all'
      scope.dispatchEvent(new Event('change',{bubbles:true}))
      await until(()=>$('dialog.export .primary:enabled')?.textContent==='脱敏导出 1 条')
      check($('dialog.export h3').textContent.includes('1 条'),'filtered preview')
      $('dialog.export .storage button').click()
      await until(()=>$('dialog.tools[aria-label="请确认"] .primary'))
      $('dialog.tools[aria-label="请确认"] .primary').click()
      await until(async()=>!$('dialog')&&all('.event').length===6&&(await invoke('storage')).queries===0)
      results.push('A16 preview OK')
    } else {
      for(let i=0;i<3;i++){
        const file=await state()
        if(i)await invoke('change',{id:file.id,action:'reload'})
        await until(async()=> (await state()).running&&all('.event').length===64&&$('button[title="取消索引"]'))
        all('main>.tabs button')[i].click()
        await sleep(300)
        const list=$('.list'), frames=[]
        const range=list.scrollHeight-list.clientHeight
        check(range>0,'scroll')
        let hidden=document.hidden
        const visibility=()=>{hidden ||= document.hidden}
        document.addEventListener('visibilitychange',visibility)
        const start=performance.now()
        let last=start
        await new Promise(resolve=>{
          function frame(){
            const now=performance.now()
            frames.push(now-last)
            last=now
            list.scrollTop=range*(1-Math.cos((now-start)/430))/2
            if(now-start>=60000)resolve()
            else requestAnimationFrame(frame)
          }
          requestAnimationFrame(frame)
        })
        document.removeEventListener('visibilitychange',visibility)
        const elapsed=performance.now()-start
        frames.sort((a,b)=>a-b)
        const progress=await state()
        check(frames.length>=100,'too few frames')
        if(progress.done){
          await invoke('change',{id:file.id,action:'reload'})
          await until(async()=> (await state()).running&&$('button[title="取消索引"]'))
        }
        const active=await state()
        check(active.running,'no active scan')
        const t=performance.now()
        $('button[title="取消索引"]').click()
        await until(async()=>!(await state()).running)
        const stopped=performance.now()-t
        await until(()=>$('.source small').innerText.includes('已取消'))
        results.push({mode:i,bytes:progress.read,events:progress.count,frames:frames.length,elapsed,hidden,
          p50:frames[Math.ceil(frames.length*.5)-1],p95:frames[Math.ceil(frames.length*.95)-1],
          max:frames.at(-1),restarted:progress.done,cancelAt:active.read,stopped,feedback:performance.now()-t})
      }
    }
    await invoke('report',{result:JSON.stringify(results),code:0})
  }catch(e){await invoke('report',{result:JSON.stringify(results)+' '+String(e),code:1})}
})()
