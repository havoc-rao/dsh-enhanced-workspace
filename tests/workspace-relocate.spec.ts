import { describe, expect, it, vi } from 'vitest'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import {
  WorkspaceRelocateUnavailableError,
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
