import { useEffect, useRef } from 'react'

export function SessionEndConfirmation({
  open,
  busy,
  onCancel,
  onConfirm,
}: {
  open: boolean
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const cancelButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    cancelButtonRef.current?.focus()
    function handleKey(event: KeyboardEvent) {
      if (event.key !== 'Escape' || busy) return
      event.preventDefault()
      onCancel()
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [busy, onCancel, open])

  if (!open) return null
  return (
    <div className="confirmation-backdrop">
      <section className="confirmation-dialog" role="alertdialog" aria-modal="true" aria-labelledby="session-end-title" aria-describedby="session-end-description">
        <div className="confirmation-icon" aria-hidden="true">■</div>
        <h2 id="session-end-title">セッションを終了しますか？</h2>
        <p id="session-end-description">振り返り録画と作業動画を停止して、現在までの記録を保存します。終了後にこの録画を再開することはできません。</p>
        <div className="confirmation-actions">
          <button ref={cancelButtonRef} className="secondary-button" type="button" disabled={busy} onClick={onCancel}>キャンセル</button>
          <button className="confirm-stop-button" type="button" disabled={busy} onClick={onConfirm}>{busy ? '保存しています…' : '終了して保存'}</button>
        </div>
      </section>
    </div>
  )
}
