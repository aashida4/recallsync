import { describe, expect, it } from 'vitest'
import { chooseRecordingMimeType, formatTimestamp, parseOffset } from './time'

describe('formatTimestamp', () => {
  it('formats millisecond timestamps', () => {
    expect(formatTimestamp(763_280)).toBe('00:12:43.280')
  })

  it('formats signed offsets', () => {
    expect(formatTimestamp(5_250, { signed: true })).toBe('+00:00:05.250')
    expect(formatTimestamp(-2_000, { signed: true })).toBe('-00:00:02.000')
  })
})

describe('chooseRecordingMimeType', () => {
  it('prefers native MP4 recording', () => {
    expect(chooseRecordingMimeType(type => type.startsWith('video/mp4') || type === 'video/webm')).toMatch(/^video\/mp4/)
  })

  it('falls back to WebM when MP4 is unavailable', () => {
    expect(chooseRecordingMimeType(type => type === 'video/webm;codecs=vp8,opus')).toBe('video/webm;codecs=vp8,opus')
  })
})

describe('parseOffset', () => {
  it('parses positive and negative offsets', () => {
    expect(parseOffset('+00:02:30.000')).toBe(150_000)
    expect(parseOffset('-00:00:02.5')).toBe(-2_500)
  })

  it('rejects malformed offsets', () => {
    expect(parseOffset('2:30')).toBeNull()
    expect(parseOffset('+00:75:00')).toBeNull()
  })
})
