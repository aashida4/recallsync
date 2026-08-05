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

const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'recallsync-video-seek-'))
const videoPath = path.join(temporaryRoot, 'seek-colors.webm')
const longVideoPath = path.join(temporaryRoot, 'one-hour.webm')
const rangeRequests = []

function createFixture() {
  execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=30:d=1',
    '-f', 'lavfi', '-i', 'color=c=green:s=320x180:r=30:d=1',
    '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=30:d=1',
    '-f', 'lavfi', '-i', 'color=c=yellow:s=320x180:r=30:d=1',
    '-filter_complex', '[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0,format=yuv420p[v]',
    '-map', '[v]', '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-g', '30', '-an',
    videoPath,
  ], { stdio: 'inherit' })
  execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=1:duration=3600',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3600',
    '-map', '0:v', '-map', '1:a',
    '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '350k', '-g', '60',
    '-c:a', 'libopus', '-b:a', '32k',
    longVideoPath,
  ], { stdio: 'inherit' })
}

async function seekAndReadPixel(window, seconds) {
  return window.webContents.executeJavaScript(`(async () => {
    const video = document.querySelector('video')
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('seek timeout')), 5000)
      video.addEventListener('seeked', () => { clearTimeout(timeout); resolve() }, { once: true })
      video.currentTime = ${JSON.stringify(seconds)}
    })
    await new Promise(resolve => setTimeout(resolve, 150))
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const context = canvas.getContext('2d', { willReadFrequently: true })
    context.drawImage(video, 0, 0)
    const pixel = [...context.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data]
    return { currentTime: video.currentTime, pixel, seekableEnd: video.seekable.length ? video.seekable.end(video.seekable.length - 1) : 0 }
  })()`)
}

async function seekAndVerifyPlayback(window, seconds) {
  return window.webContents.executeJavaScript(`(async () => {
    const video = document.querySelector('video')
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('long seek timeout at ${seconds}')), 10000)
      video.addEventListener('seeked', () => { clearTimeout(timeout); resolve() }, { once: true })
      video.currentTime = ${JSON.stringify(seconds)}
    })
    const landedAt = video.currentTime
    await video.play()
    await new Promise(resolve => setTimeout(resolve, 400))
    const result = {
      landedAt,
      advancedTo: video.currentTime,
      paused: video.paused,
      readyState: video.readyState,
      errorCode: video.error?.code || null,
      audioBytes: typeof video.webkitAudioDecodedByteCount === 'number' ? video.webkitAudioDecodedByteCount : null,
    }
    video.pause()
    return result
  })()`)
}

async function run() {
  createFixture()
  await app.whenReady()
  protocol.handle('recallsync-media', request => {
    if (new URL(request.url).pathname === '/test.html') {
      return new Response('<!doctype html><video muted preload="auto" style="width:320px;height:180px"></video>', {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    }
    const pathname = new URL(request.url).pathname
    rangeRequests.push({ pathname, range: request.headers.get('range') })
    return createMediaResponse(pathname === '/long' ? longVideoPath : videoPath, request)
  })

  const window = new BrowserWindow({
    show: false,
    frame: false,
    width: 320,
    height: 180,
    webPreferences: { offscreen: true, backgroundThrottling: false },
  })
  await window.loadURL('recallsync-media://local/test.html')
  const metadata = await window.webContents.executeJavaScript(`(async () => {
    const video = document.querySelector('video')
    video.src = 'recallsync-media://local/fixture'
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('metadata timeout')), 5000)
      video.addEventListener('loadedmetadata', () => { clearTimeout(timeout); resolve() }, { once: true })
      video.addEventListener('error', () => reject(new Error('video error ' + video.error?.code)), { once: true })
    })
    return { duration: video.duration, width: video.videoWidth, height: video.videoHeight }
  })()`)

  assert.ok(metadata.duration > 3.8 && metadata.duration < 4.2, `unexpected duration: ${metadata.duration}`)
  assert.deepEqual([metadata.width, metadata.height], [320, 180])

  const firstFrame = await seekAndReadPixel(window, 0.25)
  const soughtFrame = await seekAndReadPixel(window, 2.25)
  assert.ok(Math.abs(firstFrame.currentTime - 0.25) < 0.15, `first seek landed at ${firstFrame.currentTime}`)
  assert.ok(Math.abs(soughtFrame.currentTime - 2.25) < 0.15, `second seek landed at ${soughtFrame.currentTime}`)
  assert.ok(firstFrame.pixel[0] > firstFrame.pixel[2] + 100, `first frame is not red: ${firstFrame.pixel}`)
  assert.ok(soughtFrame.pixel[2] > soughtFrame.pixel[0] + 100, `sought frame is not blue: ${soughtFrame.pixel}`)
  assert.ok(rangeRequests.some(item => item.range), `no byte-range request was observed: ${JSON.stringify(rangeRequests)}`)

  const longMetadata = await window.webContents.executeJavaScript(`(async () => {
    const video = document.querySelector('video')
    video.src = 'recallsync-media://local/long'
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('long metadata timeout')), 10000)
      video.addEventListener('loadedmetadata', () => { clearTimeout(timeout); resolve() }, { once: true })
      video.addEventListener('error', () => reject(new Error('long video error ' + video.error?.code)), { once: true })
    })
    return { duration: video.duration, width: video.videoWidth, height: video.videoHeight }
  })()`)
  assert.ok(Math.abs(longMetadata.duration - 3_600) < 0.1, `unexpected long duration: ${longMetadata.duration}`)

  const longSeekTargets = [60, 1_800, 3_590, 120, 3_000]
  const longSeekResults = []
  for (const target of longSeekTargets) {
    const result = await seekAndVerifyPlayback(window, target)
    assert.ok(Math.abs(result.landedAt - target) < 0.25, `long seek landed at ${result.landedAt}, expected ${target}`)
    assert.ok(result.advancedTo - result.landedAt > 0.2, `playback did not resume after seeking to ${target}: ${JSON.stringify(result)}`)
    assert.equal(result.paused, false)
    assert.equal(result.errorCode, null)
    assert.ok(result.readyState >= 2)
    longSeekResults.push(result)
  }
  assert.ok(rangeRequests.filter(item => item.pathname === '/long' && item.range).length >= 2, `long video did not make multiple range requests: ${JSON.stringify(rangeRequests)}`)

  console.log(JSON.stringify({ metadata, firstFrame, soughtFrame, longMetadata, longSeekTargets, longSeekResults, rangeRequests }))
  window.destroy()
}

run().then(() => {
  fs.rmSync(temporaryRoot, { recursive: true, force: true })
  app.exit(0)
}).catch(error => {
  console.error(error)
  console.error(`range requests before failure: ${JSON.stringify(rangeRequests)}`)
  fs.rmSync(temporaryRoot, { recursive: true, force: true })
  app.exit(1)
})
