import type { FocusLayout } from '../types'

export type ResolvedFocusLayout = Exclude<FocusLayout, 'auto'>

export function resolveFocusLayout(layout: FocusLayout, visibleVideoCount: number): ResolvedFocusLayout {
  if (layout !== 'auto') return layout
  if (visibleVideoCount <= 1) return 'single'
  if (visibleVideoCount === 2) return 'split'
  return 'grid'
}

export function toggleSplitVideoExpansion(
  currentSourceId: string | null,
  clickedSourceId: string,
  layout: ResolvedFocusLayout,
  displayedVideoCount: number,
) {
  if (layout !== 'split' || displayedVideoCount < 2) return null
  return currentSourceId === clickedSourceId ? null : clickedSourceId
}

export function retainSplitVideoExpansion(
  currentSourceId: string | null,
  layout: ResolvedFocusLayout,
  displayedSourceIds: string[],
) {
  if (layout !== 'split' || !currentSourceId || !displayedSourceIds.includes(currentSourceId)) return null
  return currentSourceId
}
