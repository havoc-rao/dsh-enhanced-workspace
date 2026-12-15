import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { EnhancedWorkspaceBrowserProps } from './contract.ts'
import css from './Browser.module.css'
import { HoverCopyRow } from './HoverCopyRow.tsx'

/** Structural optional protocol: never runtime-import the provider plugin. */
export interface WorkspaceTerminalSummary {
  total: number
  busy: number
  idle: number
  unknown: number
  exited: number
  /** Optional producer extension: executable basenames only, never full argv. */
  runningCommands?: readonly { name: string; count: number }[]
}
export interface TerminalScope { sessionId: string; cwd?: string }
export interface WorkspaceTerminalService {
  getWorkspaceTerminalSummary(scope: TerminalScope): Promise<WorkspaceTerminalSummary>
  openTab(seed: { type: 'workspace-terminals'; target: 'bottom' }, scope: TerminalScope): void
  features?: readonly string[]
  getSnapshot?: () => { features?: readonly string[] }
  subscribeWorkspaceTerminalSummary?(scope: TerminalScope, onSummary: (summary: WorkspaceTerminalSummary) => void, onError?: (error: unknown) => void): () => void
  /** Registry notifications are noisy; compare descriptor identities before retrying. */
  subscribe?(listener: () => void): () => void
  getTerminalProviders?(): readonly unknown[]
}
export interface WorkspaceTerminalSource {
  getService(): unknown
  subscribe(listener: () => void): () => void
}

/** Read optional providers through the public getter, never an injected property. */
export function createWorkspaceTerminalSource(ctx: {
  get(name: string): unknown
  on(event: 'internal/service', listener: () => void): () => void
}): WorkspaceTerminalSource {
  return {
    getService: () => ctx.get('betterSidebar'),
    subscribe: listener => ctx.on('internal/service', listener),
  }
}

export function resolveWorkspaceTerminalService(value: unknown): WorkspaceTerminalService | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const candidate = value as Partial<WorkspaceTerminalService> & {
    features?: readonly string[]
    getSnapshot?: () => { features?: readonly string[] }
  }
  try {
    const features = candidate.features ?? candidate.getSnapshot?.().features
    if (!Array.isArray(features) || !features.includes('workspaceTerminalSummary')
      || typeof candidate.getWorkspaceTerminalSummary !== 'function'
      || typeof candidate.openTab !== 'function') return undefined
    return candidate as WorkspaceTerminalService
  } catch { return undefined }
}

export function isWorkspaceTerminalSummary(value: unknown): value is WorkspaceTerminalSummary {
  if (value === null || typeof value !== 'object') return false
  const item = value as WorkspaceTerminalSummary
  return [item.total, item.busy, item.idle, item.unknown, item.exited]
    .every(count => Number.isSafeInteger(count) && count >= 0)
    && item.total === item.busy + item.idle + item.unknown
}

interface TerminalEntry {
  scope: TerminalScope
  /** Undefined is a failed read, not a fabricated zero or stale busy count. */
  summary?: WorkspaceTerminalSummary
  /** Keep failed-read access only after this binding confirmed live terminals. */
  hasTerminals?: boolean
  /** An explicit provider state, never inferred from a path or error message. */
  disconnected?: boolean
  retriesExhausted?: boolean
  service: WorkspaceTerminalService
}
export const WorkspaceTerminalsContext = createContext<ReadonlyMap<string, TerminalEntry>>(new Map())

/** Non-auth "this Workspace cannot host a terminal right now". betterSidebar's
 * workspace catalog answers `{ code: 'WORKSPACE_TERMINAL_UNAVAILABLE', status:
 * 400, retryable: false }` for a binding whose directory is gone or whose
 * provider is absent. A 400 is never an auth verdict, so this state stays
 * quiet AND unblocked: a vanished directory may come back on a later probe,
 * and a blocked scope would never resubscribe it. */
export function isWorkspaceTerminalUnavailable(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const item = error as { code?: unknown; status?: unknown; statusCode?: unknown }
  if (typeof item.code === 'string' && /^WORKSPACE_TERMINAL_UNAVAILABLE$/i.test(item.code)) return true
  // 401/403 keep their policy meaning; a plain 400 carries no auth verdict.
  return [400, '400'].includes(item.status as number) || [400, '400'].includes(item.statusCode as number)
}

/** Non-retryable policy failures survive visibility changes and ordinary ticks. */
export function isWorkspaceTerminalPolicyError(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  // The unavailable state also ships `retryable: false`; reading it as a policy
  // verdict would block the scope and hide a directory that is restored later.
  if (isWorkspaceTerminalUnavailable(error)) return false
  const item = error as { status?: unknown; statusCode?: unknown; code?: unknown; retryable?: unknown; cause?: unknown }
  return item.retryable === false || [401, 403, '401', '403'].includes(item.status as number)
    || [401, 403, '401', '403'].includes(item.statusCode as number)
    || (typeof item.code === 'string' && /^(?:FORBIDDEN|UNAUTHORIZED|PERMISSION_DENIED|ACCESS_DENIED|AUTH_REQUIRED)$/i.test(item.code))
}

