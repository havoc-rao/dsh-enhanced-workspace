import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { createPaletteController } from '@deepseek-ai/dsh-client-ui-command-palette/core'
import type { Command, ItemId, Picker, QueryBatch } from '@deepseek-ai/dsh-client-ui-command-palette/core'
import installWorkspacePalette from '../src/client/command-palette/install.ts'
import { createWorkspacePicker, registerWorkspaceProvider, WORKSPACE_COMMAND_ID, WORKSPACE_PICKER_ID, workspaceTag, type WorkspaceAdapter, type WorkspaceRecord } from '../src/client/command-palette/provider.ts'

const row = (id: string, title: string, path = `/projects/${id}`, displayTitle = title): WorkspaceRecord => ({
  workspaceId: id, title, displayTitle, path, sessionIds: [id],
})
function fixture(items: WorkspaceRecord[] = []) {
  let phase = 'ready'
  let connected = true
  let current: string | undefined
  const createNewSession = vi.fn(async (_workspaceId: string, _signal: AbortSignal) => {})
  const adapter: WorkspaceAdapter = {
    getSnapshot: () => ({ phase, items }), isConnected: () => connected,
    getCurrentSessionId: () => current, subscribe: vi.fn(() => vi.fn()), createNewSession, openRecentSession: vi.fn(async () => {}),
  }
  const picker = createWorkspacePicker(adapter)
  const controller = new AbortController()
  return { picker, adapter, createNewSession, controller,
    setPhase: (value: string) => { phase = value },
    setConnected: (value: boolean) => { connected = value },
    setCurrent: (value: string) => { current = value },
    query: async (query = '', limit = 50): Promise<QueryBatch> => picker.query({ query, limit, signal: controller.signal, context: undefined }),
    accept: (id: string) => picker.accept(id as ItemId, { signal: controller.signal, context: undefined }),
  }
}

