import type { ReactNode } from 'react'

/** Theme-aware, optically aligned 16px pin glyph for Space shortcuts. */
export function SpacePinIcon({ off = false }: { off?: boolean }): ReactNode {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none"
      stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" focusable="false" data-space-pin-icon={off ? 'off' : 'on'}>
      {off ? (
        <>
          <path d="M8 3h6a1 1 0 0 1 0 2h-1v4l2.5 3v1H14M10 13H4.5v-1l2-2.4M10 13v4" />
          <path d="m3 3 14 14" />
        </>
      ) : (
        <path d="M6 3h8a1 1 0 0 1 0 2h-1v4l2.5 3v1h-11v-1L7 9V5H6a1 1 0 0 1 0-2ZM10 13v4M7 5h6" />
      )}
    </svg>
  )
}