/** Transport-disconnect codes a producer may report. betterSidebar's workspace
 * catalog WebSocket watch emits `TERMINAL_SUBSCRIPTION_DISCONNECTED` for every
 * close it will retry (sleep/wake 1006, host restart, backpressure 1013);
 * `DISCONNECTED` stays accepted as the legacy provider alias. A message-only
 * error, `CLOSED` or generic UNAVAILABLE/503 is never read as this state. */
const DISCONNECT_CODE = /^(?:TERMINAL_SUBSCRIPTION_)?DISCONNECTED$/i
export function isWorkspaceTerminalDisconnected(error: unknown): boolean {
  if (error === null || typeof error !== 'object' || isWorkspaceTerminalPolicyError(error)) return false
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' && DISCONNECT_CODE.test(code)
}

/** retryable=false also describes an exhausted budget, not necessarily permission denial. */
function isRetriesExhausted(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const item = error as { code?: unknown; status?: unknown; statusCode?: unknown }
  return item.code === 'RETRIES_EXHAUSTED'
    && ![401, 403, '401', '403'].includes(item.status as number)
    && ![401, 403, '401', '403'].includes(item.statusCode as number)
}

function supportsSummarySubscription(service: WorkspaceTerminalService): boolean {
  const features = service.features ?? service.getSnapshot?.().features
  return typeof service.subscribeWorkspaceTerminalSummary === 'function'
    && features?.includes('workspaceTerminalSummarySubscription') === true
}

/** Shared row observer: push when supported, otherwise legacy 10s reads.
 * Never creates sessions, connects machines or infers a binding from active state.
 */
