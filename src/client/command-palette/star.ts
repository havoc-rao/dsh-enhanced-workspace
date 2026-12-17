import type { Context } from '@deepseek-ai/cordis'
import type { CommandId, PaletteService } from '@deepseek-ai/dsh-client-ui-command-palette/core'
import { workspaceTag } from './provider.ts'
import { SessionHeartIcon } from './action-icons.tsx'

export const STAR_ICON_ID = 'enhanced-workspace.session-star'

export const STAR_COMMAND_ID = 'sessions.star' as CommandId

/** Mounted browser owns hydration, store actions and durable writes. */
export interface SessionStarSeat {
  favorite: boolean
  toggle(): void
}
let seat: SessionStarSeat | undefined
const listeners = new Set<() => void>()

export function bindSessionStar(next: SessionStarSeat | undefined): () => void {
  seat = next
  listeners.forEach(listener => listener())
  return () => {
    if (seat !== next) return
    seat = undefined
    listeners.forEach(listener => listener())
  }
}

export function registerStarCommand(palette: Pick<PaletteService, 'registerCommand' | 'refresh'>): () => void {
  const refresh = () => palette.refresh()
  const iconService = palette as typeof palette & {
    registerIcon?: (id: string, icon: typeof SessionHeartIcon) => () => void
  }
  const removeIcon = iconService.registerIcon?.(STAR_ICON_ID, SessionHeartIcon)
  let remove: () => void
  try {
    remove = palette.registerCommand({
    id: STAR_COMMAND_ID,
    describe: () => ({
      title: seat?.favorite ? '取消收藏当前会话' : '收藏当前会话',
      localizedTitles: seat?.favorite
        ? { zh: '取消收藏当前会话', en: 'Unstar Current Session' }
        : { zh: '收藏当前会话', en: 'Star Current Session' },
      pluginTag: workspaceTag,
      ...(removeIcon ? { iconId: STAR_ICON_ID } : { icon: '♥' }),
      aliases: ['star', 'unstar', 'favorite', 'unfavorite', '收藏', '取消收藏'],
      ...(!seat ? { disabledReason: '当前没有可收藏的会话，或工作区存储尚未就绪' } : {}),
    }),
    target: {
      kind: 'action',
      execute: ({ signal }) => {
        if (signal.aborted) return { kind: 'cancelled' }
        if (!seat) return { kind: 'failed', message: '当前没有可收藏的会话，或工作区存储尚未就绪' }
        seat.toggle()
        return { kind: 'completed' }
      },
    },
    })
  } catch (error) {
    removeIcon?.()
    throw error
  }
  listeners.add(refresh)
  return () => {
    listeners.delete(refresh)
    try { remove() } finally { removeIcon?.() }
  }
}

export function installStarPalette(ctx: Context): void {
  ctx.inject(['commandPalette'], child => {
    child.effect(() => registerStarCommand(child.get('commandPalette') as PaletteService))
  })
}
