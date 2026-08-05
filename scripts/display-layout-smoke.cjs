const assert = require('node:assert/strict')
const { focusWindowPlacement } = require('../electron/display-layout.cjs')

const primary = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1800, height: 1169 },
  workArea: { x: 0, y: 25, width: 1800, height: 1100 },
}
const secondary = {
  id: 2,
  bounds: { x: 1800, y: 0, width: 1920, height: 1080 },
  workArea: { x: 1800, y: 0, width: 1920, height: 1055 },
}

const notebookOnly = focusWindowPlacement([primary], primary, primary)
assert.equal(notebookOnly.fullscreen, false)
assert.ok(notebookOnly.width < primary.workArea.width)

const externalMonitor = focusWindowPlacement([primary, secondary], secondary, primary)
assert.equal(externalMonitor.fullscreen, false)
assert.ok(externalMonitor.width < secondary.workArea.width)
assert.ok(externalMonitor.height < secondary.workArea.height)
assert.equal(Math.round(externalMonitor.width / externalMonitor.height * 100), 178)
assert.ok(externalMonitor.x >= secondary.workArea.x)
assert.ok(externalMonitor.y >= secondary.workArea.y)
assert.ok(externalMonitor.x + externalMonitor.width <= secondary.workArea.x + secondary.workArea.width)
assert.ok(externalMonitor.y + externalMonitor.height <= secondary.workArea.y + secondary.workArea.height)

const separateWindowOnSameDisplay = focusWindowPlacement([primary, secondary], primary, primary)
assert.equal(separateWindowOnSameDisplay.fullscreen, false)
