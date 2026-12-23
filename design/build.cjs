const fs = require('node:fs')
const path = require('node:path')
const modules = path.resolve(__dirname,'../prototype/node_modules')
const bundle = require(path.join(modules,'esbuild')).buildSync({
  absWorkingDir:__dirname, entryPoints:['triage.jsx'], nodePaths:[modules],
  bundle:true, write:false, minify:true, define:{'process.env.NODE_ENV':'"production"'}
}).outputFiles[0].text
const fonts = ['inter','jetbrains-mono'].map((name,index)=>{
  const data=fs.readFileSync(path.join(modules,'@fontsource-variable',name,'files',name+'-latin-wght-normal.woff2'))
  return '@font-face{font-family:'+(index?'Mono':'Inter')+';font-weight:100 900;src:url(data:font/woff2;base64,'+data.toString('base64')+') format("woff2")}'
}).join('')
const css=fs.readFileSync(path.join(__dirname,'triage.css'),'utf8')
fs.writeFileSync(path.join(__dirname,'HappyLog.html'),'<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>HappyLog · 日志排障</title><style>'+fonts+css+'</style></head><body><div id="root"></div><script>'+bundle.replace(/<\/script/gi,'<\\/script')+'</script></body></html>')
