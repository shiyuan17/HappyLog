export const files = ['gateway.jsonl', 'services.jsonl', 'database.log']
export const date = '2026-09-05'
export const clock = value => new Date(value).toISOString().slice(11, 23)
export const number = value => value.toLocaleString('en-US')
export const elapsed = value => value == null ? '—' : number(value) + ' ms'
export const slow = row => !!row.method && row.ms >= 1000
export const error = row => row.level === 'ERROR'
export const modes = {http: '表格 · HTTP', general: '表格 · 通用', raw: '原文', kv: '键值'}
export const labels = {
  time: '时间', service: '服务', level: '级别', request: '请求', message: '消息', method: '方法',
  path: '路径', status: '状态码', ms: '耗时', ip: '客户端 IP', size: '大小', trace: 'Trace ID',
  'user.id': '用户 ID', 'user.name': '用户名', source: '来源'
}
export const defaults = {
  http: ['time', 'service', 'request', 'status', 'ms'],
  general: ['time', 'level', 'service', 'message', 'ms']
}
export const valueOf = (row, key) => {
  if (key === 'request') return row.method ? row.method + ' ' + row.path : row.message
  if (key === 'source') return files[row.source]
  return key.startsWith('user.') ? row.user?.[key.slice(5)] : row[key]
}
export const display = (row, key) => {
  if (key === 'time') return clock(row.time)
  if (key === 'size') return row.size == null ? '—' : number(row.size) + ' B'
  if (key === 'ms') return elapsed(row.ms)
  return String(valueOf(row, key) ?? '—')
}
export const statusTone = code => code >= 500 ? 'danger' : code >= 400 ? 'warning' : ''
export const percentile = (values, fraction) => {
  const sorted = values.slice().sort((left, right) => left - right)
  return sorted[Math.ceil(fraction * values.length) - 1]
}
const seedRows = [
  ['orders',    'GET',   '/api/v1/orders/4821',             200, 36],
  ['catalog',   'GET',   '/api/v1/products?limit=20',       200, 72],
  ['auth',      'POST',  '/api/v1/auth/refresh',            200, 18],
  ['cart',      'PUT',   '/api/v1/cart/items/83',           204, 43],
  ['inventory', 'GET',   '/api/v1/stock/SKU-1042',          200, 25],
  ['orders',    'POST',  '/api/v1/orders',                  201, 162],
  ['accounts',  'GET',   '/api/v1/users/me',                200, 32],
  ['payment',   'POST',  '/api/v1/orders/4821/pay',         504, 1286],
  ['catalog',   'GET',   '/api/v1/products/8302',           200, 47],
  ['gateway',   'GET',   '/health',                         200, 4],
  ['cart',      'GET',   '/api/v1/cart',                    200, 21],
  ['orders',    'GET',   '/api/v1/orders/4822',             200, 69],
  ['accounts',  'PATCH', '/api/v1/users/1024/address',      200, 115],
  ['auth',      'POST',  '/api/v1/auth/session',            401, 12],
  ['catalog',   'GET',   '/api/v1/search?q=keyboard',       200, 228],
  ['orders',    'GET',   '/api/v1/orders/4821/status',      200, 58],
  ['shipping',  'POST',  '/api/v1/shipping/estimate',       200, 362],
  ['cart',      'DELETE','/api/v1/cart/items/83',           204, 28],
  ['payment',   'GET',   '/api/v1/payments/9341',           200, 94],
  ['inventory', 'POST',  '/api/v1/stock/reserve',           200, 157],
  ['orders',    'GET',   '/api/v1/orders?status=pending',   200, 82],
  ['catalog',   'GET',   '/api/v1/products/8304',           304, 16],
  ['accounts',  'GET',   '/api/v1/users/1024/preferences',  200, 52],
  ['payment',   'POST',  '/api/v1/refunds',                 502, 1034],
  ['shipping',  'GET',   '/api/v1/shipments/6489',          200, 153],
  ['catalog',   'GET',   '/api/v1/categories',              200, 88]
]
const offsets = [0, 42, 151, 217, 348, 581, 668, 793, 921, 1104, 1257, 1281, 1418, 1731]
let seed = 702
function random(limit) {
  seed = (1664525 * seed + 1013904223) >>> 0
  return Math.floor(seed / 4294967296 * limit)
}
const hex = () => random(4294967296).toString(16).padStart(8, '0')
const streams = files.map(() => [])
function append(source, fields) {
  const line = streams[source].length + 1
  const row = {...fields, source, line, id: source + ':' + line}
  const {time, level, service, trace, message, method, path, status, ms, size, ip, user, tags} = row
  row.json = {
    ts: `${date}T${clock(time)}+08:00`, level, service, message, trace_id: trace,
    method, path, status, duration_ms: ms, bytes: size, client_ip: ip, user, tags
  }
  row.raw = source === 2 ? `${clock(time)} ${level} ${service} trace=${trace} ${message} took=${ms}ms` : JSON.stringify(row.json)
  row.searchable = row.raw.toLowerCase()
  streams[source].push(row)
  return row
}
let time = 37457524
for (let index = 0; index < 1280; index++) {
  const initial = index < seedRows.length
  const [service, method, template, code, cost] = seedRows[initial ? index : random(seedRows.length)]
  const burst = index > 670 && index < 775
  if (index < offsets.length) time = 37457524 + offsets[index]
  else time += 22 + random(burst ? 85 : 386)
  const status = initial ? code : random(100) < (burst ? 34 : 4) ? [401,404,429,500,502,504][random(6)] : code >= 400 ? 200 : code
  const ms = initial ? cost : status >= 500 ? 1000 + random(1600) : random(100) < 3 ? 1000 + random(500) : 4 + random(270)
  const path = initial ? template : template.replace(/\d{4}/, () => String(1000 + random(8900)))
  const message = ({401:'Unauthorized',404:'Resource not found',429:'Rate limit exceeded',500:'Internal server error',502:'Bad gateway',504:'Upstream timeout'})[status] || 'Request completed'
  const trace = index === 7 ? 'a7f3c2b1849de062' : hex() + hex()
  const userId = index === 7 ? 46877 : 10000 + random(80000)
  const level = status >= 500 ? 'ERROR' : status >= 400 || ms >= 1000 ? 'WARN' : 'INFO'
  append(0, {
    time, level, service, trace, method, path, status, ms, message,
    ip:'192.0.2.' + (10 + random(200)), size:status === 204 || status === 304 ? 0 : status >= 400 ? 186 : 294 + random(52000),
    user:{id:userId, name:'user_' + userId}, tags:['api', service]
  })
}
const nested = new Map()
for (const root of streams[0]) {
  if (root.ms < 1000 && root.line % 5 !== 0) continue
  const timeout = root.status >= 500
  const scale = root.ms / 1286
  const nodes = [
    [1, 'auth', '验证会话', 'Validate session', 18, 146, 1],
    [1, 'orders', '查询订单', 'Load order', 185, 297, 1],
    [2, 'postgres', '读取数据', 'SELECT status FROM orders WHERE id = ?', 221, 191, 2],
    [1, 'inventory', '库存校验', 'Check stock availability', 198, 173, 1],
    [1, root.service, root.service === 'payment' ? '支付网关' : '上游服务', timeout ? 'Upstream timeout' : 'Upstream response', 501, 759, 1]
  ]
  const children = nodes.map(([source, service, title, message, begin, duration, depth], index) => {
    const start = Math.floor(begin * scale)
    const ms = Math.max(1, Math.floor(duration * scale))
    return {source, service, title, message, start, depth, ms, time:root.time-root.ms+start+ms, trace:root.trace, level:timeout && index===4 ? 'ERROR' : 'INFO'}
  })
  nested.set(root.trace, children)
}
const linked = new Map()
for (const fields of [...nested.values()].flat().sort((first,second)=>first.time-second.time)) {
  linked.set(fields, append(fields.source, fields))
}
export const all = streams.flat().sort((first, second) => first.time - second.time)
export const fileRows = streams
export function spansFor(row) {
  const root = streams[0].find(item => item.trace === row.trace)
  return [{...root, title:'接收请求', depth:0, start:0}, ...(nested.get(row.trace) || []).map(child => linked.get(child))]
}
