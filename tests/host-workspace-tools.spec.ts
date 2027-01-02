import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LayoutService } from '../src/host/layout-service.ts'
import { createWorkspaceToolDefinitions, registerWorkspaceTools } from '../src/host/workspace-tools.ts'
import type { SessionQueryLike, SessionRecordLike, WorkspaceLike, WorkspaceRegistryLike } from '../src/host/workspace-data.ts'

class MockWorkspace implements WorkspaceLike {
  sessionIds: string[] = []
  failAttachFor = new Set<string>()
  failDetachFor = new Set<string>()

  constructor(
    readonly id: string,
    readonly title: string,
    readonly defaultEnvironmentId: string,
  ) {}

  async attachSession(sessionId: string): Promise<void> {
    if (this.failAttachFor.has(sessionId)) throw new Error(`attach failed: ${sessionId}`)
    if (!this.sessionIds.includes(sessionId)) this.sessionIds.unshift(sessionId)
  }

  async detachSession(sessionId: string): Promise<void> {
    if (this.failDetachFor.has(sessionId)) throw new Error(`detach failed: ${sessionId}`)
    this.sessionIds = this.sessionIds.filter(id => id !== sessionId)
  }

  async insertSessionBefore(sessionId: string, beforeSessionId?: string): Promise<void> {
    this.sessionIds = this.sessionIds.filter(id => id !== sessionId)
    if (beforeSessionId === undefined) {
      this.sessionIds.push(sessionId)
      return
    }
    const index = this.sessionIds.indexOf(beforeSessionId)
    if (index < 0) this.sessionIds.push(sessionId)
    else this.sessionIds.splice(index, 0, sessionId)
  }
}

class MockRegistry implements WorkspaceRegistryLike {
  workspaces: MockWorkspace[] = []
  archivedSessionIds: string[] = []
  pinnedSessionIds: string[] = []
  private sequence = 0
  private readonly envs = new Map<string, string>()
  readonly environments = {
    mainDirectory: (id: string): string => {
      const path = this.envs.get(id)
      if (path === undefined) throw new Error(`unknown environment: ${id}`)
      return path
    },
    unavailable: async (resources: readonly { kind: 'dir'; path: string }[]) => {
      const missing: Array<{ kind: 'dir'; path: string }> = []
      for (const resource of resources) {
        try { await stat(resource.path) } catch { missing.push(resource) }
      }
      return missing
    },
  }

  list(): readonly WorkspaceLike[] {
    return [...this.workspaces]
  }

  get(id: string): WorkspaceLike | undefined {
    return this.workspaces.find(workspace => workspace.id === id)
  }

  async create(path: string, title?: string): Promise<WorkspaceLike> {
    const existing = this.workspaces.find(workspace => this.environments.mainDirectory(workspace.defaultEnvironmentId) === path)
    if (existing !== undefined) return existing
    const sequence = ++this.sequence
    const workspace = new MockWorkspace(`ws-${sequence}`, title ?? basename(path), `env-${sequence}`)
    this.envs.set(workspace.defaultEnvironmentId, path)
    this.workspaces.push(workspace)
    return workspace
  }

  async delete(id: string): Promise<boolean> {
    const index = this.workspaces.findIndex(workspace => workspace.id === id)
    if (index < 0) return false
    this.workspaces.splice(index, 1)
    return true
  }

  resolveBySession(sessionId: string): WorkspaceLike | undefined {
    return this.workspaces.find(workspace => workspace.sessionIds.includes(sessionId))
  }

  async resolveByPath(path: string): Promise<WorkspaceLike | undefined> {
    return this.workspaces.find(workspace => this.environments.mainDirectory(workspace.defaultEnvironmentId) === path)
  }

  addWorkspace(path: string, title: string, sessions: string[] = []): MockWorkspace {
    const sequence = ++this.sequence
    const workspace = new MockWorkspace(`ws-${sequence}`, title, `env-${sequence}`)
    workspace.sessionIds = [...sessions]
    this.envs.set(workspace.defaultEnvironmentId, path)
    this.workspaces.push(workspace)
    return workspace
  }
}

class MockQuery implements SessionQueryLike {
  records: SessionRecordLike[] = []
  titles = new Map<string, { title: string; updatedAt?: number }>()
  surfaces = new Map<string, { session: SessionRecordLike['header']; events: readonly { type: string; data: unknown }[] }>()