describe('workspace palette provider', () => {
  it('matches stored/display titles, basename and full path using every normalized token', async () => {
    const f = fixture([row('a', 'default-workspace', '/Users/me/project', '默认工作区'), row('b', 'Other', 'C:\\Dev\\Tools\\')])
    for (const query of ['默认 工作区', 'default-workspace', 'project', '/users/me/project', 'ＤＥＦＡＵＬＴ PROJECT']) {
      expect((await f.query(query)).items.map(x => x.id)).toEqual(['a'])
    }
    expect((await f.query('tools')).items.map(x => x.id)).toEqual(['b'])
    expect((await f.query('default absent')).items).toEqual([])
    expect((await f.query('默认')).items[0]?.label).toBe('默认工作区')
  })
  it('ranks each token exact, prefix, substring, subsequence and retains host ties', async () => {
    const f = fixture([row('subsequence', 'a-l-p-h-a'), row('substring', 'xalpha'), row('prefix', 'alphabet'), row('exact', 'alpha'), row('tie', 'alpha')])
    f.setCurrent('subsequence')
    expect((await f.query('ALPHA')).items.map(x => x.id)).toEqual(['exact', 'tie', 'prefix', 'substring', 'subsequence'])
    expect((await f.query()).items[0]?.id).toBe('subsequence')
    const multi = fixture([row('a', 'alpha', '/other/betatron'), row('b', 'alpha', '/other/beta')])
    expect((await multi.query('alpha beta')).items.map(x => x.id)).toEqual(['b', 'a'])
  })
  it('keeps full-path matching literal and rejects subsequences across parent directories', async () => {
    const f = fixture([
      row('annotate', 'dsh-annotate', '/Users/havoc/Documents/Projects/tools/dsh-plugins/dsh-annotate'),
      row('deepseek', 'deepseek-harness', '/Users/havoc/Projects/deepseek-harness'),
      row('path-match', 'Other', '/Users/me/deepseek-project'),
    ])
    expect((await f.query('deep')).items.map(x => x.id)).toEqual(['deepseek', 'path-match'])
  })
  it('bounds results and reports hasMore', async () => {
    const f = fixture([row('a', 'A'), row('b', 'B')])
    expect(await f.query('', 1)).toMatchObject({ items: [{ id: 'a' }], hasMore: true })
    for (const limit of [-1, NaN, Infinity]) expect(await f.query('', limit)).toEqual({ items: [], hasMore: true })
  })
  it('distinguishes unavailable from an empty ready catalogue and rejects disconnected acceptance', async () => {
    const f = fixture([row('a', 'A')])
    f.setPhase('loading')
    await expect(f.query()).rejects.toThrow('尚未就绪')
    expect(await f.accept('a')).toMatchObject({ kind: 'failed' })
    f.setPhase('ready'); f.setConnected(false)
    await expect(f.query()).rejects.toThrow('连接已断开')
    expect(await f.accept('a')).toMatchObject({ kind: 'failed', message: '连接已断开' })
    expect(f.createNewSession).not.toHaveBeenCalled()
    expect(await fixture().query()).toEqual({ items: [], hasMore: false })
  })
  it('rechecks membership, cancels before handoff, and never emits a success toast', async () => {
    const items = [row('a', 'A')]
    const f = fixture(items)
    await f.query(); items.length = 0
    expect(await f.accept('a')).toMatchObject({ kind: 'failed' })
    items.push(row('a', 'A'))
    expect(await f.accept('a')).toEqual({ kind: 'completed' })
    expect(f.createNewSession).toHaveBeenCalledExactlyOnceWith('a', f.controller.signal)
    f.controller.abort()
    expect(await f.accept('a')).toEqual({ kind: 'cancelled' })
    expect(f.createNewSession).toHaveBeenCalledTimes(1)
    expect(await f.query()).toEqual({ items: [], hasMore: false })
  })
  it('awaits navigation and reports rejected opens with workspace context and the original error', async () => {
    const f = fixture([row('a', 'A', '/missing/project')])
    let reject!: (error: Error) => void
    f.createNewSession.mockImplementation(() => new Promise<void>((_resolve, fail) => { reject = fail }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      let settled = false
      const accepted = Promise.resolve(f.accept('a')).then(result => { settled = true; return result })
      await Promise.resolve()
      expect(settled).toBe(false)
      const error = new Error('workspace directory does not exist')
      reject(error)
      expect(await accepted).toEqual({ kind: 'failed', message: error.message })
      expect(warn).toHaveBeenCalledExactlyOnceWith('dsh-enhanced-workspace: create session failed',
        { workspaceId: 'a', path: '/missing/project' }, error)
    } finally { warn.mockRestore() }
  })
  it('honors cancellation after navigation handoff without trying a second open', async () => {
    const f = fixture([row('a', 'A')])
    let finish!: () => void
    f.createNewSession.mockImplementation(() => new Promise<void>(resolve => { finish = resolve }))
    const accepted = f.accept('a')
    f.controller.abort()
    finish()
    expect(await accepted).toEqual({ kind: 'cancelled' })
    expect(f.createNewSession).toHaveBeenCalledTimes(1)
  })
  it('registers stable IDs and releases contributions idempotently, including partial failure', () => {
    const removePicker = vi.fn(), removeCommand = vi.fn()
    const palette = { registerPicker: vi.fn(() => removePicker), registerCommand: vi.fn(() => removeCommand) }
    const f = fixture()
    const off = registerWorkspaceProvider(palette, f.adapter)
    expect(WORKSPACE_COMMAND_ID).toBe('workspaces.find')
    expect(palette.registerCommand).toHaveBeenCalledWith(expect.objectContaining({ id: WORKSPACE_COMMAND_ID, target: { kind: 'picker', pickerId: WORKSPACE_PICKER_ID } }))
    off(); off()
    expect(removePicker).toHaveBeenCalledTimes(1); expect(removeCommand).toHaveBeenCalledTimes(1)
    palette.registerCommand.mockImplementation(() => { throw new Error('duplicate') })
    expect(() => registerWorkspaceProvider(palette, f.adapter)).toThrow('duplicate')
    expect(removePicker).toHaveBeenCalledTimes(2)
  })
})

describe('two-layer palette compatibility', () => {
  it('searches across tag and child fields without leaking unrelated commands; accepts pure English and legacy rows', () => {
    let language = 'zh-CN'
    const controller = createPaletteController({ captureContext: () => undefined, getLocale: () => language })
    const action = { kind: 'action' as const, execute: () => ({ kind: 'completed' as const }) }
    controller.registerCommand({ id: 'workspace.switch' as Command['id'],
      describe: () => ({ title: '切换', localizedTitles: { zh: '切换', en: 'Switch' }, pluginTag: workspaceTag }), target: action })
    controller.registerCommand({ id: 'other.switch' as Command['id'],
      describe: () => ({ title: 'Switch', pluginTag: { id: 'other', title: 'Other' } }), target: action })
    controller.registerCommand({ id: 'english.open' as Command['id'],
      describe: () => ({ title: 'Open', localizedTitles: { en: 'Open' },
        pluginTag: { id: 'english', title: 'English', localizedTitles: { en: 'English' } } }), target: action })
    controller.registerCommand({ id: 'legacy.open' as Command['id'],
      describe: () => ({ title: 'Legacy Open', category: 'Legacy' }), target: action })
    try {
      controller.openCommands()
      for (const query of ['wsp swt', '工区 switch', '工作区 切换']) {
        controller.setQuery(query)
        expect(controller.getSnapshot().rows.map(row => row.id)).toEqual(['workspace.switch'])
      }
      for (const locale of ['zh-CN', 'en-US']) {
        language = locale
        controller.setQuery('english open')
        expect(controller.getSnapshot().rows).toMatchObject([{ label: 'Open', pluginTagLabel: 'English' }])
        expect(controller.getSnapshot().rows).toHaveLength(1)
        expect(controller.getSnapshot().rows[0]!.secondaryLabel).toBeUndefined()
        expect(controller.getSnapshot().rows[0]!.pluginTagSecondaryLabel).toBeUndefined()
        controller.setQuery('legacy')
        expect(controller.getSnapshot().rows).toMatchObject([{ label: 'Legacy Open', detail: 'Legacy' }])
        expect(controller.getSnapshot().rows[0]!.pluginTagId).toBeUndefined()
      }
    } finally { controller.dispose() }
  })

  it('preserves picker entry/back navigation and detaches an active picker when the provider unloads', async () => {
    const f = fixture([row('a', 'A')])
    const offInvalidation = vi.fn()
    f.adapter.subscribe = vi.fn(() => offInvalidation)
    const controller = createPaletteController({ captureContext: () => undefined, getLocale: () => 'zh' })
    const off = registerWorkspaceProvider(controller, f.adapter)
    try {
      controller.openCommands()
      controller.setQuery('wsp swt')
      const key = controller.getSnapshot().rows[0]!.key
      expect(controller.getSnapshot().rows[0]).toMatchObject({ iconId: 'open', pluginTagIconId: 'workspace' })
      await controller.accept(key)
      expect(controller.getSnapshot()).toMatchObject({ mode: 'picker', pickerId: WORKSPACE_PICKER_ID, canGoBack: true })
      expect(controller.getSnapshot().rows).toMatchObject([{ id: 'a', label: 'A' }])
      const assertResourceIcons = () => {
        expect(controller.getSnapshot().rows).toHaveLength(1)
        for (const resource of controller.getSnapshot().rows) {
          expect(resource.iconId).toBe('workspace')
          expect(resource.pluginTagIconId).toBeUndefined()
          expect(resource.icon).toBeUndefined()
        }
      }
      assertResourceIcons()
      controller.close()
      expect(controller.openPicker(WORKSPACE_PICKER_ID)).toBe(true)
      assertResourceIcons() // Direct quick-open must not inherit the tag either.
      controller.close()
      controller.openCommands()
      controller.setQuery('wsp swt')
      await controller.accept(key)
      assertResourceIcons()
      expect(controller.back()).toBe(true)
      expect(controller.getSnapshot()).toMatchObject({ mode: 'commands', query: 'wsp swt', selectedKey: key })
      expect(offInvalidation).toHaveBeenCalledTimes(3)
      await controller.accept(key)
      off(); off()
      expect(offInvalidation).toHaveBeenCalledTimes(4)
      expect(controller.getSnapshot().rows).toEqual([])
      expect(f.createNewSession).not.toHaveBeenCalled()
    } finally { off(); controller.dispose() }
  })
})

describe('optional palette installation', () => {
  function installationFixture(supportsPanels = true) {
    let activate: ((ctx: Context) => void) | undefined
    const disposers: (() => void)[] = []
    let picker: Picker | undefined
    let panel: import('@deepseek-ai/dsh-client-ui-command-palette/core').Panel | undefined
    const commands: Command[] = []
    const listeners: Record<'workspace' | 'session' | 'connection' | 'locale', () => void> = {
      workspace: vi.fn(), session: vi.fn(), connection: vi.fn(), locale: vi.fn(),
    }
    const off = { workspace: vi.fn(), session: vi.fn(), connection: vi.fn(), locale: vi.fn(), dictionary: vi.fn(), picker: vi.fn(), command: vi.fn(), panel: vi.fn() }
    let language = 'zh'
    let dictionaries: Record<string, Record<string, string>> = {}
    let connected = true
    const createSession = vi.fn(async (_opts: { workspaceId: string }) => 'fresh-session'), openSession = vi.fn(),
      openWorkspace = vi.fn(), refresh = vi.fn()
    let workspaceSessionIds = ['default']
    let sessionCatalogue = { phase: 'ready', ids: [] as string[], byId: {} as Record<string, { id: string; updatedAt: number; origin?: 'subagent' }> }
    const ctx = {
      inject: vi.fn((_keys, callback) => { activate = callback }),
      effect: (effect: () => () => void) => { disposers.push(effect()) },
      get: (key: string): unknown => key === 'commandPalette' ? ctx.commandPalette : key === 'connection'
        ? { state: { getSnapshot: () => connected ? 'connected' : 'disconnected', subscribe: (fn: () => void) => { listeners.connection = fn; return off.connection } } }
        : undefined,
      locale: {
        getSnapshot: () => ({ active: language }),
        register: (_ns: string, dict: typeof dictionaries) => { dictionaries = dict; return off.dictionary },
        bind: () => (key: string) => dictionaries[language]![key],
        subscribe: (fn: () => void) => { listeners.locale = fn; return off.locale },
      },
      workspaces: { list: { getSnapshot: () => ({ phase: 'ready', items: [{ ...row('default', 'default-workspace'), sessionIds: workspaceSessionIds }] }), subscribe: (fn: () => void) => { listeners.workspace = fn; return off.workspace } } },
      sessions: { create: createSession, refresh: vi.fn(async () => {}), list: { getSnapshot: () => sessionCatalogue, subscribe: (fn: () => void) => { listeners.session = fn; return off.session } } },
      uiWorkspace: { openSession, openWorkspace },
      commandPalette: {
        registerPanel: supportsPanels ? vi.fn((value: typeof panel) => { panel = value; return off.panel }) : undefined,
        registerPicker: vi.fn((value: Picker) => { picker = value; return off.picker }),
        registerCommand: vi.fn((value: Command) => { commands.push(value); return off.command }),
        refresh, close: vi.fn(),
      },
    }
    installWorkspacePalette(ctx as unknown as Context)
    return { ctx, off, listeners, commands, createSession, openSession, openWorkspace, refresh,
      setWorkspaceSessions: (ids: string[]) => { workspaceSessionIds = ids },
      setSessions: (value: typeof sessionCatalogue) => { sessionCatalogue = value },
      get picker() { return picker }, get panel() { return panel },
      activate: () => activate!(ctx as unknown as Context),
      setLanguage: (value: string) => { language = value; listeners.locale() },
      getLanguage: () => language,
      setConnected: (value: boolean) => { connected = value },
      dispose: () => disposers.reverse().forEach(dispose => dispose()),
    }
  }

  it('opens the latest workspace session, excludes foreign/subagent/retained-only rows and falls back only on an empty ready catalogue', async () => {
    const f = installationFixture()
    f.activate()
    const args = { context: undefined, signal: new AbortController().signal }
    const recent = () => f.picker!.getActions!('default' as ItemId, args).find(action => action.id === 'open-recent-session')!
    try {
      f.setWorkspaceSessions(['old', 'new', 'child', 'retained'])
      f.setSessions({ phase: 'ready', ids: ['old', 'foreign', 'new', 'child'], byId: {
        old: { id: 'old', updatedAt: 10 }, new: { id: 'new', updatedAt: 20 },
        foreign: { id: 'foreign', updatedAt: 50 }, child: { id: 'child', updatedAt: 60, origin: 'subagent' },
        retained: { id: 'retained', updatedAt: 70 },
      } })
      expect(recent().title).toBe('进入最近会话')
      expect(await recent().execute(args)).toEqual({ kind: 'completed' })
      expect(f.openSession).toHaveBeenLastCalledWith('new')
      expect(f.createSession).not.toHaveBeenCalled()
      f.setLanguage('en')
      expect(recent().title).toBe('Open Most Recent Session')
      f.setSessions({ phase: 'ready', ids: [], byId: {} })
      expect(await recent().execute(args)).toEqual({ kind: 'completed' })
      expect(f.createSession).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'default' })
      expect(f.openSession).toHaveBeenLastCalledWith('fresh-session')
      f.setSessions({ phase: 'loading', ids: [], byId: {} })
      expect(await recent().execute(args)).toMatchObject({ kind: 'failed' })
      expect(f.ctx.sessions.refresh).toHaveBeenCalledOnce()
      expect(f.createSession).toHaveBeenCalledTimes(1)
      const cancellation = new AbortController()
      f.ctx.sessions.refresh.mockImplementationOnce(async () => { cancellation.abort() })
      expect(await recent().execute({ ...args, signal: cancellation.signal })).toEqual({ kind: 'cancelled' })
      expect(f.createSession).toHaveBeenCalledTimes(1)
      f.setConnected(false)
      expect(await recent().execute(args)).toEqual({ kind: 'cancelled' })
      expect(f.openSession).toHaveBeenCalledTimes(2)
    } finally { f.dispose() }
  })

  it('waits for the optional service and installs only one browser command/panel with localized compatibility search and cleanup', () => {
    const f = installationFixture()
    expect(f.ctx.inject).toHaveBeenCalledWith(['commandPalette'], expect.any(Function))
    expect(f.commands).toEqual([])
    expect(f.panel).toBeUndefined()
    f.activate()
    expect(f.ctx.commandPalette.registerPicker).toHaveBeenCalledOnce()
    expect(f.ctx.commandPalette.registerPanel).toHaveBeenCalledOnce()
    expect(f.ctx.commandPalette.registerCommand).toHaveBeenCalledOnce()
    expect(f.picker).toBeDefined()
    const command = f.commands[0]!
    const panel = f.panel!
    expect(command).toMatchObject({ id: 'workspaces.find', target: { kind: 'picker', pickerId: WORKSPACE_PICKER_ID } })
    expect(panel.id).toBe('workspaces.browse-files')
    const controller = createPaletteController({ captureContext: () => undefined, getLocale: f.getLanguage })
    controller.registerPicker(f.picker!)
    controller.registerPanel(panel)
    controller.registerCommand(command)
    controller.openCommands()
    const assertSearch = (title: string, category: string) => {
      const descriptor = command.describe(undefined)
      expect(descriptor).toMatchObject({ title, category, iconId: 'open',
        localizedTitles: { zh: '浏览工作区', en: 'Browse Workspaces' },
        pluginTag: { id: 'workspace', title: 'Workspace', iconId: 'workspace', localizedTitles: { zh: '工作区', en: 'Workspace' } } })
      expect(descriptor.pluginTag).toBe(workspaceTag)
      expect(descriptor.aliases).toEqual(expect.arrayContaining(['workspaces.find', 'workspaces.browse-files']))
      expect(descriptor.title).not.toContain(' · ')
      for (const query of ['', '浏览工作区', 'Browse Workspaces', '浏览工作区文件', 'Browse Workspace Files',
        '切换工作区', 'Switch Workspace', '工作区', 'Workspace', '搜索工作区', 'open workspace',
        '切换 workspace', 'switch 工作区', 'wsp swt', '工区 switch', 'wsp', '工区', 'swt',
        'workspaces.find', 'workspaces.browse-files', '新建会话', 'create new session', 'wsp new']) {
        controller.setQuery(query)
        expect(controller.getSnapshot().rows).toMatchObject([{ id: WORKSPACE_COMMAND_ID, label: title, detail: category,
          iconId: 'open', pluginTagIconId: 'workspace' }])
        expect(controller.getSnapshot().rows).toHaveLength(1)
        const row = controller.getSnapshot().rows[0]!
        if (f.getLanguage() === 'zh') {
          expect(row).toMatchObject({ secondaryLabel: 'Browse Workspaces', secondaryLocale: 'en',
            pluginTagId: 'workspace', pluginTagLabel: '工作区', pluginTagSecondaryLabel: 'Workspace' })
        } else {
          expect(row).toMatchObject({ pluginTagId: 'workspace', pluginTagLabel: 'Workspace' })
          expect(row.secondaryLabel).toBeUndefined()
          expect(row.secondaryLocale).toBeUndefined()
          expect(row.pluginTagSecondaryLabel).toBeUndefined()
        }
      }
      controller.setQuery('unrelated')
      expect(controller.getSnapshot().rows).toEqual([])
    }
    try {
      assertSearch('浏览工作区', '工作区')
      expect(panel.getSnapshot().title).toBe('浏览工作区')
      // Direct panel access never guesses the first workspace or performs an RPC.
      expect(panel.onOpen!({ context: undefined, signal: new AbortController().signal })).toBeUndefined()
      expect((panel.render() as import('react').ReactElement).props).toMatchObject({ role: 'alert' })
      f.setLanguage('en')
      expect(f.refresh).toHaveBeenCalledOnce()
      controller.refresh()
      assertSearch('Browse Workspaces', 'Workspace')
      expect(panel.getSnapshot().title).toBe('Browse Workspaces')
      expect(f.createSession).not.toHaveBeenCalled()
      expect(f.openSession).not.toHaveBeenCalled()
    } finally { controller.dispose(); f.dispose() }
    for (const key of ['dictionary', 'locale', 'command', 'panel'] as const) expect(f.off[key]).toHaveBeenCalledOnce()
    expect(f.off.picker).toHaveBeenCalledOnce()
  })

  it('falls back to the legacy picker without registerPanel and preserves adapter creation, invalidation and cancellation guards', async () => {
    const f = installationFixture(false)
    f.activate()
    expect(f.ctx.commandPalette.registerPicker).toHaveBeenCalledOnce()
    expect(f.ctx.commandPalette.registerCommand).toHaveBeenCalledOnce()
    expect(f.panel).toBeUndefined()
    expect(f.commands[0]).toMatchObject({ id: 'workspaces.find', target: { kind: 'picker', pickerId: WORKSPACE_PICKER_ID } })
    const picker = f.picker!
    const args = { query: '', limit: 10, context: undefined, signal: new AbortController().signal }
    expect(picker.describe(undefined).title).toBe('选择工作区新建会话')
    expect((await picker.query(args)).items[0]).toMatchObject({ label: '默认工作区', detail: '/projects/default' })
    f.setLanguage('en')
    expect(f.refresh).toHaveBeenCalledOnce()
    expect(picker.describe(undefined).title).toBe('Choose a Workspace for a New Session')
    expect((await picker.query(args)).items[0]).toMatchObject({ label: 'Default Workspace', detail: '/projects/default' })
    const invalidate = vi.fn()
    const unsubscribe = picker.subscribeInvalidation!(invalidate)
    f.listeners.workspace(); f.listeners.session(); f.listeners.connection()
    expect(invalidate).toHaveBeenCalledTimes(3)
    expect(await picker.accept('default' as ItemId, args)).toEqual({ kind: 'completed' })
    expect(f.createSession).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'default' })
    expect(f.openSession).toHaveBeenCalledExactlyOnceWith('fresh-session')
    expect(f.openWorkspace).not.toHaveBeenCalled()
    await picker.accept('default' as ItemId, args)
    expect(f.createSession).toHaveBeenCalledTimes(2) // Explicit create never reuses an existing blank session.
    expect(f.openSession).toHaveBeenCalledTimes(2)
    let finish!: (id: string) => void
    f.createSession.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const cancellation = new AbortController()
    const pending = picker.accept('default' as ItemId, { ...args, signal: cancellation.signal })
    cancellation.abort()
    finish('created-but-not-opened')
    expect(await pending).toEqual({ kind: 'cancelled' })
    expect(f.openSession).toHaveBeenCalledTimes(2)
    f.createSession.mockRejectedValueOnce(new Error('creation refused'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(await picker.accept('default' as ItemId, args)).toMatchObject({ kind: 'failed', message: 'creation refused' })
      expect(f.openSession).toHaveBeenCalledTimes(2)
    } finally { warn.mockRestore() }
    f.setConnected(false)
    expect(await picker.accept('default' as ItemId, args)).toMatchObject({ kind: 'failed' })
    unsubscribe(); f.dispose()
    for (const key of ['workspace', 'session', 'connection', 'locale', 'dictionary', 'picker', 'command'] as const) expect(f.off[key]).toHaveBeenCalledOnce()
    expect(f.off.panel).not.toHaveBeenCalled()
  })
})
