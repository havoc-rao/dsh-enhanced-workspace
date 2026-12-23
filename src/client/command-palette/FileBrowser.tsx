import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { IconWorkspaceTreeOutlineRegular, languageForPath, useCodeHighlighter } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { BrowserEntry, BrowserRequest, BrowserResult } from '../../shared/file-browser.ts'
import type { WorkspaceRecord } from './provider.ts'
import css from './FileBrowser.module.css'
import { SidebarFileTree, resolveExplorer, type ExplorerService, type ExplorerInteraction, type ExplorerRow } from './SidebarFileTree.tsx'
import type { BrowserShell } from './browser-interaction.ts'

export interface FileBrowserAdapter {
  explorer?(): ExplorerService | undefined
  sessionId?: string | undefined
  workspaces(): readonly WorkspaceRecord[]
  subscribe(listener: () => void): () => void
  browse(request: BrowserRequest, signal: AbortSignal): Promise<BrowserResult>
  insert(path: string, directory: boolean, label: string): boolean
  copy(path: string): Promise<void>
}
export const browserZh = {
  explorerUnavailable: '文件树不可用：需要支持 fileExplorer:v1 和 fileExplorerPicker:v1 的 better-sidebar 及当前会话',
  title: '浏览工作区', createSession: '新建会话', openRecentSession: '进入最近会话', disconnected: '连接已断开', unavailable: '工作区列表尚未就绪', search: '搜索工作区名称或路径…', filter: '筛选当前目录…',
  recentSection: '最近使用', resultsSection: '工作区结果',
  close: '关闭', copy: '复制绝对路径', insert: '插入引用', insertWorkspace: '插入工作区引用', insertPath: '插入路径引用', copied: '已复制路径',
  hiddenShown: '隐藏文件：已显示', hiddenHidden: '隐藏文件：已隐藏', previewOn: '内容预览：已开启', previewOff: '内容预览：已关闭',
  hidden: '显示隐藏文件', loading: '加载中…', empty: '没有匹配的条目', preview: '选择文件查看预览',
  truncated: '结果已截断', stale: '输入框已变化或不可用，请关闭后重新打开', retry: '重试',
  hideHidden: '隐藏隐藏文件', togglePreview: '内容预览', rootReference: '引用整个工作区', chooseWorkspace: '选择工作区', openDirectory: '展开 / 收起目录',
}
export const browserEn: typeof browserZh = {
  explorerUnavailable: 'File tree unavailable: requires better-sidebar with fileExplorer:v1 and fileExplorerPicker:v1 and a current session',
  title: 'Browse Workspaces', createSession: 'Create New Session', openRecentSession: 'Open Most Recent Session', disconnected: 'Connection is disconnected', unavailable: 'Workspace catalogue is not ready', search: 'Search workspace names or paths…', filter: 'Filter this directory…',
  recentSection: 'Recently Used', resultsSection: 'Workspace Results',
  close: 'Close', copy: 'Copy Absolute Path', insert: 'Insert Reference', insertWorkspace: 'Insert Workspace Reference', insertPath: 'Insert Path Reference', copied: 'Path copied',
  hiddenShown: 'Hidden files: shown', hiddenHidden: 'Hidden files: hidden', previewOn: 'Content preview: on', previewOff: 'Content preview: off',
  hidden: 'Show hidden files', loading: 'Loading…', empty: 'No matching entries', preview: 'Select a file to preview',
  truncated: 'Results truncated', stale: 'Composer changed or is unavailable; close and reopen', retry: 'Retry',
  hideHidden: 'Hide hidden files', togglePreview: 'Content preview', rootReference: 'Reference entire workspace', chooseWorkspace: 'Choose workspace', openDirectory: 'Expand / collapse directory',
}
export function absoluteBrowserPath(root: string, path: string): string {
  const separator = /^[A-Za-z]:[\\/]|^\\\\/u.test(root) ? '\\' : '/'
  return root.replace(/[\\/]+$/u, '') + separator + path.split('/').filter(Boolean).join(separator)
}
export function fileMention(path: string, directory: boolean): string {
  const target = directory && !/[\\/]$/u.test(path) ? `${path}/` : path
  if (!/\s/u.test(target)) return `@${target}`
  // Native grammar leaves a quoted folder open for further descent.
  return directory ? `@"${target}` : `@"${target}"`
}