  addSession(id: string, options: { cwd?: string; title?: string; origin?: string; updatedAt?: number; live?: boolean; events?: readonly { type: string; data: unknown }[] } = {}): void {
    const header = { id, ...(options.cwd === undefined ? {} : { cwd: options.cwd }), ...(options.origin === undefined ? {} : { origin: options.origin }), createdAt: 1 }
    this.records.push({ header, live: options.live === true, persisted: true })
    if (options.title !== undefined) this.titles.set(id, { title: options.title, ...(options.updatedAt === undefined ? {} : { updatedAt: options.updatedAt }) })
    if (options.events !== undefined) this.surfaces.set(id, { session: header, events: options.events })
  }

  async listSessions(): Promise<readonly SessionRecordLike[]> {
    return [...this.records]
  }

  async readTitleSnapshots(ids: readonly string[]): Promise<readonly any[]> {
    return ids.map(sessionId => {
      const title = this.titles.get(sessionId)
      return {
        sessionId,
        status: 'fulfilled',
        value: { ...(title === undefined ? {} : { title: { title: title.title, ...(title.updatedAt === undefined ? {} : { updatedAt: title.updatedAt }) } }) },
      }
    })
  }

  async readSurface(sessionId: string): Promise<any> {
    const surface = this.surfaces.get(sessionId)
    if (surface === undefined) throw new Error(`no surface: ${sessionId}`)
    return surface
  }

  relocate(sessionId: string, cwd: string): void {
    const record = this.records.find(item => item.header.id === sessionId)
    if (record === undefined) throw new Error(`unknown session: ${sessionId}`)
    ;(record.header as { cwd?: string }).cwd = cwd
  }
}

class MockAgents {
  private readonly agents = new Map<string, { id: string; session: { id: string } }>()

  add(id: string): void {
    this.agents.set(id, { id, session: { id } })
  }

  get(id: string): { id: string; session: { id: string } } | undefined {
    return this.agents.get(id)
  }
}

class MockWorkingDirectory {
  readonly defaultDirectory = '/default'
  private readonly cwds = new Map<string, string>()

  constructor(private readonly query: MockQuery) {}

  get(session: { id: string }): string {
    return this.cwds.get(session.id)
      ?? this.query.records.find(record => record.header.id === session.id)?.header.cwd
      ?? this.defaultDirectory
  }

  async set(agent: { id: string; session?: { id: string } }, path: string): Promise<string> {
    this.cwds.set(agent.session?.id ?? agent.id, path)
    return path
  }
}

class MockSessionPersistence {
  constructor(private readonly query: MockQuery) {}

  async relocate(id: string, cwd: string): Promise<void> {
    this.query.relocate(id, cwd)
  }
}

interface Harness {
  root: string
  layout: LayoutService
  registry: MockRegistry
  query: MockQuery
  agents: MockAgents
  workingDirectory: MockWorkingDirectory
  persistence: MockSessionPersistence
  ctx: any
  deps: { layout: LayoutService; workspaceRoots: () => unknown }
  tools: ReturnType<typeof createWorkspaceToolDefinitions>
  listener: ((exec: any, next: () => Promise<any>) => Promise<any>) | undefined
  groups: any[]
  flatTools: any[]
}

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function harness(options: { roots?: string[]; withRegisterOnly?: boolean } = {}): Promise<Harness> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-workspace-tools-'))
  const state = await mkdtemp(join(tmpdir(), 'dsh-workspace-tools-state-'))
  roots.push(root, state)
  const registry = new MockRegistry()
  const query = new MockQuery()
  const agents = new MockAgents()
  const workingDirectory = new MockWorkingDirectory(query)
  const persistence = new MockSessionPersistence(query)
  const layout = new LayoutService(join(state, 'layout.json'))
  const groups: any[] = []
  const flatTools: any[] = []
  const listeners = new Map<string, (...args: any[]) => any>()
  const toolsService = options.withRegisterOnly === true
    ? { register: (tool: any) => { flatTools.push(tool); return () => {} } }
    : {
      register: (tool: any) => { flatTools.push(tool); return () => {} },
      registerGroup: (group: any) => { groups.push(group); return () => {} },
    }
  const ctx = {
    get: (name: string) => {
      if (name === 'workspaceRegistry') return registry
      if (name === 'sessionQuery') return query
      if (name === 'agents') return agents
      if (name === 'workingDirectory') return workingDirectory
      if (name === 'sessionPersistence') return persistence
      if (name === 'tools') return toolsService
      return undefined
    },
    logger: { warn: vi.fn() },
    on: (name: string, listener: (...args: any[]) => any) => {
      listeners.set(name, listener)
      return () => { listeners.delete(name) }
    },
    waterfall: async () => [],
  }
  const deps = { layout, workspaceRoots: () => options.roots ?? [root] }
  const tools = createWorkspaceToolDefinitions(ctx as never, deps)
  registerWorkspaceTools(ctx as never, deps)
  return { root, layout, registry, query, agents, workingDirectory, persistence, ctx, deps, tools, listener: listeners.get('tools/pre-execute'), groups, flatTools }
}

