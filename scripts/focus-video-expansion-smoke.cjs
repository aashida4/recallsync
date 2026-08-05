const assert = require('node:assert/strict')
const path = require('node:path')
const { app, BrowserWindow, protocol } = require('electron')

protocol.registerSchemesAsPrivileged([{
  scheme: 'recallsync-media',
  privileges: { standard: true, secure: true, stream: true },
}])

async function readLayout(window) {
  return window.webContents.executeJavaScript(`(() => {
    const container = document.querySelector('.focus-videos')
    const videos = [...document.querySelectorAll('.focus-video')]
    return {
      containerClass: container?.className || '',
      widths: videos.map(video => video.getBoundingClientRect().width),
      visibility: videos.map(video => getComputedStyle(video).visibility),
      expanded: videos.map(video => video.classList.contains('is-video-expanded')),
      labels: videos.map(video => video.getAttribute('aria-label')),
    }
  })()`)
}

async function run() {
  await app.whenReady()
  protocol.handle('recallsync-media', () => new Response('', {
    status: 404,
    headers: { 'Content-Type': 'video/mp4' },
  }))

  const window = new BrowserWindow({
    show: false,
    width: 960,
    height: 540,
    webPreferences: {
      preload: path.join(__dirname, 'focus-video-expansion-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })
  await window.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), { query: { view: 'focus' } })
  await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const deadline = performance.now() + 5_000
    const wait = () => {
      if (document.querySelectorAll('.focus-video').length === 2) return resolve()
      if (performance.now() > deadline) return reject(new Error('focus videos did not render'))
      requestAnimationFrame(wait)
    }
    wait()
  })`)

  const initial = await readLayout(window)
  assert.match(initial.containerClass, /focus-split/)
  assert.ok(initial.widths.every(width => width > 400 && width < 500), `unexpected split widths: ${initial.widths}`)
  assert.deepEqual(initial.visibility, ['visible', 'visible'])
  assert.deepEqual(initial.expanded, [false, false])

  const firstExpansion = await window.webContents.executeJavaScript(`(() => {
    const first = document.querySelectorAll('.focus-video')[0]
    window.firstVideoNode = first
    first.click()
    return true
  })()`)
  assert.equal(firstExpansion, true)
  const expanded = await readLayout(window)
  assert.match(expanded.containerClass, /is-video-expanded/)
  assert.ok(expanded.widths[0] > 900, `expanded video did not fill the view: ${expanded.widths}`)
  assert.deepEqual(expanded.visibility, ['visible', 'hidden'])
  assert.deepEqual(expanded.expanded, [true, false])
  assert.match(expanded.labels[0], /左右分割表示に戻す/)
  assert.equal(await window.webContents.executeJavaScript(`window.firstVideoNode === document.querySelectorAll('.focus-video')[0]`), true)

  await window.webContents.executeJavaScript(`document.querySelectorAll('.focus-video')[0].click()`)
  const restoredByClick = await readLayout(window)
  assert.doesNotMatch(restoredByClick.containerClass, /is-video-expanded/)
  assert.ok(restoredByClick.widths.every(width => width > 400 && width < 500), `split view was not restored: ${restoredByClick.widths}`)
  assert.deepEqual(restoredByClick.visibility, ['visible', 'visible'])

  await window.webContents.executeJavaScript(`document.querySelectorAll('.focus-video')[1].click()`)
  const switched = await readLayout(window)
  assert.deepEqual(switched.expanded, [false, true])
  assert.deepEqual(switched.visibility, ['hidden', 'visible'])

  await window.webContents.executeJavaScript(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
  const restoredByEscape = await readLayout(window)
  assert.doesNotMatch(restoredByEscape.containerClass, /is-video-expanded/)
  assert.deepEqual(restoredByEscape.visibility, ['visible', 'visible'])

  console.log(JSON.stringify({ initial, expanded, restoredByClick, switched, restoredByEscape }))
  window.destroy()
}

run().then(() => app.exit(0)).catch(error => {
  console.error(error)
  app.exit(1)
})
