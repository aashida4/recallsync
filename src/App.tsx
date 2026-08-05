import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent } from 'react'
import type {
  DeviceOption,
  DisplayInfo,
  DisplayMode,
  FocusConfig,
  FocusLayout,
  FocusState,
  MarkerResult,
  MediaSource,
  PlaybackCommand,
  PlaybackMode,
  VideoPosition,
} from './types'
import { chooseRecordingMimeType, formatTimestamp, parseOffset } from './lib/time'
import { attachMediaStream } from './lib/media'
import { calculateRms, rmsToVuLevel, smoothVuLevel } from './lib/audio-level'
import { clampSeekMs, decideLinkedSync, type LinkedSyncMode } from './lib/playback'
import { resolveFocusLayout, retainSplitVideoExpansion, toggleSplitVideoExpansion } from './lib/layout'
import { collectDroppedVideoPaths, isFileDrag } from './lib/video-drop'
import { SessionEndConfirmation } from './SessionEndConfirmation'

const view = new URLSearchParams(window.location.search).get('view')

export function App() {
  return view === 'focus' ? <FocusView /> : <ControlView />
}

type PlaybackCommandHandler = (command: PlaybackCommand) => void

function FocusView({
  embeddedConfig,
  registerCommandHandler,
  previewMode = false,
  onStateChange,
}: {
  embeddedConfig?: FocusConfig
  registerCommandHandler?: (handler: PlaybackCommandHandler | null) => void
  previewMode?: boolean
  onStateChange?: (state: FocusState) => void
}) {
  const [config, setConfig] = useState<FocusConfig | null>(embeddedConfig || null)
  const [confirmed, setConfirmed] = useState(false)
  const [expandedSourceId, setExpandedSourceId] = useState<string | null>(null)
  const videoRefs = useRef(new Map<string, HTMLVideoElement>())
  const linkedPlaying = useRef(false)
  const alignedMs = useRef(0)
  const lastFrameAt = useRef(performance.now())
  const lastHardSeekAt = useRef(new Map<string, number>())
  const lastPlayAttemptAt = useRef(new Map<string, number>())
  const independentVideoState = useRef(new Map<string, { mediaMs: number; playing: boolean; playbackRate: number }>())
  const confirmTimer = useRef<number | null>(null)

  useEffect(() => {
    if (embeddedConfig) {
      setConfig(embeddedConfig)
      return
    }
    window.recallSync.getFocusConfig().then(setConfig)
  }, [embeddedConfig])

  useEffect(() => {
    if (embeddedConfig) return
    return window.recallSync.onFocusConfigUpdated(setConfig)
  }, [embeddedConfig])

  const visibleSources = useMemo(() => {
    if (!config) return []
    return config.sources.filter(source => source.visible)
  }, [config])

  const resolvedLayout = resolveFocusLayout(config?.layout || 'auto', visibleSources.length)

  const displayedSources = useMemo(() => {
    const limit = resolvedLayout === 'single' ? 1 : resolvedLayout === 'split' ? 2 : 4
    return visibleSources.slice(0, limit)
  }, [resolvedLayout, visibleSources])

  const displayedSourceIds = useMemo(() => displayedSources.map(source => source.id), [displayedSources])
  const activeExpandedSourceId = retainSplitVideoExpansion(expandedSourceId, resolvedLayout, displayedSourceIds)

  useEffect(() => {
    setExpandedSourceId(current => retainSplitVideoExpansion(current, resolvedLayout, displayedSourceIds))
  }, [displayedSourceIds, resolvedLayout])

  const toggleExpandedSource = useCallback((sourceId: string) => {
    setExpandedSourceId(current => toggleSplitVideoExpansion(current, sourceId, resolvedLayout, displayedSources.length))
  }, [displayedSources.length, resolvedLayout])

  const linkedDriverSource = useMemo(() => {
    return displayedSources.find(source => source.isReference) || displayedSources[0] || null
  }, [displayedSources])

  const setVideoRef = useCallback((sourceId: string, node: HTMLVideoElement | null) => {
    if (node) {
      videoRefs.current.set(sourceId, node)
      return
    }
    const previous = videoRefs.current.get(sourceId)
    if (previous) {
      independentVideoState.current.set(sourceId, {
        mediaMs: Math.round(previous.currentTime * 1_000),
        playing: !previous.paused && !previous.ended,
        playbackRate: previous.playbackRate,
      })
    }
    videoRefs.current.delete(sourceId)
  }, [])

  const restoreIndependentVideo = useCallback((sourceId: string, video: HTMLVideoElement) => {
    const saved = independentVideoState.current.get(sourceId)
    if (!saved || video.readyState < 1) return
    const durationMs = Number.isFinite(video.duration) ? video.duration * 1_000 : null
    const restoredMs = clampSeekMs(saved.mediaMs, durationMs)
    if (Math.abs(video.currentTime * 1_000 - restoredMs) > 50) video.currentTime = restoredMs / 1_000
    if (video.playbackRate !== saved.playbackRate) video.playbackRate = saved.playbackRate
    if (saved.playing && video.paused) video.play().catch(() => {})
  }, [])

  const samplePositions = useCallback((): VideoPosition[] => {
    if (!config) return []
    return config.sources.map(source => {
      const video = videoRefs.current.get(source.id)
      if (!video) {
        return {
          sourceId: source.id,
          mediaMs: null,
          durationMs: null,
          alignedMs: alignedMs.current,
          playbackState: 'before' as const,
          visible: false,
          playbackRate: 1,
        }
      }
      const mediaMs = Math.round(video.currentTime * 1_000)
      const state = video.ended ? 'ended' : video.paused ? 'paused' : 'playing'
      return {
        sourceId: source.id,
        mediaMs,
        durationMs: Number.isFinite(video.duration) ? Math.round(video.duration * 1_000) : null,
        alignedMs: mediaMs + source.offsetMs,
        playbackState: state,
        visible: true,
        playbackRate: video.playbackRate,
      }
    })
  }, [config])

  const logFocusEvent = useCallback((event: Record<string, unknown>) => {
    if (!config || previewMode) return
    window.recallSync.appendEvent(config.sessionId, event).catch(() => {})
  }, [config, previewMode])

  const createMarker = useCallback(async () => {
    if (!config || previewMode) return
    await window.recallSync.createMarker({
      sessionId: config.sessionId,
      positions: samplePositions(),
      createdBy: 'participant',
    })
    setConfirmed(true)
    if (confirmTimer.current) window.clearTimeout(confirmTimer.current)
    confirmTimer.current = window.setTimeout(() => setConfirmed(false), 1_200)
  }, [config, previewMode, samplePositions])

  const syncLinkedVideos = useCallback((mode: LinkedSyncMode) => {
    if (!config || config.playbackMode !== 'linked') return
    const now = performance.now()
    for (const source of displayedSources) {
      const video = videoRefs.current.get(source.id)
      if (!video) continue
      const targetMs = alignedMs.current - source.offsetMs
      const durationMs = Number.isFinite(video.duration) ? video.duration * 1_000 : null
      if (targetMs < 0) {
        video.pause()
        if (video.playbackRate !== 1) video.playbackRate = 1
        if (mode === 'user-seek' && video.readyState >= 1 && !video.seeking && video.currentTime !== 0) video.currentTime = 0
        continue
      }
      if (durationMs !== null && targetMs > durationMs) {
        video.pause()
        if (video.playbackRate !== 1) video.playbackRate = 1
        if (mode === 'user-seek' && video.readyState >= 1 && !video.seeking && video.currentTime !== video.duration) video.currentTime = video.duration
        continue
      }

      const decision = decideLinkedSync({
        mode,
        isDriver: source.id === linkedDriverSource?.id,
        seeking: video.seeking,
        currentMs: video.currentTime * 1_000,
        targetMs,
        nowMs: now,
        lastHardSeekAtMs: lastHardSeekAt.current.get(source.id) ?? null,
      })
      let didSeek = false
      if (decision.seekToMs !== null && video.readyState >= 1) {
        video.currentTime = clampSeekMs(decision.seekToMs, durationMs) / 1_000
        lastHardSeekAt.current.set(source.id, now)
        didSeek = true
      }
      if (Math.abs(video.playbackRate - decision.playbackRate) > 0.001) video.playbackRate = decision.playbackRate

      if (!linkedPlaying.current) {
        if (!video.paused) video.pause()
        continue
      }
      if (video.paused && !video.seeking && !didSeek) {
        const lastAttempt = lastPlayAttemptAt.current.get(source.id) ?? -Infinity
        if (mode !== 'tick' || now - lastAttempt >= 1_000) {
          lastPlayAttemptAt.current.set(source.id, now)
          video.play().catch(() => {})
        }
      }
    }
  }, [config, displayedSources, linkedDriverSource])

  useEffect(() => {
    if (!config || config.playbackMode !== 'linked') return
    syncLinkedVideos('user-seek')
  }, [config, syncLinkedVideos])

  const getLinkedTimelineEndMs = useCallback(() => {
    const endTimes = displayedSources.flatMap(source => {
      const duration = videoRefs.current.get(source.id)?.duration
      return Number.isFinite(duration) ? [Math.max(0, duration! * 1_000 + source.offsetMs)] : []
    })
    return endTimes.length ? Math.max(...endTimes) : null
  }, [displayedSources])

  const setLinkedPosition = useCallback((nextMs: number) => {
    const endMs = getLinkedTimelineEndMs()
    alignedMs.current = clampSeekMs(nextMs, endMs)
    if (endMs !== null && alignedMs.current >= endMs) linkedPlaying.current = false
  }, [getLinkedTimelineEndMs])

  const updateAlignedFromDriver = useCallback(() => {
    if (!linkedDriverSource) return false
    const driver = videoRefs.current.get(linkedDriverSource.id)
    if (!driver || driver.readyState < 2 || driver.seeking || driver.paused || driver.ended) return false
    alignedMs.current = driver.currentTime * 1_000 + linkedDriverSource.offsetMs
    return true
  }, [linkedDriverSource])

  const executeCommand = useCallback<PlaybackCommandHandler>((command) => {
      if (!config) return
      if (config.playbackMode === 'linked') {
        updateAlignedFromDriver()
        let restartedAtBeginning = false
        if (command.type === 'play' || command.type === 'toggle-playback') {
          const driver = linkedDriverSource ? videoRefs.current.get(linkedDriverSource.id) : null
          const isActuallyPlaying = driver ? !driver.paused && !driver.ended : linkedPlaying.current
          const shouldPlay = command.type === 'play' || !isActuallyPlaying
          const endMs = getLinkedTimelineEndMs()
          if (shouldPlay && (driver?.ended || (endMs !== null && alignedMs.current >= endMs))) {
            setLinkedPosition(0)
            restartedAtBeginning = true
          }
          linkedPlaying.current = shouldPlay
        }
        if (command.type === 'pause') linkedPlaying.current = false
        if (command.type === 'seek-relative') setLinkedPosition(alignedMs.current + command.deltaMs)
        if (command.type === 'seek-aligned') setLinkedPosition(command.alignedMs)
        if (command.type === 'create-marker') createMarker()
        if (command.type === 'seek-relative' || command.type === 'seek-aligned' || restartedAtBeginning) syncLinkedVideos('user-seek')
        else if (command.type !== 'create-marker') syncLinkedVideos('transport')
        return
      }

      if (command.type === 'create-marker') {
        createMarker()
        return
      }
      const sourceId = 'sourceId' in command ? command.sourceId : undefined
      const targets = sourceId
        ? [videoRefs.current.get(sourceId)].filter(Boolean) as HTMLVideoElement[]
        : [...videoRefs.current.values()]
      for (const video of targets) {
        if (command.type === 'play' || command.type === 'toggle-playback') {
          const shouldPlay = command.type === 'play' || video.paused
          if (shouldPlay) {
            if (video.ended || (Number.isFinite(video.duration) && video.currentTime >= video.duration)) video.currentTime = 0
            video.play().catch(() => {})
          } else {
            video.pause()
          }
        }
        if (command.type === 'pause') video.pause()
        if (command.type === 'seek-relative') {
          const durationMs = Number.isFinite(video.duration) ? video.duration * 1_000 : null
          video.currentTime = clampSeekMs(video.currentTime * 1_000 + command.deltaMs, durationMs) / 1_000
        }
        if (command.type === 'seek-aligned') {
          const source = config.sources.find(item => item.id === [...videoRefs.current.entries()].find(([, value]) => value === video)?.[0])
          const durationMs = Number.isFinite(video.duration) ? video.duration * 1_000 : null
          video.currentTime = clampSeekMs(command.alignedMs - (source?.offsetMs || 0), durationMs) / 1_000
        }
      }
  }, [config, createMarker, getLinkedTimelineEndMs, linkedDriverSource, setLinkedPosition, syncLinkedVideos, updateAlignedFromDriver])

  useEffect(() => {
    if (embeddedConfig) {
      registerCommandHandler?.(executeCommand)
      return () => registerCommandHandler?.(null)
    }
    return window.recallSync.onPlaybackCommand(executeCommand)
  }, [embeddedConfig, executeCommand, registerCommandHandler])

  useEffect(() => {
    if (!config) return
    let animationFrame = 0
    function tick(now: number) {
      const delta = Math.min(100, now - lastFrameAt.current)
      lastFrameAt.current = now
      if (config?.playbackMode === 'linked' && linkedPlaying.current) {
        const driver = linkedDriverSource ? videoRefs.current.get(linkedDriverSource.id) : null
        const driverTargetMs = linkedDriverSource ? alignedMs.current - linkedDriverSource.offsetMs : 0
        if (!updateAlignedFromDriver() && driver && driverTargetMs < 0) setLinkedPosition(alignedMs.current + delta)
        if (driver?.ended) {
          alignedMs.current = driver.currentTime * 1_000 + (linkedDriverSource?.offsetMs || 0)
          linkedPlaying.current = false
        }
        syncLinkedVideos('tick')
      }
      animationFrame = requestAnimationFrame(tick)
    }
    animationFrame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(animationFrame)
  }, [config, linkedDriverSource, setLinkedPosition, syncLinkedVideos, updateAlignedFromDriver])

  useEffect(() => {
    if (!config) return
    const timer = window.setInterval(() => {
      const positions = samplePositions()
      const state: FocusState = {
        playing: positions.some(position => position.playbackState === 'playing'),
        alignedMs: alignedMs.current,
        positions,
      }
      onStateChange?.(state)
      if (previewMode) return
      window.recallSync.publishFocusState(state)
      window.recallSync.appendEvent(config.sessionId, {
        event_type: 'TIMELINE_CHECKPOINT',
        positions,
      }).catch(() => {})
    }, 250)
    return () => window.clearInterval(timer)
  }, [config, onStateChange, previewMode, samplePositions])

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (event.repeat) return
      if (!previewMode && (event.key.toLowerCase() === 'm' || (!embeddedConfig && event.key === 'Enter'))) {
        event.preventDefault()
        createMarker()
      }
      if (event.key === 'Escape' && expandedSourceId) {
        event.preventDefault()
        setExpandedSourceId(null)
      } else if (!embeddedConfig && event.key === 'Escape') {
        window.recallSync.exitFocusFullscreen()
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [createMarker, embeddedConfig, expandedSourceId, previewMode])

  useEffect(() => () => {
    if (confirmTimer.current) window.clearTimeout(confirmTimer.current)
  }, [])

  if (!config) return <div className="focus-loading">集中表示を準備しています…</div>

  const layoutClass = resolvedLayout === 'single' ? 'focus-single' : resolvedLayout === 'split' ? 'focus-split' : 'focus-grid'
  return (
    <section className={`focus-screen ${embeddedConfig ? 'embedded-focus-screen' : ''}`}>
      <section className={`focus-videos ${layoutClass} ${activeExpandedSourceId ? 'is-video-expanded' : ''}`} aria-label="作業動画再生エリア">
        {displayedSources.map(source => (
          <video
            key={source.id}
            ref={node => setVideoRef(source.id, node)}
            className={`focus-video ${resolvedLayout === 'split' && displayedSources.length > 1 ? 'is-split-interactive' : ''} ${activeExpandedSourceId === source.id ? 'is-video-expanded' : ''}`}
            src={source.url}
            preload="auto"
            playsInline
            muted={!source.isReference}
            role={resolvedLayout === 'split' && displayedSources.length > 1 ? 'button' : undefined}
            tabIndex={resolvedLayout === 'split' && displayedSources.length > 1 ? 0 : undefined}
            aria-label={resolvedLayout === 'split' && displayedSources.length > 1
              ? `${source.name}を${activeExpandedSourceId === source.id ? '左右分割表示に戻す' : '拡大表示'}`
              : undefined}
            aria-pressed={resolvedLayout === 'split' && displayedSources.length > 1 ? activeExpandedSourceId === source.id : undefined}
            title={resolvedLayout === 'split' && displayedSources.length > 1
              ? (activeExpandedSourceId === source.id ? 'クリックして左右分割表示に戻す' : 'クリックして拡大表示')
              : undefined}
            onClick={() => toggleExpandedSource(source.id)}
            onKeyDown={event => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              event.stopPropagation()
              toggleExpandedSource(source.id)
            }}
            onLoadedMetadata={event => {
              if (config.playbackMode === 'linked') syncLinkedVideos('user-seek')
              else restoreIndependentVideo(source.id, event.currentTarget)
            }}
            onCanPlay={event => {
              if (config.playbackMode === 'linked') syncLinkedVideos('transport')
              else restoreIndependentVideo(source.id, event.currentTarget)
            }}
            onPlay={() => logFocusEvent({
              event_type: 'STIMULUS_PLAY', source_id: source.id, stimulus_ms: Math.round(videoRefs.current.get(source.id)!.currentTime * 1_000), playback_rate: videoRefs.current.get(source.id)!.playbackRate,
            })}
            onPause={() => logFocusEvent({
              event_type: 'STIMULUS_PAUSE', source_id: source.id, stimulus_ms: Math.round(videoRefs.current.get(source.id)!.currentTime * 1_000), playback_rate: videoRefs.current.get(source.id)!.playbackRate,
            })}
            onSeeked={() => {
              logFocusEvent({
                event_type: 'STIMULUS_SEEK_END', source_id: source.id, stimulus_ms: Math.round(videoRefs.current.get(source.id)!.currentTime * 1_000), aligned_ms: Math.round(videoRefs.current.get(source.id)!.currentTime * 1_000) + source.offsetMs,
              })
              syncLinkedVideos('transport')
            }}
          />
        ))}
      </section>
      {!embeddedConfig && <section className="focus-marker-zone">
        <button className={`focus-marker ${confirmed ? 'is-confirmed' : ''}`} type="button" onClick={createMarker}>
          <span aria-hidden="true">{confirmed ? '✓' : '＋'}</span>
          {confirmed ? '記録しました' : 'この場面を記録'}
          {!confirmed && <kbd>M</kbd>}
        </button>
      </section>}
    </section>
  )
}

