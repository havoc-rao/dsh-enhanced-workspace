/** Durable host storage is authoritative; legacy local data migrates only after a confirmed empty host read. */
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { EnhancedWorkspacePersistence } from './contract.ts'
import type { EnhancedWorkspaceState } from './store.ts'
import { isPersistedViewState } from './model.ts'
import { GIT_PROBE_ENDPOINT, isGitProbeResultJSON, type GitProbeResultJSON } from '../shared/git.ts'
import {
  LAYOUT_LOAD_ENDPOINT,
  LAYOUT_SAVE_ENDPOINT,
  LAYOUT_WAIT_ENDPOINT,
  PERSISTENCE_CHANNEL,
  PERSISTENCE_LOAD_ENDPOINT,
  PERSISTENCE_LOCAL_FALLBACK_KEY,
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

/** A browser save lost the revision race against a tool or another window. */
export class StaleWorkspaceRevisionError extends Error {
  readonly revision: number
  readonly envelope: EnhancedWorkspaceState | null

  constructor(revision: number, envelope: EnhancedWorkspaceState | null) {
    super('workspace layout changed on the Host; refresh required')
    this.name = 'StaleWorkspaceRevisionError'
    this.revision = revision
    this.envelope = envelope
  }
}

/** The connected Host half predates the revisioned layout protocol. */
export class LayoutProtocolUnavailableError extends Error {
  readonly endpoint: string

  constructor(endpoint: string, message: string) {
    super(message)
    this.name = 'LayoutProtocolUnavailableError'
    this.endpoint = endpoint
  }
}

function isUnknownEndpoint(message: string): boolean {
  return /unknown endpoint/i.test(message)
}

interface HostSnapshot {
  revision: number
  envelope: unknown
}

function parseSnapshot(value: unknown): HostSnapshot | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const candidate = value as { revision?: unknown; envelope?: unknown }
  if (typeof candidate.revision !== 'number' || !Number.isInteger(candidate.revision) || candidate.revision < 0) return undefined
  if (candidate.envelope !== null && !isPersistedViewState(candidate.envelope)) return undefined
  return { revision: candidate.revision, envelope: candidate.envelope }
}

function normalizeSnapshot(snapshot: HostSnapshot): { revision: number; envelope: EnhancedWorkspaceState | null } {
  return {
    revision: snapshot.revision,
    envelope: snapshot.envelope === null
      ? null
      : decodeCompatibility(snapshot.envelope as EnhancedWorkspaceState),
  }
}

export function createPersistence(getConnection: () => ConnectionHandle | undefined): EnhancedWorkspacePersistence {
  return {
    load: async () => {
      const connection = getConnection()
      if (connection === undefined) throw new Error('Connection unavailable during envelope load')
      let result = await connection.rpc.call(PERSISTENCE_CHANNEL, LAYOUT_LOAD_ENDPOINT, {})
      if (result.ok) {
        const snapshot = parseSnapshot(result.value)
        if (snapshot === undefined) throw new TypeError('Invalid host layout snapshot')
        if (snapshot.envelope !== null) return normalizeSnapshot(snapshot)
      } else {
        // Old host half (HMR/update skew): it has no layout/* protocol. Read
        // the legacy endpoint so the UI can still render; writes will fail
        // closed with the revisioned protocol error until the Host upgrades.
        result = await connection.rpc.call(PERSISTENCE_CHANNEL, PERSISTENCE_LOAD_ENDPOINT, {})
        if (!result.ok) throw new Error(`Host envelope load rejected: ${result.error.message}`)
        if (result.value !== null) {
          if (!isPersistedViewState(result.value)) throw new TypeError('Invalid host workspace envelope')
          return { revision: 0, envelope: decodeCompatibility(result.value) }
        }
      }
      // A failed host read must never fall back to a potentially older tree
      // and later overwrite the authoritative file on reconnect.
      const raw = localStorage.getItem(PERSISTENCE_LOCAL_FALLBACK_KEY)
      if (raw === null) return { revision: 0, envelope: null }
      const parsed: unknown = JSON.parse(raw)
      if (!isPersistedViewState(parsed)) throw new TypeError('Invalid fallback workspace envelope')
      return { revision: 0, envelope: decodeCompatibility(parsed) }
    },
    save: async (rawState, expectedRevision) => {
      // Do not let compatibility encoding turn malformed arrays into valid maps.
      if (!isPersistedViewState(rawState)) throw new TypeError('Invalid workspace envelope save')
      // The directory-missing archive is a cache of a live filesystem fact, not
      // durable state: persisting it would hide a restored directory after a
      // restart that never probes. It stays in the store only.
      const { missingWorkspaceIds: _ephemeral, ...durable } = rawState
      let state = decodeCompatibility(durable as EnhancedWorkspaceState)
      const connection = getConnection()
      if (connection === undefined) throw new Error('Connection unavailable during envelope save')
      const result = await connection.rpc.call(PERSISTENCE_CHANNEL, LAYOUT_SAVE_ENDPOINT, {
        state,
        expectedRevision,
      })
      if (!result.ok) {
        if (isUnknownEndpoint(result.error.message)) {
          throw new LayoutProtocolUnavailableError('layout/save', `Host half does not support layout/save; restart DSH to load the updated plugin (${result.error.message})`)
        }
        throw new Error(`Host envelope save rejected: ${result.error.message}`)
      }
      const candidate = result.value as { applied?: unknown; revision?: unknown; envelope?: unknown } | null
      if (candidate === null || typeof candidate !== 'object' || typeof candidate.revision !== 'number'
        || !Number.isInteger(candidate.revision) || candidate.revision < 0
        || !isPersistedViewState(candidate.envelope)) {
        throw new TypeError('Invalid host layout save reply')
      }
      const envelope = decodeCompatibility(candidate.envelope)
      if (candidate.applied !== true) {
        throw new StaleWorkspaceRevisionError(candidate.revision, envelope)
      }
      return { revision: candidate.revision, envelope }
    },
    wait: async (sinceRevision, timeoutMs) => {
      const connection = getConnection()
      if (connection === undefined) throw new Error('Connection unavailable during layout wait')
      const result = await connection.rpc.call(PERSISTENCE_CHANNEL, LAYOUT_WAIT_ENDPOINT, {
        sinceRevision,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      })
      if (!result.ok) {
        if (isUnknownEndpoint(result.error.message)) {
          throw new LayoutProtocolUnavailableError('layout/wait', 'Host half does not support layout/wait; restart DSH to load the updated plugin')
        }
        throw new Error(`Host layout wait rejected: ${result.error.message}`)
      }
      const snapshot = parseSnapshot(result.value)
      if (snapshot === undefined) throw new TypeError('Invalid host layout wait reply')
      return normalizeSnapshot(snapshot)
    },
  }
}
