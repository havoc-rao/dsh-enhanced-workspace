/**
 * Remote-mirror git markers of the enhanced workspace browser: the fetch
 * layer consuming the dsh-remote host-half endpoint
 * `GET /dsh-remote/git-workspace?local=<mirror path>` (`/api`-prefixed on
 * Desktop, same origin — the
 * browser half fetches it directly, exactly like dsh-remote's own client),
 * and the pure merge layer that overlays the returned markers onto the
 * local git probe as VIRTUAL remote trees.
 *
 * Why an overlay: a mirror workspace's local directory has no `.git`
 * (mirror sync ignores it), so the host's `git/probe` (`.git` upward walk)
 * reports "no git" for it. The marker carries what the probe cannot see —
 * the REMOTE repo's branch, dirty/staged counts and upstream sync. The
 * merge injects one virtual tree (`role: 'remote'`, root namespaced per
 * owning machine) plus bindings from every probed path inside the mirror,
 * so ALL existing derivations (row aggregate, subworkspace groups, repo
 * grouping, unregistered trees, search) work on remote workspaces without
 * renderer branching; the marker detail map additionally feeds the remote
 * row pill (`⎇ branch`, no counts) and the hover card's remote section.
 *
 * Failure posture (task contract): every failure — transport, credential /
 * registry (HTTP 500/501), malformed body — degrades to unknown identity.
 * Non-repo markers retain remote identity; null requires resolve-mirror
 * confirmation before being classified as local. Markers are
 * decoration: they never block or error the workspace browser. Fetch
 * successes use a 5s TTL; unavailable results pause for 30s–5min and retry
 * on a timer or connection reset. Manual refresh bypasses a pause (`?refresh=1`
 * bypasses both the client memo and the endpoint cache).
 * @module dsh-enhanced-workspace/client/remote-git
 */

import {
  isRemoteGitWorkspaceResponse,
  REMOTE_GIT_WORKSPACE_PATH,
  type GitProbeResultJSON,
  type GitTreeInfoJSON,
  type RemoteGitMarker,
  type RemoteGitMachineJSON,
} from '../shared/git.ts'
import { normalizeProbePath } from './git-model.ts'

/** null = confirmed local; missing key = pending/unavailable, never local. */
export type WorkspaceMachineMarkers = ReadonlyMap<string, RemoteGitMarker | null>

/* ------------------------------------------------------------------ *
 * Pure marker → tree / presentation layer (unit-testable, no I/O)
 * ------------------------------------------------------------------ */

/**
 * The virtual tree identity of a remote marker: a namespaced root that
 * can never collide with a local canonical path and keeps distinct owning
 * machines apart (`remote:<machineTag>:<remotePath>`). Consumers only
 * ever show its basename, so the namespace is invisible in the UI.
 */
export function remoteTreeRoot(marker: RemoteGitMarker): string {
  const machine = marker.machine
  const tag = machine === null
    ? 'any'
    : (machine.id !== '' ? machine.id : `${machine.host}:${machine.port}:${machine.username}`)
  return `remote:${tag}:${marker.remotePath}`
}

/**
 * Convert a remote marker into the virtual tree the overlay injects:
 * `undefined` for `isRepo: false` markers (a remote non-repo dir is "no
 * git" — same fallback as a local plain directory) or markers without any
 * branch/detached label. The tree's `repoKey` equals its root: every
 * mirror maps 1:1 to its own virtual tree, so peers / "在目标树继续"
 * (which filter by `repoKey`) never surface remote entries.
 */
export function remoteTreeInfo(marker: RemoteGitMarker): GitTreeInfoJSON | undefined {
  if (marker.isRepo !== true) return undefined
  const branch = marker.branch === undefined || marker.branch === '' ? undefined : marker.branch
  const detached = marker.detached === undefined || marker.detached === '' ? undefined : marker.detached
  if (branch === undefined && detached === undefined) return undefined
  const root = remoteTreeRoot(marker)
  return {
    root,
    repoKey: root,
    role: 'remote',
    ...(branch !== undefined ? { branch } : {}),
    ...(detached !== undefined ? { detached } : {}),
  }
}

