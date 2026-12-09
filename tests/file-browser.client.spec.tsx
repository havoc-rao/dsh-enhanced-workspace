// @vitest-environment jsdom
import { type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceFileBrowser, browserZh, absoluteBrowserPath, fileMention, type FileBrowserAdapter } from '../src/client/command-palette/FileBrowser.tsx'
import type { BrowserResult } from '../src/shared/file-browser.ts'
import type { BrowserInteraction, BrowserShell } from '../src/client/command-palette/browser-interaction.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type ExplorerService = NonNullable<ReturnType<NonNullable<FileBrowserAdapter['explorer']>>>
type ExplorerProps = Parameters<ExplorerService['renderFileExplorer']>[0]
const file = '/projects/other/src/a.ts'
const directory = '/projects/other/src'
const previewDelay = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 175)) })
const viewport = (narrow = false) => vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
  matches: narrow && query === '(max-width: 720px)', media: query,
  addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(),
})))
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(yes => { resolve = yes })
  return { promise, resolve }
}

/** Deliberately no tree, search, selection, listing, or keyboard implementation.
 * The public picker callbacks/interaction are the only service test controls. */
const explorerFixture = (features: readonly string[] = ['fileExplorer:v1', 'fileExplorerPicker:v1']) => {
  let latest!: ExplorerProps
  const service: ExplorerService = {
    features,
    renderFileExplorer: vi.fn((props: ExplorerProps): ReactNode => {
      latest = props
      return <div data-public-explorer />
    }),
  }
  return { service, props: () => latest }
}
const fixture = (service: ExplorerService | undefined = explorerFixture().service) => {
  const listeners = new Set<() => void>()
  let current: ExplorerService | undefined = service
  const adapter: FileBrowserAdapter = {
    sessionId: 'session-real', explorer: () => current,
    workspaces: () => [
      { workspaceId: 'other', title: 'Other', displayTitle: 'Other', path: '/projects/other', sessionIds: [] },
      { workspaceId: 'second', title: 'Second', displayTitle: 'Second', path: '/projects/second', sessionIds: [] },
    ],
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    copy: vi.fn(async () => {}), insert: vi.fn(() => true),
    browse: vi.fn(async ({ preview }): Promise<BrowserResult> => preview
      ? { kind: 'file', text: 'export const answer = 42', truncated: false }
      : { kind: 'directory', entries: [], truncated: false }),
  }
  return { adapter, listeners, setService: (next: ExplorerService | undefined) => {
    current = next; listeners.forEach(listener => listener())
  } }
}
const mount = async (adapter: FileBrowserAdapter, initialShell?: BrowserShell) => {
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container); const close = vi.fn()
  const render = async (shell = initialShell) => {
    await act(async () => { root.render(<WorkspaceFileBrowser adapter={adapter} workspaceId="other" text={browserZh} close={close} {...(shell ? { shell } : {})} />) })
  }
  await render()
  const click = async (label: string) => {
    const button = [...container.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === label || button.textContent === label)
    expect(button, label).toBeTruthy()
    await act(async () => { button!.click() })
  }
  return { container, close, click, render, dispose: async () => { await act(async () => { root.unmount() }); container.remove() } }
}
const select = (explorer: ReturnType<typeof explorerFixture>, path: string, isDir: boolean) => {
  explorer.props().picker!.onVisibleRowsChange!([{ path: directory, isDir: true }, { path: file, isDir: false }])
  explorer.props().picker!.onSelect(path, isDir)
}
const shellFixture = (query = '') => {
  let interaction!: BrowserInteraction
  const shell: BrowserShell = { query, invalidate: vi.fn(), bind: value => {
    interaction = value; return () => {}
  } }
  return { shell, interaction: () => interaction }
}

afterEach(() => vi.unstubAllGlobals())

