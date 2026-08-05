import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { SessionEndConfirmation } from './SessionEndConfirmation'

describe('SessionEndConfirmation', () => {
  it('renders nothing while closed', () => {
    expect(renderToStaticMarkup(<SessionEndConfirmation open={false} busy={false} onCancel={vi.fn()} onConfirm={vi.fn()} />)).toBe('')
  })

  it('explains that recording cannot resume and offers cancel and save actions', () => {
    const markup = renderToStaticMarkup(<SessionEndConfirmation open busy={false} onCancel={vi.fn()} onConfirm={vi.fn()} />)
    expect(markup).toContain('セッションを終了しますか？')
    expect(markup).toContain('再開することはできません')
    expect(markup).toContain('キャンセル')
    expect(markup).toContain('終了して保存')
    expect(markup).toContain('aria-modal="true"')
  })
})
