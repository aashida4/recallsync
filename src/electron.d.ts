import type { RecallSyncApi } from './types'

declare global {
  interface Window {
    recallSync: RecallSyncApi
  }
}

export {}
