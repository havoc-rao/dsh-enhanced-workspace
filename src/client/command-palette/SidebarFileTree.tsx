import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { BrowserEntry } from '../../shared/file-browser.ts'
import type { FileBrowserAdapter } from './FileBrowser.tsx'

/** Structural public service protocol. No runtime imports from another plugin. */
export interface ExplorerRow { path: string; isDir: boolean }
export interface ExplorerInteraction { move(delta: number): void; accept(): void }
export interface ExplorerScope { sessionId: string; cwd?: string }
export interface ExplorerEntry extends ExplorerRow { name: string; hidden: boolean; isSymlink: boolean; broken: boolean }
export interface ExplorerLevel { path: string; entries: ExplorerEntry[]; truncated: boolean; error?: string }
export interface ExplorerProps {
  scope: ExplorerScope
  sourceKey: string
  source: { fsTrees(scope: ExplorerScope, paths: readonly string[], exclude?: readonly string[], signal?: AbortSignal): Promise<{ levels: ExplorerLevel[] }> }
  expanded: string[]
  onToggle(path: string): void
  onOpenFile(path: string): void
  onReferenceFile(path: string, isDir: boolean): void
  picker: {
    query: string; selectedPath?: string
    onSelect(path: string, isDir: boolean): void
    onAccept(path: string, isDir: boolean): void
    onVisibleRowsChange?(rows: readonly ExplorerRow[]): void
    bind?(interaction: ExplorerInteraction): void | (() => void)
  }
}
export interface ExplorerService {
  features?: readonly string[]
  getSnapshot?(): { features?: readonly string[] }
  renderFileExplorer(props: ExplorerProps): ReactNode
}
export function resolveExplorer(value: unknown): ExplorerService | undefined {
  if (!value || typeof value !== 'object') return
  const service = value as ExplorerService
  try {
    const features = service.features ?? service.getSnapshot?.().features
    if (Array.isArray(features) && features.includes('fileExplorer:v1') && features.includes('fileExplorerPicker:v1')
      && typeof service.renderFileExplorer === 'function') return service
  } catch { /* An incompatible optional service is unavailable, never a local fallback. */ }
}