function ControlView() {
  const [participantCode, setParticipantCode] = useState('')
  const [notes, setNotes] = useState('')
  const [sources, setSources] = useState<MediaSource[]>([])
  const [playbackMode, setPlaybackMode] = useState<PlaybackMode>('linked')
  const [focusLayout, setFocusLayout] = useState<FocusLayout>('auto')
  const [displayMode, setDisplayMode] = useState<DisplayMode>('single-window')
  const [displays, setDisplays] = useState<DisplayInfo[]>([])
  const [displayId, setDisplayId] = useState<number | null>(null)
  const [devices, setDevices] = useState<DeviceOption[]>([])
  const [cameraId, setCameraId] = useState('')
  const [microphoneId, setMicrophoneId] = useState('')
  const [mediaStream, setMediaStream] = useState<MediaStream | null>(null)
  const [micLevel, setMicLevel] = useState(0)
  const [status, setStatus] = useState<'setup' | 'starting' | 'recording' | 'stopping' | 'complete'>('setup')
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [packagePath, setPackagePath] = useState('')
  const [elapsedMs, setElapsedMs] = useState(0)
  const [focusState, setFocusState] = useState<FocusState | null>(null)
  const [offsetPreviewState, setOffsetPreviewState] = useState<FocusState | null>(null)
  const [offsetPreviewScrubbingMs, setOffsetPreviewScrubbingMs] = useState<number | null>(null)
  const [activeFocusConfig, setActiveFocusConfig] = useState<FocusConfig | null>(null)
  const [markers, setMarkers] = useState<MarkerResult[]>([])
  const [selectedSourceId, setSelectedSourceId] = useState('')
  const [scrubbingMs, setScrubbingMs] = useState<number | null>(null)
  const [videoDragActive, setVideoDragActive] = useState(false)
  const [error, setError] = useState('')
  const [warning, setWarning] = useState('')
  const [stopConfirmationOpen, setStopConfirmationOpen] = useState(false)
  const previewRef = useRef<HTMLVideoElement>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const recordingStartedAt = useRef(0)
  const pendingChunkWrites = useRef(new Set<Promise<void>>())
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const embeddedCommandHandler = useRef<PlaybackCommandHandler | null>(null)
  const offsetPreviewCommandHandler = useRef<PlaybackCommandHandler | null>(null)
  const scrubReleaseTimer = useRef<number | null>(null)
  const offsetPreviewScrubReleaseTimer = useRef<number | null>(null)
  const lastCommittedSeek = useRef<{ key: string; valueMs: number; atMs: number } | null>(null)
  const videoDragDepth = useRef(0)

  const registerEmbeddedCommandHandler = useCallback((handler: PlaybackCommandHandler | null) => {
    embeddedCommandHandler.current = handler
  }, [])

  const registerOffsetPreviewCommandHandler = useCallback((handler: PlaybackCommandHandler | null) => {
    offsetPreviewCommandHandler.current = handler
  }, [])

  useEffect(() => {
    window.recallSync.listDisplays().then(items => {
      setDisplays(items)
      setDisplayId((items.find(item => !item.primary) || items[0])?.id ?? null)
    })
    const unsubscribeFocus = window.recallSync.onFocusState(setFocusState)
    const unsubscribeMarker = window.recallSync.onMarkerCreated(marker => setMarkers(previous => [marker, ...previous]))
    const unsubscribeDisplay = window.recallSync.onDisplayDisconnected(() => setWarning('集中表示モニターが切断されたため、作業動画を停止しました。'))
    return () => {
      unsubscribeFocus()
      unsubscribeMarker()
      unsubscribeDisplay()
    }
  }, [])

  useEffect(() => {
    mediaStreamRef.current = mediaStream
  }, [mediaStream])

  useEffect(() => () => {
    mediaStreamRef.current?.getTracks().forEach(track => track.stop())
    if (scrubReleaseTimer.current) window.clearTimeout(scrubReleaseTimer.current)
    if (offsetPreviewScrubReleaseTimer.current) window.clearTimeout(offsetPreviewScrubReleaseTimer.current)
  }, [])

  useEffect(() => {
    const preventFileNavigation = (event: DragEvent) => {
      if (event.dataTransfer && isFileDrag(event.dataTransfer.types)) event.preventDefault()
    }
    window.addEventListener('dragover', preventFileNavigation)
    window.addEventListener('drop', preventFileNavigation)
    return () => {
      window.removeEventListener('dragover', preventFileNavigation)
      window.removeEventListener('drop', preventFileNavigation)
    }
  }, [])

  const attachPreview = useCallback((node: HTMLVideoElement | null) => {
    previewRef.current = node
    attachMediaStream(node, mediaStream)
  }, [mediaStream])

  useEffect(() => {
    if (!mediaStream) {
      setMicLevel(0)
      return
    }
    if (!mediaStream.getAudioTracks().length) {
      setMicLevel(0)
      return
    }
    const audioContext = new AudioContext()
    const source = audioContext.createMediaStreamSource(mediaStream)
    const analyser = audioContext.createAnalyser()
    analyser.fftSize = 1_024
    source.connect(analyser)
    const values = new Uint8Array(analyser.fftSize)
    let animationFrame = 0
    let smoothedLevel = 0
    let previousFrameAt = performance.now()
    if (audioContext.state === 'suspended') audioContext.resume().catch(() => {})
    function measure(now: number) {
      analyser.getByteTimeDomainData(values)
      const targetLevel = rmsToVuLevel(calculateRms(values))
      smoothedLevel = smoothVuLevel(smoothedLevel, targetLevel, Math.min(100, now - previousFrameAt))
      previousFrameAt = now
      setMicLevel(smoothedLevel)
      animationFrame = requestAnimationFrame(measure)
    }
    animationFrame = requestAnimationFrame(measure)
    return () => {
      cancelAnimationFrame(animationFrame)
      source.disconnect()
      audioContext.close()
    }
  }, [mediaStream])

  useEffect(() => {
    if (status !== 'recording') return
    const timer = window.setInterval(() => setElapsedMs(performance.now() - recordingStartedAt.current), 250)
    return () => window.clearInterval(timer)
  }, [status])

  async function prepareDevices(nextCameraId = cameraId, nextMicrophoneId = microphoneId) {
    setError('')
    try {
      const permissions = await window.recallSync.requestMediaPermissions()
      if (!permissions.camera || !permissions.microphone) throw new Error('カメラまたはマイクの権限がありません。OS設定を確認してください。')
      mediaStream?.getTracks().forEach(track => track.stop())
      const stream = await navigator.mediaDevices.getUserMedia({
        video: nextCameraId ? { deviceId: { exact: nextCameraId }, width: { ideal: 1920 }, height: { ideal: 1080 } } : { width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: nextMicrophoneId ? { deviceId: { exact: nextMicrophoneId }, echoCancellation: true, noiseSuppression: true } : { echoCancellation: true, noiseSuppression: true },
      })
      setMediaStream(stream)
      const allDevices = await navigator.mediaDevices.enumerateDevices()
      const usable = allDevices
        .filter(device => device.kind === 'videoinput' || device.kind === 'audioinput')
        .map((device, index) => ({
          deviceId: device.deviceId,
          label: device.label || `${device.kind === 'videoinput' ? 'カメラ' : 'マイク'} ${index + 1}`,
          kind: device.kind,
        }))
      setDevices(usable)
      const videoTrackId = stream.getVideoTracks()[0]?.getSettings().deviceId || ''
      const audioTrackId = stream.getAudioTracks()[0]?.getSettings().deviceId || ''
      setCameraId(videoTrackId)
      setMicrophoneId(audioTrackId)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  function appendVideos(selected: MediaSource[]) {
    if (!selected.length) return
    setSources(previous => {
      const hasReference = previous.some(source => source.isReference)
      return [...previous, ...selected.map((source, index) => ({
        ...source,
        isReference: !hasReference && index === 0,
      }))]
    })
    setSelectedSourceId(previous => previous || selected[0].id)
  }

  async function addVideos() {
    appendVideos(await window.recallSync.selectVideos())
  }

  function handleVideoDragEnter(event: ReactDragEvent<HTMLElement>) {
    if (!isFileDrag(event.dataTransfer.types)) return
    event.preventDefault()
    videoDragDepth.current += 1
    setVideoDragActive(true)
  }

  function handleVideoDragOver(event: ReactDragEvent<HTMLElement>) {
    if (!isFileDrag(event.dataTransfer.types)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }

  function handleVideoDragLeave(event: ReactDragEvent<HTMLElement>) {
    if (!isFileDrag(event.dataTransfer.types)) return
    event.preventDefault()
    videoDragDepth.current = Math.max(0, videoDragDepth.current - 1)
    if (videoDragDepth.current === 0) setVideoDragActive(false)
  }

  async function handleVideoDrop(event: ReactDragEvent<HTMLElement>) {
    if (!isFileDrag(event.dataTransfer.types)) return
    event.preventDefault()
    event.stopPropagation()
    videoDragDepth.current = 0
    setVideoDragActive(false)
    setError('')
    const droppedFiles = Array.from(event.dataTransfer.files)
    const collected = collectDroppedVideoPaths(droppedFiles, file => window.recallSync.getPathForFile(file))
    try {
      const selected = await window.recallSync.registerDroppedVideos(collected.paths)
      appendVideos(selected)
      const rejectedCount = collected.rejectedCount + collected.paths.length - selected.length
      if (rejectedCount > 0) {
        setWarning(`${rejectedCount}件は対応動画ではないか、読み込めないため追加しませんでした。`)
      } else if (selected.length) {
        setWarning('')
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  function updateSource(sourceId: string, update: Partial<MediaSource>) {
    setSources(previous => previous.map(source => source.id === sourceId ? { ...source, ...update } : source))
  }

  function makeReference(sourceId: string) {
    setSources(previous => previous.map(source => ({
      ...source,
      isReference: source.id === sourceId,
      offsetMs: source.id === sourceId ? 0 : source.offsetMs,
    })))
  }

  function removeSource(sourceId: string) {
    setSources(previous => {
      const removed = previous.find(source => source.id === sourceId)
      const remaining = previous.filter(source => source.id !== sourceId)
      if (removed?.isReference && remaining[0]) remaining[0] = { ...remaining[0], isReference: true, offsetMs: 0 }
      return remaining
    })
    setSelectedSourceId(previous => previous === sourceId ? '' : previous)
  }

  async function startSession() {
    setError('')
    setWarning('')
    if (!participantCode.trim()) return setError('参加者コードを入力してください。')
    if (!sources.some(source => source.visible)) return setError('表示する作業動画を1本以上選択してください。')
    if (!mediaStream) return setError('先にカメラとマイクを準備してください。')
    const mimeType = chooseRecordingMimeType()
    if (!mimeType) return setError('この環境では対応する録画形式を利用できません。')
    setStatus('starting')
    let startedSessionId: string | null = null
    try {
      const cameraLabel = devices.find(device => device.deviceId === cameraId)?.label || 'Camera'
      const microphoneLabel = devices.find(device => device.deviceId === microphoneId)?.label || 'Microphone'
      const result = await window.recallSync.startSession({
        participantCode: participantCode.trim(),
        notes,
        sources,
        playbackMode,
        focusLayout,
        displayMode,
        displayId,
        recordingMimeType: mimeType,
        cameraLabel,
        microphoneLabel,
      })
      if (result.canceled || !result.sessionId) {
        setStatus('setup')
        return
      }

      const id = result.sessionId
      startedSessionId = id
      setSessionId(id)
      setPackagePath(result.packagePath || '')
      const recorder = new MediaRecorder(mediaStream, {
        mimeType,
        videoBitsPerSecond: 4_000_000,
        audioBitsPerSecond: 128_000,
      })
      recorderRef.current = recorder
      recorder.addEventListener('dataavailable', event => {
        if (!event.data.size) return
        const write = event.data.arrayBuffer()
          .then(buffer => window.recallSync.appendRecordingChunk(id, new Uint8Array(buffer)))
        pendingChunkWrites.current.add(write)
        write.finally(() => pendingChunkWrites.current.delete(write))
      })
      await new Promise<void>((resolve, reject) => {
        recorder.addEventListener('start', () => resolve(), { once: true })
        recorder.addEventListener('error', event => reject(new Error(`録画を開始できませんでした: ${event}`)), { once: true })
        recorder.start(1_000)
      })
      await window.recallSync.markRecordingStarted(id)
      const nextFocusConfig: FocusConfig = {
        sessionId: id,
        sources,
        playbackMode,
        layout: focusLayout,
        displayMode,
      }
      await window.recallSync.openFocusWindow(nextFocusConfig, displayId, displayMode === 'single-window')
      setActiveFocusConfig(displayMode === 'single-window' ? nextFocusConfig : null)
      recordingStartedAt.current = performance.now()
      setElapsedMs(0)
      setStatus('recording')
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      setError(message)
      setStatus('setup')
      setActiveFocusConfig(null)
      if (startedSessionId) await window.recallSync.abortSession(startedSessionId, message).catch(() => {})
    }
  }

  async function changeActiveFocusLayout(nextLayout: FocusLayout) {
    if (nextLayout === focusLayout) return
    const previousLayout = focusLayout
    setFocusLayout(nextLayout)
    if (displayMode === 'single-window') {
      setActiveFocusConfig(previous => previous ? { ...previous, layout: nextLayout } : previous)
    }
    if (status !== 'recording' || !sessionId) return
    setError('')
    try {
      const updated = await window.recallSync.updateFocusLayout(nextLayout)
      if (!updated) throw new Error('作業動画の表示が開いていないため、並べ方を変更できません。')
      window.recallSync.appendEvent(sessionId, {
        event_type: 'FOCUS_LAYOUT_CHANGE',
        previous_layout: previousLayout,
        layout: nextLayout,
      }).catch(() => {})
    } catch (cause) {
      setFocusLayout(previousLayout)
      if (displayMode === 'single-window') {
        setActiveFocusConfig(previous => previous ? { ...previous, layout: previousLayout } : previous)
      }
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  async function stopSession() {
    if (!sessionId || !recorderRef.current) return
    setStopConfirmationOpen(false)
    setStatus('stopping')
    setError('')
    try {
      sendCommand({ type: 'pause' })
      const recorder = recorderRef.current
      if (recorder.state !== 'inactive') {
        await new Promise<void>(resolve => {
          recorder.addEventListener('stop', () => resolve(), { once: true })
          recorder.stop()
        })
      }
      await Promise.all([...pendingChunkWrites.current])
      const result = await window.recallSync.finishSession(sessionId)
      setPackagePath(result.packagePath)
      setStatus('complete')
      setActiveFocusConfig(null)
      mediaStream?.getTracks().forEach(track => track.stop())
      setMediaStream(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      setStatus('recording')
    }
  }

  function startNewSession() {
    mediaStreamRef.current?.getTracks().forEach(track => track.stop())
    recorderRef.current = null
    pendingChunkWrites.current.clear()
    embeddedCommandHandler.current = null
    offsetPreviewCommandHandler.current = null
    recordingStartedAt.current = 0
    setParticipantCode('')
    setNotes('')
    mediaStreamRef.current = null
    setMediaStream(null)
    setMicLevel(0)
    setSessionId(null)
    setPackagePath('')
    setElapsedMs(0)
    setFocusState(null)
    setOffsetPreviewState(null)
    setOffsetPreviewScrubbingMs(null)
    setScrubbingMs(null)
    setActiveFocusConfig(null)
    setFocusLayout('auto')
    setMarkers([])
    setError('')
    setWarning('')
    setStopConfirmationOpen(false)
    setStatus('setup')
  }

  function sendCommand(command: PlaybackCommand) {
    if (displayMode === 'single-window' && embeddedCommandHandler.current) {
      embeddedCommandHandler.current(command)
      return
    }
    window.recallSync.sendPlaybackCommand(command)
  }

  function sendOffsetPreviewCommand(command: PlaybackCommand) {
    offsetPreviewCommandHandler.current?.(command)
  }

  const cameraDevices = devices.filter(device => device.kind === 'videoinput')
  const microphoneDevices = devices.filter(device => device.kind === 'audioinput')
  const isActive = status === 'recording' || status === 'stopping'
  const visibleSources = sources.filter(source => source.visible)
  const offsetPreviewConfig = useMemo<FocusConfig>(() => ({
    sessionId: 'offset-preview',
    sources,
    playbackMode: 'linked',
    layout: 'auto',
    displayMode: 'single-window',
  }), [sources])
  const offsetPreviewDurationCandidates = visibleSources.map(source => {
    const position = offsetPreviewState?.positions.find(item => item.sourceId === source.id)
    return position?.durationMs === null || position?.durationMs === undefined
      ? null
      : position.durationMs + source.offsetMs
  }).filter((value): value is number => value !== null && Number.isFinite(value))
  const offsetPreviewSeekMaxMs = Math.max(0, ...offsetPreviewDurationCandidates)
  const offsetPreviewRawSeekMs = offsetPreviewState?.alignedMs ?? 0
  const offsetPreviewSeekValueMs = Math.min(
    Math.max(0, offsetPreviewScrubbingMs ?? offsetPreviewRawSeekMs),
    Math.max(0, offsetPreviewSeekMaxMs),
  )
  const micMeterTone = micLevel >= 0.85 ? 'high' : micLevel >= 0.65 ? 'medium' : 'normal'
  const activeSeekSource = playbackMode === 'independent'
    ? visibleSources.find(source => source.id === selectedSourceId) || visibleSources[0]
    : visibleSources.find(source => source.isReference) || visibleSources[0]
  const activeSeekPosition = focusState?.positions.find(position => position.sourceId === activeSeekSource?.id)
  const activePlaybackIsPlaying = playbackMode === 'independent'
    ? activeSeekPosition?.playbackState === 'playing'
    : focusState?.playing === true
  const linkedDurationCandidates = visibleSources.map(source => {
    const position = focusState?.positions.find(item => item.sourceId === source.id)
    return position?.durationMs === null || position?.durationMs === undefined
      ? null
      : position.durationMs + source.offsetMs
  }).filter((value): value is number => value !== null && Number.isFinite(value))
  const seekMaxMs = playbackMode === 'linked'
    ? Math.max(0, ...linkedDurationCandidates)
    : activeSeekPosition?.durationMs ?? 0
  const rawSeekValueMs = playbackMode === 'linked'
    ? focusState?.alignedMs ?? 0
    : activeSeekPosition?.mediaMs ?? 0
  const seekValueMs = Math.min(Math.max(0, scrubbingMs ?? rawSeekValueMs), Math.max(0, seekMaxMs))

  function previewSeek(valueMs: number) {
    setScrubbingMs(valueMs)
  }

  function commitSeek(valueMs: number) {
    if (!activeSeekSource || seekMaxMs <= 0) return
    setScrubbingMs(valueMs)
    const seekKey = `${playbackMode}:${activeSeekSource.id}`
    const now = performance.now()
    const previous = lastCommittedSeek.current
    if (!previous || previous.key !== seekKey || previous.valueMs !== valueMs || now - previous.atMs > 250) {
      lastCommittedSeek.current = { key: seekKey, valueMs, atMs: now }
      sendCommand({
        type: 'seek-aligned',
        alignedMs: playbackMode === 'linked' ? valueMs : valueMs + activeSeekSource.offsetMs,
        sourceId: playbackMode === 'independent' ? activeSeekSource.id : undefined,
      })
    }
    scheduleScrubbingRelease()
  }

  function scheduleScrubbingRelease() {
    if (scrubReleaseTimer.current) window.clearTimeout(scrubReleaseTimer.current)
    scrubReleaseTimer.current = window.setTimeout(() => {
      setScrubbingMs(null)
      scrubReleaseTimer.current = null
    }, 350)
  }

  function cancelScrubbing() {
    setScrubbingMs(null)
    if (scrubReleaseTimer.current) window.clearTimeout(scrubReleaseTimer.current)
    scrubReleaseTimer.current = null
  }

  function commitOffsetPreviewSeek(valueMs: number) {
    if (offsetPreviewSeekMaxMs <= 0) return
    setOffsetPreviewScrubbingMs(valueMs)
    sendOffsetPreviewCommand({ type: 'seek-aligned', alignedMs: valueMs })
    if (offsetPreviewScrubReleaseTimer.current) window.clearTimeout(offsetPreviewScrubReleaseTimer.current)
    offsetPreviewScrubReleaseTimer.current = window.setTimeout(() => {
      setOffsetPreviewScrubbingMs(null)
      offsetPreviewScrubReleaseTimer.current = null
    }, 350)
  }

  function cancelOffsetPreviewScrubbing() {
    setOffsetPreviewScrubbingMs(null)
    if (offsetPreviewScrubReleaseTimer.current) window.clearTimeout(offsetPreviewScrubReleaseTimer.current)
    offsetPreviewScrubReleaseTimer.current = null
  }

  return (
    <main className="control-app">
      <header className="app-header">
        <div>
          <h1>RecallSync</h1>
          <p>刺激回想セッション記録</p>
        </div>
        <div className={`status-pill status-${status}`}>
          {status === 'setup' && '準備中'}
          {status === 'starting' && '開始処理中'}
          {status === 'recording' && `● 録画中 ${formatTimestamp(elapsedMs, { millis: false })}`}
          {status === 'stopping' && '保存中'}
          {status === 'complete' && '保存完了'}
        </div>
      </header>

      {error && <div className="message error-message">{error}</div>}
      {warning && <div className="message warning-message">{warning}</div>}

      {(status === 'setup' || status === 'starting') && (
        <div className="setup-layout">
          <section className="panel session-panel">
            <div className="section-heading">
              <div><span className="step">1</span><h2>セッション</h2></div>
            </div>
            <label className="field-label" htmlFor="participant-code">参加者コード</label>
            <input id="participant-code" className="text-input" value={participantCode} onChange={event => setParticipantCode(event.target.value)} placeholder="例: P012" />
            <label className="field-label" htmlFor="session-notes">実施条件・メモ</label>
            <textarea id="session-notes" className="text-area" value={notes} onChange={event => setNotes(event.target.value)} rows={3} />
          </section>

          <section
            className={`panel sources-panel${videoDragActive ? ' video-drag-active' : ''}`}
            onDragEnter={handleVideoDragEnter}
            onDragOver={handleVideoDragOver}
            onDragLeave={handleVideoDragLeave}
            onDrop={handleVideoDrop}
          >
            <div className="section-heading">
              <div><span className="step">2</span><h2>作業動画</h2></div>
              <button className="secondary-button" type="button" onClick={addVideos}>＋ 動画を追加</button>
            </div>
            <div className="video-drop-hint" aria-live="polite">
              <strong>{videoDragActive ? 'ここにドロップして追加' : '動画ファイルをドラッグ＆ドロップ'}</strong>
              <span>複数ファイルをまとめて追加できます</span>
            </div>
            {!sources.length && <div className="empty-state">まだ作業動画が追加されていません。</div>}
            <div className="source-list">
              {sources.map((source, index) => (
                <div className="source-row" key={source.id}>
                  <div className="source-main">
                    <label className="check-label"><input type="checkbox" checked={source.visible} onChange={event => updateSource(source.id, { visible: event.target.checked })} />表示</label>
                    <span className="source-index">{index + 1}</span>
                    <span className="source-name">{source.name}</span>
                  </div>
                  <div className="source-settings">
                    <label className="radio-label"><input type="radio" name="reference" checked={source.isReference} onChange={() => makeReference(source.id)} />基準</label>
                    <label className="offset-field">オフセット
                      <input
                        key={`${source.id}-${source.isReference}`}
                        className="offset-input"
                        defaultValue={formatTimestamp(source.offsetMs, { signed: true })}
                        disabled={source.isReference}
                        onKeyDown={event => {
                          if (event.key === 'Enter') event.currentTarget.blur()
                        }}
                        onBlur={event => {
                          const parsed = parseOffset(event.target.value)
                          if (parsed === null) {
                            event.target.value = formatTimestamp(source.offsetMs, { signed: true })
                            return
                          }
                          updateSource(source.id, { offsetMs: parsed })
                          event.target.value = formatTimestamp(parsed, { signed: true })
                        }}
                      />
                    </label>
                    <button className="icon-button" type="button" aria-label={`${source.name}を削除`} onClick={() => removeSource(source.id)}>×</button>
                  </div>
                </div>
              ))}
            </div>
            <div className="inline-fields">
              <label className="select-field">再生方式
                <select value={playbackMode} onChange={event => setPlaybackMode(event.target.value as PlaybackMode)}>
                  <option value="linked">連動再生</option>
                  <option value="independent">独立再生</option>
                </select>
              </label>
              <label className="select-field">動画の並べ方
                <select value={focusLayout} onChange={event => setFocusLayout(event.target.value as FocusLayout)}>
                  <option value="auto">自動（動画本数に合わせる）</option>
                  <option value="single">1本だけ表示</option>
                  <option value="split">最大2本・左右分割</option>
                  <option value="grid">最大4本・2×2分割</option>
                </select>
              </label>
              <label className="select-field">表示方式
                <select value={displayMode} onChange={event => setDisplayMode(event.target.value as DisplayMode)}>
                  <option value="single-window">単一画面（動画＋操作パネル）</option>
                  <option value="separate-window">分離表示（移動・リサイズ可能な別ウィンドウ）</option>
                </select>
              </label>
              {displayMode === 'separate-window' && <label className="select-field">動画の表示モニター
                <select value={displayId ?? ''} onChange={event => setDisplayId(Number(event.target.value))}>
                  {displays.map(display => <option key={display.id} value={display.id}>{display.label} {display.size}{display.primary ? '（メイン）' : ''}</option>)}
                </select>
              </label>}
            </div>
          </section>

          <section className="panel devices-panel">
            <div className="section-heading">
              <div><span className="step">3</span><h2>振り返り録画</h2></div>
              <button className="secondary-button" type="button" onClick={() => prepareDevices()}>カメラ・マイクを準備</button>
            </div>
            <div className="device-grid">
              <div className="camera-preview-wrap">
                {mediaStream ? <video ref={attachPreview} className="camera-preview" autoPlay muted playsInline /> : <div className="camera-placeholder">カメラプレビュー</div>}
                <div className={`mic-meter mic-meter-${micMeterTone}`} role="progressbar" aria-label="マイク入力レベル" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(micLevel * 100)}><span style={{ width: `${micLevel * 100}%` }} /></div>
              </div>
              <div className="device-controls">
                <label className="select-field">カメラ
                  <select value={cameraId} disabled={!devices.length} onChange={event => { setCameraId(event.target.value); prepareDevices(event.target.value, microphoneId) }}>
                    {cameraDevices.map(device => <option key={device.deviceId} value={device.deviceId}>{device.label}</option>)}
                  </select>
                </label>
                <label className="select-field">マイク
                  <select value={microphoneId} disabled={!devices.length} onChange={event => { setMicrophoneId(event.target.value); prepareDevices(cameraId, event.target.value) }}>
                    {microphoneDevices.map(device => <option key={device.deviceId} value={device.deviceId}>{device.label}</option>)}
                  </select>
                </label>
                <p className="help-text">作業動画に音声がある場合は、マイクへの回り込みを防ぐためヘッドホンを使用してください。</p>
              </div>
            </div>
          </section>

          {visibleSources.length > 0 && <section className="panel offset-preview-panel">
            <div className="section-heading">
              <div><h2>オフセットプレビュー</h2></div>
              <span>{offsetPreviewState?.playing ? 'プレビュー再生中' : '停止中'}</span>
            </div>
            <p className="offset-preview-help">入力したオフセットを反映して連動再生します。セッション録画やイベントログには記録されません。</p>
            <div className="offset-preview-layout">
              <div className="offset-preview-stage">
                <FocusView
                  embeddedConfig={offsetPreviewConfig}
                  registerCommandHandler={registerOffsetPreviewCommandHandler}
                  previewMode
                  onStateChange={setOffsetPreviewState}
                />
              </div>
              <div className="offset-preview-controls">
                <div className="playback-controls">
                  <button type="button" onClick={() => sendOffsetPreviewCommand({ type: 'seek-relative', deltaMs: -5_000 })}>−5秒</button>
                  <button
                    type="button"
                    className={offsetPreviewState?.playing ? 'pause-button' : 'play-button'}
                    aria-label={offsetPreviewState?.playing ? 'プレビューを一時停止' : 'プレビューを再生'}
                    onClick={() => sendOffsetPreviewCommand({ type: 'toggle-playback' })}
                  >{offsetPreviewState?.playing ? 'Ⅱ 一時停止' : '▶ 再生'}</button>
                  <button type="button" onClick={() => sendOffsetPreviewCommand({ type: 'seek-relative', deltaMs: 5_000 })}>＋5秒</button>
                </div>
                <div className="playback-scrubber">
                  <div className="scrubber-heading"><strong>整列後の再生位置</strong><span>オフセット適用済み</span></div>
                  <input
                    type="range"
                    min={0}
                    max={Math.max(1, offsetPreviewSeekMaxMs)}
                    step={100}
                    value={offsetPreviewSeekValueMs}
                    disabled={offsetPreviewSeekMaxMs <= 0}
                    aria-label="オフセットプレビューの再生位置"
                    onChange={event => setOffsetPreviewScrubbingMs(Number(event.target.value))}
                    onPointerUp={event => commitOffsetPreviewSeek(Number(event.currentTarget.value))}
                    onPointerCancel={cancelOffsetPreviewScrubbing}
                    onKeyUp={event => commitOffsetPreviewSeek(Number(event.currentTarget.value))}
                  />
                  <div className="scrubber-times">
                    <span>{formatTimestamp(offsetPreviewSeekValueMs, { millis: false })}</span>
                    <span>{formatTimestamp(offsetPreviewSeekMaxMs > 0 ? offsetPreviewSeekMaxMs : null, { millis: false })}</span>
                  </div>
                </div>
                <div className="offset-preview-positions">
                  {visibleSources.slice(0, 4).map(source => {
                    const position = offsetPreviewState?.positions.find(item => item.sourceId === source.id)
                    return <div className="offset-preview-position" key={source.id}>
                      <span>{source.name}</span>
                      <strong>{formatTimestamp(position?.mediaMs ?? null)}</strong>
                      <small>整列 {formatTimestamp(position?.mediaMs === null || position?.mediaMs === undefined ? null : position.mediaMs + source.offsetMs)} / {formatTimestamp(source.offsetMs, { signed: true })}</small>
                    </div>
                  })}
                </div>
              </div>
            </div>
          </section>}

          <div className="start-row">
            <span>開始時にセッションの保存先を選択します。</span>
            <button className="primary-button" type="button" disabled={status === 'starting'} onClick={startSession}>{status === 'starting' ? '開始しています…' : '録画を開始'}</button>
          </div>
        </div>
      )}

      {isActive && (
        <div className={`recording-layout ${displayMode === 'single-window' ? 'single-window-layout' : ''}`}>
          {activeFocusConfig && <section className="panel embedded-video-panel">
            <div className="section-heading"><div><h2>作業動画</h2></div><span>{focusState?.playing ? '再生中' : '停止中'}</span></div>
            <FocusView embeddedConfig={activeFocusConfig} registerCommandHandler={registerEmbeddedCommandHandler} />
          </section>}
          <section className="panel recording-preview-panel">
            <div className="section-heading"><div><h2>振り返り録画</h2></div><span className="record-dot">● REC</span></div>
            <video ref={attachPreview} className="recording-preview" autoPlay muted playsInline />
            <div className={`mic-meter large mic-meter-${micMeterTone}`} role="progressbar" aria-label="マイク入力レベル" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(micLevel * 100)}><span style={{ width: `${micLevel * 100}%` }} /></div>
            <p className="path-label">保存先: {packagePath}</p>
          </section>

          <section className="panel playback-panel">
            <div className="section-heading"><div><h2>動画操作</h2></div><span>{displayMode === 'single-window' ? '単一画面' : '分離表示'} ・ {focusState?.playing ? '再生中' : '停止中'}</span></div>
            <div className="runtime-playback-options">
              <label className="select-field">動画の並べ方
                <select value={focusLayout} disabled={status === 'stopping'} onChange={event => changeActiveFocusLayout(event.target.value as FocusLayout)}>
                  <option value="auto">自動</option>
                  <option value="single">1本表示</option>
                  <option value="split">左右2分割</option>
                  <option value="grid">2×2分割</option>
                </select>
              </label>
              {playbackMode === 'independent' && (
                <label className="select-field">操作する動画
                  <select value={selectedSourceId} onChange={event => setSelectedSourceId(event.target.value)}>
                    {sources.filter(source => source.visible).map(source => <option key={source.id} value={source.id}>{source.name}</option>)}
                  </select>
                </label>
              )}
            </div>
            <div className="playback-controls">
              <button type="button" onClick={() => sendCommand({ type: 'seek-relative', deltaMs: -5_000, sourceId: playbackMode === 'independent' ? selectedSourceId : undefined })}>−5秒</button>
              <button
                type="button"
                className={activePlaybackIsPlaying ? 'pause-button' : 'play-button'}
                aria-label={activePlaybackIsPlaying ? '動画を一時停止' : '動画を再生'}
                onClick={() => sendCommand({ type: 'toggle-playback', sourceId: playbackMode === 'independent' ? selectedSourceId : undefined })}
              >{activePlaybackIsPlaying ? 'Ⅱ 一時停止' : '▶ 再生'}</button>
              <button type="button" onClick={() => sendCommand({ type: 'seek-relative', deltaMs: 5_000, sourceId: playbackMode === 'independent' ? selectedSourceId : undefined })}>＋5秒</button>
            </div>
            <div className="playback-scrubber">
              <div className="scrubber-heading">
                <strong>再生位置</strong>
                <span>{playbackMode === 'linked' ? '連動タイムライン' : activeSeekSource?.name}</span>
              </div>
              <input
                type="range"
                min={0}
                max={Math.max(1, seekMaxMs)}
                step={100}
                value={seekValueMs}
                disabled={seekMaxMs <= 0}
                aria-label={playbackMode === 'linked' ? '連動再生位置' : `${activeSeekSource?.name || '動画'}の再生位置`}
                onChange={event => previewSeek(Number(event.target.value))}
                onPointerUp={event => commitSeek(Number(event.currentTarget.value))}
                onPointerCancel={cancelScrubbing}
                onKeyUp={event => commitSeek(Number(event.currentTarget.value))}
              />
              <div className="scrubber-times">
                <span>{formatTimestamp(seekValueMs, { millis: false })}</span>
                <span>{formatTimestamp(seekMaxMs > 0 ? seekMaxMs : null, { millis: false })}</span>
              </div>
            </div>
            <div className="position-table">
              {sources.map(source => {
                const position = focusState?.positions.find(item => item.sourceId === source.id)
                return <div className="position-row" key={source.id}><span>{source.name}</span><strong>{formatTimestamp(position?.mediaMs ?? null)}</strong><span>{position?.playbackState || '待機'}</span></div>
              })}
            </div>
            <button className="marker-button" type="button" onClick={() => sendCommand({ type: 'create-marker' })}>＋ この場面を記録 <kbd>M</kbd></button>
          </section>

          <section className="panel markers-panel">
            <div className="section-heading"><div><h2>マーカー</h2></div><span>{markers.length}件</span></div>
            <div className="marker-list">
              {!markers.length && <div className="empty-state">まだマーカーはありません。</div>}
              {markers.map(marker => (
                <div className="marker-row" key={marker.id}>
                  <strong>マーカー {marker.sequence}</strong>
                  <span>振り返り {formatTimestamp(marker.recallMediaMs)}</span>
                  <small>{marker.positions.filter(position => position.mediaMs !== null).map(position => {
                    const source = sources.find(item => item.id === position.sourceId)
                    return `${source?.name || position.sourceId}: ${formatTimestamp(position.mediaMs)}`
                  }).join(' / ')}</small>
                </div>
              ))}
            </div>
            <button className="stop-button" type="button" disabled={status === 'stopping'} onClick={() => setStopConfirmationOpen(true)}>{status === 'stopping' ? '保存しています…' : 'セッションを終了して保存'}</button>
          </section>
        </div>
      )}

      <SessionEndConfirmation
        open={stopConfirmationOpen && status === 'recording'}
        busy={status === 'stopping'}
        onCancel={() => setStopConfirmationOpen(false)}
        onConfirm={() => { void stopSession() }}
      />

      {status === 'complete' && (
        <section className="complete-state">
          <div className="complete-icon">✓</div>
          <h2>セッションを保存しました</h2>
          <p>{packagePath}</p>
          <button className="primary-button" type="button" onClick={startNewSession}>新しいセッション</button>
        </section>
      )}
    </main>
  )
}
