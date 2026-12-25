export const levels = ["INFO", "WARN", "ERROR", "DEBUG"];
export const demoFiles = ["gateway.json", "application.log", "mysql-slow.log", "worker.log", "System.evtx"];
export const base = new Date(2026, 11, 22, 11).getTime();
export const formatNumber = n => n.toLocaleString('en-US');
const pad = (v,n=2) => String(v).padStart(n,'0');
export function time(ms, full=true) {
  const d = new Date(ms);
  return pad(d.getHours())+':'+pad(d.getMinutes())+(full?':'+pad(d.getSeconds())+'.'+pad(d.getMilliseconds(),3):'');
}
export function date(ms) {
  const d=new Date(ms);
  return [d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-');
}
export const duration = v => v == null ? '—' : v.toLocaleString('en-US',{useGrouping:false,maximumFractionDigits:3}) + ' ms';

const templates = [
  [0,'INFO','api-gateway','GET /api/v1/users/profile  200 OK',32],
  [1,'ERROR','order-service','订单查询超时，等待数据库响应超过 5s',5000,'http','GET /api/v1/orders/4821',504],
  [2,'WARN','mysql','SELECT * FROM orders WHERE user_id = 10086',4280,'sql'],
  [1,'INFO','auth-service','用户登录成功，user_id=10086',18],
  [0,'INFO','api-gateway','POST /api/v1/payments  200 OK',126],
  [3,'DEBUG','cache-worker','缓存命中  key=product:detail:2031',2],
  [1,'INFO','order-service','订单创建成功，order_id=ORD20261222036',87],
  [1,'WARN','payment-service','支付渠道响应缓慢，正在重试 (1/3)',1532,'http','POST /api/v1/payments/verify',200],
  [0,'INFO','api-gateway','GET /api/v1/products?page=1  200 OK',46],
  [4,'ERROR','Windows','服务意外终止，事件 ID 7031',null],
  [2,'INFO','mysql','UPDATE inventory SET stock = stock - 1 WHERE id = 92',24,'sql'],
  [1,'INFO','auth-service','访问令牌刷新成功，session_id=ad29f3',12],
  [3,'DEBUG','task-worker','队列任务已完成  queue=notifications',9],
  [0,'INFO','api-gateway','GET /api/v1/orders/4821  200 OK',64],
  [2,'INFO','mysql','SELECT id, name FROM users WHERE active = 1',8,'sql'],
  [0,'ERROR','api-gateway','POST /api/v1/checkout  502 Bad Gateway',2714],
  [1,'INFO','order-service','开始查询订单，user_id=10086',null],
  [3,'INFO','task-worker','同步商品库存完成，共更新 128 条记录',84],
  [2,'WARN','mysql','SELECT COUNT(*) FROM audit_logs WHERE status = 1',951,'sql'],
  [0,'INFO','api-gateway','GET /api/v1/search?q=books  200 OK',49],
  [4,'INFO','Windows','Windows 事件日志服务已启动，事件 ID 6005',null],
  [3,'WARN','cache-worker','连接池可用连接数不足，剩余 3 个',null],
  [1,'ERROR','auth-service','身份验证失败，访问令牌已过期',12],
  [1,'DEBUG','order-service','读取订单详情缓存，key=order:4821',3],
];
let seed=127;
const random = () => (seed=seed*16807%2147483647)/2147483647;
const traceId = () => Math.floor(random()*4294967296).toString(16).padStart(8,'0');
function sample(idx,ts,trace,id,first=false) {
  const [file,level,service,message,ms,kind,route,status] = templates[idx];
  const url = file===0 ? message.split('  ')[0] : route;
  return {id,ts,trace,file:demoFiles[file],level,service,message,kind:url?'http':kind,
    route:url,status:file===0 ? parseInt(message.split('  ')[1]) : status,
    ms:ms==null || first ? ms : Math.round(ms*(.2+random()*.79))};
}
const offsets=[113,293,465,721,1148,1356,1612,1849,2117,2312,2817,3058,3392,3814,4351,4906,5293,5803,6121,6528];
const first = offsets.map((offset,i)=>sample(i,base-offset,[1,2,16].includes(i)?'a7f3b2c1':traceId(),i,true));
const jobs=[
  ['order-service','GET /api/v1/orders','订单查询超时','SELECT * FROM orders WHERE user_id = '],
  ['payment-service','POST /api/v1/payments','支付状态写入超时',"UPDATE payments SET status = 'paid' WHERE id = "],
  ['auth-service','GET /api/v1/users','用户资料加载超时','SELECT id, name FROM users WHERE org_id = '],
  ['stock-service','PUT /api/v1/stock','库存锁定超时','UPDATE inventory SET stock = stock - 1 WHERE id = '],
  ['report-service','GET /api/v1/reports','报表生成超时','SELECT SUM(amount) FROM sales WHERE store_id = '],
];
const rows=[...first];
const bell = (t,p,w)=>Math.exp(-(((t-p)/w)**2));
for (let m=0;m<120;m++) {
  const surge=bell(m,82,4)+.52*bell(m,54,2.5)+.28*bell(m,18,2.3);
  const count=Math.round((90+38*Math.sin(m/5)+160*bell(m,20,6)+155*bell(m,46,7)+175*bell(m,66,10)+135*bell(m,104,6)+360*surge)*(0.63+random()*.63));
  for(let j=0;j<count;j++){
    const ts=base-7200000+m*60000+Math.floor(random()*(m===119?53000:60000));
    const r=random();
    if(r<.009+surge*.078){
      const tid=traceId();
      const [service,path,desc,sql]=jobs[parseInt(tid.slice(-3),16)%jobs.length];
      const key=parseInt(tid.slice(0,4),16);
      const ms=1800+key%3180;
      const dbms=Math.round(ms*(.48+(key%43)/100));
      const route=path+'/'+key;
      const stamp=t=>Math.max(base-7200000,t);
      rows.push({...sample(1,ts,tid,rows.length,true),service,route,ms,message:desc+'，请求返回 504'});
      rows.push({...sample(2,stamp(ts-100),tid,rows.length,true),ms:dbms,message:sql+key});
      rows.push({...sample(16,stamp(ts-ms),tid,rows.length,true),service,message:'发起请求  '+route});
    } else {
      const pool=r<.029+surge*.16 ? [9,15,22] : r<.115+surge*.30 ? [7,18,21] :
        [0,3,4,5,6,8,10,11,12,13,14,17,19,20,23,4,0,8,14,3,19,6,11,17];
      rows.push(sample(pool[Math.floor(random()*pool.length)],ts,traceId(),rows.length));
    }
  }
}
export const demo = rows.sort((a,b)=>b.ts-a.ts);
const positions={};
for (const row of [...demo].reverse()) row.line=positions[row.file]=(positions[row.file]||0)+1;
export function liveRow(i) {
  const row=sample([0,3,7,10,5,15,6,19,21,4,18,22][i%12],base+i*1400,traceId(),-i);
  row.line=++positions[row.file];
  return row;
}
export function raw(row) {
  if(row.raw) return row.raw;
  if(row.file===demoFiles[0]) return JSON.stringify({timestamp:date(row.ts)+' '+time(row.ts),level:row.level,service:row.service,trace_id:row.trace,request:row.route,status:row.status,duration_ms:row.ms});
  if(row.file===demoFiles[4]) return '<Event><System><TimeCreated SystemTime="'+date(row.ts)+'T'+time(row.ts)+'"/><EventID>'+row.message.slice(-4)+'</EventID></System><EventData>'+row.message+'</EventData></Event>';
  return [date(row.ts),time(row.ts),row.level,'['+row.service+']','trace_id='+row.trace,row.route,row.message,row.ms!=null?'cost='+row.ms+'ms':''].filter(Boolean).join(' ');
}
export function readText(name,text) {
  const lines=text.split(/\r?\n/);
  let entries;
  try {const obj=JSON.parse(text);entries=(Array.isArray(obj)?obj:[obj]).map(x=>JSON.stringify(x));}
  catch {entries=lines;}
  return entries.flatMap((raw,i)=>{
    if(!raw.trim())return [];
    let obj={};
    try {obj=JSON.parse(raw)||{};}catch{}
    const message=String(obj.message??obj.msg??obj.sql??raw);
    const stamp=obj.timestamp??obj.ts??obj.time??raw.match(/\d{4}-\d\d-\d\d[ T][\d:.]+Z?/)?.[0];
    const t=typeof stamp==='number'?stamp*(stamp<1e11?1000:1):Date.parse(stamp);
    const num=String(obj.duration_ms??obj.elapsed??raw.match(/(?:cost|elapsed|duration|took)[=: ]+([\d.]+\s*(?:ms|us|s))/i)?.[1]??'').match(/^([\d.]+)\s*(ms|us|s)?$/);
    const ms=num&&(num[2]||obj.duration_ms!=null)?+num[1]*({us:.001,s:1000}[num[2]]||1):null;
    const route=obj.route??message.match(/(?:GET|POST|DELETE|PUT|PATCH) \/\S+/)?.[0];
    const level=String(obj.level||raw.match(/\b(INFO|WARN|ERROR|DEBUG)\b/i)?.[0]||'UNKNOWN').toUpperCase();
    const diagnostics=['method','statusCode','status_code','code','errorCode','error_code','exceptionType','exception_type']
      .filter(key=>obj[key]!=null).map(key=>`${key}=${obj[key]}`);
    if(!obj.route&&obj.path)diagnostics.push(`path=${obj.path}`);
    return [{file:name,raw,line:i+1,id:name+'/'+i,ts:isNaN(t)?null:t,level,service:obj.service||name.split('.')[0],
      ...(diagnostics.length?{diagnostics}:{}),
      trace:obj.trace_id||obj.traceId||raw.match(/trace_?id[=: ]+([\w-]+)/i)?.[1],message,ms,route,status:obj.status,
      kind:route?'http':obj.sql||/\b(SELECT|UPDATE|INSERT INTO|DELETE FROM)\b/i.test(message)?'sql':obj.kind}];
  });
}
