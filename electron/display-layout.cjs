function focusWindowPlacement(_displays, display, _controlDisplay) {
  const availableWidth = Math.max(320, Math.round(display.workArea.width * 0.9))
  const availableHeight = Math.max(240, Math.round(display.workArea.height * 0.9))
  const width = Math.min(availableWidth, Math.round(availableHeight * 16 / 9))
  const height = Math.round(width * 9 / 16)
  return {
    fullscreen: false,
    x: display.workArea.x + Math.round((display.workArea.width - width) / 2),
    y: display.workArea.y + Math.round((display.workArea.height - height) / 2),
    width,
    height,
  }
}

module.exports = { focusWindowPlacement }
