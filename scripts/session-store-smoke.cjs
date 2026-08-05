const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { SessionStore, recordingExtension } = require('../electron/session-store.cjs')

async function run() {
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'recallsync-test-'))
  try {
    const store = await SessionStore.create(temporaryRoot, {
      participantCode: 'P012',
      notes: 'smoke test',
      appVersion: '0.1.0-test',
      playbackMode: 'linked',
      focusLayout: 'split',
      displayMode: 'single-window',
      displayId: 1,
      recordingMimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
      cameraLabel: 'Test camera',
      microphoneLabel: 'Test microphone',
      sources: [{
        id: 'source-a',
        name: 'video-a.mp4',
        path: '/test/video-a.mp4',
        sizeBytes: 123,
        offsetMs: 0,
        isReference: true,
        visible: true,
      }],
    })
    await store.markRecordingStarted()
    await store.appendRecordingChunk(new Uint8Array([1, 2, 3, 4]))
    await store.createMarker({
      createdBy: 'participant',
      positions: [{
        sourceId: 'source-a',
        mediaMs: 2_000,
        alignedMs: 2_000,
        playbackState: 'paused',
        visible: true,
        playbackRate: 1,
      }],
    })
    const result = await store.finish()
    const manifest = JSON.parse(await fs.readFile(path.join(result.packagePath, 'manifest.json'), 'utf8'))
    assert.equal(manifest.status, 'complete')
    assert.equal(manifest.sources.length, 1)
    assert.equal((await fs.readFile(path.join(result.packagePath, 'recall', 'recall.mp4'))).length, 4)
    assert.equal(manifest.recording.path, 'recall/recall.mp4')
    assert.match(await fs.readFile(path.join(result.packagePath, 'exports', 'markers.csv'), 'utf8'), /P012/)
    assert.match(await fs.readFile(path.join(result.packagePath, 'exports', 'marker_positions.csv'), 'utf8'), /source-a/)
    const timeline = JSON.parse(await fs.readFile(path.join(result.packagePath, 'exports', 'timeline.json'), 'utf8'))
    assert.equal(timeline.at(-1).event_type, 'SESSION_ENDED')
  } finally {
    await fs.rm(temporaryRoot, { recursive: true, force: true })
  }
}

assert.equal(recordingExtension('video/mp4;codecs=avc1.42E01E,mp4a.40.2'), 'mp4')
assert.equal(recordingExtension('video/webm;codecs=vp9,opus'), 'webm')

run().catch(error => {
  console.error(error)
  process.exitCode = 1
})
