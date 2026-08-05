const SUPPORTED_VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi'])

export function isFileDrag(types: Iterable<string>) {
  return Array.from(types).includes('Files')
}

export function isSupportedVideoName(name: string) {
  const extension = name.split('.').pop()?.toLowerCase()
  return Boolean(extension && extension !== name.toLowerCase() && SUPPORTED_VIDEO_EXTENSIONS.has(extension))
}

export function collectDroppedVideoPaths<T extends { name: string }>(
  files: Iterable<T>,
  getPathForFile: (file: T) => string,
) {
  const paths: string[] = []
  let rejectedCount = 0
  for (const file of files) {
    if (!isSupportedVideoName(file.name)) {
      rejectedCount += 1
      continue
    }
    const filePath = getPathForFile(file)
    if (!filePath) {
      rejectedCount += 1
      continue
    }
    paths.push(filePath)
  }
  return { paths, rejectedCount }
}
