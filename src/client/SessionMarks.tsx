/**
 * Session markers shared by the sidebar rows and the complete recents panel:
 * the red favorite heart and the yellow 2×2 TODO lettermark. Styling stays in
 * `Browser.module.css` so both surfaces keep one visual identity.
 * @module dsh-enhanced-workspace/client/SessionMarks
 */

import { useState, type ReactNode } from 'react'
import { IconPinFillRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './Browser.module.css'

/** A fixed-width red heart; shared by both session rendering paths. */
export function SessionFavoriteHeart({ label }: { label: string }): ReactNode {
  return (
    <svg className={css.sessionFavoriteHeart} width="14" height="14" viewBox="0 0 24 24"
      role="img" aria-label={label} focusable="false" data-session-favorite="true">
      <path fill="currentColor" d="M12 20.8C10.9 19.8 3.2 13.2 3.2 8.4C3.2 5.5 5.4 3.2 8.2 3.2C9.8 3.2 11.2 4 12 5.4C12.8 4 14.2 3.2 15.8 3.2C18.6 3.2 20.8 5.5 20.8 8.4C20.8 13.2 13.1 19.8 12 20.8Z" />
    </svg>
  )
}

/** Neutral pin marker shared by the sidebar rows and the complete recents
 *  panel. It is a status mark, not a second action: the row remains the only
 *  click target. */
export function SessionPinMark({ label, size = 14 }: { label: string; size?: number }): ReactNode {
  return (
    <span className={css.sessionPinMark} role="img" aria-label={label} title={label} data-session-pin="true">
      <IconPinFillRegular size={size} />
    </span>
  )
}

/**
 * Yellow 2×2 geometric "TODO" lettermark, distinct from the favorite heart and
 * runtime status dot. Clicking once draws the green confirmation check; moving
 * away retracts it, and a second click (double-click) acknowledges the TODO.
 */
export function SessionTodoMark({ label, onRead }: { label: string; onRead?: () => void }): ReactNode {
  const [armed, setArmed] = useState(false)
  const armedVisual = onRead !== undefined && armed
  return (
    <svg className={css.sessionTodoMark} width="14" height="14" viewBox="0 0 28 28"
      role={onRead ? 'button' : 'img'} aria-label={label} focusable={onRead ? 'true' : 'false'}
      tabIndex={onRead ? 0 : undefined} data-session-todo="true"
      data-session-todo-armed={armedVisual ? 'true' : undefined}
      onMouseDown={onRead ? event => {
        // Keep pointer clicks visually inert; keyboard Tab still exposes focus.
        event.preventDefault()
        event.stopPropagation()
      } : undefined}
      onClick={onRead ? event => { event.stopPropagation(); setArmed(true) } : undefined}
      onMouseLeave={onRead ? () => setArmed(false) : undefined}
      onBlur={onRead ? () => setArmed(false) : undefined}
      onDoubleClick={onRead ? event => { event.stopPropagation(); onRead() } : undefined}
      onKeyDown={onRead ? event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          event.stopPropagation()
          onRead()
        }
      } : undefined}>
      <title>{label}</title>
      <g className={css.sessionTodoLetters} fill="currentColor" fillRule="evenodd">
        <path d="M1 1H13V4.5H8.75V13H5.25V4.5H1ZM1 15H6.8C15.2 15 15.2 27 6.8 27H1ZM4.5 18.3V23.7H6.7C10.6 23.7 10.6 18.3 6.7 18.3Z" />
        <path d="M21 1a6 6 0 1 0 0 12a6 6 0 1 0 0-12ZM21 4.35a2.65 2.65 0 1 0 0 5.3a2.65 2.65 0 1 0 0-5.3Z" />
        <path d="M21 15a6 6 0 1 0 0 12a6 6 0 1 0 0-12ZM21 18.35a2.65 2.65 0 1 0 0 5.3a2.65 2.65 0 1 0 0-5.3Z" />
      </g>
      {onRead && (
        <g className={css.sessionTodoConfirm} data-session-todo-confirm="true"
          aria-hidden={!armedVisual} pointerEvents="none">
          <path className={css.sessionTodoCheckHalo} pathLength={1}
            d="M6.2 14.8l5.3 5.3 10.5-11.6" fill="none"
            stroke="var(--dsw-alias-background-l1, var(--background, #303030))"
            strokeWidth="7.2" strokeLinecap="round" strokeLinejoin="round" />
          <path className={css.sessionTodoCheck} pathLength={1}
            d="M6.2 14.8l5.3 5.3 10.5-11.6" fill="none"
            stroke="var(--dsw-alias-state-success-primary, #22c55e)"
            strokeWidth="3.8" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      )}
    </svg>
  )
}