export function WorkspaceFileBrowser({ adapter, workspaceId, text, close, shell }: {
  adapter: FileBrowserAdapter; workspaceId: string; text: typeof browserZh; close(): void; shell?: BrowserShell
}) {
  const [workspaces, setWorkspaces] = useState(() => adapter.workspaces())
  const workspace = workspaces.find(row => row.workspaceId === workspaceId)
  const [localSearch, setSearch] = useState('')
  const search = shell?.query ?? localSearch
  const [, refreshService] = useState(0)
  const service = resolveExplorer(adapter.explorer?.())
  const treeInteraction = useRef<ExplorerInteraction | undefined>(undefined)
  const visibleRows = useRef<readonly ExplorerRow[]>([])
  const [count, setCount] = useState(0)
  const [hidden, setHidden] = useState(false)
  const [selected, setSelected] = useState<BrowserEntry | null>(null)
  const [preview, setPreview] = useState<Extract<BrowserResult, { kind: 'file' }> | null>(null)
  const [previewEnabled, setPreviewEnabled] = useState(() => !globalThis.matchMedia?.('(max-width: 720px)').matches)
  const [previewError, setPreviewError] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [revision, setRevision] = useState(0)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => adapter.subscribe(() => { setWorkspaces(adapter.workspaces()); refreshService(value => value + 1) }), [adapter])
  const authority = useRef({ adapter, service, sessionId: adapter.sessionId, workspaceId, root: workspace?.path })
  if (authority.current.adapter !== adapter || authority.current.service !== service || authority.current.sessionId !== adapter.sessionId
    || authority.current.workspaceId !== workspaceId || authority.current.root !== workspace?.path) {
    authority.current = { adapter, service, sessionId: adapter.sessionId, workspaceId, root: workspace?.path }
    treeInteraction.current = undefined
    visibleRows.current = []
    setSelected(null); setCount(0)
  }
  useEffect(() => {
    setPreview(null); setPreviewError(''); setLoading(false)
    if (!previewEnabled || !workspace || !selected || selected.directory) return
    setLoading(true)
    const controller = new AbortController()
    const timer = setTimeout(() => {
      adapter.browse({ workspaceId: workspace.workspaceId, path: selected.path, preview: true }, controller.signal).then(result => {
        if (!controller.signal.aborted && result.kind === 'file') setPreview(result)
      }).catch(reason => { if (!controller.signal.aborted) setPreviewError(String(reason)) })
        .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    }, 150)
    return () => { clearTimeout(timer); controller.abort() }
  }, [adapter, service, adapter.sessionId, workspace?.workspaceId, workspace?.path, selected?.path, selected?.directory, previewEnabled, revision])
  const select = (entry: BrowserEntry) => {
    setSelected(current => current?.path === entry.path && current.directory === entry.directory ? current : entry)
    setError(''); setNotice('')
  }
  const insert = (entry?: BrowserEntry) => {
    if (!workspace) return
    if (adapter.insert(absoluteBrowserPath(workspace.path, entry?.path ?? ''), entry?.directory ?? true, entry?.name ?? workspace.displayTitle)) close()
    else setError(text.stale)
  }
  const showPreview = previewEnabled && workspace && selected && !selected.directory
  // The platform's shared shiki highlighter: the same grammar table, lazy
  // loading and `--shiki-*` theme variables as every DSH code surface, so the
  // preview matches the app's code colors instead of inventing its own.
  const language = selected && !selected.directory ? languageForPath(selected.path) : undefined
  const highlight = useCodeHighlighter(language)
  // Tokenize once per preview text/language; a lazily loaded grammar re-renders
  // through the hook's subscription and re-runs this memo with the grammar in place.
  const highlighted = useMemo(() => (preview ? highlight(preview.text) : undefined), [preview, highlight])
  // Keep the token elements identical across unrelated re-renders (search,
  // counts, toggles) so a large preview never re-creates thousands of spans.
  const codeBody = useMemo(() => {
    if (!preview) return null
    if (!highlighted) return preview.text
    return highlighted.map((line, lineIndex) => <Fragment key={lineIndex}>
      {lineIndex > 0 && '\n'}
      {line.map((span, spanIndex) => <span key={spanIndex} style={span.style}>{span.text}</span>)}
    </Fragment>)
  }, [preview, highlighted])
  const target = workspace ? absoluteBrowserPath(workspace.path, selected?.path ?? '') : ''
  const stage = 'tree' as const
  useEffect(() => shell?.bind({
    setHidden, setPreviewEnabled,
    getState: () => ({ stage, hidden, previewEnabled, canGoBack: false,
      count,
      ...(workspace ? { workspaceId: workspace.workspaceId, target: {
        path: absoluteBrowserPath(workspace.path, selected?.path ?? ''),
        directory: selected?.directory ?? true,
        label: selected?.name ?? workspace.displayTitle,
        selected: !!selected,
      } } : {}),
    }),
    back: () => false,
    move: delta => treeInteraction.current?.move(delta),
    accept: () => treeInteraction.current?.accept(),
  }), [shell, stage, workspace, selected, search, hidden, previewEnabled, count])
  useEffect(() => { shell?.invalidate() }, [stage, search, selected, workspaces, hidden, previewEnabled, count])
  const rowsChanged = (rows: readonly ExplorerRow[]) => {
    visibleRows.current = rows
    setCount(current => current === rows.length ? current : rows.length)
    setSelected(current => current && !rows.some(row => row.path === absoluteBrowserPath(workspace?.path ?? '', current.path) && row.isDir === current.directory) ? null : current)
  }
  return <div className={css.browser} data-stage={stage} data-preview={!!showPreview}>
      {!workspace && <p role="alert">{text.unavailable}</p>}
      {workspace && <section className={css.files} aria-label={workspace.displayTitle}>
        {!shell && <input aria-label={text.filter} placeholder={text.filter} value={search} onChange={event => setSearch(event.target.value)} />}
        <header className={css.treeHeader}>
          <span className={css.workspaceBadge} aria-hidden="true"><IconWorkspaceTreeOutlineRegular size={18} /></span>
          <div className={css.workspaceInfo}>
            <strong title={workspace.displayTitle}>{workspace.displayTitle}</strong>
            <small title={workspace.path}>{workspace.path}</small>
          </div>
          {!shell && <button className={css.previewToggle} aria-label={text.togglePreview} aria-pressed={previewEnabled} onClick={() => setPreviewEnabled(value => !value)}>{text.togglePreview}</button>}
        </header>
        {!shell && <label><input type="checkbox" checked={hidden} onChange={event => setHidden(event.target.checked)} />{text.hidden}</label>}
        {error && <div role="alert">{error} <button onClick={() => setRevision(value => value + 1)}>{text.retry}</button></div>}
        {notice && <p role="status">{notice}</p>}
        <div className={css.entries}>
          {service && adapter.sessionId ? <SidebarFileTree key={`${workspace.workspaceId}:${workspace.path}`}
            adapter={adapter} service={service} sessionId={adapter.sessionId} workspaceId={workspace.workspaceId} root={workspace.path}
            hidden={hidden} query={search} selected={selected?.path} sourceKey={`enhanced-workspace:${workspace.workspaceId}:${revision}:${hidden ? 'hidden' : 'visible'}`}
            onSelect={select} onAccept={insert} onRows={rowsChanged} bind={value => { treeInteraction.current = value }} />
            : <p role="alert">{text.explorerUnavailable}</p>}
        </div>
      </section>}
      {showPreview && <section className={css.previewPane} data-file-preview aria-label={`${text.togglePreview}: ${selected.name}`}>
        <small className={css.path} title={target}>{selected.path}</small>
        {previewError && <div role="alert">{previewError} <button onClick={() => setRevision(value => value + 1)}>{text.retry}</button></div>}
        {loading ? <p role="status">{text.loading}</p> : preview && <>
          <pre>{codeBody}</pre>{preview.truncated && <p>{text.truncated}</p>}
        </>}
      </section>}
    </div>
}
