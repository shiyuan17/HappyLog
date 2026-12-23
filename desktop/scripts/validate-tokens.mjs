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
const rootBlock = tokens.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''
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
  if (file !== join(source, 'tokens.css') && /--mint\s*:/.test(text)) failures.push(`${file.slice(root.length + 1)} redeclares legacy --mint`)
  for (const match of text.matchAll(/--mint\b/g)) {
    if (file !== join(source, 'tokens.css') && /\.(css|jsx)$/.test(file) && text.includes('--mint')) {
      // Legacy consumers are allowed during migration; new tokens must be used in touched/new components.
      if (file.endsWith('Tokens.jsx') || file.endsWith('TraceCharts.jsx')) failures.push(`${file.slice(root.length + 1)} uses ambiguous --mint`)
    }
  }
}
check(/comfortable:\s*42\s*,\s*compact:\s*32/.test(js), 'JS virtual heights drifted from CSS (42/32)')
check(/TRACE_ROW_HEIGHT\s*=\s*34/.test(js) && dark.get('--hl-trace-row-height') === '34px', 'trace row height mismatch')
if (failures.length) {
  console.error(`Design token validation failed (${failures.length}):\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
console.log(`Design tokens valid: ${dark.size} dark, ${light.size} light overrides, JS/CSS row heights aligned`)
