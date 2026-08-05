export function formatTimestamp(milliseconds: number | null, options: { millis?: boolean; signed?: boolean } = {}) {
  if (milliseconds === null || !Number.isFinite(milliseconds)) return '—'
  const { millis = true, signed = false } = options
  const negative = milliseconds < 0
  const absolute = Math.abs(milliseconds)
  const hours = Math.floor(absolute / 3_600_000)
  const minutes = Math.floor((absolute % 3_600_000) / 60_000)
  const seconds = Math.floor((absolute % 60_000) / 1_000)
  const fraction = Math.floor(absolute % 1_000)
  const base = [hours, minutes, seconds].map(value => String(value).padStart(2, '0')).join(':')
  const withFraction = millis ? `${base}.${String(fraction).padStart(3, '0')}` : base
  if (!signed) return negative ? `-${withFraction}` : withFraction
  return `${negative ? '-' : '+'}${withFraction}`
}

export function parseOffset(value: string): number | null {
  const match = value.trim().match(/^([+-])?(\d{1,3}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/)
  if (!match) return null
  const minutes = Number(match[3])
  const seconds = Number(match[4])
  if (minutes > 59 || seconds > 59) return null
  const sign = match[1] === '-' ? -1 : 1
  const fraction = Number((match[5] || '').padEnd(3, '0'))
  return sign * (Number(match[2]) * 3_600_000 + minutes * 60_000 + seconds * 1_000 + fraction)
}

export const RECORDING_MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4;codecs=avc1.42001E,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
]

export function chooseRecordingMimeType(isSupported: (mimeType: string) => boolean = mimeType => MediaRecorder.isTypeSupported(mimeType)) {
  return RECORDING_MIME_CANDIDATES.find(isSupported) || ''
}
