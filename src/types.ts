export type PlaybackMode = 'linked' | 'independent'
export type FocusLayout = 'auto' | 'single' | 'split' | 'grid'
export type DisplayMode = 'single-window' | 'separate-window'

export interface MediaSource {
  id: string
  token: string
  name: string
  path: string
  url: string
  sizeBytes: number
  offsetMs: number
  isReference: boolean
  visible: boolean
}

export interface DisplayInfo {
  id: number
  label: string
  primary: boolean
  size: string
}

export interface DeviceOption {
  deviceId: string
  label: string
  kind: MediaDeviceKind
}

export interface SessionStartInput {
  participantCode: string
  notes: string
  sources: MediaSource[]
  playbackMode: PlaybackMode
  focusLayout: FocusLayout
  displayMode: DisplayMode
  displayId: number | null
  recordingMimeType: string
  cameraLabel: string
  microphoneLabel: string
}

export interface SessionStartResult {
  canceled: boolean
  sessionId?: string
  packagePath?: string
}

export interface FocusConfig {
  sessionId: string
  sources: MediaSource[]
  playbackMode: PlaybackMode
  layout: FocusLayout
  displayMode: DisplayMode
}

export interface VideoPosition {
  sourceId: string
  mediaMs: number | null
  durationMs: number | null
  alignedMs: number
  playbackState: 'playing' | 'paused' | 'before' | 'ended'
  visible: boolean
  playbackRate: number
}

export interface MarkerResult {
  id: string
  sequence: number
  sessionMs: number
  recallMediaMs: number
  positions: VideoPosition[]
}

export interface FocusState {
  playing: boolean
  alignedMs: number
  positions: VideoPosition[]
}

export type PlaybackCommand =
  | { type: 'play'; sourceId?: string }
  | { type: 'pause'; sourceId?: string }
  | { type: 'toggle-playback'; sourceId?: string }
  | { type: 'seek-relative'; deltaMs: number; sourceId?: string }
  | { type: 'seek-aligned'; alignedMs: number; sourceId?: string }
  | { type: 'create-marker' }

export interface RecallSyncApi {
  selectVideos(): Promise<MediaSource[]>
  getPathForFile(file: File): string
  registerDroppedVideos(filePaths: string[]): Promise<MediaSource[]>
  listDisplays(): Promise<DisplayInfo[]>
  startSession(input: SessionStartInput): Promise<SessionStartResult>
  markRecordingStarted(sessionId: string): Promise<void>
  appendRecordingChunk(sessionId: string, chunk: Uint8Array): Promise<void>
  appendEvent(sessionId: string, event: Record<string, unknown>): Promise<void>
  finishSession(sessionId: string): Promise<{ packagePath: string }>
  abortSession(sessionId: string, reason: string): Promise<void>
  openFocusWindow(config: FocusConfig, displayId: number | null, embedded: boolean): Promise<void>
  closeFocusWindow(): Promise<void>
  exitFocusFullscreen(): Promise<void>
  getFocusConfig(): Promise<FocusConfig | null>
  updateFocusLayout(layout: FocusLayout): Promise<FocusConfig | null>
  sendPlaybackCommand(command: PlaybackCommand): Promise<void>
  publishFocusState(state: FocusState): Promise<void>
  createMarker(input: { sessionId: string; positions: VideoPosition[]; createdBy: string }): Promise<MarkerResult>
  requestMediaPermissions(): Promise<{ camera: boolean; microphone: boolean }>
  onPlaybackCommand(listener: (command: PlaybackCommand) => void): () => void
  onFocusConfigUpdated(listener: (config: FocusConfig) => void): () => void
  onFocusState(listener: (state: FocusState) => void): () => void
  onMarkerCreated(listener: (marker: MarkerResult) => void): () => void
  onDisplayDisconnected(listener: () => void): () => void
}