function tool(tools: Harness['tools'], name: string) {
  return [...tools.readTools, ...tools.writeTools].find(item => item.name === name)!
}

async function execute(h: Harness, name: string, args: Record<string, unknown>): Promise<any> {
  const definition = tool(h.tools, name)
  const value = await definition.execute(args, { signal: new AbortController().signal })
  return JSON.parse(value as string)
}

describe('tool registration', () => {
  it('registers one on-demand group with seven independent tools', async () => {
    const h = await harness()
    expect(h.groups.map(group => group.id)).toEqual(['enhanced-workspace'])
    expect(h.groups.every(group => group.loading === 'on-demand')).toBe(true)
    expect(h.groups.flatMap(group => group.tools.map((item: any) => item.name))).toEqual([
      'workspace_layout_ls',
      'workspace_sessions_list',
      'workspace_sessions_read',
      'workspace_layout_edit',
      'workspace_create',
      'workspace_move_sessions',
      'workspace_move_code',
    ])
    for (const definition of [...h.tools.readTools, ...h.tools.writeTools]) {
      expect(definition.host).toBe('independent')
      expect(definition.parameters).toMatchObject({ type: 'object' })
    }
  })

  it('falls back to flat registration when registerGroup is unavailable', async () => {
    const h = await harness({ withRegisterOnly: true })
    expect(h.groups).toHaveLength(0)
    expect(h.flatTools.map(item => item.name)).toHaveLength(7)
  })
})

describe('layout tools', () => {
  it('lists the folder/workspace layout and moves virtual nodes without touching disk', async () => {
    const h = await harness()
    await mkdir(join(h.root, 'project'), { recursive: true })
    const workspace = h.registry.addWorkspace(join(h.root, 'project'), '项目', ['s1'])
    h.query.addSession('s1', { title: '会话一', cwd: join(h.root, 'project') })
    await h.layout.mutate((draft) => {
      draft.folders.root.children = [{ kind: 'folder', id: 'f1' }, { kind: 'workspace', id: workspace.id }]
      draft.folders.f1 = {
        folderId: 'f1', name: '团队', parentFolderId: 'root', children: [], createdAt: '0', updatedAt: '0',
      }
    })
    const listed = await execute(h, 'workspace_layout_ls', { depth: 2 })
    expect(listed.items.map((item: any) => item.kind)).toEqual(['folder', 'workspace'])
    expect(listed.items[1]).toMatchObject({ id: workspace.id, title: '项目', sessionCount: 1 })
    const moved = await execute(h, 'workspace_layout_edit', {
      action: 'move_workspace', workspaceId: workspace.id, parentFolderId: 'f1',
    })
    expect(moved.placement).toMatchObject({ folderId: 'f1', order: 0 })
    expect((await h.layout.current()).folders.f1?.children).toEqual([{ kind: 'workspace', id: workspace.id }])
    await expect(stat(join(h.root, 'project'))).resolves.toBeDefined()
  })

  it('creates and moves folders with cycle protection', async () => {
    const h = await harness()
    const created = await execute(h, 'workspace_layout_edit', { action: 'create_folder', name: '团队' })
    expect(created.folderId).toBeTruthy()
    await expect(execute(h, 'workspace_layout_edit', {
      action: 'move_folder', folderId: created.folderId, parentFolderId: created.folderId,
    })).rejects.toThrow(/FOLDER_CYCLE/)
  })
})

