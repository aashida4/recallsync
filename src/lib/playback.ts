export function clampSeekMs(valueMs: number, durationMs: number | null = null) {
  const safeValue = Number.isFinite(valueMs) ? valueMs : 0
  const lowerBounded = Math.max(0, safeValue)
  if (durationMs === null || !Number.isFinite(durationMs)) return lowerBounded
  return Math.min(lowerBounded, Math.max(0, durationMs))
}

export type LinkedSyncMode = 'tick' | 'transport' | 'user-seek'

export interface LinkedSyncDecisionInput {
  mode: LinkedSyncMode
  isDriver: boolean
  seeking: boolean
  currentMs: number
  targetMs: number
  nowMs: number
  lastHardSeekAtMs: number | null
}

export interface LinkedSyncDecision {
  seekToMs: number | null
  playbackRate: number
}

const HARD_SYNC_THRESHOLD_MS = 1_000
const HARD_SYNC_COOLDOWN_MS = 2_000
const RATE_SYNC_THRESHOLD_MS = 120

export function decideLinkedSync(input: LinkedSyncDecisionInput): LinkedSyncDecision {
  const driftMs = input.targetMs - input.currentMs
  if (input.mode === 'user-seek') {
    return {
      seekToMs: Math.abs(driftMs) >= 20 ? input.targetMs : null,
      playbackRate: 1,
    }
  }

  // The reference video is the clock. Re-seeking it during playback creates a
  // feedback loop on long/GOP-heavy files, so tick synchronization never seeks it.
  if (input.isDriver || input.seeking) return { seekToMs: null, playbackRate: 1 }

  const hardSyncReady = input.lastHardSeekAtMs === null
    || input.nowMs - input.lastHardSeekAtMs >= HARD_SYNC_COOLDOWN_MS
  if (Math.abs(driftMs) >= HARD_SYNC_THRESHOLD_MS && hardSyncReady) {
    return { seekToMs: input.targetMs, playbackRate: 1 }
  }
  if (driftMs >= RATE_SYNC_THRESHOLD_MS) return { seekToMs: null, playbackRate: 1.03 }
  if (driftMs <= -RATE_SYNC_THRESHOLD_MS) return { seekToMs: null, playbackRate: 0.97 }
  return { seekToMs: null, playbackRate: 1 }
}