/**
 * Overlay remote markers onto the local probe result: for every probed
 * path covered by a repo marker (exact match, or the LONGEST marker key
 * that is a path prefix of it — a session cwd inside a mirror binds even
 * when the caller only fetched the mirror-root paths), inject the virtual
 * remote tree and bind the path to it (REPLACING a stale local binding —
 * a mirror's `.git` walk result is never authoritative for the remote
 * state). Returns the SAME probe reference when nothing changes (no
 * markers, no repo markers), so React memoization stays intact. `null`
 * probe stays `null` — markers extend the local git layer, they never
 * substitute for it.
 * @param probe - host `git/probe` result (may be null = layer unavailable).
 * @param markers - normalized local path → repo marker (from the fetch
 *  layer; `isRepo: false` markers never enter the map).
 * @param paths - every path the probe was asked about (workspace paths +
 *  session cwds): interior mirror paths resolve through their bindings too.
 */
export function overlayRemoteMarkers(
  probe: GitProbeResultJSON | null,
  markers: WorkspaceMachineMarkers,
  paths: readonly string[],
): GitProbeResultJSON | null {
  if (probe === null || markers.size === 0) return probe
  // Longest marker key first: an exact match and the deepest covering
  // mirror root both resolve to the marker; unrelated paths skip below.
  const mirrorRoots = [...markers.keys()].sort((a, b) => b.length - a.length)
  let trees: Record<string, GitTreeInfoJSON> | undefined
  let bindings: Record<string, string> | undefined
  for (const raw of paths) {
    const path = normalizeProbePath(raw)
    const marker = mirrorRoots.find(key => path === key || path.startsWith(`${key}/`))
    if (marker === undefined) continue
    const info = markers.get(marker)
    if (info === undefined || info === null) continue
    const tree = remoteTreeInfo(info)
    if (tree === undefined) continue
    trees ??= { ...probe.trees }
    bindings ??= { ...probe.bindings }
    trees[tree.root] = tree
    bindings[path] = tree.root
  }
  return trees === undefined ? probe : { ...probe, trees, bindings: bindings ?? probe.bindings }
}

/** The dirty count of a marker (0 for the `isRepo: false` variant).
 *  Accessor only — rendering no longer displays counts (user feedback:
 *  the dirty/staged numbers are not shown anywhere in the UI). */
export function remoteDirtyCount(marker: RemoteGitMarker): number {
  return marker.isRepo === true ? marker.dirty ?? 0 : 0
}

/** The staged count of a marker (0 when absent). Accessor only — no UI
 *  surface displays it (user feedback; the hover card keeps sync, machine
 *  and remote path instead). */
export function remoteStagedCount(marker: RemoteGitMarker): number {
  return marker.isRepo === true ? marker.staged ?? 0 : 0
}

/** The hover-card label of a remote marker: branch or detached short sha. */
export function remoteBranchLabel(marker: RemoteGitMarker): string {
  return marker.branch ?? marker.detached ?? ''
}

/** Human label of the owning machine: `user@host[:port]` (port omitted at
 *  the default 22). */
export function remoteMachineLabel(machine: RemoteGitMachineJSON | null): string {
  if (machine === null) return ''
  if (machine.connectionLabel) return machine.connectionLabel
  if (!machine.host) return ''
  const at = `${machine.username}@${machine.host}`
  return Number(machine.port) === 22 || Number(machine.port) === 0 ? at : `${at}:${machine.port}`
}

/* ------------------------------------------------------------------ *
 * Fetch layer: per-path memo + TTL + in-flight dedupe, never throws
 * ------------------------------------------------------------------ */

/** The browser-side face of the remote git markers. */
export interface RemoteGitSource {
  /** Fetch identity/git markers (memoized): null = confirmed local,
   *  non-repo markers retain remote identity, absent = unavailable.
   *  Resolves normalized path keys; never rejects. */
  fetchMarkers(paths: readonly string[], signal?: AbortSignal): Promise<WorkspaceMachineMarkers>
  /** Same, bypassing the memo AND the endpoint cache (`?refresh=1`). */
  refresh(paths: readonly string[], signal?: AbortSignal): Promise<WorkspaceMachineMarkers>
  /** Earliest paused-path retry, used by the browser's bounded recovery timer. */
  getRetryDelay?(paths: readonly string[]): number | undefined
  /** Clear pauses on a real host connection generation reset, not window focus. */
  resetUnavailable?(): void
  subscribeRecovery?(listener: () => void): () => void
}

/** Cache TTL of one fetched marker (mirrors dsh-remote's own client). */
export const REMOTE_GIT_MARKER_TTL_MS = 5000

