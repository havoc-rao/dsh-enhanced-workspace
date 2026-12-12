// @vitest-environment jsdom
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SlotCore } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { WORKSPACE_ICON_BADGE_SLOT } from '../src/client/contract.ts'
import { WorkspaceFolderIcon, WorkspaceIconBadgeContext } from '../src/client/WorkspaceFolderIcon.tsx'

let host: HTMLDivElement
let root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const workspaceId = 'remote-workspace' as WorkspaceId

describe('workspace folder icon badge', () => {
  it('declares an independent optional single root slot', () => {
    expect(WORKSPACE_ICON_BADGE_SLOT).toBe('enhanced-workspace.workspace.iconBadge')
    const core = new SlotCore()
    const dispose = core.register({ name: 'root', children: {
      [WORKSPACE_ICON_BADGE_SLOT]: { kind: 'single', scope: 'root' },
    } } as never, (() => null) as never)
    const off = core.register({ name: WORKSPACE_ICON_BADGE_SLOT } as never, (() => null) as never)
    expect(core.entriesOfSlot(WORKSPACE_ICON_BADGE_SLOT)).toHaveLength(1)
    off(); dispose()
  })

  it('preserves the base folder with no provider', () => {
    act(() => root.render(<WorkspaceFolderIcon workspaceId={workspaceId} path="/mirror/a" expanded={false} />))
    expect(host.querySelectorAll('svg')).toHaveLength(1)
    expect(host.querySelectorAll('button')).toHaveLength(0)
  })

  it('passes row-local identity and size on open and closed folders', () => {
    const badge = vi.fn(() => <svg data-badge="server" />)
    for (const expanded of [false, true]) {
      act(() => root.render(<WorkspaceIconBadgeContext.Provider value={badge}>
        <WorkspaceFolderIcon workspaceId={workspaceId} path="/mirror/a" expanded={expanded} />
      </WorkspaceIconBadgeContext.Provider>))
      expect(badge).toHaveBeenLastCalledWith({ workspaceId, path: '/mirror/a', expanded, size: 10 })
      expect(host.querySelectorAll('svg')).toHaveLength(2)
    }
  })

  it('does not offer a badge for unregistered buckets', () => {
    const badge = vi.fn(() => <svg data-badge="server" />)
    act(() => root.render(<WorkspaceIconBadgeContext.Provider value={badge}>
      <WorkspaceFolderIcon path="/local" expanded={false} />
    </WorkspaceIconBadgeContext.Provider>))
    expect(badge).not.toHaveBeenCalled()
    expect(host.querySelectorAll('svg')).toHaveLength(1)
  })

  it('keeps null provider output invisible without altering folder geometry', () => {
    act(() => root.render(<WorkspaceIconBadgeContext.Provider value={() => null}>
      <WorkspaceFolderIcon workspaceId={workspaceId} path="/local" expanded={false} />
    </WorkspaceIconBadgeContext.Provider>))
    expect(host.querySelectorAll('svg')).toHaveLength(1)
    expect(host.querySelector('button')).toBeNull()
  })
})
