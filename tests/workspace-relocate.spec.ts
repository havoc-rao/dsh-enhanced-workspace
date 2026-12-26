import { describe, expect, it, vi } from 'vitest'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import {
  WorkspaceRelocateUnavailableError,
  relocationActiveSessions,
  relocateWorkspaceThroughService,
  workspaceNameFromPath,
} from '../src/client/workspace-relocate.ts'

const W = (id: string): WorkspaceId => id as WorkspaceId

describe('workspaceNameFromPath', () => {
  it('takes the last segment of a fully qualified path', () => {
    expect(workspaceNameFromPath('/Users/havoc/projects/new-name')).toBe('new-name')
    expect(workspaceNameFromPath('  /Users/havoc/projects/new-name  ')).toBe('new-name')
    expect(workspaceNameFromPath('/Users/havoc/projects/new-name/')).toBe('new-name')
    expect(workspaceNameFromPath('C:\\Users\\havoc\\projects\\new-name')).toBe('new-name')
    expect(workspaceNameFromPath('C:/Users/havoc/projects/new-name/')).toBe('new-name')
    expect(workspaceNameFromPath('\\\\server\\share\\new-name')).toBe('new-name')
  })

  it('rejects relative, empty, and root-only paths', () => {
    expect(workspaceNameFromPath('')).toBeUndefined()
    expect(workspaceNameFromPath('   ')).toBeUndefined()
    expect(workspaceNameFromPath('relative/path')).toBeUndefined()
    expect(workspaceNameFromPath('/')).toBeUndefined()
    expect(workspaceNameFromPath('///')).toBeUndefined()
    expect(workspaceNameFromPath('C:\\')).toBeUndefined()
    expect(workspaceNameFromPath('/foo/..')).toBeUndefined()
  })
})

describe('relocationActiveSessions', () => {
  it('extracts the blocking sessions and activity families from the refusal details', () => {
    const error = Object.assign(new Error('busy'), {
      rpcError: {
        code: 'workspace/relocation-active',
        details: {
          workspaceId: 'w-docs',
          sessions: [
            { sessionId: 's1', live: true, activity: [{ kind: 'turn' }, { kind: 'job' }] },
            { sessionId: 's2', live: false, activity: [{ kind: 'schedule' }] },
          ],
        },
      },
    })
    expect(relocationActiveSessions(error)).toEqual([
      { sessionId: 's1', live: true, activity: [{ kind: 'turn' }, { kind: 'job' }] },
      { sessionId: 's2', live: false, activity: [{ kind: 'schedule' }] },
    ])
  })

  it('returns an empty list for other failures or missing/malformed details', () => {
    expect(relocationActiveSessions(Object.assign(new Error('x'), {
      rpcError: { code: 'workspace/relocation-target-exists', details: {} },
    }))).toEqual([])
    expect(relocationActiveSessions(Object.assign(new Error('x'), {
      rpcError: { code: 'workspace/relocation-active', details: { sessions: [{ live: true }] } },
    }))).toEqual([])
    expect(relocationActiveSessions(Object.assign(new Error('x'), {
      rpcError: { code: 'workspace/relocation-active', details: { sessions: 'nope' } },
    }))).toEqual([])
    expect(relocationActiveSessions(new Error('plain'))).toEqual([])
    expect(relocationActiveSessions(undefined)).toEqual([])
  })
})

describe('relocateWorkspaceThroughService', () => {
  it('forwards the target path and derived title to the Host client service', async () => {
    const relocate = vi.fn(async () => undefined)
    await relocateWorkspaceThroughService({ relocate }, W('w-docs'), '/projects/new-docs', 'new-docs')
    expect(relocate).toHaveBeenCalledWith(W('w-docs'), '/projects/new-docs', { title: 'new-docs' })
  })

  it('omits the options object when no title is supplied', async () => {
    const relocate = vi.fn(async () => undefined)
    await relocateWorkspaceThroughService({ relocate }, W('w-docs'), '/projects/new-docs')
    expect(relocate).toHaveBeenCalledWith(W('w-docs'), '/projects/new-docs', undefined)
  })

  it('throws the sentinel when the connected DSH predates relocation', async () => {
    await expect(relocateWorkspaceThroughService({}, W('w-docs'), '/projects/new-docs'))
      .rejects.toBeInstanceOf(WorkspaceRelocateUnavailableError)
    await expect(relocateWorkspaceThroughService(undefined, W('w-docs'), '/projects/new-docs'))
      .rejects.toBeInstanceOf(WorkspaceRelocateUnavailableError)
  })
})
