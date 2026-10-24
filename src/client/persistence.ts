/** Durable host storage is authoritative; legacy local data migrates only after a confirmed empty host read. */
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { EnhancedWorkspacePersistence } from './contract.ts'
import type { EnhancedWorkspaceState } from './store.ts'
import { isPersistedViewState } from './model.ts'
import { GIT_PROBE_ENDPOINT, isGitProbeResultJSON, type GitProbeResultJSON } from '../shared/git.ts'
import {
  PERSISTENCE_CHANNEL,
  PERSISTENCE_LOAD_ENDPOINT,
  PERSISTENCE_LOCAL_FALLBACK_KEY,
  PERSISTENCE_SAVE_ENDPOINT,
} from '../shared/persistence.ts'

/**
 * Git-probe face over the plugin Connection channel: route `git/probe` to
 * the host half, validate the wire shape, and fold every failure into null
 * (the browser's git layer is optional by design — probe failures must
 * never block the workspace browser).
 */
export function createGitProbe(getConnection: () => ConnectionHandle | undefined): (paths: readonly string[]) => Promise<GitProbeResultJSON | null> {
  return async (paths) => {
    try {
      const connection = getConnection()
      if (connection === undefined) return null
      const result = await connection.rpc.call(PERSISTENCE_CHANNEL, GIT_PROBE_ENDPOINT, { paths: [...paths] })
      if (!result.ok) return null
      if (!result.value || typeof result.value !== 'object') return null
      const candidate = result.value as GitProbeResultJSON
      if (!isGitProbeResultJSON(candidate)) return null
      return candidate
    } catch (error) {
      console.warn('dsh-enhanced-workspace: git probe failed (git layer disabled)', error)
      return null
    }
  }
}

/** Compatibility wire encoding for hosts loaded before session favorites were added. */
const FAVORITE_WIRE_PREFIX = '__enhanced_workspace_session_favorite__:'

function decodeFavorites(state: EnhancedWorkspaceState): EnhancedWorkspaceState {
  const encoded = Object.entries(state.groupExpansion).filter(([key, value]) => key.startsWith(FAVORITE_WIRE_PREFIX) && value)
  if (encoded.length === 0) return state
  return {
    ...state,
    favoriteSessionIds: state.favoriteSessionIds ?? encoded.map(([key]) => key.slice(FAVORITE_WIRE_PREFIX.length)),
    groupExpansion: Object.fromEntries(Object.entries(state.groupExpansion).filter(([key]) => !key.startsWith(FAVORITE_WIRE_PREFIX))),
  }
}

export function createPersistence(getConnection: () => ConnectionHandle | undefined): EnhancedWorkspacePersistence {
  return {
    load: async () => {
      const connection = getConnection()
      if (connection === undefined) throw new Error('Connection unavailable during envelope load')
      const result = await connection.rpc.call(PERSISTENCE_CHANNEL, PERSISTENCE_LOAD_ENDPOINT, {})
      if (!result.ok) throw new Error(`Host envelope load rejected: ${result.error.message}`)
      if (result.value !== null) {
        if (!isPersistedViewState(result.value)) throw new TypeError('Invalid host workspace envelope')
        return decodeFavorites(result.value)
      }
      // A failed host read must never fall back to a potentially older tree
      // and later overwrite the authoritative file on reconnect.
      const raw = localStorage.getItem(PERSISTENCE_LOCAL_FALLBACK_KEY)
      if (raw === null) return null
      const parsed: unknown = JSON.parse(raw)
      if (!isPersistedViewState(parsed)) throw new TypeError('Invalid fallback workspace envelope')
      return parsed
    },
    save: async state => {
      const connection = getConnection()
      if (connection === undefined) throw new Error('Connection unavailable during envelope save')
      let result = await connection.rpc.call(PERSISTENCE_CHANNEL, PERSISTENCE_SAVE_ENDPOINT, { state })
      // Client HMR does not reload the already-running Electron host module.
      // Its exact-key validator rejects favoriteSessionIds. Encode membership
      // in an existing opaque map only for that explicit validation rejection;
      // never disguise transport/disk failures as a successful local save.
      if (!result.ok && result.error.message === 'dsh-enhanced-workspace: envelope validation rejected the save') {
        const { favoriteSessionIds, ...legacy } = state
        if (favoriteSessionIds !== undefined) {
          result = await connection.rpc.call(PERSISTENCE_CHANNEL, PERSISTENCE_SAVE_ENDPOINT, {
            state: {
              ...legacy,
              groupExpansion: {
                ...Object.fromEntries(Object.entries(legacy.groupExpansion).filter(([key]) => !key.startsWith(FAVORITE_WIRE_PREFIX))),
                ...Object.fromEntries(favoriteSessionIds.map(id => [FAVORITE_WIRE_PREFIX + id, true])),
              },
            },
          })
        }
      }
      if (!result.ok) throw new Error(`Host envelope save rejected: ${result.error.message}`)
    },
  }
}
