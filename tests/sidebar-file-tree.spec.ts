import { describe, expect, it, vi } from 'vitest'
import { absoluteExplorerPath, relativeExplorerPath, createExplorerSource, resolveExplorer } from '../src/client/command-palette/SidebarFileTree.tsx'
import type { FileBrowserAdapter } from '../src/client/command-palette/FileBrowser.tsx'

describe('public explorer read-only adapter', () => {
  it('isolates POSIX, drive and UNC roots by segments without traversal', () => {
    expect(relativeExplorerPath('/app', '/app/src/a.ts')).toBe('src/a.ts')
    expect(relativeExplorerPath('C:\\Dev\\app', 'c:/dev/app/src/a.ts')).toBe('src/a.ts')
    expect(relativeExplorerPath('\\\\server\\share\\app', '\\\\server\\share\\app\\a')).toBe('a')
    expect(absoluteExplorerPath('/', 'a')).toBe('/a')
    expect(absoluteExplorerPath('C:\\', 'src/a')).toBe('C:\\src\\a')
    for (const path of ['/app2/a', '/app/../secret', '/app/a/./b', 'C:\\app\\a']) expect(() => relativeExplorerPath('/app', path)).toThrow()
    expect(() => relativeExplorerPath('C:\\app', 'D:\\app\\a')).toThrow()
    expect(() => relativeExplorerPath('\\\\server\\share\\app', '\\\\server\\other\\app\\a')).toThrow()
    for (const path of ['../a', '/a', 'src/../a', 'a\\b', 'C:/a']) expect(() => absoluteExplorerPath('/app', path)).toThrow()
  })
  it('maps bounded RPC levels with absolute rows, hidden policy and per-level errors', async () => {
    const browse = vi.fn(async ({ path }: { path: string }) => {
      if (path) throw new Error('level denied')
      return { kind: 'directory', entries: [{ name: 'a', path: 'a', directory: true }, { name: '.env', path: '.env', directory: false }], truncated: true }
    })
    const adapter = { browse } as unknown as FileBrowserAdapter
    const signal = new AbortController().signal
    const source = createExplorerSource(adapter, 'chosen', '/app', false, signal)
    const { levels: result } = await source.fsTrees({ sessionId: 'real', cwd: '/unrelated' }, ['/app', '/app/a'])
    expect(result[0]).toEqual({ path: '/app', truncated: true, entries: [{ name: 'a', path: '/app/a', isDir: true, isSymlink: false, hidden: false, broken: false }] })
    expect(result[1]).toMatchObject({ path: '/app/a', entries: [], error: expect.stringContaining('level denied') })
    expect(browse.mock.calls.map(call => call[0])).toEqual([{ workspaceId: 'chosen', path: '' }, { workspaceId: 'chosen', path: 'a' }])
    const { levels: shown } = await createExplorerSource(adapter, 'chosen', '/app', true, signal).fsTrees({ sessionId: 'real' }, ['/app'])
    expect(shown[0]!.entries[1]).toMatchObject({ path: '/app/.env', hidden: true })
    browse.mockClear()
    await expect(source.fsTrees({ sessionId: 'real' }, ['/outside'])).rejects.toThrow('outside workspace')
    expect(browse).not.toHaveBeenCalled()
  })
  it('rejects malicious RPC children and late results after retirement', async () => {
    const lifetime = new AbortController()
    let finish!: (value: unknown) => void
    const browse = vi.fn(() => new Promise(resolve => { finish = resolve }))
    const source = createExplorerSource({ browse } as unknown as FileBrowserAdapter, 'w', '/app', false, lifetime.signal)
    const pending = source.fsTrees({ sessionId: 'real' }, ['/app'])
    lifetime.abort(); finish({ kind: 'directory', entries: [], truncated: false })
    await expect(pending).rejects.toThrow()
    const bad = createExplorerSource({ browse: async () => ({ kind: 'directory', entries: [{ name: 'a', path: '../a', directory: false }], truncated: false }) } as unknown as FileBrowserAdapter, 'w', '/app', false, new AbortController().signal)
    expect((await bad.fsTrees({ sessionId: 'real' }, ['/app'])).levels[0]).toMatchObject({ entries: [], error: expect.any(String) })
  })
  it('requires both versioned features and a render method', () => {
    const renderFileExplorer = () => null
    expect(resolveExplorer({ features: ['fileExplorer:v1'], renderFileExplorer })).toBeUndefined()
    expect(resolveExplorer({ getSnapshot: () => ({ features: ['fileExplorer:v1', 'fileExplorerPicker:v1'] }), renderFileExplorer })).toBeTruthy()
    expect(resolveExplorer({ getSnapshot: () => { throw new Error() }, renderFileExplorer })).toBeUndefined()
  })
})
