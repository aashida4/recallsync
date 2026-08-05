const { contextBridge, ipcRenderer, webUtils } = require('electron')

function subscribe(channel, listener) {
  const handler = (_event, payload) => listener(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

contextBridge.exposeInMainWorld('recallSync', {
  selectVideos: () => ipcRenderer.invoke('media:select-videos'),
  getPathForFile: file => webUtils.getPathForFile(file),
  registerDroppedVideos: filePaths => ipcRenderer.invoke('media:register-dropped-videos', filePaths),
  listDisplays: () => ipcRenderer.invoke('display:list'),
  startSession: input => ipcRenderer.invoke('session:start', input),
  markRecordingStarted: sessionId => ipcRenderer.invoke('session:recording-started', sessionId),
  appendRecordingChunk: (sessionId, chunk) => ipcRenderer.invoke('session:append-recording', sessionId, chunk),
  appendEvent: (sessionId, event) => ipcRenderer.invoke('session:append-event', sessionId, event),
  finishSession: sessionId => ipcRenderer.invoke('session:finish', sessionId),
  abortSession: (sessionId, reason) => ipcRenderer.invoke('session:abort', sessionId, reason),
  openFocusWindow: (config, displayId, embedded) => ipcRenderer.invoke('focus:open', config, displayId, embedded),
  closeFocusWindow: () => ipcRenderer.invoke('focus:close'),
  exitFocusFullscreen: () => ipcRenderer.invoke('focus:exit-fullscreen'),
  getFocusConfig: () => ipcRenderer.invoke('focus:get-config'),
  updateFocusLayout: layout => ipcRenderer.invoke('focus:update-layout', layout),
  sendPlaybackCommand: command => ipcRenderer.invoke('focus:command', command),
  publishFocusState: state => ipcRenderer.invoke('focus:publish-state', state),
  createMarker: input => ipcRenderer.invoke('marker:create', input),
  requestMediaPermissions: () => ipcRenderer.invoke('media:request-permissions'),
  onPlaybackCommand: listener => subscribe('focus:playback-command', listener),
  onFocusConfigUpdated: listener => subscribe('focus:config-updated', listener),
  onFocusState: listener => subscribe('focus:state', listener),
  onMarkerCreated: listener => subscribe('marker:created', listener),
  onDisplayDisconnected: listener => subscribe('display:disconnected', listener),
})
