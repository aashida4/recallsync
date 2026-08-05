import { describe, expect, it } from 'vitest'
import { calculateRms, rmsToVuLevel, smoothVuLevel } from './audio-level'

describe('VU audio level', () => {
  it('calculates RMS from time-domain samples', () => {
    expect(calculateRms(new Uint8Array([128, 128, 128, 128]))).toBe(0)
    expect(calculateRms(new Uint8Array([192, 64]))).toBeCloseTo(0.5, 3)
  })

  it('uses a decibel scale so ordinary speech-level input remains visible', () => {
    expect(rmsToVuLevel(0)).toBe(0)
    expect(rmsToVuLevel(0.01)).toBeGreaterThan(0.15)
    expect(rmsToVuLevel(0.05)).toBeGreaterThan(0.5)
    expect(rmsToVuLevel(1)).toBe(1)
  })

  it('attacks quickly and releases more slowly like a VU meter', () => {
    const attacked = smoothVuLevel(0, 1, 50)
    const released = smoothVuLevel(1, 0, 50)
    expect(attacked).toBeGreaterThan(0.6)
    expect(released).toBeGreaterThan(attacked)
    expect(smoothVuLevel(0.003, 0, 1_000)).toBe(0)
  })
})
