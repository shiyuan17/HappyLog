import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = join(root, 'src')
const tokensPath = join(source, 'tokens.css')
const tokens = readFileSync(tokensPath, 'utf8')
const js = readFileSync(join(source, 'tokens.js'), 'utf8')
const failures = []
const check = (condition, message) => { if (!condition) failures.push(message) }
const declarations = block => new Map([...block.matchAll(/(--hl-[a-z0-9-]+)\s*:\s*([^;]+);/g)].map(match => [match[1], match[2].trim()]))
const rootBlock = tokens.match(/:root[^{]*\{([\s\S]*?)\n\}/)?.[1] ?? ''
const lightBlock = tokens.match(/\.app\.light\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''
const dark = declarations(rootBlock)
const light = declarations(lightBlock)
const requiredGroups = [
  ['--hl-font-', 'typography'], ['--hl-space-', 'spacing'], ['--hl-radius-', 'radius'],
  ['--hl-motion-', 'motion'], ['--hl-chart-', 'chart'], ['--hl-color-log-', 'log level'],
  ['--hl-color-http-', 'HTTP status'], ['--hl-color-duration-', 'latency band'],
  ['--hl-log-row-height-', 'virtual row'], ['--hl-trace-', 'trace'], ['--hl-z-', 'layer'],
]
for (const [prefix, label] of requiredGroups) check([...dark.keys()].some(key => key.startsWith(prefix)), `missing ${label} tokens (${prefix}*)`)
for (const key of ['--hl-color-canvas','--hl-color-panel','--hl-color-text','--hl-color-action','--hl-color-focus','--hl-color-success','--hl-color-warning','--hl-color-danger','--hl-color-info']) {
  check(dark.has(key), `dark theme missing ${key}`)
  check(light.has(key), `light theme missing ${key}`)
}
check(dark.get('--hl-log-row-height-comfortable') === '42px', 'comfortable virtual row height must be 42px')
check(dark.get('--hl-log-row-height-compact') === '32px', 'compact virtual row height must be 32px')
const walk = directory => readdirSync(directory).flatMap(name => {
  const file = join(directory, name)
  return statSync(file).isDirectory() ? walk(file) : [file]
})
for (const file of walk(source).filter(file => /\.(css|jsx|js)$/.test(file))) {
  const text = readFileSync(file, 'utf8')
  const relative = file.slice(root.length + 1)
  if (/--mint\b/.test(text)) failures.push(`${relative} still uses the ambiguous legacy mint alias`)
  if (file !== tokensPath && file.endsWith('.css') && /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/i.test(text)) failures.push(`${relative} hard-codes a display color instead of consuming a token`)
  if (file !== join(source, 'tokens.js') && /\.(jsx|js)$/.test(file) && /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/i.test(text)) failures.push(`${relative} hard-codes a color in JavaScript`)
}
check(/comfortable:\s*42\s*,\s*compact:\s*32/.test(js), 'JS virtual heights drifted from CSS (42/32)')
check(/TRACE_ROW_HEIGHT\s*=\s*34/.test(js) && dark.get('--hl-trace-row-height') === '34px', 'trace row height mismatch')
const highlightNames = ['coral','orange','yellow','green','blue','violet']
const jsHighlights = [...js.matchAll(/#[0-9a-f]{6}/gi)].map(match => match[0].toLowerCase())
const cssHighlights = highlightNames.map(name => dark.get(`--hl-highlight-${name}`)?.toLowerCase())
check(jsHighlights.length === 6 && jsHighlights.every((color, index) => color === cssHighlights[index]), 'persisted highlight palette drifted between JS and CSS')
check(light.has('--hl-color-mark-solid') && dark.has('--hl-color-mark-solid'), 'light/dark mark tokens are required')
if (failures.length) {
  console.error(`Design token validation failed (${failures.length}):\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
console.log(`Design tokens valid: ${dark.size} dark, ${light.size} light overrides, JS/CSS row heights aligned`)
