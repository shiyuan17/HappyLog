export const sources=['gateway.jsonl','report.log','mysql-slow.log','worker.log']
export const services=['api-gateway','report-api','mysql','worker']
export const steps=['解析参数','鉴权校验','查询报表','序列化响应']
export const traces=[
  {trace:'a7f3c2b1',costs:[12,18,4970,null],status:504,order:'ORD-8421'},
  {trace:'0c4123b2',costs:[10,15,54,7],status:200,order:'ORD-8403'},
  {trace:'e5b846d0',costs:[8,17,1260,12],status:200,order:'ORD-8411'}
]
export const total=request=>request.costs.reduce((sum,cost)=>sum+cost,0)
export const clock=ms=>new Date(ms).toISOString().slice(11,23)
export const number=value=>value.toLocaleString('en-US')
const end=11*3600000
const start=end-3600000
export const bucket=row=>Math.max(0,Math.min(119,Math.floor((row.time-start)/30000)))
export const tick=index=>clock(start+index*30000).slice(0,8)
export const sql=row=>row.source===2
export const slow=row=>row.cost>=(sql(row)?500:1000)
export const signature=row=>row.msg.replace(/\b\d{4,}\b/g,'?').replace(/ORD-\d+/g,'ORD-?')
export const raw=row=>row.raw||(row.source===0?JSON.stringify({time:clock(row.time),level:row.level,service:row.service,trace:row.trace,msg:row.msg,duration_ms:row.cost}):[clock(row.time),row.level,row.service,'trace='+row.trace,row.msg,row.cost!=null?'took='+row.cost+'ms':''].join(' ').trim())
let seed=228
function rand(){
  seed=(1664525*seed+1013904223)>>>0
  return seed/4294967296
}
function entry(time,level,source,trace,msg,cost=null){
  return {time,level,source,trace,msg,cost,service:services[source]}
}
const records=[]
const routine=[
  [0,'GET /api/v1/users/me   200 OK'],[1,'报表任务已加入队列  job=9341'],
  [2,'SELECT id, name FROM users WHERE id = 10086'],[3,'批量同步完成，已处理 128 条记录'],
  [0,'POST /api/v1/orders   201 Created'],[3,'定时任务执行完成  sync_inventory'],
  [1,'命中缓存  key=report:monthly'],[2,'UPDATE orders SET status = 1 WHERE id = 8423'],
  [0,'GET /api/v1/reports   200 OK'],[1,'请求参数校验通过  tenant=ACME']
]
for(let index=0;index<120;index++){
  const peak=Math.exp(-Math.pow((index-76)/4,2))
  const size=Math.round(40+rand()*54+28*Math.sin(index*.24)**2+peak*133)
  for(let order=0;order<size;order++){
    const time=start+index*30000+Math.floor(rand()*30000)
    if(time>end-20000)continue
    const trace=Math.floor((1+rand())*0xffffffff).toString(16).slice(1)
    const [source,msg]=routine[Math.floor(rand()*routine.length)]
    const value=rand()
    if(value<0.009+peak*.34)records.push(entry(time,'ERROR',1,trace,'连接池获取连接超时  pool=report',3000))
    else if(value<.055+peak*.48)records.push(entry(time,'WARN',2,trace,'SELECT * FROM reports WHERE dept_id = '+Math.floor(rand()*3000),530+Math.round(rand()*1550)))
    else records.push(entry(time,'INFO',source,trace,msg,Math.ceil(rand()*116)))
  }
}
traces.forEach((request,index)=>{
  const finish=end-[2540,15430,8490][index]
  let at=finish-total(request)
  const {trace,status,order}=request
  records.push(entry(at,'INFO',0,trace,'接收请求  GET /api/v1/reports  '+order))
  request.costs.forEach((cost,step)=>{
    if(cost===null)return
    at+=cost
    records.push(entry(at,cost>500?'WARN':'INFO',step===2?2:1,trace,step===2?'SELECT total FROM reports WHERE order_id = '+order.slice(4):steps[step]+'完成  '+order,cost))
  })
  records.push(entry(finish,status===504?'ERROR':'INFO',0,trace,'GET /api/v1/reports   '+(status===504?'504 Gateway Timeout':'200 OK'),total(request)))
})
records.push(
 entry(end-183,'INFO',0,'1f046c92','GET /api/v1/users/me   200 OK',32),
 entry(end-965,'INFO',3,'77dd21ac','消息已投递  topic=order.created',6),
 entry(end-3190,'INFO',1,'c043ba6f','报表缓存已更新  tenant=ACME',24),
 entry(end-4329,'INFO',2,'df34a970','UPDATE orders SET status = 1 WHERE id = 8423',16),
 entry(end-5750,'INFO',0,'277cb1ad','POST /api/v1/orders   201 Created',108),
 entry(end-6790,'ERROR',3,'1786f4c3','连接池获取连接超时  pool=report',3000)
)
export function assignIds(rows){
  const counters={}
  return rows.sort((left,right)=>left.time-right.time).map((row,index)=>{
    counters[row.source]=(counters[row.source]||0)+1
    return {...row,id:index,line:counters[row.source]}
  }).reverse()
}
export const demo=assignIds(records)
