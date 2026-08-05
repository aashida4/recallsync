export function attachMediaStream(node: HTMLVideoElement | null, stream: MediaStream | null) {
  if (!node) return
  node.srcObject = stream
  if (stream) node.play().catch(() => {})
}