describe('workspace_create', () => {
  it('creates the directory, registers the workspace and places it', async () => {
    const h = await harness()
    const result = await execute(h, 'workspace_create', {
      title: '订单平台',
      parentDirectory: h.root,
      directoryName: 'order-platform',
      placement: { newFolder: { name: '后端' } },
    })
    expect(result.status).toBe('applied')
    expect(result.workspaceId).toBeTruthy()
    expect((await stat(join(h.root, 'order-platform'))).isDirectory()).toBe(true)
    const envelope = await h.layout.current()
    const folderId = result.folderId
    expect(envelope.folders[folderId]?.name).toBe('后端')
    expect(envelope.folders[folderId]?.children).toEqual([{ kind: 'workspace', id: result.workspaceId }])
  })

  it('rolls the directory and registration back when layout placement fails', async () => {
    const h = await harness()
    const original = h.layout.mutate.bind(h.layout)
    vi.spyOn(h.layout, 'mutate').mockRejectedValueOnce(new Error('layout write failed'))
    const result = await execute(h, 'workspace_create', {
      title: '回滚测试',
      parentDirectory: h.root,
      directoryName: 'rollback-me',
    })
    expect(result.status).toBe('rolled_back')
    await expect(stat(join(h.root, 'rollback-me'))).rejects.toThrow()
    expect(h.registry.list()).toHaveLength(0)
    vi.mocked(h.layout.mutate).mockImplementation(original)
  })

  it('rejects when workspaceRoots is not configured', async () => {
    const h = await harness({ roots: [] })
    await expect(execute(h, 'workspace_create', {
      title: 'x', parentDirectory: h.root, directoryName: 'x',
    })).rejects.toThrow(/WORKSPACE_ROOTS_NOT_CONFIGURED/)
  })
})

describe('workspace_move_sessions', () => {
  it('moves ownership and cwd, preserves order, and still migrates cwd for sessions already in the target', async () => {
    const h = await harness()
    await mkdir(join(h.root, 'source'), { recursive: true })
    await mkdir(join(h.root, 'target'), { recursive: true })
    const sourceDir = await realpath(join(h.root, 'source'))
    const targetDir = await realpath(join(h.root, 'target'))
    const source = h.registry.addWorkspace(sourceDir, '来源', ['s1', 's2'])
    const target = h.registry.addWorkspace(targetDir, '目标', ['s3'])
    for (const id of ['s1', 's2', 's3']) {
      h.query.addSession(id, { cwd: sourceDir, title: id })
    }
    const result = await execute(h, 'workspace_move_sessions', {
      targetWorkspaceId: target.id,
      sessionIds: ['s1', 's2', 's3'],
    })
    expect(result.status).toBe('applied')
    expect(result.movedSessionIds).toEqual(['s1', 's2'])
    expect(result.skippedSessionIds).toEqual(['s3'])
    expect(result.cwdMigratedSessionIds).toEqual(['s1', 's2', 's3'])
    expect(target.sessionIds.slice(0, 2)).toEqual(['s1', 's2'])
    expect(source.sessionIds).toEqual([])
    expect(h.query.records.map(record => record.header.cwd)).toEqual([targetDir, targetDir, targetDir])
  })

  it('returns noop when every session is already in the target', async () => {
    const h = await harness()
    await mkdir(join(h.root, 'target'), { recursive: true })
    const targetDir = await realpath(join(h.root, 'target'))
    const target = h.registry.addWorkspace(targetDir, '目标', ['s1'])
    h.query.addSession('s1', { title: 's1', cwd: targetDir })
    const result = await execute(h, 'workspace_move_sessions', { targetWorkspaceId: target.id, sessionIds: ['s1'] })
    expect(result.status).toBe('noop')
    expect(result.movedSessionIds).toEqual([])
  })

  it('rolls back ownership and order when a later attach fails', async () => {
    const h = await harness()
    await mkdir(join(h.root, 'source'), { recursive: true })
    await mkdir(join(h.root, 'target'), { recursive: true })
    const sourceDir = await realpath(join(h.root, 'source'))
    const targetDir = await realpath(join(h.root, 'target'))
    const source = h.registry.addWorkspace(sourceDir, '来源', ['s1', 's2'])
    const target = h.registry.addWorkspace(targetDir, '目标', [])
    target.failAttachFor.add('s2')
    h.query.addSession('s1', { title: 's1', cwd: sourceDir })
    h.query.addSession('s2', { title: 's2', cwd: sourceDir })
    const result = await execute(h, 'workspace_move_sessions', {
      targetWorkspaceId: target.id,
      sessionIds: ['s1', 's2'],
    })
    expect(result.status).toBe('rolled_back')
    expect(source.sessionIds).toEqual(['s1', 's2'])
    expect(target.sessionIds).toEqual([])
    expect(h.query.records.map(record => record.header.cwd)).toEqual([sourceDir, sourceDir])
  })

  it('rejects a running session', async () => {
    const h = await harness()
    await mkdir(join(h.root, 'target'), { recursive: true })
    const targetDir = await realpath(join(h.root, 'target'))
    const target = h.registry.addWorkspace(targetDir, '目标', [])
    h.query.addSession('s1', { title: 's1' })
    h.ctx.waterfall = async () => [{ kind: 'turn', items: ['running'] }]
    await expect(execute(h, 'workspace_move_sessions', { targetWorkspaceId: target.id, sessionIds: ['s1'] }))
      .rejects.toThrow(/SESSION_ACTIVE/)
  })

  it('migrates cwd for a session that is already in the target workspace', async () => {
    const h = await harness()
    await mkdir(join(h.root, 'target'), { recursive: true })
    const targetDir = await realpath(join(h.root, 'target'))
    const target = h.registry.addWorkspace(targetDir, '目标', ['s1'])
    h.query.addSession('s1', { title: 's1', cwd: join(h.root, 'legacy') })
    const result = await execute(h, 'workspace_move_sessions', { targetWorkspaceId: target.id, sessionIds: ['s1'] })
    expect(result).toMatchObject({
      status: 'applied',
      movedSessionIds: [],
      skippedSessionIds: ['s1'],
      cwdMigratedSessionIds: ['s1'],
    })
    expect(h.query.records[0]!.header.cwd).toBe(targetDir)
  })

  it('uses the live working-directory service for a live session', async () => {
    const h = await harness()
    await mkdir(join(h.root, 'target'), { recursive: true })
    const targetDir = await realpath(join(h.root, 'target'))
    const target = h.registry.addWorkspace(targetDir, '目标', [])
    h.query.addSession('s1', { title: 's1', cwd: join(h.root, 'legacy'), live: true })
    h.agents.add('s1')
    const result = await execute(h, 'workspace_move_sessions', { targetWorkspaceId: target.id, sessionIds: ['s1'] })
    expect(result.status).toBe('applied')
    expect(h.workingDirectory.get({ id: 's1' })).toBe(targetDir)
    expect(h.query.records[0]!.header.cwd).toBe(join(h.root, 'legacy'))
  })
})

