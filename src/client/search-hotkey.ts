import type { Context } from '@deepseek-ai/cordis'
import { searchHandle } from './contract.ts'

/** Structural, type-only copy of the optional hotkey registration protocol.
 * No dependency on the provider package or its browser bundle. */
export interface WorkspaceSearchHotkeyAction {
  id: string
  def: string | Partial<Record<'mac' | 'default' | 'win' | 'linux' | 'other', string>> | null
  group: 'input'
  zh: string
  en: string
  run(context: { event?: KeyboardEvent }): boolean
  available?(): boolean
}
interface HotkeyRegistrationService {
  registerAction(spec: WorkspaceSearchHotkeyAction): () => void
}

/** Business and mounted-state decisions stay with the search owner. The
 * provider only matches/configures keys and consumes an event on literal true. */
export const workspaceSearchHotkeyAction: WorkspaceSearchHotkeyAction = {
  id: 'focus.workspaceSearch',
  def: { default: 'ctrl+shift+f', mac: 'meta+shift+f' },
  group: 'input',
  zh: '聚焦工作区搜索',
  en: 'Focus workspace search',
  available: () => searchHandle.available,
  run: () => {
    if (!searchHandle.available) return false
    searchHandle.focus()
    return true
  },
}

/** Optional child fiber: late arrival activates it; provider unload/replacement,
 * owner unload and HMR dispose the registration before the next activation.
 * Do not add a parallel key listener: without hotkey the existing rail/input
 * search gestures remain available and unrelated shortcuts stay untouched. */
export function installWorkspaceSearchHotkey(ctx: Context): void {
  ctx.inject(['hotkey'], injected => {
    injected.effect(() => (injected.get('hotkey') as HotkeyRegistrationService)
      .registerAction(workspaceSearchHotkeyAction))
  })
}
