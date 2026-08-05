const assert = require('node:assert/strict')
const { app, BrowserWindow } = require('electron')

const candidates = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4;codecs=avc1.42001E,mp4a.40.2',
  'video/mp4;codecs=h264,aac',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
]

async function run() {
  await app.whenReady()
  const window = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } })
  await window.loadURL('data:text/html,<canvas width="320" height="180"></canvas>')
  const result = await window.webContents.executeJavaScript(`(async () => {
    const candidates = ${JSON.stringify(candidates)}
    const support = Object.fromEntries(candidates.map(type => [type, MediaRecorder.isTypeSupported(type)]))
    const mimeType = candidates.find(type => support[type]) || ''
    if (!mimeType) return { support, mimeType, size: 0, signature: '' }

    const canvas = document.querySelector('canvas')
    const context = canvas.getContext('2d')
    let frame = 0
    const drawTimer = setInterval(() => {
      context.fillStyle = frame++ % 2 ? '#0055ff' : '#ff3300'
      context.fillRect(0, 0, canvas.width, canvas.height)
    }, 33)
    const stream = canvas.captureStream(30)
    const audioContext = new AudioContext()
    const oscillator = audioContext.createOscillator()
    const audioDestination = audioContext.createMediaStreamDestination()
    oscillator.connect(audioDestination)
    oscillator.start()
    stream.addTrack(audioDestination.stream.getAudioTracks()[0])
    const recorder = new MediaRecorder(stream, { mimeType })
    const chunks = []
    recorder.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data) })
    await new Promise((resolve, reject) => {
      recorder.addEventListener('start', resolve, { once: true })
      recorder.addEventListener('error', event => reject(new Error(String(event))), { once: true })
      recorder.start(250)
    })
    await new Promise(resolve => setTimeout(resolve, 800))
    await new Promise(resolve => {
      recorder.addEventListener('stop', resolve, { once: true })
      recorder.stop()
    })
    clearInterval(drawTimer)
    oscillator.stop()
    await audioContext.close()
    stream.getTracks().forEach(track => track.stop())
    const blob = new Blob(chunks, { type: mimeType })
    const bytes = new Uint8Array(await blob.slice(0, 16).arrayBuffer())
    const playback = document.createElement('video')
    playback.src = URL.createObjectURL(blob)
    await new Promise((resolve, reject) => {
      playback.addEventListener('loadedmetadata', resolve, { once: true })
      playback.addEventListener('error', () => reject(new Error('recorded media playback error ' + playback.error?.code)), { once: true })
    })
    const playbackMetadata = { duration: playback.duration, width: playback.videoWidth, height: playback.videoHeight }
    URL.revokeObjectURL(playback.src)
    return {
      support,
      mimeType,
      size: blob.size,
      signature: [...bytes].map(value => value.toString(16).padStart(2, '0')).join(''),
      playbackMetadata,
    }
  })()`)
  assert.ok(result.mimeType, `No supported MediaRecorder type: ${JSON.stringify(result.support)}`)
  assert.ok(result.size > 1_000, `Recording was unexpectedly small: ${JSON.stringify(result)}`)
  if (result.mimeType.startsWith('video/mp4')) assert.match(result.signature, /66747970/)
  assert.ok(result.playbackMetadata.duration > 0.5)
  assert.deepEqual([result.playbackMetadata.width, result.playbackMetadata.height], [320, 180])
  console.log(JSON.stringify(result))
  window.destroy()
}

run().then(() => app.exit(0)).catch(error => {
  console.error(error)
  app.exit(1)
})
