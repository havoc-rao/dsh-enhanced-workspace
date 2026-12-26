import { describe, expect, it, vi } from 'vitest'
import {
  killWorkspaceSessions,
  SessionKillUnsupportedError,
  type SessionKillHostContext,
} from '../src/host/session-kill.ts'

type Origin = 'subagent' | undefined

/** Minimal live Agent double exposing the structural face the killer uses. */
class FakeAgent {
  status: 'idle' | 'running' = 'idle'
  readonly session: { readonly header: { readonly origin?: Origin } }
  readonly inbox = { nextTurn: [] as unknown[], nextStep: [] as unknown[] }
  readonly cancelCalls: unknown[] = []
  idleWaits = 0

  constructor(
    readonly id: string,
    origin?: Origin,
    private readonly onCancel?: () => void,
  ) {
    this.session = { header: origin === undefined ? {} : { origin } }
  }

  cancel(cause: unknown): void {
    this.cancelCalls.push(cause)
    this.status = 'idle'
    this.inbox.nextTurn = []
    this.inbox.nextStep = []
    this.onCancel?.()
  }

  async whenIdle(): Promise<void> {
    this.idleWaits += 1
  }
}

/** Minimal AgentRegistry double with a default factory and switch support. */
class FakeRuntime {
  readonly agents = new Map<string, FakeAgent>()
  readonly factories = new Map<string, { factory: { start: (ownerCtx: unknown, request: unknown) => Promise<unknown> } }>()
  readonly switches: Array<{ sessionId: string; factoryId: string }> = []
  readonly stops: string[] = []
  readonly activities = new Map<string, unknown[]>()
  defaultFactoryStarts = 0
  activityPolls = 0
  /** Activity rows that clear after this many polls (Infinity keeps them active). */
  activityPollsUntilClear = 0
  readonly defaultFactory = {
    start: async (_ownerCtx: unknown, request: unknown) => {
      this.defaultFactoryStarts += 1
      const sessionId = (request as { sessionId: string }).sessionId
      const agent = new FakeAgent(sessionId)
      this.agents.set(sessionId, agent)
      return {
        agent,
        dispose: async () => {
          if (this.agents.get(sessionId) === agent) this.agents.delete(sessionId)
        },
      }
    },
  }

  readonly registry = {
    get: (id: string) => this.agents.get(id),
    factoryIdOf: (id: string) => (this.agents.has(id) ? 'default' : undefined),
    resolveFactory: ({ factoryId }: { factoryId?: string }) => ({
      id: factoryId ?? 'default',
      factory: factoryId === undefined || factoryId === 'default'
        ? this.defaultFactory
        : this.factories.get(factoryId)!.factory,
    }),
    registerFactory: (id: string, factory: { start: (ownerCtx: unknown, request: unknown) => Promise<unknown> }) => {
      this.factories.set(id, { factory })
      return () => { this.factories.delete(id) }
    },
  }

  readonly sessionController = {
    switchAgentFactory: async (sessionId: string, factoryId: string) => {
      this.switches.push({ sessionId, factoryId })
      const factory = this.factories.get(factoryId)
      if (factory === undefined) throw new Error(`missing factory ${factoryId}`)
      if (!this.agents.has(sessionId)) throw new Error(`missing live agent ${sessionId}`)
      // Simulate the Host disposing the previous Agent before starting the
      // target factory; the target factory's start disposes its new Agent.
      this.agents.delete(sessionId)
      await factory.factory.start({}, { kind: 'resume', sessionId })
    },
  }

  readonly sessions = {
    get: (id: string) => (this.agents.has(id) ? { id } : undefined),
  }

  readonly context: SessionKillHostContext = {
    get: (name: string) => {
      if (name === 'agents') return this.registry
      if (name === 'sessionController') return this.sessionController
      if (name === 'sessions') return this.sessions
      return undefined
    },
    parallel: async (name: string, payload: unknown) => {
      if (name === 'workspace/session-stop') {
        this.stops.push((payload as { sessionId: string }).sessionId)
      }
    },
    waterfall: async (name: string, payload: unknown, next: () => Promise<unknown>) => {
      if (name !== 'workspace/session-activity') return next()
      this.activityPolls += 1
      const sessionId = (payload as { sessionId: string }).sessionId
      if (this.activities.has(sessionId)) {
        if (this.activityPolls > this.activityPollsUntilClear) {
          this.activities.delete(sessionId)
          return []
        }
        return this.activities.get(sessionId)
      }
      return next()
    },
    logger: { warn: vi.fn() },
  }
}

const OPTIONS = { timeoutMs: 120, pollMs: 5 }

