/**
 * Host-side forced termination of the sessions blocking a workspace
 * relocation. Running work is stopped through the Workspace registry's own
 * `workspace/session-stop` providers (turn, subagent, job, schedule), and live
 * Agents are released through DSH's public AgentFactory switch path: the
 * switch disposes the session's current Agent, and the temporary target
 * factory returns that same (now disposed) handle instead of creating a
 * replacement. Because disposal happens while the switch owns the session, the
 * Host suppresses its removal notifications and the client's session rows
 * survive the kill.
 *
 * DSH has no public "close session" RPC; this module deliberately relies only
 * on public services (`ctx.agents`, `ctx.sessionController`) and public events,
 * never on DSH source changes.
 * @module dsh-enhanced-workspace/host/session-kill
 */

import { randomUUID } from 'node:crypto'
import type { SessionKillRemaining, SessionKillValue } from '../shared/session-kill.ts'

/** The connected DSH Host lacks the public AgentFactory switch needed to release live sessions. */
export class SessionKillUnsupportedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SessionKillUnsupportedError'
  }
}

/** Structural face of one live Agent (only what termination reads). */
interface AgentLike {
  readonly id?: string
  readonly status?: string
  readonly session?: {
    readonly header?: { readonly origin?: string }
  }
  readonly inbox?: {
    readonly nextTurn?: readonly unknown[]
    readonly nextStep?: readonly unknown[]
    clear?(): void
  }
  cancel?(cause: unknown, options?: unknown): void
  whenIdle?(): Promise<void>
}

/** Structural face of one AgentHandle. */
interface AgentHandleLike {
  readonly agent: AgentLike
  dispose(): Promise<void>
}

/** Structural face of one AgentFactory. */
interface AgentFactoryLike {
  start(ownerCtx: unknown, request: unknown): Promise<AgentHandleLike>
}

/** Structural face of the Host's `ctx.agents` registry. */
interface AgentRegistryLike {
  get(id: string): AgentLike | undefined
  resolveFactory?(context: { readonly sessionId: string; readonly factoryId?: string }): unknown
  registerFactory?(id: string, factory: AgentFactoryLike): () => void
}

/** Structural face of the Host's `ctx.sessionController` switch verb. */
interface SessionControllerLike {
  switchAgentFactory?(sessionId: string, factoryId: string): Promise<void>
}

/** Structural face of the Host's live session store. */
interface SessionStoreLike {
  get(id: string): unknown
}

/** The Host context surface this module uses. */
export interface SessionKillHostContext {
  get(name: string): unknown
  parallel(name: string, payload: unknown): Promise<void>
  waterfall(name: string, payload: unknown, next: () => Promise<unknown>): Promise<unknown>
  logger?: {
    warn?(message: string, ...args: unknown[]): void
  }
}

/** Tunables for termination (tests use short values). */
export interface SessionKillOptions {
  /** Maximum time to wait for stopped work and released Agents to settle. */
  readonly timeoutMs?: number
  /** Poll interval while waiting. */
  readonly pollMs?: number
}

const KILL_FACTORY_PREFIX = 'dsh-enhanced-workspace-kill-'
const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_POLL_MS = 100

/** Wait one poll interval. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

/** Whether the Agent belongs to a subagent child (ordinary factory switching cannot release it). */
function isSubagentAgent(agent: AgentLike): boolean {
  return agent.session?.header?.origin === 'subagent'
}

/** Whether the Agent still has queued or steering input. */
function hasPendingInput(agent: AgentLike): boolean {
  return (agent.inbox?.nextTurn?.length ?? 0) > 0 || (agent.inbox?.nextStep?.length ?? 0) > 0
}

/** The session id a factory start request targets. */
function requestSessionId(request: unknown): string | undefined {
  if (typeof request !== 'object' || request === null) return undefined
  const candidate = request as { readonly sessionId?: unknown }
  return typeof candidate.sessionId === 'string' ? candidate.sessionId : undefined
}

/** Ask every Workspace registry stop provider to stop this session's running work. */
async function stopSessionActivity(ctx: SessionKillHostContext, sessionId: string): Promise<void> {
  try {
    await ctx.parallel('workspace/session-stop', { sessionId })
  } catch (error) {
    ctx.logger?.warn?.(`dsh-enhanced-workspace: stopping session "${sessionId}" failed: ${String(error)}`)
  }
}

/** Read the same activity providers the relocation refusal consults. */
async function activityOf(ctx: SessionKillHostContext, sessionId: string): Promise<readonly unknown[]> {
  try {
    const activity = await ctx.waterfall('workspace/session-activity', { sessionId }, () => Promise.resolve([]))
    return Array.isArray(activity) ? activity : []
  } catch (error) {
    ctx.logger?.warn?.(`dsh-enhanced-workspace: reading session "${sessionId}" activity failed: ${String(error)}`)
    // An unreadable activity provider must not let a still-running session look clear.
    return [{ kind: 'unknown' }]
  }
}

