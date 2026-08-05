import { describe, expect, it } from 'vitest'
import { clampSeekMs, decideLinkedSync } from './playback'

describe('clampSeekMs', () => {
  it('does not seek before the beginning', () => {
    expect(clampSeekMs(-5_000, 60_000)).toBe(0)
  })

  it('does not seek past the end', () => {
    expect(clampSeekMs(65_000, 60_000)).toBe(60_000)
  })

  it('allows an unknown-duration video to seek forward', () => {
    expect(clampSeekMs(65_000)).toBe(65_000)
  })
})

describe('decideLinkedSync', () => {
  it('never re-seeks the driver during playback ticks', () => {
    for (let index = 0; index < 10_000; index += 1) {
      expect(decideLinkedSync({
        mode: 'tick',
        isDriver: true,
        seeking: false,
        currentMs: 0,
        targetMs: 3_000_000 + index,
        nowMs: index * 16,
        lastHardSeekAtMs: null,
      }).seekToMs).toBeNull()
    }
  })

  it('does not issue another seek while a long video is still seeking', () => {
    expect(decideLinkedSync({
      mode: 'tick',
      isDriver: false,
      seeking: true,
      currentMs: 0,
      targetMs: 3_500_000,
      nowMs: 10_000,
      lastHardSeekAtMs: 1_000,
    }).seekToMs).toBeNull()
  })

  it('rate-limits hard correction seeks for secondary videos', () => {
    expect(decideLinkedSync({
      mode: 'tick', isDriver: false, seeking: false, currentMs: 0, targetMs: 5_000,
      nowMs: 1_500, lastHardSeekAtMs: 1_000,
    }).seekToMs).toBeNull()
    expect(decideLinkedSync({
      mode: 'tick', isDriver: false, seeking: false, currentMs: 0, targetMs: 5_000,
      nowMs: 3_000, lastHardSeekAtMs: 1_000,
    }).seekToMs).toBe(5_000)
  })

  it('issues one explicit seek to a one-hour position', () => {
    expect(decideLinkedSync({
      mode: 'user-seek', isDriver: true, seeking: false, currentMs: 0, targetMs: 3_500_000,
      nowMs: 0, lastHardSeekAtMs: null,
    })).toEqual({ seekToMs: 3_500_000, playbackRate: 1 })
  })
})
