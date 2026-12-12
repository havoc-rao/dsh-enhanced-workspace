import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { EnhancedWorkspaceBrowserProps } from './contract.ts'
import css from './Browser.module.css'

/** Copy only this row's value; never bubble into the card's path-copy handler. */
export function HoverCopyRow({ value, label, className = css.hoverGitRow, t, children }: {
  value: string
  label?: string
  className?: string
  t: EnhancedWorkspaceBrowserProps['t']
  children: ReactNode
}): ReactNode {
  const [feedback, setFeedback] = useState<'copied' | 'copyFailed' | null>(null)
  const generation = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => { generation.current++; clearTimeout(timer.current) }, [])
  useEffect(() => {
    generation.current++
    clearTimeout(timer.current)
    setFeedback(null)
  }, [value])
  return (
    <button
      type="button"
      className={`${className} ${css.hoverCopyRow}`}
      aria-label={`${t('copy')} ${label ?? value}`}
      title={feedback === null ? `${t('copy')}: ${value}` : t(feedback)}
      onPointerDown={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
      onKeyDown={event => event.stopPropagation()}
      onClick={async event => {
        event.stopPropagation()
        const request = ++generation.current
        clearTimeout(timer.current)
        try {
          await navigator.clipboard.writeText(value)
          if (request !== generation.current) return
          setFeedback('copied')
        } catch {
          if (request !== generation.current) return
          setFeedback('copyFailed')
        }
        timer.current = setTimeout(() => setFeedback(null), 1600)
      }}
    >
      {children}
      {feedback !== null && <span className={css.hoverCopyFeedback} role="status">{t(feedback)}</span>}
    </button>
  )
}
