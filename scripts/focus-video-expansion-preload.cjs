const { contextBridge } = require('electron')

const sources = ['left', 'right'].map((id, index) => ({
  id,
  token: id,
  name: index === 0 ? '左のテスト動画' : '右のテスト動画',
  path: '',
  url: `recallsync-media://local/${id}`,
  sizeBytes: 0,
  offsetMs: 0,
  isReference: index === 0,
  visible: true,
}))

contextBridge.exposeInMainWorld('recallSync', {
  getFocusConfig: async () => ({
    sessionId: 'focus-video-expansion-smoke',
    sources,
    playbackMode: 'independent',
    layout: 'split',
    displayMode: 'separate-window',
  }),
  onFocusConfigUpdated: () => () => {},
  onPlaybackCommand: () => () => {},
  appendEvent: async () => {},
  createMarker: async () => ({
    id: 'marker', sequence: 1, sessionMs: 0, recallMediaMs: 0, positions: [],
  }),
  publishFocusState: async () => {},
  exitFocusFullscreen: async () => {},
})
