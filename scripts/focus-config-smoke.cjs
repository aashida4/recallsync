const assert = require('node:assert/strict')
const { withFocusLayout } = require('../electron/focus-config.cjs')

const original = { sessionId: 'session-1', layout: 'single', playbackMode: 'linked' }
const updated = withFocusLayout(original, 'split')

assert.deepEqual(updated, { sessionId: 'session-1', layout: 'split', playbackMode: 'linked' })
assert.equal(original.layout, 'single')
assert.equal(withFocusLayout(null, 'grid'), null)
assert.throws(() => withFocusLayout(original, 'unsupported'), /Unsupported focus layout/)