describe('workspace file browser public explorer consumer', () => {
  it('retires replaced service callbacks and prevents an old bind disposer from clearing its successor', async () => {
    viewport(true)
    const first = explorerFixture(); const second = explorerFixture()
    const { adapter, setService } = fixture(first.service)
    const bridge = shellFixture(); const view = await mount(adapter, bridge.shell)
    try {
      const old = first.props()
      const pending = deferred<BrowserResult>()
      vi.mocked(adapter.browse).mockImplementationOnce(() => pending.promise)
      const request = old.source.fsTrees(old.scope, [old.scope.cwd!])
      const rejected = expect(request).rejects.toThrow()
      let releaseOld: void | (() => void)
      await act(async () => {
        select(first, file, false)
        releaseOld = old.picker.bind!({ move: vi.fn(), accept: vi.fn() })
      })
      await act(async () => setService(second.service))
      expect(bridge.interaction().getState()).toMatchObject({ count: 0, target: { selected: false } })
      const nextMove = vi.fn(); const nextAccept = vi.fn()
      await act(async () => {
        second.props().picker.onVisibleRowsChange!([{ path: file, isDir: false }])
        second.props().picker.bind!({ move: nextMove, accept: nextAccept })
        releaseOld?.()
        old.picker.onSelect(file, false)
        old.picker.onAccept(file, false)
        old.onReferenceFile(file, false)
        bridge.interaction().move(1); bridge.interaction().accept()
      })
      expect(nextMove).toHaveBeenCalledWith(1)
      expect(nextAccept).toHaveBeenCalledOnce()
      expect(adapter.insert).not.toHaveBeenCalled()
      pending.resolve({ kind: 'directory', entries: [], truncated: false }); await rejected
      await act(async () => setService(undefined))
      expect(bridge.interaction().getState()).toMatchObject({ count: 0, target: { selected: false } })
      await act(async () => { bridge.interaction().accept(); second.props().picker.onAccept(file, false) })
      expect(nextAccept).toHaveBeenCalledOnce()
      expect(adapter.insert).not.toHaveBeenCalled()
    } finally { await view.dispose() }
  })

  it('retires the old session bridge and ignores a preview from a replaced workspace root', async () => {
    viewport()
    const explorer = explorerFixture(); const { adapter, listeners } = fixture(explorer.service)
    const bridge = shellFixture(); const view = await mount(adapter, bridge.shell)
    try {
      const old = explorer.props()
      await act(async () => select(explorer, file, false))
      adapter.sessionId = 'session-next'
      await view.render()
      expect(explorer.props().scope.sessionId).toBe('session-next')
      await act(async () => old.picker.onAccept(file, false))
      expect(adapter.insert).not.toHaveBeenCalled()
      const pending = deferred<BrowserResult>()
      vi.mocked(adapter.browse).mockReturnValueOnce(pending.promise)
      await act(async () => select(explorer, file, false)); await previewDelay()
      const signal = vi.mocked(adapter.browse).mock.calls.at(-1)![1]
      const workspaces = adapter.workspaces()
      adapter.workspaces = () => workspaces.map(row => row.workspaceId === 'other' ? { ...row, path: '/projects/new-root' } : row)
      await act(async () => listeners.forEach(listener => listener()))
      expect(signal.aborted).toBe(true)
      await act(async () => pending.resolve({ kind: 'file', text: 'retired root preview', truncated: false }))
      expect(view.container.textContent).not.toContain('retired root preview')
      expect(view.container.querySelector('section[data-file-preview]')).toBeNull()
    } finally { await view.dispose() }
  })

  it('joins absolute cross-project paths and quotes spaces', () => {
    expect(absoluteBrowserPath('/projects/app/', 'src/a.ts')).toBe('/projects/app/src/a.ts')
    expect(absoluteBrowserPath('C:\\Dev\\app', 'src/a.ts')).toBe('C:\\Dev\\app\\src\\a.ts')
    expect(fileMention('/projects/my app/a.ts', false)).toBe('@"/projects/my app/a.ts"')
    expect(fileMention('/projects/app/src', true)).toBe('@/projects/app/src/')
  })

  it.each([
    ['missing service', undefined],
    ['missing explorer capability', explorerFixture(['fileExplorerPicker:v1']).service],
    ['missing picker capability', explorerFixture(['fileExplorer:v1']).service],
  ] as const)('fails closed with %s, without any local tree or browse RPC', async (_label, service) => {
    viewport()
    // Passing undefined must not use fixture's default compatible service.
    const state = fixture(); state.setService(service)
    const bridge = shellFixture(); const view = await mount(state.adapter, bridge.shell)
    try {
      expect(view.container.querySelector('[role=alert]')).not.toBeNull()
      expect(view.container.querySelector('[data-public-explorer]')).toBeNull()
      expect(view.container.querySelector('[role=treeitem]')).toBeNull()
      await act(async () => { bridge.interaction().move(1); bridge.interaction().accept() })
      await previewDelay()
      expect(state.adapter.browse).not.toHaveBeenCalled()
      expect(state.adapter.insert).not.toHaveBeenCalled()
      expect(view.container.textContent).toContain(browserZh.explorerUnavailable)
      if (service) expect(service.renderFileExplorer).not.toHaveBeenCalled()
    } finally { await view.dispose() }
  })

  it('uses service-change subscription to mount and retire the public explorer', async () => {
    viewport()
    const state = fixture(); state.setService(undefined)
    const explorer = explorerFixture(); const view = await mount(state.adapter)
    try {
      await act(async () => state.setService(explorer.service))
      expect(view.container.querySelector('[data-public-explorer]')).not.toBeNull()
      expect(explorer.props().scope).toMatchObject({ sessionId: 'session-real', cwd: '/projects/other' })
      expect(view.container.querySelector('header strong')?.textContent).toBe('Other')
      expect(view.container.textContent).not.toContain('Second')
      expect(state.adapter.browse).not.toHaveBeenCalled()
      await act(async () => state.setService(undefined))
      expect(view.container.querySelector('[data-public-explorer]')).toBeNull()
      expect(view.container.querySelector('[role=alert]')).not.toBeNull()
      expect(state.adapter.browse).not.toHaveBeenCalled()
    } finally { await view.dispose() }
    expect(state.listeners.size).toBe(0)
  })

  it('controls query, visible rows, selection, and forwards move/accept without inspecting tree DOM', async () => {
    viewport(true)
    const explorer = explorerFixture(); const { adapter } = fixture(explorer.service)
    const bridge = shellFixture('src'); const view = await mount(adapter, bridge.shell)
    const move = vi.fn(); const accept = vi.fn()
    try {
      expect(explorer.props().picker?.query).toBe('src')
      expect(bridge.interaction().back()).toBe(false)
      await act(async () => {
        explorer.props().picker!.onVisibleRowsChange!([{ path: directory, isDir: true }, { path: file, isDir: false }])
        explorer.props().picker!.bind!({ move, accept })
      })
      expect(bridge.interaction().getState()).toMatchObject({ stage: 'tree', workspaceId: 'other', count: 2 })
      await act(async () => bridge.interaction().move(1))
      expect(move).toHaveBeenCalledWith(1)
      await act(async () => select(explorer, file, false))
      expect(explorer.props().picker?.selectedPath).toBe(file)
      expect(bridge.interaction().getState().target).toEqual({ path: file, directory: false, label: 'a.ts', selected: true })
      await act(async () => explorer.props().picker!.onVisibleRowsChange!([{ path: directory, isDir: true }]))
      expect(bridge.interaction().getState()).toMatchObject({ count: 1, target: { selected: false } })
      expect(explorer.props().picker?.selectedPath).toBeUndefined()
      await act(async () => select(explorer, file, false))
      await act(async () => bridge.interaction().accept())
      expect(accept).toHaveBeenCalledOnce()
      expect(adapter.insert).not.toHaveBeenCalled()
      await act(async () => explorer.props().picker!.onAccept(file, false))
      expect(adapter.insert).toHaveBeenCalledWith(file, false, 'a.ts')
      expect(view.close).toHaveBeenCalledOnce()
      bridge.shell.query = 'new query'
      await view.render(bridge.shell)
      expect(explorer.props().picker?.query).toBe('new query')
      expect(adapter.browse).not.toHaveBeenCalled()
    } finally { await view.dispose() }
  })

  it('changes sourceKey on hidden visibility changes and lets shared visible rows prune selection', async () => {
    viewport(true)
    const explorer = explorerFixture(); const { adapter } = fixture(explorer.service)
    const bridge = shellFixture(); const view = await mount(adapter, bridge.shell)
    try {
      const first = explorer.props()
      await act(async () => {
        first.picker!.onVisibleRowsChange!([{ path: file, isDir: false }])
        first.picker!.onSelect(file, false)
      })
      await act(async () => bridge.interaction().setHidden(true))
      expect(explorer.props().sourceKey).not.toBe(first.sourceKey)
      expect(bridge.interaction().getState()).toMatchObject({ hidden: true, count: 1 })
      expect(explorer.props().picker?.selectedPath).toBe(file)
      await act(async () => explorer.props().picker.onVisibleRowsChange!([]))
      expect(bridge.interaction().getState()).toMatchObject({ hidden: true, count: 0 })
      expect(explorer.props().picker.selectedPath).toBeUndefined()
      await act(async () => first.picker!.onAccept(file, false))
      expect(adapter.insert).not.toHaveBeenCalled()
      expect(adapter.browse).not.toHaveBeenCalled()
    } finally { await view.dispose() }
  })

  it('previews only selected files and keeps stale insertion open until the composer accepts', async () => {
    viewport()
    const explorer = explorerFixture(); const { adapter } = fixture(explorer.service)
    vi.mocked(adapter.insert).mockReturnValue(false)
    const view = await mount(adapter)
    try {
      await act(async () => select(explorer, file, false))
      expect(view.container.querySelector('section[data-file-preview]')).not.toBeNull()
      // The split layout hook: tree and preview become sibling columns when wide.
      expect(view.container.querySelector('[data-stage=tree]')?.getAttribute('data-preview')).toBe('true')
      expect(adapter.browse).not.toHaveBeenCalled()
      await previewDelay()
      expect(adapter.browse).toHaveBeenCalledWith({ workspaceId: 'other', path: 'src/a.ts', preview: true }, expect.any(AbortSignal))
      expect(view.container.textContent).toContain('export const answer = 42')
      // .ts maps to the shared TypeScript grammar: tokens carry the app's shiki colors.
      expect(view.container.querySelector('section[data-file-preview] pre span[style*="--shiki-token"]')).not.toBeNull()
      await act(async () => explorer.props().picker!.onAccept(file, false))
      expect(adapter.insert).toHaveBeenCalledWith(file, false, 'a.ts')
      expect(view.container.textContent).toContain(browserZh.stale)
      expect(view.close).not.toHaveBeenCalled()
      vi.mocked(adapter.insert).mockReturnValue(true)
      await act(async () => explorer.props().onReferenceFile(directory, true))
      expect(adapter.insert).toHaveBeenLastCalledWith(directory, true, 'src')
      expect(view.close).toHaveBeenCalledOnce()
      expect(vi.mocked(adapter.browse).mock.calls.every(([request]) => request.preview)).toBe(true)
    } finally { await view.dispose() }
  })

  it('defaults preview off on narrow viewports and previews only after explicit enablement', async () => {
    viewport(true)
    const explorer = explorerFixture(); const { adapter } = fixture(explorer.service)
    const view = await mount(adapter)
    try {
      await act(async () => select(explorer, file, false))
      await previewDelay()
      expect(adapter.browse).not.toHaveBeenCalled()
      expect(view.container.querySelector('section[data-file-preview]')).toBeNull()
      await view.click(browserZh.togglePreview); await previewDelay()
      expect(adapter.browse).toHaveBeenCalledTimes(1)
      expect(view.container.querySelector('[data-stage=tree]')?.getAttribute('data-preview')).toBe('true')
      await view.click(browserZh.togglePreview)
      expect(view.container.querySelector('[data-stage=tree]')?.getAttribute('data-preview')).toBe('false')
      await act(async () => explorer.props().picker!.onSelect(directory, true))
      await previewDelay()
      expect(adapter.browse).toHaveBeenCalledTimes(1)
      expect(view.container.querySelector('section[data-file-preview]')).toBeNull()
    } finally { await view.dispose() }
  })

  it('reports preview failures without blocking picker acceptance', async () => {
    viewport()
    const explorer = explorerFixture(); const { adapter } = fixture(explorer.service)
    vi.mocked(adapter.browse).mockRejectedValue(new Error('Preview unavailable'))
    const view = await mount(adapter)
    try {
      await act(async () => select(explorer, file, false)); await previewDelay()
      expect(view.container.querySelector('section[data-file-preview]')?.textContent).toContain('Preview unavailable')
      expect(view.container.querySelector('[data-public-explorer]')).not.toBeNull()
      await act(async () => explorer.props().picker!.onAccept(file, false))
      expect(adapter.insert).toHaveBeenCalledWith(file, false, 'a.ts')
      expect(view.close).toHaveBeenCalledOnce()
    } finally { await view.dispose() }
  })

  it('aborts an old preview and ignores its late response after selection changes', async () => {
    viewport()
    const explorer = explorerFixture(); const { adapter } = fixture(explorer.service)
    const late = deferred<BrowserResult>(); vi.mocked(adapter.browse).mockReturnValue(late.promise)
    const view = await mount(adapter)
    try {
      await act(async () => select(explorer, file, false)); await previewDelay()
      const signal = vi.mocked(adapter.browse).mock.calls[0]![1]
      await act(async () => explorer.props().picker!.onSelect(directory, true))
      expect(signal.aborted).toBe(true)
      await act(async () => late.resolve({ kind: 'file', text: 'obsolete preview', truncated: false }))
      expect(view.container.textContent).not.toContain('obsolete preview')
      expect(view.container.querySelector('section[data-file-preview]')).toBeNull()
    } finally { await view.dispose() }
  })

  it('retires late picker callbacks and pending preview safely on unmount', async () => {
    viewport()
    const explorer = explorerFixture(); const state = fixture(explorer.service)
    const late = deferred<BrowserResult>(); vi.mocked(state.adapter.browse).mockReturnValue(late.promise)
    const bridge = shellFixture(); const view = await mount(state.adapter, bridge.shell)
    await act(async () => select(explorer, file, false)); await previewDelay()
    const retired = explorer.props().picker!
    const signal = vi.mocked(state.adapter.browse).mock.calls[0]![1]
    await view.dispose()
    expect(signal.aborted).toBe(true)
    expect(state.listeners.size).toBe(0)
    await act(async () => {
      retired.onSelect(file, false)
      retired.onVisibleRowsChange?.([{ path: file, isDir: false }])
      retired.onAccept(file, false)
      late.resolve({ kind: 'file', text: 'too late', truncated: false })
    })
    expect(state.adapter.insert).not.toHaveBeenCalled()
    expect(view.close).not.toHaveBeenCalled()
  })
})
