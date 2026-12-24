// JS consumers mirror the product tokens in tokens.css. validate-tokens.mjs
// guards the two representations from drifting.
export const VIRTUAL_ROW_HEIGHT = Object.freeze({ comfortable: 42, compact: 32 })
export const TRACE_ROW_HEIGHT = 34
export const TRACE_LANE_HEIGHT = 22
export const CHART_SERIES = Object.freeze([
  'var(--hl-chart-1)',
  'var(--hl-chart-2)',
  'var(--hl-chart-3)',
  'var(--hl-chart-4)',
  'var(--hl-chart-5)',
  'var(--hl-chart-6)',
  'var(--hl-chart-7)',
  'var(--hl-chart-8)',
])
export const TRACE_COLORS = CHART_SERIES
// These stable hex values are persisted in user highlight rules and mirrored by
// the product tokens in tokens.css. Do not rename them when themes change.
export const HIGHLIGHT_COLORS = Object.freeze([
  '#ff6b6b',
  '#ffa94d',
  '#ffd43b',
  '#69db7c',
  '#4dabf7',
  '#da77f2',
])
export const LATENCY_COLORS = Object.freeze({
  fast: 'var(--hl-color-duration-fast)',
  normal: 'var(--hl-color-duration-normal)',
  slow: 'var(--hl-color-duration-slow)',
  critical: 'var(--hl-color-duration-critical)',
})
export const LATENCY_BANDS = Object.freeze([
  { max: 25, key: 'fast', label: '<25 ms' },
  { max: 100, key: 'normal', label: '25–100 ms' },
  { max: 1000, key: 'slow', label: '100 ms–1 s' },
  { max: Infinity, key: 'critical', label: '≥1 s' },
])
export function latencyBand(ms) {
  return LATENCY_BANDS.find(band => ms < band.max)?.key ?? 'critical'
}
export function httpOutcome(status) {
  const code = Number(status)
  if (!Number.isFinite(code)) return 'unknown'
  if (code >= 500) return 'server'
  if (code >= 400) return 'client'
  if (code >= 300) return 'redirect'
  if (code >= 100) return 'info'
  if (code >= 200) return 'success'
  return 'unknown'
}
export const DYNAMIC_ROW_HEIGHT = VIRTUAL_ROW_HEIGHT
