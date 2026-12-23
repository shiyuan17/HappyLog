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
  try {
    await until(()=>$('.event'))
    const state = async () => (await invoke('status')).files[0]
    if((await state()).size<1e9){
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
