const MIN_VU_DB = -55
const MAX_VU_DB = -3
const ATTACK_MS = 45
const RELEASE_MS = 320

function clampUnit(value: number) {
  return Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0))
}

export function calculateRms(samples: Uint8Array) {
  if (!samples.length) return 0
  let sumOfSquares = 0
  for (const sample of samples) {
    const normalized = (sample - 128) / 128
    sumOfSquares += normalized * normalized
  }
  return Math.sqrt(sumOfSquares / samples.length)
}

export function rmsToVuLevel(rms: number) {
  if (!Number.isFinite(rms) || rms <= 0) return 0
  const decibels = 20 * Math.log10(rms)
  return clampUnit((decibels - MIN_VU_DB) / (MAX_VU_DB - MIN_VU_DB))
}

export function smoothVuLevel(previousLevel: number, targetLevel: number, elapsedMs: number) {
  const previous = clampUnit(previousLevel)
  const target = clampUnit(targetLevel)
  const timeConstant = target > previous ? ATTACK_MS : RELEASE_MS
  const blend = 1 - Math.exp(-Math.max(0, elapsedMs) / timeConstant)
  const next = previous + (target - previous) * blend
  return next < 0.005 ? 0 : clampUnit(next)
}
