import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { EnhancedWorkspaceBrowserProps } from './contract.ts'
import css from './Browser.module.css'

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
  service: WorkspaceTerminalService
}
export const WorkspaceTerminalsContext = createContext<ReadonlyMap<string, TerminalEntry>>(new Map())

/** One request per registered workspace, shared by main/recent/framework rows.
 * Hidden documents/closed sidebars stop polling. Effect generations isolate
 * removed/reassigned workspaces and service replacement from late responses.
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
  useEffect(() => {
    let disposed = false
    let generation = 0
    let service: WorkspaceTerminalService | undefined
    const pending = new Set<string>()
    const failedScopes = new Set<string>()
    let sourceFailed = false
    const scopes = JSON.parse(scopesKey) as { id: string; sessionId: string; cwd: string }[]
    setEntries(new Map())
    const refresh = (): void => {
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
        next = undefined
      }
      if (next !== service) {
        generation++
        service = next
        pending.clear()
        failedScopes.clear()
        setEntries(new Map())
      }
      if (!visible || document.visibilityState === 'hidden' || service === undefined) return
      const current = service
      const requestGeneration = generation
      for (const { id, sessionId, cwd } of scopes) {
        if (pending.has(id)) continue
        pending.add(id)
        const scope = { sessionId, cwd }
        void Promise.resolve().then(() => current.getWorkspaceTerminalSummary(scope)).then(summary => {
          if (disposed || generation !== requestGeneration) return
          if (!isWorkspaceTerminalSummary(summary)) throw new Error('Invalid workspace terminal summary')
          failedScopes.delete(id)
          setEntries(previous => new Map(previous).set(id, { scope, summary, service: current }))
        }).catch((error: unknown) => {
          if (disposed || generation !== requestGeneration) return
          if (!failedScopes.has(id)) {
            console.warn('[enhanced-workspace] Workspace terminal summary failed', { workspaceId: id, ...scope }, error)
            failedScopes.add(id)
          }
          // Keep a usable panel entry, but never invent zero or retain stale busy.
          setEntries(previous => new Map(previous).set(id, { scope, service: current }))
        }).finally(() => {
          if (!disposed && generation === requestGeneration) pending.delete(id)
        })
      }
    }
    refresh()
    const interval = window.setInterval(refresh, 10_000)
    const unsubscribe = source?.subscribe(refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      disposed = true
      generation++
      window.clearInterval(interval)
      unsubscribe?.()
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [source, scopesKey, visible])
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
  if (!valid || unclassified > 0) names.push(props.t('workspaceTerminalsCommandsUnknown'))
  return (
    <div className={css.hoverGitRow}>
      <span className={css.hoverGitKey}>{props.t('workspaceTerminalsCommands')}</span>
      <span className={css.hoverGitValue}>
        {names.join(' · ')}
      </span>
    </div>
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
  if (entry === undefined || entry.summary?.total === 0) return null
  const { summary, scope, service } = entry
  const label = summary === undefined
    ? props.t('workspaceTerminalsReadFailed')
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
