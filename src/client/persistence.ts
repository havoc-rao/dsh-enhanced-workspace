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
import { AVAILABILITY_ENDPOINT, isAvailabilityResult } from '../shared/availability.ts'
import {
  WORK_SESSION_ENDPOINT,
  isWorkSessionPrepareValue,
  type WorkSessionPrepareRequest,
  type WorkSessionPrepareValue,
} from '../shared/work-session.ts'

/**
 * Work-session directory preparation over the plugin Connection channel.
 * The Host owns the date/time and canonical path; a missing endpoint (older
 * Host half) or malformed reply rejects so the caller can surface a failure
 * instead of registering a guessed path.
 * @param getConnection - resolves the live Connection handle at call time.
 * @returns preparer taking the root and pre-generated session id.
 */
export function createWorkSessionDirectoryPreparer(
  getConnection: () => ConnectionHandle | undefined,
): (request: WorkSessionPrepareRequest) => Promise<WorkSessionPrepareValue> {
  return async (request) => {
    const connection = getConnection()
    if (connection === undefined) throw new Error('Connection unavailable during work-session directory preparation')
    const result = await connection.rpc.call(PERSISTENCE_CHANNEL, WORK_SESSION_ENDPOINT, { ...request })
    if (!result.ok) throw new Error(result.error.message)
    if (!isWorkSessionPrepareValue(result.value)) {
      throw new TypeError('Invalid work-session directory reply')
    }
    return result.value
  }
}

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

/**
 * Availability face over the plugin Connection channel: ask the host which
 * Workspace directories are gone. Null means "unknown" (no connection, failed
 * RPC, malformed value) — the caller must keep its last archive state instead
 * of un-archiving everything on a failed probe.
 * @param getConnection - resolves the live Connection handle at call time.
 * @returns the probe over canonical Workspace paths.
 */
export function createAvailabilityProbe(
  getConnection: () => ConnectionHandle | undefined,
): (paths: readonly string[]) => Promise<readonly string[] | null> {
  return async (paths) => {
    try {
      const connection = getConnection()
      if (connection === undefined) return null
      const result = await connection.rpc.call(PERSISTENCE_CHANNEL, AVAILABILITY_ENDPOINT, { paths: [...paths] })
      if (!result.ok) return null
      return isAvailabilityResult(result.value) ? result.value.missing : null
    } catch (error) {
      console.warn('dsh-enhanced-workspace: workspace availability probe failed (archive stays manual)', error)
      return null
    }
  }
}

/** Compatibility wire encoding for hosts loaded before session membership / archived-filter fields were added. */
const FAVORITE_WIRE_PREFIX = '__enhanced_workspace_session_favorite__:'
const TODO_WIRE_PREFIX = '__enhanced_workspace_session_todo__:'
const ARCHIVED_FILTER_WIRE_PREFIX = '__enhanced_workspace_archived_filter__:'
const WORK_ROOT_WIRE_PREFIX = '__enhanced_workspace_work_root__:'

function isCompatibilityKey(key: string): boolean {
  return key.startsWith(FAVORITE_WIRE_PREFIX)
    || key.startsWith(TODO_WIRE_PREFIX)
    || key.startsWith(ARCHIVED_FILTER_WIRE_PREFIX)
    || key.startsWith(WORK_ROOT_WIRE_PREFIX)
}

/**
 * Fold the compatibility keys an older host accepted back into their real
 * fields: session memberships, and the archived-session filter (which rides
 * the same opaque boolean map because the old validator rejects unknown keys).
 */