describe('workspace_move_code', () => {
  it('moves a code directory into the target workspace main directory', async () => {
    const h = await harness()
    const workspaceDir = join(h.root, 'workspace')
    const sourceDir = join(h.root, 'legacy', 'service')
    await mkdir(workspaceDir, { recursive: true })
    await mkdir(sourceDir, { recursive: true })
    await writeFile(join(sourceDir, 'index.ts'), 'export {}', 'utf8')
    const canonicalSource = await realpath(sourceDir)
    const canonicalWorkspace = await realpath(workspaceDir)
    const target = h.registry.addWorkspace(workspaceDir, '目标')
    h.query.addSession('s1', { title: 's1', cwd: join(h.root, 'legacy') })
    const result = await execute(h, 'workspace_move_code', {
      targetWorkspaceId: target.id,
      directories: [{ source: sourceDir, target: 'packages/service' }],
    })
    expect(result.status).toBe('applied')
    expect(result.movedDirectories).toEqual([{
      source: canonicalSource,
      target: join(canonicalWorkspace, 'packages/service'),
    }])
    await expect(stat(join(canonicalWorkspace, 'packages/service/index.ts'))).resolves.toBeDefined()
    await expect(stat(join(canonicalWorkspace, 'packages/service'))).resolves.toBeDefined()
  })

  it('rejects a source that contains a session cwd and leaves files in place', async () => {
    const h = await harness()
    const workspaceDir = join(h.root, 'workspace')
    const sourceDir = join(h.root, 'legacy', 'service')
    await mkdir(workspaceDir, { recursive: true })
    await mkdir(sourceDir, { recursive: true })
    const target = h.registry.addWorkspace(workspaceDir, '目标')
    h.query.addSession('s1', { title: 's1', cwd: join(sourceDir, 'nested') })
    await expect(execute(h, 'workspace_move_code', {
      targetWorkspaceId: target.id,
      directories: [{ source: sourceDir }],
    })).rejects.toThrow(/SESSION_CWD_PROTECTED/)
    await expect(stat(sourceDir)).resolves.toBeDefined()
  })

  it('rejects moving a registered workspace main directory as ordinary code', async () => {
    const h = await harness()
    const workspaceDir = join(h.root, 'workspace')
    await mkdir(workspaceDir, { recursive: true })
    const target = h.registry.addWorkspace(workspaceDir, '目标')
    await expect(execute(h, 'workspace_move_code', {
      targetWorkspaceId: target.id,
      directories: [{ source: workspaceDir, target: 'nested' }],
    })).rejects.toThrow(/WORKSPACE_ROOT_IMMUTABLE/)
  })

  it('protects a live session effective cwd from the workingDirectory projection', async () => {
    const h = await harness()
    const workspaceDir = join(h.root, 'workspace')
    const sourceDir = join(h.root, 'legacy', 'service')
    await mkdir(workspaceDir, { recursive: true })
    await mkdir(sourceDir, { recursive: true })
    const target = h.registry.addWorkspace(workspaceDir, '目标')
    h.query.addSession('s1', { title: 's1', cwd: join(h.root, 'elsewhere'), live: true })
    h.agents.add('s1')
    await h.workingDirectory.set({ id: 's1', session: { id: 's1' } }, join(sourceDir, 'nested'))
    await expect(execute(h, 'workspace_move_code', {
      targetWorkspaceId: target.id,
      directories: [{ source: sourceDir }],
    })).rejects.toThrow(/SESSION_CWD_PROTECTED/)
  })
})

