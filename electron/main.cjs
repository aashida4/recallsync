const path = require('node:path')
const { randomUUID } = require('node:crypto')
const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  powerSaveBlocker,
  protocol,
  screen,
  session,
  systemPreferences,
} = require('electron')
const { SessionStore } = require('./session-store.cjs')
const { focusWindowPlacement } = require('./display-layout.cjs')
const { createMediaResponse } = require('./media-response.cjs')
const { withFocusLayout } = require('./focus-config.cjs')

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

protocol.registerSchemesAsPrivileged([{
  scheme: 'recallsync-media',
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    stream: true,
  },
}])

let controlWindow = null
let focusWindow = null
let focusDisplayId = null
let focusConfig = null
let activeStore = null
let powerSaveBlockerId = null
let quitting = false
const mediaTokens = new Map()
const VIDEO_EXTENSIONS = ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi']
const VIDEO_EXTENSION_SET = new Set(VIDEO_EXTENSIONS.map(extension => `.${extension}`))

function rendererUrl(view = 'control') {
  const devUrl = process.env.RECALLSYNC_DEV_URL
  if (devUrl) return `${devUrl}?view=${encodeURIComponent(view)}`
  return null
}

function secureWindowOptions(overrides = {}) {
  return {
    show: false,
    backgroundColor: '#111a15',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
    ...overrides,
  }
}

function hardenWindow(window) {
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
}

async function loadRenderer(window, view) {
  const url = rendererUrl(view)
  if (url) await window.loadURL(url)
  else await window.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), { query: { view } })
}

async function createControlWindow() {
  controlWindow = new BrowserWindow(secureWindowOptions({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 680,
    title: 'RecallSync',
  }))
  hardenWindow(controlWindow)
  await loadRenderer(controlWindow, 'control')
  controlWindow.show()
  controlWindow.on('close', event => {
    if (activeStore && !quitting) {
      event.preventDefault()
      controlWindow.show()
      controlWindow.focus()
    }
  })
  controlWindow.on('closed', () => { controlWindow = null })
}

function registerMediaProtocol() {
  protocol.handle('recallsync-media', async request => {
    const requestedUrl = new URL(request.url)
    if (requestedUrl.hostname !== 'local') return new Response('Not found', { status: 404 })
    const token = decodeURIComponent(requestedUrl.pathname.slice(1))
    const sourcePath = mediaTokens.get(token)
    if (!sourcePath) return new Response('Not found', { status: 404 })
    return createMediaResponse(sourcePath, request)
  })
}

function isTrustedMediaOrigin(url) {
  return url.startsWith('file://') || url.startsWith('http://127.0.0.1:5173')
}

function configurePermissions() {
  session.defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    return permission === 'media' && isTrustedMediaOrigin(requestingOrigin)
  })
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(permission === 'media' && isTrustedMediaOrigin(webContents.getURL()))
  })
}

function ensureActiveSession(sessionId) {
  if (!activeStore || activeStore.id !== sessionId) throw new Error('Active session does not match')
  return activeStore
}

function startPowerSaveBlocker() {
  if (powerSaveBlockerId === null) powerSaveBlockerId = powerSaveBlocker.start('prevent-display-sleep')
}

function stopPowerSaveBlocker() {
  if (powerSaveBlockerId !== null && powerSaveBlocker.isStarted(powerSaveBlockerId)) {
    powerSaveBlocker.stop(powerSaveBlockerId)
  }
  powerSaveBlockerId = null
}

function closeFocusWindow() {
  if (focusWindow && !focusWindow.isDestroyed()) focusWindow.close()
  focusWindow = null
  focusDisplayId = null
  focusConfig = null
}

async function registerVideoPaths(filePaths) {
  if (!Array.isArray(filePaths)) return []
  const sources = []
  for (const candidate of filePaths) {
    if (typeof candidate !== 'string' || !candidate) continue
    const sourcePath = path.resolve(candidate)
    if (!VIDEO_EXTENSION_SET.has(path.extname(sourcePath).toLowerCase())) continue
    try {
      const stats = await require('node:fs/promises').stat(sourcePath)
      if (!stats.isFile()) continue
      const token = randomUUID()
      mediaTokens.set(token, sourcePath)
      sources.push({
        id: randomUUID(),
        token,
        name: path.basename(sourcePath),
        path: sourcePath,
        url: `recallsync-media://local/${encodeURIComponent(token)}`,
        sizeBytes: stats.size,
        offsetMs: 0,
        isReference: false,
        visible: true,
      })
    } catch (error) {
      console.warn(`Dropped video could not be registered: ${sourcePath}`, error)
    }
  }
  if (sources[0]) sources[0].isReference = true
  return sources
}