export function useWorkspaceTerminals(
  source: WorkspaceTerminalSource | undefined,
  workspaces: readonly WorkspaceView[],
  visible: boolean,
): ReadonlyMap<string, TerminalEntry> {
  const [entries, setEntries] = useState<ReadonlyMap<string, TerminalEntry>>(new Map())
  // Session IDs belong to the authoritative workspace account, not its
  // search-filtered/recent subset of rendered sessions. No session creation.
  const scopesKey = JSON.stringify(workspaces.flatMap(workspace => {
    const sessionId = workspace.sessionIds[0]
    return sessionId === undefined ? [] : [{ id: workspace.workspaceId, sessionId, cwd: workspace.path }]
  }))
  const reconcileScopes = useRef<((key: string) => void) | undefined>(undefined)
  const policy = useRef<{ service: WorkspaceTerminalService | undefined; providers: readonly unknown[]; blocked: Map<string, boolean> }>({ service: undefined, providers: [], blocked: new Map() })
  useEffect(() => {
    let disposed = false
    let generation = 0
    let service: WorkspaceTerminalService | undefined
    let registryOff: (() => void) | undefined
    let interval: number | undefined
    let sourceFailed = false
    let active = false
    let push = false
    const pending = new Set<string>()
    const observers = new Map<string, () => void>()
    const failedScopes = new Set<string>()
    const scopeTokens = new Map<string, object>()
    let scopes = JSON.parse(scopesKey) as { id: string; sessionId: string; cwd: string }[]
    const stop = (): void => {
      generation++
      active = false
      pending.clear()
      scopeTokens.clear()
      window.clearInterval(interval)
      interval = undefined
      for (const off of observers.values()) off()
      observers.clear()
      setEntries(new Map())
    }
    const observe = (): void => {
      if (!active || service === undefined) return
      const current = service
      const requestGeneration = generation
      for (const { id, sessionId, cwd } of scopes) {
        let token = scopeTokens.get(id)
        if (!token) { token = {}; scopeTokens.set(id, token) }
        const valid = (): boolean => !disposed && active && generation === requestGeneration && scopeTokens.get(id) === token
        const scope = { sessionId, cwd }
        const key = JSON.stringify(scope)
        if (policy.current.blocked.has(key)) {
          setEntries(previous => new Map(previous).set(id, { scope, service: current, retriesExhausted: policy.current.blocked.get(key) === true }))
          continue
        }
        if (pending.has(id) || observers.has(id)) continue
        const onError = (error: unknown): void => {
          if (!valid()) return
          const disconnected = isWorkspaceTerminalDisconnected(error)
          const retriesExhausted = isRetriesExhausted(error)
          const unavailable = isWorkspaceTerminalUnavailable(error)
          // A listed workspace may stay offline indefinitely. Passive status
          // observation is not user intent to connect, nor a reason to warn.
          // Legacy betterSidebar emits untyped errors for an undefined source
          // or a temporarily absent pinned provider, and the typed
          // WORKSPACE_TERMINAL_UNAVAILABLE / 400 means "no terminal binding
          // for this Workspace right now" (vanished directory). All quiet.
          // Do not suppress typed transport/auth failures with similar wording.
          const managementAbsent = error !== null && typeof error === 'object'
            && (error as { code?: unknown }).code === undefined
            && (error as { status?: unknown }).status === undefined
            && (error as { statusCode?: unknown }).statusCode === undefined
            && typeof (error as { message?: unknown }).message === 'string'
            && /^Workspace terminal (?:management|provider) unavailable: \S+$/.test((error as { message: string }).message)
          if (!disconnected && !retriesExhausted && !unavailable && !managementAbsent && !failedScopes.has(id)) {
            const detail = error !== null && typeof error === 'object'
              ? error as { code?: unknown; status?: unknown; statusCode?: unknown; retryable?: unknown } : undefined
            console.warn('[enhanced-workspace] Workspace terminal summary failed', {
              workspaceId: id, ...scope, code: detail?.code,
              status: detail?.status ?? detail?.statusCode, retryable: detail?.retryable,
            }, error)
            failedScopes.add(id)
          }
          // Push producers own permission gates and recovery generations. A
          // consumer-side block would reject their valid registry recovery.
          if (!push && isWorkspaceTerminalPolicyError(error)) policy.current.blocked.set(key, retriesExhausted)
          setEntries(previous => new Map(previous).set(id, {
            scope, service: current, disconnected, retriesExhausted,
            hasTerminals: previous.get(id)?.hasTerminals === true,
          }))
        }
        const onSummary = (summary: WorkspaceTerminalSummary): void => {
          if (!valid() || policy.current.blocked.has(key)) return
          if (!isWorkspaceTerminalSummary(summary)) { onError(new Error('Invalid workspace terminal summary')); return }
          failedScopes.delete(id)
          setEntries(previous => new Map(previous).set(id, { scope, summary, service: current, hasTerminals: summary.total > 0 }))
        }
        if (push) {
          // Install a placeholder before subscribing: providers may synchronously emit.
          observers.set(id, () => {})
          try { observers.set(id, current.subscribeWorkspaceTerminalSummary!(scope, onSummary, onError)) }
          catch (error) { onError(error) }
        } else {
          pending.add(id)
          void Promise.resolve().then(() => {
            if (valid()) return current.getWorkspaceTerminalSummary(scope)
          }).then(summary => { if (summary !== undefined) onSummary(summary) })
            .catch(onError).finally(() => { if (valid()) pending.delete(id) })
        }
      }
    }
    const refresh = (): void => {
      if (disposed) return
      let next: WorkspaceTerminalService | undefined
      try {
        const raw = source?.getService()
        next = resolveWorkspaceTerminalService(raw)
        if (raw !== undefined && next === undefined) {
          if (!sourceFailed) console.warn('[enhanced-workspace] betterSidebar workspaceTerminalSummary capability unavailable or incompatible')
          sourceFailed = true
        } else sourceFailed = false
      } catch (error) {
        if (!sourceFailed) console.warn('[enhanced-workspace] Cannot read optional betterSidebar service', error)
        sourceFailed = true
      }
      const providers = next?.getTerminalProviders?.() ?? []
      const changed = policy.current.service !== next
        || providers.length !== policy.current.providers.length
        || providers.some((provider, index) => provider !== policy.current.providers[index])
      const nextPush = next !== undefined && supportsSummarySubscription(next)
      const replaced = next !== service
      // The push service already reconciles provider ownership BEFORE its
      // registry notification. Tearing down here cancels the fresh handshake
      // and opens it again (and unnecessarily restarts unaffected scopes).
      // Only legacy reads need consumer-owned registry invalidation.
      if (changed) {
        policy.current = { service: next, providers: [...providers], blocked: new Map() }
      }
      if (replaced || nextPush !== push || changed && !nextPush) {
        stop()
        if (replaced) {
          registryOff?.()
          registryOff = undefined
          service = next
          registryOff = service?.subscribe?.(refresh)
        }
        failedScopes.clear()
        push = nextPush
      }
      const shouldRun = visible && document.visibilityState !== 'hidden' && service !== undefined
      if (!shouldRun) { if (active) stop(); return }
      if (!active) {
        active = true
        observe()
        // Subscription producers own transport/retry; no redundant get/list timer.
        if (!push) interval = window.setInterval(() => { refresh(); observe() }, 10_000)
      }
    }
    const updateScopes = (key: string): void => {
      const next = JSON.parse(key) as typeof scopes
      const retained = new Set(next.filter(item => scopes.some(old => old.id === item.id
        && old.sessionId === item.sessionId && old.cwd === item.cwd)).map(item => item.id))
      for (const { id } of scopes) {
        if (retained.has(id)) continue
        scopeTokens.delete(id)
        observers.get(id)?.()
        observers.delete(id)
        pending.delete(id)
        failedScopes.delete(id)
      }
      scopes = next
      setEntries(previous => new Map([...previous].filter(([id]) => retained.has(id))))
      observe()
    }
    reconcileScopes.current = updateScopes
    setEntries(new Map())
    refresh()
    const unsubscribe = source?.subscribe(refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      disposed = true
      if (reconcileScopes.current === updateScopes) reconcileScopes.current = undefined
      stop()
      registryOff?.()
      unsubscribe?.()
      document.removeEventListener('visibilitychange', refresh)
    }
    // Scope updates are reconciled separately; adding/reordering one workspace
    // must not cancel every other workspace's in-progress handshake.
  }, [source, visible])
  useEffect(() => { reconcileScopes.current?.(scopesKey) }, [scopesKey])
  return visible ? entries : new Map()
}