function decodeCompatibility(state: EnhancedWorkspaceState): EnhancedWorkspaceState {
  const entries = Object.entries(state.groupExpansion)
  if (!entries.some(([key]) => isCompatibilityKey(key))) return state
  const decode = (prefix: string): string[] => entries
    .filter(([key, value]) => key.startsWith(prefix) && value)
    .map(([key]) => key.slice(prefix.length))
  const encodedFilter = entries
    .find(([key, value]) => value && key.startsWith(ARCHIVED_FILTER_WIRE_PREFIX))?.[0]
    ?.slice(ARCHIVED_FILTER_WIRE_PREFIX.length)
  const encodedWorkRoot = entries
    .find(([key, value]) => value && key.startsWith(WORK_ROOT_WIRE_PREFIX))?.[0]
    ?.slice(WORK_ROOT_WIRE_PREFIX.length)
  const archivedFilter = encodedFilter === 'show' || encodedFilter === 'only'
    ? encodedFilter
    : state.archivedFilter
  return {
    ...state,
    favoriteSessionIds: state.favoriteSessionIds ?? decode(FAVORITE_WIRE_PREFIX),
    todoSessionIds: state.todoSessionIds ?? decode(TODO_WIRE_PREFIX),
    ...(archivedFilter === undefined ? {} : { archivedFilter }),
    ...(encodedWorkRoot === undefined ? {} : { workRoot: state.workRoot ?? encodedWorkRoot }),
    groupExpansion: Object.fromEntries(entries.filter(([key]) => !isCompatibilityKey(key))),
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
        return decodeCompatibility(result.value)
      }
      // A failed host read must never fall back to a potentially older tree
      // and later overwrite the authoritative file on reconnect.
      const raw = localStorage.getItem(PERSISTENCE_LOCAL_FALLBACK_KEY)
      if (raw === null) return null
      const parsed: unknown = JSON.parse(raw)
      if (!isPersistedViewState(parsed)) throw new TypeError('Invalid fallback workspace envelope')
      return decodeCompatibility(parsed)
    },
    save: async rawState => {
      // Do not let compatibility encoding turn malformed arrays into valid maps.
      if (!isPersistedViewState(rawState)) throw new TypeError('Invalid workspace envelope save')
      // The directory-missing archive is a cache of a live filesystem fact, not
      // durable state: persisting it would hide a restored directory after a
      // restart that never probes. It stays in the store only.
      const { missingWorkspaceIds: _ephemeral, ...durable } = rawState
      let state = decodeCompatibility(durable as EnhancedWorkspaceState)
      const connection = getConnection()
      if (connection === undefined) throw new Error('Connection unavailable during envelope save')
      let result = await connection.rpc.call(PERSISTENCE_CHANNEL, PERSISTENCE_SAVE_ENDPOINT, { state })
      // Client HMR does not reload the already-running Electron host module.
      // Its exact-key validator rejects newer session fields. Encode membership
      // in an existing opaque map only for that explicit validation rejection;
      // never disguise transport/disk failures as a successful local save.
      if (!result.ok && result.error.message === 'dsh-enhanced-workspace: envelope validation rejected the save') {
        const { favoriteSessionIds, todoSessionIds, archivedFilter, workRoot, ...legacy } = state
        if (favoriteSessionIds !== undefined || todoSessionIds !== undefined || archivedFilter !== undefined
          || workRoot !== undefined) {
          result = await connection.rpc.call(PERSISTENCE_CHANNEL, PERSISTENCE_SAVE_ENDPOINT, {
            state: {
              ...legacy,
              groupExpansion: {
                ...Object.fromEntries(Object.entries(legacy.groupExpansion).filter(([key]) => !isCompatibilityKey(key))),
                ...Object.fromEntries((favoriteSessionIds ?? []).map(id => [FAVORITE_WIRE_PREFIX + id, true])),
                ...Object.fromEntries((todoSessionIds ?? []).map(id => [TODO_WIRE_PREFIX + id, true])),
                ...(archivedFilter === undefined || archivedFilter === 'default'
                  ? {}
                  : { [ARCHIVED_FILTER_WIRE_PREFIX + archivedFilter]: true }),
                ...(workRoot === undefined ? {} : { [WORK_ROOT_WIRE_PREFIX + workRoot]: true }),
              },
            },
          })
        }
      }
      if (!result.ok) throw new Error(`Host envelope save rejected: ${result.error.message}`)
    },
  }
}