function parts(path: string): { anchor: string; segments: string[]; windows: boolean } {
  if (/[\u0000-\u001f\u007f]/u.test(path)) throw new Error('Invalid explorer path')
  const windows = /^[A-Za-z]:[\\/]|^\\\\/u.test(path)
  let anchor: string
  let rest: string
  if (/^[A-Za-z]:[\\/]/u.test(path)) { anchor = path.slice(0, 2); rest = path.slice(3) }
  else if (path.startsWith('\\\\')) {
    const [server, share, ...tail] = path.slice(2).split(/[\\/]/u)
    if (!server || !share || server === '.' || share === '.' || server === '..' || share === '..') throw new Error('Invalid UNC root')
    anchor = `\\\\${server}\\${share}`; rest = tail.join('/')
  } else if (path.startsWith('/')) { anchor = '/'; rest = path.slice(1) }
  else throw new Error('Explorer paths must be absolute')
  const segments = rest.split(windows ? /[\\/]/u : /\//u).filter(Boolean)
  if (segments.some(part => part === '.' || part === '..' || (!windows && part.includes('\\')))) throw new Error('Explorer path traversal rejected')
  return { anchor, segments, windows }
}
/** Segment comparison, not prefix matching: sibling roots and traversal fail closed. */
export function relativeExplorerPath(root: string, path: string): string {
  const base = parts(root); const target = parts(path)
  const equal = (a: string, b: string) => base.windows ? a.toLowerCase() === b.toLowerCase() : a === b
  if (base.windows !== target.windows || !equal(base.anchor, target.anchor) || target.segments.length < base.segments.length
    || base.segments.some((part, index) => !equal(part, target.segments[index]!))) throw new Error('Explorer path outside workspace')
  return target.segments.slice(base.segments.length).join('/')
}
export function absoluteExplorerPath(root: string, relative: string): string {
  parts(root)
  if (relative.startsWith('/') || relative.includes('\\') || relative.split('/').some(part => !part || part === '.' || part === '..') || /^[A-Za-z]:/u.test(relative)) {
    if (relative !== '') throw new Error('Invalid workspace-relative path')
  }
  const separator = parts(root).windows ? '\\' : '/'
  const absolute = relative ? root.replace(/[\\/]+$/u, '') + separator + relative.split('/').join(separator) : root
  relativeExplorerPath(root, absolute)
  return absolute
}
export function createExplorerSource(adapter: FileBrowserAdapter, workspaceId: string, root: string, hidden: boolean, lifetime: AbortSignal): ExplorerProps['source'] {
  return { fsTrees: async (_scope, paths, _exclude, signal) => {
    const abort = AbortSignal.any([lifetime, ...(signal ? [signal] : [])])
    abort.throwIfAborted()
    const levels = await Promise.all(paths.map(async path => {
      // Validate requested paths before issuing any RPC, even on a failed level.
      const relative = relativeExplorerPath(root, path)
      try {
        const result = await adapter.browse({ workspaceId, path: relative }, abort)
        abort.throwIfAborted()
        if (result.kind !== 'directory') throw new Error('Expected a directory listing')
        const entries = result.entries.map(entry => {
          const absolute = absoluteExplorerPath(root, entry.path)
          const child = relativeExplorerPath(root, absolute)
          const parent = child.split('/').slice(0, -1).join('/')
          if (parent !== relative || child === relative || entry.name !== child.split('/').at(-1)) throw new Error('Invalid directory child')
          return { name: entry.name, path: absolute, isDir: entry.directory, isSymlink: false, broken: false,
            hidden: child.split('/').some(part => part.startsWith('.')) }
        }).filter(entry => hidden || !entry.hidden)
        return { path, entries, truncated: result.truncated }
      } catch (error) {
        abort.throwIfAborted()
        return { path, entries: [], truncated: false, error: String(error) }
      }
    }))
    return { levels }
  } }
}

/** Only shared UI owns rows, expansion, matching, keyboard navigation and icons. */
export function SidebarFileTree({ adapter, service, sessionId, workspaceId, root, hidden, query, selected,
  onSelect, onAccept, onRows, bind, sourceKey }: {
  adapter: FileBrowserAdapter; service: ExplorerService; sessionId: string; workspaceId: string; root: string
  hidden: boolean; query: string; selected?: string | undefined; sourceKey: string
  onSelect(entry: BrowserEntry): void; onAccept(entry: BrowserEntry): void
  onRows(rows: readonly ExplorerRow[]): void; bind(interaction: ExplorerInteraction | undefined): void
}) {
  const [expanded, setExpanded] = useState<string[]>([])
  const callbacks = useRef({ onSelect, onAccept, onRows, bind })
  callbacks.current = { onSelect, onAccept, onRows, bind }
  const activeLifetime = useRef<AbortController | undefined>(undefined)
  const activeBinding = useRef<object | undefined>(undefined)
  const lifetime = useMemo(() => {
    // Retire synchronously: old callbacks cannot run between render and effects.
    activeLifetime.current?.abort()
    const next = new AbortController()
    activeLifetime.current = next
    activeBinding.current = undefined
    return next
  }, [adapter, service, sessionId, workspaceId, root, hidden, sourceKey])
  useEffect(() => () => {
    lifetime.abort()
    if (activeLifetime.current === lifetime) {
      activeBinding.current = undefined
      callbacks.current.bind(undefined)
    }
  }, [lifetime])
  const source = useMemo(() => createExplorerSource(adapter, workspaceId, root, hidden, lifetime.signal), [adapter, workspaceId, root, hidden, lifetime])
  const bridge = useMemo(() => {
    let rows: readonly ExplorerRow[] = []
    const entry = (path: string, isDir: boolean, requireVisible = true): BrowserEntry | undefined => {
      if (lifetime.signal.aborted || (requireVisible && !rows.some(row => row.path === path && row.isDir === isDir))) return
      try {
        const relative = relativeExplorerPath(root, path)
        if (!relative || (!hidden && relative.split('/').some(part => part.startsWith('.')))) return
        return { name: relative.split('/').at(-1)!, path: relative, directory: isDir }
      } catch { return }
    }
    return {
      onSelect: (path: string, isDir: boolean) => { const value = entry(path, isDir); if (value) callbacks.current.onSelect(value) },
      onAccept: (path: string, isDir: boolean) => { const value = entry(path, isDir); if (value && !isDir) callbacks.current.onAccept(value) },
      onVisibleRowsChange: (value: readonly ExplorerRow[]) => {
        if (lifetime.signal.aborted) return
        rows = value.filter(row => !!entry(row.path, row.isDir, false)); callbacks.current.onRows(rows)
      },
      bind: (interaction: ExplorerInteraction) => {
        if (lifetime.signal.aborted) return
        const token = {}
        activeBinding.current = token
        callbacks.current.bind({
          move: delta => { if (!lifetime.signal.aborted && activeBinding.current === token) interaction.move(delta) },
          accept: () => { if (!lifetime.signal.aborted && activeBinding.current === token) interaction.accept() },
        })
        return () => {
          if (activeBinding.current !== token) return
          activeBinding.current = undefined
          callbacks.current.bind(undefined)
        }
      },
      onReferenceFile: (path: string, isDir: boolean) => { const value = entry(path, isDir); if (value) callbacks.current.onAccept(value) },
    }
  }, [root, hidden, lifetime])
  return service.renderFileExplorer({ scope: { sessionId, cwd: root }, sourceKey, source, expanded,
    onToggle: path => { if (!lifetime.signal.aborted) setExpanded(old => old.includes(path) ? old.filter(value => value !== path) : [...old, path]) },
    onOpenFile: () => {}, onReferenceFile: bridge.onReferenceFile,
    picker: { query, ...(selected ? { selectedPath: absoluteExplorerPath(root, selected) } : {}), ...bridge },
  })
}