/** Shares the row's read: opening hover cards never starts extra process polls. */
export function WorkspaceTerminalCommands(props: {
  workspaceId: string | undefined
  t: EnhancedWorkspaceBrowserProps['t']
}): ReactNode {
  const entry = useContext(WorkspaceTerminalsContext).get(props.workspaceId ?? '')
  if (entry === undefined || entry.summary?.total === 0) return null
  if (entry.summary !== undefined && entry.summary.busy === 0 && entry.summary.unknown === 0) return null
  const commands = entry.summary?.runningCommands
  // Treat older/remote producers without the extension as unknown, not empty.
  const valid = Array.isArray(commands) && commands.every(command => command !== null
    && typeof command === 'object' && typeof command.name === 'string'
    && /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/.test(command.name)
    && Number.isSafeInteger(command.count) && command.count > 0)
  const unclassified = entry.summary === undefined ? 1
    : Math.max(entry.summary.unknown, entry.summary.busy
      - (valid ? commands.reduce((sum, command) => sum + command.count, 0) : 0))
  if (valid && commands.length === 0 && unclassified === 0) return null
  const names = valid ? commands.map(command => `${command.name}${command.count > 1 ? ` ×${command.count}` : ''}`) : []
  if (!valid || unclassified > 0) names.push(props.t(entry.retriesExhausted ? 'workspaceTerminalsRetriesExhaustedCommands' : entry.disconnected ? 'workspaceTerminalsDisconnectedCommands' : 'workspaceTerminalsCommandsUnknown'))
  return (
    <HoverCopyRow t={props.t} label={props.t('workspaceTerminalsCommands')} value={names.join(' · ')}>
      <span className={css.hoverGitKey}>{props.t('workspaceTerminalsCommands')}</span>
      <span className={css.hoverGitValue}>
        {names.join(' · ')}
      </span>
    </HoverCopyRow>
  )
}

/** Separate button: badge is inert; no row toggle, selection or drag leaks. */
export function WorkspaceTerminalButton(props: {
  workspaceId: string | undefined
  t: EnhancedWorkspaceBrowserProps['t']
}): ReactNode {
  const entry = useContext(WorkspaceTerminalsContext).get(props.workspaceId ?? '')
  const [failed, setFailed] = useState(false)
  useEffect(() => { setFailed(false) }, [entry])
  // An unknown/error state is not evidence of a terminal. Showing it before
  // the first summary makes every empty workspace flash an icon on reconnect.
  if (entry === undefined || (entry.summary === undefined ? !entry.hasTerminals : entry.summary.total === 0)) return null
  const { summary, scope, service } = entry
  const label = summary === undefined
    ? props.t(entry.retriesExhausted ? 'workspaceTerminalsRetriesExhausted' : entry.disconnected ? 'workspaceTerminalsDisconnected' : 'workspaceTerminalsReadFailed')
    : props.t('workspaceTerminalsSummary', { busy: summary.busy, total: summary.total, unknown: summary.unknown })
  return (
    <button
      type="button"
      className={css.terminalButton}
      aria-label={label}
      title={failed ? props.t('workspaceTerminalsOpenFailed') : label}
      draggable={false}
      onPointerDown={event => event.stopPropagation()}
      onMouseDown={event => event.stopPropagation()}
      onKeyDown={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
      onDragStart={event => { event.preventDefault(); event.stopPropagation() }}
      onClick={event => {
        event.stopPropagation()
        try {
          service.openTab({ type: 'workspace-terminals', target: 'bottom' }, scope)
          setFailed(false)
        } catch { setFailed(true) }
      }}
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" />
        <path d="m4.25 6 2 2-2 2M8.25 10h3" />
      </svg>
      {summary !== undefined && summary.busy > 0 && <span className={css.terminalBadge} aria-hidden="true">{summary.busy}</span>}
    </button>
  )
}