describe('killWorkspaceSessions', () => {
  it('stops activity and releases an ordinary live Agent through the public factory switch', async () => {
    const runtime = new FakeRuntime()
    const agent = new FakeAgent('s1')
    runtime.agents.set('s1', agent)

    const result = await killWorkspaceSessions(runtime.context, ['s1'], OPTIONS)

    expect(result).toEqual({ killed: ['s1'], remaining: [] })
    expect(runtime.stops).toEqual(['s1'])
    expect(agent.cancelCalls.length).toBeGreaterThan(0)
    expect(agent.cancelCalls.every(call => (call as { kind: string }).kind === 'user')).toBe(true)
    expect(agent.idleWaits).toBeGreaterThan(0)
    expect(runtime.switches).toHaveLength(1)
    expect(runtime.switches[0]?.sessionId).toBe('s1')
    expect(runtime.switches[0]?.factoryId).toMatch(/^dsh-enhanced-workspace-kill-/)
    expect(runtime.agents.has('s1')).toBe(false)
    expect(runtime.defaultFactoryStarts, 'the switch must not create a replacement Agent').toBe(0)
    expect(runtime.factories.size).toBe(0)
  })

  it('waits for activity-only sessions (jobs/schedules) to clear without needing a live Agent', async () => {
    const runtime = new FakeRuntime()
    runtime.activities.set('s-job', [{ kind: 'job' }])
    runtime.activityPollsUntilClear = 2

    const result = await killWorkspaceSessions(runtime.context, ['s-job'], OPTIONS)

    expect(result).toEqual({ killed: ['s-job'], remaining: [] })
    expect(runtime.stops).toEqual(['s-job'])
    expect(runtime.switches).toEqual([])
    expect(runtime.activityPolls).toBeGreaterThan(2)
  })

  it('waits for a subagent Agent to dispose naturally instead of factory-switching it', async () => {
    const runtime = new FakeRuntime()
    const child = new FakeAgent('sub-1', 'subagent', () => {
      runtime.agents.delete('sub-1')
    })
    runtime.agents.set('sub-1', child)

    const result = await killWorkspaceSessions(runtime.context, ['sub-1'], OPTIONS)

    expect(result).toEqual({ killed: ['sub-1'], remaining: [] })
    expect(child.cancelCalls).toEqual([{ kind: 'parent' }])
    expect(runtime.switches).toEqual([])
  })

  it('reports a session that stays live/active as remaining', async () => {
    const runtime = new FakeRuntime()
    const child = new FakeAgent('sub-stuck', 'subagent')
    runtime.agents.set('sub-stuck', child)

    const result = await killWorkspaceSessions(runtime.context, ['sub-stuck'], OPTIONS)

    expect(result.killed).toEqual([])
    expect(result.remaining).toEqual([{ sessionId: 'sub-stuck', reason: 'live' }])
    expect(runtime.switches).toEqual([])
  })

  it('refuses before stopping anything when the Host lacks the public factory switch', async () => {
    const runtime = new FakeRuntime()
    runtime.agents.set('s1', new FakeAgent('s1'))
    const context: SessionKillHostContext = {
      ...runtime.context,
      get: (name: string) => {
        if (name === 'agents') return { get: runtime.registry.get }
        return runtime.context.get(name)
      },
    }

    await expect(killWorkspaceSessions(context, ['s1'], OPTIONS))
      .rejects.toBeInstanceOf(SessionKillUnsupportedError)
    expect(runtime.stops).toEqual([])
    expect(runtime.agents.has('s1')).toBe(true)
  })

  it('is a no-op for an empty session list', async () => {
    const runtime = new FakeRuntime()
    await expect(killWorkspaceSessions(runtime.context, [], OPTIONS))
      .resolves.toEqual({ killed: [], remaining: [] })
    expect(runtime.stops).toEqual([])
    expect(runtime.switches).toEqual([])
  })

  it('keeps each Host service as the receiver of registerFactory and switchAgentFactory', async () => {
    const runtime = new FakeRuntime()
    runtime.agents.set('s1', new FakeAgent('s1'))
    let registerReceiver: unknown
    let switchReceiver: unknown
    const registry = {
      get: runtime.registry.get,
      resolveFactory: runtime.registry.resolveFactory,
      registerFactory(this: unknown, id: string, factory: unknown) {
        registerReceiver = this
        runtime.factories.set(id, { factory: factory as never })
        return () => { runtime.factories.delete(id) }
      },
    }
    const controller = {
      switchAgentFactory(this: unknown, sessionId: string, factoryId: string) {
        switchReceiver = this
        return runtime.sessionController.switchAgentFactory(sessionId, factoryId)
      },
    }
    const context: SessionKillHostContext = {
      ...runtime.context,
      get: (name: string) => {
        if (name === 'agents') return registry
        if (name === 'sessionController') return controller
        return runtime.context.get(name)
      },
    }

    const result = await killWorkspaceSessions(context, ['s1'], OPTIONS)

    expect(result).toEqual({ killed: ['s1'], remaining: [] })
    expect(registerReceiver).toBe(registry)
    expect(switchReceiver).toBe(controller)
  })
})
