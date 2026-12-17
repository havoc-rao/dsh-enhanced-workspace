import type { ReactNode } from 'react'
import type { PaletteService } from '@deepseek-ai/dsh-client-ui-command-palette/core'

type Icon = (props: { size?: number; className?: string }) => ReactNode

export const SessionHeartIcon: Icon = ({ size = 16, className }) => (
  <svg width={size} height={size} className={className} viewBox="0 0 24 24"
    fill="currentColor" style={{ color: '#ef4444' }} aria-hidden="true">
    <path d="M12 20.8C10.9 19.8 3.2 13.2 3.2 8.4C3.2 5.5 5.4 3.2 8.2 3.2C9.8 3.2 11.2 4 12 5.4C12.8 4 14.2 3.2 15.8 3.2C18.6 3.2 20.8 5.5 20.8 8.4C20.8 13.2 13.1 19.8 12 20.8Z" />
  </svg>
)
export const actionIcons = {
  recent: 'enhanced-workspace.recent-session',
  workspaceReference: 'enhanced-workspace.workspace-reference',
  pathReference: 'enhanced-workspace.path-reference',
  hidden: 'enhanced-workspace.hidden-files',
  preview: 'enhanced-workspace.preview',
} as const

const lineIcon = (children: ReactNode): Icon => ({ size = 16, className }) => (
  <svg width={size} height={size} className={className} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
)
const link = <><path d="m14 17 3-3a2.8 2.8 0 0 1 4 4l-3 3a2.8 2.8 0 0 1-4-4Z" /><path d="m16 19 3-3" /></>
const icons: Record<string, Icon> = {
  [actionIcons.recent]: lineIcon(<><path d="M3 10a9 9 0 1 1 2 8M3 4v6h6" /><path d="M12 7v5l3 2" /></>),
  [actionIcons.workspaceReference]: lineIcon(<><path d="M10 20H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v2" />{link}</>),
  [actionIcons.pathReference]: lineIcon(<><circle cx="5" cy="5" r="2" /><circle cx="5" cy="18" r="2" /><path d="M5 7v9M7 5h8a3 3 0 0 1 0 6h-3a3 3 0 0 0-3 3v4" />{link}</>),
  [actionIcons.hidden]: lineIcon(<><path d="m3 3 18 18M10 5a11 11 0 0 1 11 7 15 15 0 0 1-3 4M6 6a15 15 0 0 0-4 6s3 7 10 7a10 10 0 0 0 4-1" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></>),
  [actionIcons.preview]: lineIcon(<><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M13 4v16M6 8h4M6 12h4M6 16h2" /></>),
}

/** Optional client service extension; older palettes use built-in semantic fallbacks. */
export function registerActionIcons(palette: PaletteService): { id(name: keyof typeof actionIcons, fallback: string): string; dispose(): void } {
  const service = palette as PaletteService & { registerIcon?: (id: string, icon: Icon) => () => void }
  const disposers: (() => void)[] = []
  const supported = typeof service.registerIcon === 'function'
  if (supported) {
    try {
      for (const [id, icon] of Object.entries(icons)) disposers.push(service.registerIcon!(id, icon))
    } catch (error) {
      disposers.reverse().forEach(dispose => dispose())
      throw error
    }
  }
  return {
    id: (name, fallback) => supported ? actionIcons[name] : fallback,
    dispose: () => { for (const dispose of disposers.splice(0).reverse()) dispose() },
  }
}
