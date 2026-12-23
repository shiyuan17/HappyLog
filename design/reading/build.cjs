const fs = require('node:fs')
const path = require('node:path')
const modules = path.resolve(__dirname, '../../desktop/node_modules')
const bundle = require(path.join(modules, 'esbuild')).buildSync({
  absWorkingDir: __dirname, entryPoints: ['App.jsx'], nodePaths: [modules],
  bundle: true, write: false, minify: true, jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' }
}).outputFiles[0].text
const fonts = ['inter', 'jetbrains-mono'].map((name, index) => {
  const file = path.join(modules, '@fontsource-variable', name, 'files', `${name}-latin-wght-normal.woff2`)
  return `@font-face{font-family:${index ? 'Mono' : 'Inter'};font-weight:100 900;src:url(data:font/woff2;base64,${fs.readFileSync(file).toString('base64')}) format('woff2')}`
}).join('')
const icon = 'data:image/svg+xml;base64,' + fs.readFileSync(path.resolve(__dirname, '../../desktop/src/happylog.svg')).toString('base64')
const style = fs.readFileSync(path.join(__dirname, 'style.css'), 'utf8')
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="${icon}"><title>HappyLog · 日志浏览</title><style>${fonts}${style}</style></head><body><div id="root"></div><script>${bundle.replace(/<\/script/gi, '<\\/script')}</script></body></html>`
fs.writeFileSync(path.join(__dirname, 'HappyLog.html'), html)
