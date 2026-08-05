import { describe, expect, it } from 'vitest'
import { resolveFocusLayout, retainSplitVideoExpansion, toggleSplitVideoExpansion } from './layout'

describe('resolveFocusLayout', () => {
  it('selects a layout from the number of visible videos', () => {
    expect(resolveFocusLayout('auto', 1)).toBe('single')
    expect(resolveFocusLayout('auto', 2)).toBe('split')
    expect(resolveFocusLayout('auto', 3)).toBe('grid')
    expect(resolveFocusLayout('auto', 4)).toBe('grid')
  })

  it('preserves an explicit one-video layout', () => {
    expect(resolveFocusLayout('single', 4)).toBe('single')
  })

  it('expands a clicked video in split view and restores the split on a second click', () => {
    expect(toggleSplitVideoExpansion(null, 'camera-2', 'split', 2)).toBe('camera-2')
    expect(toggleSplitVideoExpansion('camera-2', 'camera-2', 'split', 2)).toBeNull()
    expect(toggleSplitVideoExpansion('camera-1', 'camera-2', 'split', 2)).toBe('camera-2')
  })

  it('does not expand when the view is not a two-video split', () => {
    expect(toggleSplitVideoExpansion(null, 'camera-1', 'single', 1)).toBeNull()
    expect(toggleSplitVideoExpansion(null, 'camera-1', 'split', 1)).toBeNull()
    expect(toggleSplitVideoExpansion(null, 'camera-1', 'grid', 4)).toBeNull()
  })

  it('clears an expansion when its source is no longer in the split view', () => {
    expect(retainSplitVideoExpansion('camera-1', 'split', ['camera-1', 'camera-2'])).toBe('camera-1')
    expect(retainSplitVideoExpansion('camera-1', 'split', ['camera-2', 'camera-3'])).toBeNull()
    expect(retainSplitVideoExpansion('camera-1', 'grid', ['camera-1', 'camera-2'])).toBeNull()
  })
})
