/**
 * Browser-side workspace usage history for the command palette.
 *
 * Ranking reads the committed snapshot; successful palette actions update a
 * live snapshot. While the palette is open the committed snapshot is frozen,
 * so a `stay` action (for example copying a path) cannot move the row the user
 * is about to operate on. The palette's close subscription commits the live
 * history for the next opening. Persistence is best-effort and never blocks
 * the operation that produced it.
 * @module dsh-enhanced-workspace/client/command-palette/usage
 */

import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import { PERSISTENCE_CHANNEL } from '../../shared/persistence.ts'
import {
  PALETTE_USAGE_LOAD_ENDPOINT,
  PALETTE_USAGE_RECORD_ENDPOINT,
  emptyPaletteUsage,
  isPaletteUsageId,
  parsePaletteUsage,
  recordPaletteUsage,
  type PaletteUsageSnapshot,
} from '../../shared/palette-usage.ts'
import type { WorkspaceUsageSource } from './provider.ts'

export interface WorkspaceUsageStore extends WorkspaceUsageSource {
  /** Load Host history once; resolves even when the optional RPC is unavailable. */
  load(): Promise<void>
  /** Apply deferred records to the ranking snapshot (called when the palette closes). */
  commit(): void
  dispose(): void
}

interface UsageRpc {
  call?: (channel: string, endpoint: string, payload: unknown) => Promise<
    | { ok: true; value: unknown }
    | { ok: false; error: { message?: string } }
  >
}

interface UsageConnection {
  rpc?: UsageRpc
}

export interface WorkspaceUsageOptions {
  /** Resolve the live Connection at call time; older/mock hosts may omit `rpc`. */
  getConnection: () => ConnectionHandle | undefined
  /** Whether ranking must stay frozen for the current palette invocation. */
  isDeferred?: () => boolean
  log?: (error: unknown) => void
  now?: () => number
}

export function createWorkspaceUsage(options: WorkspaceUsageOptions): WorkspaceUsageStore {
  const now = options.now ?? Date.now
  const log = options.log ?? (error => console.warn('dsh-enhanced-workspace: palette usage persistence failed', error))
  const listeners = new Set<() => void>()
  let live: PaletteUsageSnapshot = emptyPaletteUsage()
  let committed: PaletteUsageSnapshot = live
  let loaded = false
  let persist = false
  let active = true
  let loadPromise: Promise<void> | undefined
  let queue: Promise<void> = Promise.resolve()
  const pending: Array<{ id: string; at: number }> = []

  const notify = () => {
    for (const listener of [...listeners]) {
      try { listener() } catch (error) { log(error) }
    }
  }

  const call = async (endpoint: string, payload: unknown): Promise<{ available: boolean; value?: unknown }> => {
    const connection = options.getConnection() as unknown as UsageConnection | undefined
    const rpc = connection?.rpc
    if (typeof rpc?.call !== 'function') return { available: false }
    const result = await rpc.call(PERSISTENCE_CHANNEL, endpoint, payload)
    if (!result.ok) throw new Error(result.error.message ?? 'palette usage RPC failed')
    return { available: true, value: result.value }
  }

  const send = (id: string) => {
    if (!active || !persist) return
    queue = queue.then(async () => {
      if (!active || !persist) return
      try {
        const response = await call(PALETTE_USAGE_RECORD_ENDPOINT, { id })
        if (!response.available) persist = false
      } catch (error) {
        if (active) log(error)
      }
    })
  }

  const load = (): Promise<void> => {
    if (loadPromise !== undefined) return loadPromise
    loadPromise = (async () => {
      let remote = emptyPaletteUsage()
      let canPersist = false
      try {
        const response = await call(PALETTE_USAGE_LOAD_ENDPOINT, {})
        if (response.available) {
          const parsed = parsePaletteUsage(response.value, now())
          if (parsed === null) throw new TypeError('Invalid palette usage reply')
          remote = parsed
          canPersist = true
        }
      } catch (error) {
        if (active) log(error)
      }
      if (!active) return
      persist = canPersist
      let next = remote
      const flush = pending.splice(0)
      for (const item of flush) next = recordPaletteUsage(next, item.id, item.at)
      live = next
      committed = next
      loaded = true
      notify()
      if (persist) for (const item of flush) send(item.id)
    })()
    return loadPromise
  }

  const record = (id: string) => {
    if (!active || !isPaletteUsageId(id)) return
    const at = now()
    live = recordPaletteUsage(live, id, at)
    if (!(options.isDeferred?.() ?? false)) {
      committed = live
      notify()
    }
    if (!loaded) {
      pending.push({ id, at })
      return
    }
    send(id)
  }

  const commit = () => {
    if (!active || committed === live) return
    committed = live
    notify()
  }

  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }

  const dispose = () => {
    active = false
    listeners.clear()
    pending.length = 0
  }

  return { getSnapshot: () => committed, record, subscribe, load, commit, dispose }
}