/** Cache entry cap (oldest evicted). */
export const REMOTE_GIT_MARKER_MAX = 128

export const REMOTE_GIT_RETRY_MIN_MS = 30_000
export const REMOTE_GIT_RETRY_MAX_MS = 300_000

interface MarkerCacheEntry {
  at: number
  pending: boolean
  retryAt: number
  failures: number
  value: RemoteGitMarker | null | undefined
  promise: Promise<RemoteGitMarker | null | undefined>
}

export interface RemoteGitSourceOptions {
  /** Marker cache TTL override (tests pin behavior). */
  ttlMs?: number
}

/**
 * Create the remote-marker fetch source: one memoized queue per instance,
 * one HTTP GET per distinct path (sequential within one batch — the
 * endpoint TTL-caches server-side, mounts re-querying within 5s are cheap).
 * @param fetcher - injected `fetch` (tests stub it; defaults to the global).
 */
export function createRemoteGitSource(
  fetcher: (input: string, init?: { method?: string; headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }> = (input, init) => fetch(input, init),
  options: RemoteGitSourceOptions = {},
): RemoteGitSource {
  const ttlMs = options.ttlMs ?? REMOTE_GIT_MARKER_TTL_MS
  const cache = new Map<string, MarkerCacheEntry>()
  const recoveryListeners = new Set<() => void>()
  // Desktop's private carrier exposes Connection routes under /api;
  // legacy Web hosts retain the direct dsh-remote route.
  const endpoint = typeof window !== 'undefined' && window.location.protocol === 'dsh-app:'
    ? `/api${REMOTE_GIT_WORKSPACE_PATH}`
    : REMOTE_GIT_WORKSPACE_PATH

  const fetchOne = (path: string, refresh: boolean): Promise<RemoteGitMarker | null | undefined> => {
    const key = normalizeProbePath(path)
    if (key === '') return Promise.resolve(undefined)
    const hit = cache.get(key)
    if (hit?.pending) return hit.promise
    if (!refresh && hit !== undefined && (Date.now() < hit.retryAt || Date.now() - hit.at < ttlMs)) return hit.promise
    const transport = new AbortController()
    let deadline!: ReturnType<typeof setTimeout>
    const timeout = new Promise<undefined>(resolve => {
      deadline = setTimeout(() => {
        unavailable = true
        transport.abort()
        warnOnce('git-workspace marker request timed out')
        resolve(undefined)
      }, 15_000)
    })
    let unavailable = false
    let retryHint = 0
    const entry: MarkerCacheEntry = {
      at: 0, pending: true, retryAt: 0, failures: hit?.failures ?? 0,
      value: hit?.value, promise: Promise.resolve(undefined),
    }
    const warnOnce = (message: string): void => {
      if (entry.failures === 0) console.warn(`dsh-enhanced-workspace: ${message}`)
    }
    const params = new URLSearchParams()
    params.set('local', key)
    if (refresh) params.set('refresh', '1')
    const resolveIdentity = async (): Promise<RemoteGitMarker | null | undefined> => {
      const resolveEndpoint = endpoint.replace('/git-workspace', '/resolve-mirror')
      const response = await fetcher(`${resolveEndpoint}?local=${encodeURIComponent(key)}`, { method: 'GET', signal: transport.signal })
      if (!response.ok) return undefined
      const value: unknown = await response.json()
      if (value === null || typeof value !== 'object') return undefined
      const identity = value as Record<string, unknown>
      if (identity.mode === 'local' && identity.remotePath === '' && identity.mirrorDir === null) return null
      if (identity.mode !== 'remote' || typeof identity.remotePath !== 'string' || !identity.remotePath
        || typeof identity.mirrorDir !== 'string') return undefined
      const target = typeof identity.connectorTargetIdentity === 'string' ? identity.connectorTargetIdentity : ''
      const host = typeof identity.host === 'string' ? identity.host : ''
      const machineId = typeof identity.machineId === 'string' ? identity.machineId : ''
      return {
        isRepo: false, identityOnly: true, root: '', remotePath: identity.remotePath,
        mirrorDir: identity.mirrorDir, at: Date.now(),
        machine: {
          id: machineId, name: target ? 'SSH carrier' : machineId, host,
          port: typeof identity.port === 'number' ? identity.port : 0,
          username: typeof identity.username === 'string' ? identity.username : '',
          ...(target ? { connectionLabel: target } : {}),
        },
      }
    }
    const lookup = fetcher(`${endpoint}?${params.toString()}`, { method: 'GET', signal: transport.signal })
      .then(async (response) => {
        if (!response.ok) {
          // 500/501: credential-less / offline machine, machine not saved,
          // registry trouble — silent degrade to "no marker".
          unavailable = true
          warnOnce(`git-workspace marker unavailable (HTTP ${response.status})`)
          return undefined
        }
        let body: unknown
        try { body = await response.json() } catch {
          unavailable = true
          warnOnce('git-workspace marker body is not JSON')
          return undefined
        }
        if (!isRemoteGitWorkspaceResponse(body)) {
          unavailable = true
          warnOnce('git-workspace marker shape mismatch')
          return undefined
        }
        if (body.probe !== undefined) {
          unavailable = true
          retryHint = body.probe.retryAfterMs
        }
        if (body.marker !== null) return body.marker
        // git-workspace also returns null for orphaned mirrors. Only the
        // metadata-only resolver can confirm that this is genuinely local;
        // never label a deleted remote owner as the DSH host.
        return undefined
      })
      .catch(() => {
        unavailable = true
        warnOnce('git-workspace marker transport unavailable')
        return undefined
      })
      .then(async marker => {
        if (transport.signal.aborted) return undefined
        if (marker !== undefined && marker.machine?.host) return marker
        try {
          const identity = await resolveIdentity()
          if (identity != null && marker !== undefined) return { ...marker, machine: identity.machine }
          return identity !== undefined ? identity : marker
        } catch { return marker }
      })
    const promise = Promise.race([lookup, timeout]).then(marker => {
        clearTimeout(deadline)
        // Unknown identity/null from a remote probe is not proof of non-repo.
        if (marker === undefined || marker?.identityOnly) unavailable = true
        entry.pending = false
        entry.at = Date.now() // success TTL starts at completion, never request start
        entry.failures = unavailable ? Math.min(entry.failures + 1, 5) : 0
        const delay = Math.min(REMOTE_GIT_RETRY_MAX_MS, Math.max(
          REMOTE_GIT_RETRY_MIN_MS * 2 ** (entry.failures - 1), retryHint,
        ))
        entry.retryAt = unavailable ? entry.at + delay : 0
        entry.value = marker === undefined && hit?.value !== null ? hit?.value : marker
        return entry.value
      })
    if (!cache.has(key) && cache.size >= REMOTE_GIT_MARKER_MAX) {
      const oldest = [...cache].find(([, item]) => !item.pending)?.[0]
      if (oldest !== undefined) cache.delete(oldest)
    }
    entry.promise = promise
    cache.set(key, entry)
    return promise
  }

  const collect = async (paths: readonly string[], refresh: boolean, signal?: AbortSignal): Promise<WorkspaceMachineMarkers> => {
    const out = new Map<string, RemoteGitMarker | null>()
    const seen = new Set<string>()
    for (const raw of paths) {
      // In-flight memo entries may be shared with the next batch. Do not
      // abort their transport, but never start another path for a stale batch.
      if (signal?.aborted) break;
      const key = normalizeProbePath(raw)
      if (key === '' || seen.has(key)) continue
      seen.add(key)
      const marker = await fetchOne(raw, refresh)
      if (signal?.aborted) break
      if (marker !== undefined) out.set(key, marker)
    }
    return out
  }

  return {
    fetchMarkers: (paths, signal) => collect(paths, false, signal),
    refresh: (paths, signal) => collect(paths, true, signal),
    getRetryDelay: paths => {
      const retries = paths.map(path => cache.get(normalizeProbePath(path)))
        .filter((entry): entry is MarkerCacheEntry => entry !== undefined && !entry.pending && entry.retryAt > 0)
      return retries.length === 0 ? undefined : Math.max(0, Math.min(...retries.map(entry => entry.retryAt)) - Date.now())
    },
    resetUnavailable: () => {
      for (const entry of cache.values()) {
        if (!entry.pending && entry.retryAt > 0) { entry.retryAt = 0; entry.at = -Infinity }
      }
      for (const listener of recoveryListeners) listener()
    },
    subscribeRecovery: listener => {
      recoveryListeners.add(listener)
      return () => { recoveryListeners.delete(listener) }
    },
  }
}
