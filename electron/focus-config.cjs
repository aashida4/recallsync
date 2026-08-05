const VALID_FOCUS_LAYOUTS = new Set(['auto', 'single', 'split', 'grid'])

function withFocusLayout(config, layout) {
  if (!config) return null
  if (!VALID_FOCUS_LAYOUTS.has(layout)) throw new TypeError(`Unsupported focus layout: ${layout}`)
  return { ...config, layout }
}

module.exports = { withFocusLayout }
