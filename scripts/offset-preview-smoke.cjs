const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { app, BrowserWindow, protocol } = require('electron')
const { createMediaResponse } = require('../electron/media-response.cjs')

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
protocol.registerSchemesAsPrivileged([{
  scheme: 'recallsync-media',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
}])

const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'recallsync-offset-preview-'))
const videoPath = path.join(temporaryRoot, 'fixture.webm')

function createFixture() {
  execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=teal:s=320x180:r=30:d=10',
    '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-g', '30', '-an',
    videoPath,
  ], { stdio: 'inherit' })
}

async function waitFor(window, expression, message, timeoutMs = 7_000) {
  await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const deadline = performance.now() + ${timeoutMs}
    const wait = () => {
      if (${expression}) return resolve()
      if (performance.now() > deadline) return reject(new Error(${JSON.stringify(message)}))
      setTimeout(wait, 50)
    }
    wait()
  })`)
}

async function readPreview(window) {
  return window.webContents.executeJavaScript(`(() => ({
    panel: Boolean(document.querySelector('.offset-preview-panel')),
    videoCount: document.querySelectorAll('.offset-preview-stage .focus-video').length,
    times: [...document.querySelectorAll('.offset-preview-stage .focus-video')].map(video => video.currentTime),
    paused: [...document.querySelectorAll('.offset-preview-stage .focus-video')].map(video => video.paused),
    rangeMax: Number(document.querySelector('.offset-preview-panel input[type="range"]')?.max || 0),
    labels: [...document.querySelectorAll('.offset-preview-position small')].map(node => node.textContent),
    recordedCalls: window.offsetPreviewTest.getRecordedCallCounts(),
  }))()`)
}

async function run() {
  createFixture()
  await app.whenReady()
  protocol.handle('recallsync-media', request => createMediaResponse(videoPath, request))

  const window = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: {
      preload: path.join(__dirname, 'offset-preview-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  })
  await window.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), { query: { view: 'control' } })
  await window.webContents.executeJavaScript(`[...document.querySelectorAll('button')].find(button => button.textContent.includes('動画を追加')).click()`)
  await waitFor(window, `document.querySelectorAll('.offset-preview-stage .focus-video').length === 2`, 'offset preview did not render')
  await waitFor(window, `[...document.querySelectorAll('.offset-preview-stage .focus-video')].every(video => video.readyState >= 1)`, 'offset preview metadata did not load')
  await waitFor(window, `Number(document.querySelector('.offset-preview-panel input[type="range"]')?.max || 0) > 1`, 'offset preview duration did not update')

  const initial = await readPreview(window)
  assert.equal(initial.panel, true)
  assert.equal(initial.videoCount, 2)
  assert.ok(initial.rangeMax >= 11_900 && initial.rangeMax <= 12_100, `unexpected aligned duration: ${initial.rangeMax}`)

  await window.webContents.executeJavaScript(`(() => {
    const range = document.querySelector('.offset-preview-panel input[type="range"]')
    range.value = '5000'
    range.dispatchEvent(new Event('input', { bubbles: true }))
    range.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
  })()`)
  await waitFor(window, `(() => {
    const videos = [...document.querySelectorAll('.offset-preview-stage .focus-video')]
    return Math.abs(videos[0].currentTime - 5) < .2 && Math.abs(videos[1].currentTime - 3) < .2
  })()`, 'initial offset was not applied')
  const soughtWithTwoSecondOffset = await readPreview(window)

  await window.webContents.executeJavaScript(`(() => {
    const inputs = [...document.querySelectorAll('.offset-input')]
    inputs[1].value = '+00:00:04.000'
    inputs[1].dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  })()`)
  await waitFor(window, `document.querySelectorAll('.offset-preview-position small')[1]?.textContent.includes('+00:00:04.000')`, 'updated offset did not reach the preview')
  await waitFor(window, `(() => {
    const videos = [...document.querySelectorAll('.offset-preview-stage .focus-video')]
    return Math.abs(videos[0].currentTime - 5) < .2 && Math.abs(videos[1].currentTime - 1) < .2
  })()`, 'updated offset was not applied')
  const soughtWithFourSecondOffset = await readPreview(window)

  await window.webContents.executeJavaScript(`[...document.querySelectorAll('.offset-preview-panel button')].find(button => button.textContent.includes('再生')).click()`)
  await waitFor(window, `[...document.querySelectorAll('.offset-preview-stage .focus-video')].every(video => !video.paused)`, 'preview did not start playing')
  await new Promise(resolve => setTimeout(resolve, 450))
  const playing = await readPreview(window)
  assert.ok(playing.times[0] > soughtWithFourSecondOffset.times[0] + .25, `reference preview did not advance: ${playing.times}`)
  assert.ok(playing.times[1] > soughtWithFourSecondOffset.times[1] + .25, `offset preview did not advance: ${playing.times}`)

  await window.webContents.executeJavaScript(`[...document.querySelectorAll('.offset-preview-panel button')].find(button => button.textContent.includes('一時停止')).click()`)
  await waitFor(window, `[...document.querySelectorAll('.offset-preview-stage .focus-video')].every(video => video.paused)`, 'preview did not pause')
  const paused = await readPreview(window)
  assert.deepEqual(paused.recordedCalls, { appendEventCount: 0, publishStateCount: 0 })

  console.log(JSON.stringify({ initial, soughtWithTwoSecondOffset, soughtWithFourSecondOffset, playing, paused }))
  window.destroy()
}

run().then(() => {
  fs.rmSync(temporaryRoot, { recursive: true, force: true })
  app.exit(0)
}).catch(error => {
  console.error(error)
  fs.rmSync(temporaryRoot, { recursive: true, force: true })
  app.exit(1)
})
