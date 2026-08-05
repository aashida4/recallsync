import { describe, expect, it, vi } from 'vitest'
import { collectDroppedVideoPaths, isFileDrag, isSupportedVideoName } from './video-drop'

describe('video drop', () => {
  it('recognizes file drags and supported video extensions case-insensitively', () => {
    expect(isFileDrag(['text/plain', 'Files'])).toBe(true)
    expect(isSupportedVideoName('WORLD.MP4')).toBe(true)
    expect(isSupportedVideoName('notes.txt')).toBe(false)
  })

  it('collects multiple supported paths and rejects other files', () => {
    const getPath = vi.fn((file: { name: string }) => `/videos/${file.name}`)
    const result = collectDroppedVideoPaths([
      { name: 'first.mp4' },
      { name: 'second.mov' },
      { name: 'readme.pdf' },
    ], getPath)

    expect(result).toEqual({
      paths: ['/videos/first.mp4', '/videos/second.mov'],
      rejectedCount: 1,
    })
    expect(getPath).toHaveBeenCalledTimes(2)
  })
})