/** Whether a session is still live in either registry (the relocation check's definition). */
function isLive(
  agents: AgentRegistryLike,
  sessions: SessionStoreLike | undefined,
  sessionId: string,
): boolean {
  return sessions?.get(sessionId) !== undefined || agents.get(sessionId) !== undefined
}

/** Cancel one Agent's running work and clear pending input. */
function cancelAgent(ctx: SessionKillHostContext, agent: AgentLike): void {
  try {
    agent.cancel?.({ kind: isSubagentAgent(agent) ? 'parent' : 'user' })
  } catch (error) {
    ctx.logger?.warn?.(`dsh-enhanced-workspace: cancelling agent "${agent.id ?? '?'}" failed: ${String(error)}`)
  }
}

/** Wait for the Agent's current whole-agent activity to settle, bounded by the timeout. */
async function waitForIdle(agent: AgentLike, timeoutMs: number): Promise<boolean> {
  if (typeof agent.whenIdle !== 'function') {
    return agent.status !== 'running' && !hasPendingInput(agent)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      agent.whenIdle().then(() => true),
      new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs) }),
    ])
  } catch {
    return false
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** One inspection of the still-live and still-active sessions. */
interface SessionInspection {
  readonly live: readonly string[]
  readonly active: readonly string[]
}

/** Inspect every candidate against the live registries and activity providers. */
async function inspectSessions(
  ctx: SessionKillHostContext,
  agents: AgentRegistryLike,
  sessions: SessionStoreLike | undefined,
  sessionIds: readonly string[],
): Promise<SessionInspection> {
  const live: string[] = []
  const active: string[] = []
  for (const sessionId of sessionIds) {
    if (isLive(agents, sessions, sessionId)) live.push(sessionId)
    if ((await activityOf(ctx, sessionId)).length > 0) active.push(sessionId)
  }
  return { live, active }
}

/** Wait until the predicate observes a clear state or the deadline passes. */
async function waitForClear(
  ctx: SessionKillHostContext,
  agents: AgentRegistryLike,
  sessions: SessionStoreLike | undefined,
  sessionIds: readonly string[],
  options: {
    readonly timeoutMs: number
    readonly pollMs: number
    /** When true, ordinary live Agents may remain (they are killed next). */
    readonly allowOrdinaryLive: boolean
  },
): Promise<SessionInspection> {
  const deadline = Date.now() + options.timeoutMs
  for (;;) {
    const state = await inspectSessions(ctx, agents, sessions, sessionIds)
    const blockingLive = options.allowOrdinaryLive
      ? state.live.filter((sessionId) => {
        const agent = agents.get(sessionId)
        return agent === undefined || isSubagentAgent(agent)
      })
      : state.live
    if (state.active.length === 0 && blockingLive.length === 0) return state
    if (Date.now() >= deadline) return state
    await delay(options.pollMs)
  }
}

/**
 * Release every ordinary live Agent by switching it to a temporary factory
 * that returns the same Agent the switch just disposed. The switch keeps the
 * Host's removal notifications suppressed while the Agent is disposed and
 * creates no replacement Agent.
 */
async function killOrdinaryAgents(
  ctx: SessionKillHostContext,
  agents: AgentRegistryLike,
  sessionController: SessionControllerLike,
  sessionIds: readonly string[],
): Promise<void> {
  if (sessionIds.length === 0) return
  if (typeof agents.registerFactory !== 'function'
    || typeof agents.resolveFactory !== 'function'
    || typeof sessionController.switchAgentFactory !== 'function') {
    throw new SessionKillUnsupportedError(
      'this DSH version does not expose the public AgentFactory switch needed to release live sessions',
    )
  }
  // Preserve the service receiver: both Host methods reach their own `ctx`
  // through `this` (registerFactory's effect scope, the switch's serialization).
  const registerFactory = agents.registerFactory.bind(agents)
  const switchAgentFactory = sessionController.switchAgentFactory.bind(sessionController)

  // Capture the exact live Agents the switch will dispose. The temporary
  // factory returns those same handles instead of creating fresh Agents, so
  // no `agent/created` setup runs and the session never becomes live again.
  const disposedAgents = new Map<string, AgentLike>()
  for (const sessionId of sessionIds) {
    const agent = agents.get(sessionId)
    if (agent !== undefined) disposedAgents.set(sessionId, agent)
  }
  if (disposedAgents.size === 0) return

  const temporaryFactoryId = `${KILL_FACTORY_PREFIX}${randomUUID()}`
  const disposeFactory = registerFactory(temporaryFactoryId, {
    start: async (_ownerCtx, request) => {
      const sessionId = requestSessionId(request)
      const agent = sessionId === undefined ? undefined : disposedAgents.get(sessionId)
      if (agent === undefined) {
        throw new Error('dsh-enhanced-workspace: the released session has no captured Agent')
      }
      // `switchAgentFactory` already disposed this Agent before starting the
      // target factory. Returning it satisfies the switch without creating a
      // replacement Agent; the switch still owns the session, so the Host
      // suppresses the removal frame the client would treat as deletion.
      return { agent, dispose: async () => {} }
    },
  })
  try {
    for (const sessionId of sessionIds) {
      if (agents.get(sessionId) === undefined) continue
      try {
        await switchAgentFactory(sessionId, temporaryFactoryId)
      } catch (error) {
        ctx.logger?.warn?.(`dsh-enhanced-workspace: releasing live session "${sessionId}" failed: ${String(error)}`)
      }
    }
  } finally {
    try {
      await Promise.resolve(disposeFactory())
    } catch (error) {
      ctx.logger?.warn?.(`dsh-enhanced-workspace: removing the temporary kill factory failed: ${String(error)}`)
    }
  }
}

/**
 * Stop running work and release live Agents for the given sessions. Returns
 * the sessions that are now clear and the ones that still block relocation.
 * Throws {@link SessionKillUnsupportedError} before doing any destructive work
 * when the Host lacks the public factory switch needed for live Agents.
 * @param ctx - Host context carrying agents, session controller, sessions, and event dispatch.
 * @param sessionIds - session identities from the Host's relocation refusal.
 * @param options - optional timeout/poll overrides.
 * @returns killed and remaining session identities.
 */
export async function killWorkspaceSessions(
  ctx: SessionKillHostContext,
  sessionIds: readonly string[],
  options: SessionKillOptions = {},
): Promise<SessionKillValue> {
  const ids = [...new Set(sessionIds)]
  if (ids.length === 0) return { killed: [], remaining: [] }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS
  const agents = ctx.get('agents') as AgentRegistryLike | undefined
  const sessionController = ctx.get('sessionController') as SessionControllerLike | undefined
  const sessions = ctx.get('sessions') as SessionStoreLike | undefined
  if (agents === undefined || typeof agents.get !== 'function') {
    throw new SessionKillUnsupportedError('this DSH version has no agent registry to release live sessions')
  }

  // Refuse before stopping anything when live Agents cannot be released: a
  // session may also become live while the stops settle, and a partial stop
  // would leave the user with interrupted work and no completed relocation.
  if (typeof agents.registerFactory !== 'function'
    || typeof agents.resolveFactory !== 'function'
    || typeof sessionController?.switchAgentFactory !== 'function') {
    throw new SessionKillUnsupportedError(
      'this DSH version does not expose the public AgentFactory switch needed to release live sessions',
    )
  }

  // Stop every activity family (turn, subagent, job, schedule), then cancel
  // and drain the live Agents themselves.
  await Promise.allSettled(ids.map(sessionId => stopSessionActivity(ctx, sessionId)))
  for (const sessionId of ids) {
    const agent = agents.get(sessionId)
    if (agent === undefined) continue
    cancelAgent(ctx, agent)
    await waitForIdle(agent, timeoutMs)
  }

  // Wait until running work is gone and only ordinary live Agents remain.
  await waitForClear(ctx, agents, sessions, ids, {
    timeoutMs,
    pollMs,
    allowOrdinaryLive: true,
  })

  // A second pass catches sessions that started work while the first stopped.
  for (const sessionId of ids) {
    const agent = agents.get(sessionId)
    if (agent === undefined) continue
    cancelAgent(ctx, agent)
    await waitForIdle(agent, timeoutMs)
  }
  await killOrdinaryAgents(
    ctx,
    agents,
    sessionController ?? {},
    ids.filter((sessionId) => {
      const agent = agents.get(sessionId)
      return agent !== undefined && !isSubagentAgent(agent)
    }),
  )

  // Wait for the disposed Agents and any settling providers to clear.
  const finalState = await waitForClear(ctx, agents, sessions, ids, {
    timeoutMs,
    pollMs,
    allowOrdinaryLive: false,
  })
  const live = new Set(finalState.live)
  const active = new Set(finalState.active)
  const killed: string[] = []
  const remaining: SessionKillRemaining[] = []
  for (const sessionId of ids) {
    if (live.has(sessionId)) {
      remaining.push({ sessionId, reason: active.has(sessionId) ? 'live+activity' : 'live' })
    } else if (active.has(sessionId)) {
      remaining.push({ sessionId, reason: 'activity' })
    } else {
      killed.push(sessionId)
    }
  }
  return { killed, remaining }
}
