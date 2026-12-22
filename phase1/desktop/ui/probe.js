const invoke = window.__TAURI__.core.invoke;
const el = id => document.getElementById(id);
const frame = () => new Promise(requestAnimationFrame);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const main = document.querySelector("main");
const list = el("rows");
let total = 0;
function append(rows) {
  const fragment = document.createDocumentFragment();
  for (const text of rows) {
    const line = document.createElement("div");
    const n = document.createElement("span");
    n.textContent = ++total;
    if (text.includes("ERROR")) line.className = "error";
    line.append(n, document.createTextNode(text));
    fragment.append(line);
  }
  list.append(fragment);
}
async function sample() {
  const t0 = performance.now();
  const {count,seconds} = await invoke("start");
  const metrics = {files:count};
  if (!count) {
    el("source").textContent="标准输入";
    el("stop").hidden = true;
    el("state").textContent="等待输入";
    metrics.updates=0;
    for (;;) {
      const {live,done} = await invoke("status");
      if (live) {
        list.replaceChildren();
        total=live.seen-live.rows.length;
        append(live.rows);
        main.scrollTop=main.scrollHeight;
        el("state").textContent="已接收 "+total+" 条";
        await frame();
        await frame();
        metrics.first_ms ??= performance.now()-t0;
        metrics.updates++;
        if (!done && !metrics.before_eof) {
          await invoke("painted",{through:total});
          metrics.before_eof=true;
        }
      }
      if (done) {
        metrics.rendered_through=total;
        return {...metrics,...done};
      }
      await wait(30);
    }
  }
  el("source").textContent=count+" 个文件 · 原文";
  el("state").textContent="后台扫描中";
  append(await invoke("page"));
  await frame();
  const begin = await frame();
  metrics.first_ms = performance.now()-t0;
  const intervals = [];
  let prev=begin, interrupt;
  el("stop").onclick = () => { interrupt ??= performance.now(); };
  let trim=0;
  let pending;
  while (!interrupt && (performance.now()-begin<seconds*1000 || intervals.length<100)) {
    const now = await frame();
    intervals.push(now-prev);
    prev=now;
    main.scrollTop+=12;
    const remaining = main.scrollHeight-main.scrollTop-main.clientHeight;
    if (!pending && remaining<850) pending=invoke("page");
    if (remaining<450) {
      const oldRows=list.childElementCount;
      append(await pending);
      pending=undefined;
      // Keep at most two pages mounted, preserving the visible scroll anchor.
      if (trim) {
        const pos=main.scrollTop;
        for (let i=0;i<trim;i++) list.firstChild.remove();
        main.scrollTop=pos-trim*30;
      }
      trim=oldRows-trim;
    }
    if (intervals.length%30===0) {
      const {bytes,done}=await invoke("status");
      if (done) throw Error(done.error || "扫描提前结束");
      el("detail").textContent=(bytes/1e9).toFixed(2)+" GB 已扫描 · "+(now-begin).toFixed(1)+" s";
    }
  }
  const cancelTime = interrupt ?? performance.now();
  await invoke("cancel");
  el("state").textContent="正在取消";
  await frame();
  await frame();
  metrics.cancel_ack_ms=performance.now()-cancelTime;
  intervals.sort((a,b)=>a-b);
  Object.assign(metrics,{elapsed_ms:prev-begin,frames:intervals.length,loaded_rows:total,
    frame_p95_ms:intervals[Math.ceil(intervals.length*.95)-1],frame_max_ms:intervals.at(-1)});
  for (;;) {
    const {done}=await invoke("status");
    if (done) return {...metrics,...done};
    await wait(10);
  }
}
sample().catch(error=>({error:String(error)})).then(metrics=>invoke("finish",{metrics}));
