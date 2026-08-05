const { contextBridge } = require('electron')

let appendEventCount = 0
let publishStateCount = 0

const sources = [
  {
    id: 'reference', token: 'reference', name: '基準テスト動画', path: '',
    url: 'recallsync-media://local/fixture', sizeBytes: 0, offsetMs: 0,
    isReference: true, visible: true,
  },
  {
    id: 'offset', token: 'offset', name: 'オフセットテスト動画', path: '',
    url: 'recallsync-media://local/fixture', sizeBytes: 0, offsetMs: 2_000,
    isReference: false, visible: true,
  },
]

contextBridge.exposeInMainWorld('recallSync', {
  listDisplays: async () => [],
  selectVideos: async () => sources,
  onFocusState: () => () => {},
  onMarkerCreated: () => () => {},
  onDisplayDisconnected: () => () => {},
  appendEvent: async () => { appendEventCount += 1 },
  publishFocusState: async () => { publishStateCount += 1 },
})

contextBridge.exposeInMainWorld('offsetPreviewTest', {
  getRecordedCallCounts: () => ({ appendEventCount, publishStateCount }),
})
