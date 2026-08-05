const fs = require('node:fs')
const fsPromises = require('node:fs/promises')
const path = require('node:path')
const { Readable } = require('node:stream')

const CONTENT_TYPES = {
  '.avi': 'video/x-msvideo',
  '.m4v': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
}

function resolveByteRange(rangeHeader, size) {
  if (!rangeHeader) return null
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim())
  if (!match || (!match[1] && !match[2]) || size <= 0) return undefined

  let start
  let end
  if (!match[1]) {
    const suffixLength = Number(match[2])
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return undefined
    start = Math.max(0, size - suffixLength)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] ? Number(match[2]) : size - 1
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return undefined
    end = Math.min(end, size - 1)
  }
  return { start, end }
}

async function createMediaResponse(sourcePath, request) {
  const stats = await fsPromises.stat(sourcePath)
  if (!stats.isFile()) return new Response('Not found', { status: 404 })

  const contentType = CONTENT_TYPES[path.extname(sourcePath).toLowerCase()] || 'application/octet-stream'
  const range = resolveByteRange(request.headers.get('range'), stats.size)
  const commonHeaders = {
    'Accept-Ranges': 'bytes',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
    'Content-Type': contentType,
  }

  if (range === undefined) {
    return new Response(null, {
      status: 416,
      headers: { ...commonHeaders, 'Content-Range': `bytes */${stats.size}` },
    })
  }

  const isHeadRequest = request.method === 'HEAD'
  if (range) {
    const contentLength = range.end - range.start + 1
    const body = isHeadRequest ? null : Readable.toWeb(fs.createReadStream(sourcePath, range))
    return new Response(body, {
      status: 206,
      headers: {
        ...commonHeaders,
        'Content-Length': String(contentLength),
        'Content-Range': `bytes ${range.start}-${range.end}/${stats.size}`,
      },
    })
  }

  const body = isHeadRequest ? null : Readable.toWeb(fs.createReadStream(sourcePath))
  return new Response(body, {
    status: 200,
    headers: { ...commonHeaders, 'Content-Length': String(stats.size) },
  })
}

module.exports = { createMediaResponse, resolveByteRange }
