import { describe, expect, it, vi } from 'vitest'
import { attachMediaStream } from './media'

describe('attachMediaStream', () => {
  it('reattaches the same stream when the preview element is replaced', () => {
    const stream = {} as MediaStream
    const first = { srcObject: null, play: vi.fn(() => Promise.resolve()) } as unknown as HTMLVideoElement
    const replacement = { srcObject: null, play: vi.fn(() => Promise.resolve()) } as unknown as HTMLVideoElement

    attachMediaStream(first, stream)
    attachMediaStream(replacement, stream)

    expect(first.srcObject).toBe(stream)
    expect(replacement.srcObject).toBe(stream)
    expect(replacement.play).toHaveBeenCalledOnce()
  })
})
