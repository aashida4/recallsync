const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createMediaResponse, resolveByteRange } = require('../electron/media-response.cjs')

async function run() {
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'recallsync-media-test-'))
  const mediaPath = path.join(temporaryRoot, 'sample.webm')
  try {
    const bytes = Uint8Array.from({ length: 100 }, (_, index) => index)
    await fs.writeFile(mediaPath, bytes)

    assert.deepEqual(resolveByteRange('bytes=20-29', 100), { start: 20, end: 29 })
    assert.deepEqual(resolveByteRange('bytes=-10', 100), { start: 90, end: 99 })
    assert.equal(resolveByteRange('bytes=100-110', 100), undefined)

    const complete = await createMediaResponse(mediaPath, new Request('https://local/sample'))
    assert.equal(complete.status, 200)
    assert.equal(complete.headers.get('accept-ranges'), 'bytes')
    assert.equal((await complete.arrayBuffer()).byteLength, 100)

    const partial = await createMediaResponse(mediaPath, new Request('https://local/sample', {
      headers: { Range: 'bytes=20-29' },
    }))
    assert.equal(partial.status, 206)
    assert.equal(partial.headers.get('content-range'), 'bytes 20-29/100')
    assert.deepEqual([...new Uint8Array(await partial.arrayBuffer())], [...bytes.slice(20, 30)])

    const invalid = await createMediaResponse(mediaPath, new Request('https://local/sample', {
      headers: { Range: 'bytes=100-110' },
    }))
    assert.equal(invalid.status, 416)
    assert.equal(invalid.headers.get('content-range'), 'bytes */100')
  } finally {
    await fs.rm(temporaryRoot, { recursive: true, force: true })
  }
}

run().catch(error => {
  console.error(error)
  process.exitCode = 1
})