function registerIpc() {
  ipcMain.handle('media:select-videos', async () => {
    const result = await dialog.showOpenDialog(controlWindow, {
      title: '作業動画を選択',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Videos', extensions: VIDEO_EXTENSIONS }],
    })
    if (result.canceled) return []
    return registerVideoPaths(result.filePaths)
  })

  ipcMain.handle('media:register-dropped-videos', (_event, filePaths) => registerVideoPaths(filePaths))

  ipcMain.handle('display:list', () => {
    const primaryId = screen.getPrimaryDisplay().id
    return screen.getAllDisplays().map((display, index) => ({
      id: display.id,
      label: display.label || `モニター ${index + 1}`,
      primary: display.id === primaryId,
      size: `${display.size.width}×${display.size.height}`,
    }))
  })

  ipcMain.handle('media:request-permissions', async () => {
    if (process.platform !== 'darwin') return { camera: true, microphone: true }
    const camera = await systemPreferences.askForMediaAccess('camera')
    const microphone = await systemPreferences.askForMediaAccess('microphone')
    return { camera, microphone }
  })

  ipcMain.handle('session:start', async (_event, input) => {
    if (activeStore) throw new Error('Another session is already active')
    const result = await dialog.showOpenDialog(controlWindow, {
      title: 'セッション保存先を選択',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (result.canceled || !result.filePaths[0]) return { canceled: true }
    activeStore = await SessionStore.create(result.filePaths[0], {
      ...input,
      appVersion: app.getVersion(),
    })
    startPowerSaveBlocker()
    return { canceled: false, sessionId: activeStore.id, packagePath: activeStore.packagePath }
  })

  ipcMain.handle('session:recording-started', (_event, sessionId) => ensureActiveSession(sessionId).markRecordingStarted())
  ipcMain.handle('session:append-recording', (_event, sessionId, chunk) => ensureActiveSession(sessionId).appendRecordingChunk(chunk))
  ipcMain.handle('session:append-event', (_event, sessionId, event) => ensureActiveSession(sessionId).appendEvent(event))

  ipcMain.handle('session:finish', async (_event, sessionId) => {
    const store = ensureActiveSession(sessionId)
    closeFocusWindow()
    const result = await store.finish()
    activeStore = null
    stopPowerSaveBlocker()
    return result
  })

  ipcMain.handle('session:abort', async (_event, sessionId, reason) => {
    const store = ensureActiveSession(sessionId)
    closeFocusWindow()
    await store.abort(reason)
    activeStore = null
    stopPowerSaveBlocker()
  })

  ipcMain.handle('focus:open', async (_event, config, displayId, embedded) => {
    closeFocusWindow()
    focusConfig = config
    if (embedded) {
      focusDisplayId = null
      return
    }
    const displays = screen.getAllDisplays()
    const display = displays.find(item => item.id === displayId) || screen.getPrimaryDisplay()
    const controlDisplay = controlWindow ? screen.getDisplayMatching(controlWindow.getBounds()) : screen.getPrimaryDisplay()
    const placement = focusWindowPlacement(displays, display, controlDisplay)
    focusDisplayId = display.id
    focusWindow = new BrowserWindow(secureWindowOptions({
      x: placement.x,
      y: placement.y,
      width: placement.width,
      height: placement.height,
      minWidth: 640,
      minHeight: 360,
      frame: true,
      fullscreen: false,
      fullscreenable: false,
      resizable: true,
      maximizable: true,
      autoHideMenuBar: true,
      title: 'RecallSync Focus',
    }))
    hardenWindow(focusWindow)
    const openedFocusWindow = focusWindow
    const updateFocusDisplay = () => {
      if (!openedFocusWindow.isDestroyed()) {
        focusDisplayId = screen.getDisplayMatching(openedFocusWindow.getBounds()).id
      }
    }
    openedFocusWindow.on('move', updateFocusDisplay)
    await loadRenderer(focusWindow, 'focus')
    focusWindow.show()
    focusWindow.focus()
    focusWindow.on('closed', () => {
      focusWindow = null
      focusDisplayId = null
      focusConfig = null
    })
  })

  ipcMain.handle('focus:close', () => closeFocusWindow())
  ipcMain.handle('focus:exit-fullscreen', () => {
    if (focusWindow?.isFullScreen()) focusWindow.setFullScreen(false)
  })
  ipcMain.handle('focus:get-config', () => focusConfig)
  ipcMain.handle('focus:update-layout', (_event, layout) => {
    focusConfig = withFocusLayout(focusConfig, layout)
    if (focusConfig) focusWindow?.webContents.send('focus:config-updated', focusConfig)
    return focusConfig
  })
  ipcMain.handle('focus:command', (_event, command) => {
    ;(focusWindow || controlWindow)?.webContents.send('focus:playback-command', command)
  })
  ipcMain.handle('focus:publish-state', (_event, state) => {
    controlWindow?.webContents.send('focus:state', state)
  })

  ipcMain.handle('marker:create', async (_event, input) => {
    const marker = await ensureActiveSession(input.sessionId).createMarker(input)
    controlWindow?.webContents.send('marker:created', marker)
    focusWindow?.webContents.send('marker:created', marker)
    return marker
  })
}

app.whenReady().then(async () => {
  registerMediaProtocol()
  configurePermissions()
  registerIpc()
  screen.on('display-removed', async (_event, display) => {
    if (display.id !== focusDisplayId) return
    focusWindow?.webContents.send('focus:playback-command', { type: 'pause' })
    if (activeStore) {
      await activeStore.appendEvent({
        event_type: 'DISPLAY_DISCONNECTED',
        display_id: display.id,
      })
    }
    closeFocusWindow()
    controlWindow?.webContents.send('display:disconnected')
    controlWindow?.show()
    controlWindow?.focus()
  })
  await createControlWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createControlWindow()
  })
})

app.on('before-quit', event => {
  if (quitting || !activeStore) return
  event.preventDefault()
  quitting = true
  activeStore.abort('application-quit').finally(() => {
    activeStore = null
    stopPowerSaveBlocker()
    app.quit()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