describe('session read tools', () => {
  it('lists and reads bounded user/assistant excerpts', async () => {
    const h = await harness()
    h.query.addSession('s1', {
      title: '绘画收集',
      cwd: h.root,
      events: [
        { type: 'user/message', data: { content: [{ type: 'text', text: '帮我整理画布' }] } },
        { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '好的，先看目录' }] } } },
      ],
    })
    const listed = await execute(h, 'workspace_sessions_list', { scope: 'all' })
    expect(listed.items).toHaveLength(1)
    expect(listed.items[0]).toMatchObject({ id: 's1', title: '绘画收集', live: false })
    const read = await execute(h, 'workspace_sessions_read', { sessionIds: ['s1'] })
    expect(read.untrusted).toBe(true)
    expect(read.sessions[0].excerpts).toEqual([
      { role: 'user', text: '帮我整理画布', truncated: false },
      { role: 'assistant', text: '好的，先看目录', truncated: false },
    ])
  })

  it('lists the live session effective cwd from the workingDirectory projection', async () => {
    const h = await harness()
    h.query.addSession('s1', { title: 's1', cwd: '/old-header', live: true })
    h.agents.add('s1')
    await h.workingDirectory.set({ id: 's1', session: { id: 's1' } }, '/new-projected')
    const listed = await execute(h, 'workspace_sessions_list', { scope: 'all' })
    expect(listed.items[0].cwd).toBe('/new-projected')
  })
})

describe('approval pre-execute policy', () => {
  it('asks for create/move with a host-generated summary and skips invalid/noop calls', async () => {
    const h = await harness()
    expect(h.listener).toBeDefined()
    const next = vi.fn(async () => ({ kind: 'allow' }))
    const create = await h.listener!({
      name: 'workspace_create',
      arguments: { title: 'x', parentDirectory: h.root, directoryName: 'x' },
      signal: new AbortController().signal,
    }, next)
    expect(create).toMatchObject({ kind: 'ask' })
    expect(create.reason).toContain('新建工作区「x」')
    const invalid = await h.listener!({
      name: 'workspace_create',
      arguments: { title: '', parentDirectory: h.root, directoryName: 'x' },
      signal: new AbortController().signal,
    }, next)
    expect(invalid).toEqual({ kind: 'allow' })
    await mkdir(join(h.root, 'target'), { recursive: true })
    const targetDir = await realpath(join(h.root, 'target'))
    const target = h.registry.addWorkspace(targetDir, '目标', ['s1'])
    h.query.addSession('s1', { title: 's1', cwd: targetDir })
    const noop = await h.listener!({
      name: 'workspace_move_sessions',
      arguments: { targetWorkspaceId: target.id, sessionIds: ['s1'] },
      signal: new AbortController().signal,
    }, next)
    expect(noop).toEqual({ kind: 'allow' })
  })
})
