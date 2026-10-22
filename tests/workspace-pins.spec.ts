import { describe, expect, it } from 'vitest'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import {
  ROOT_FOLDER_ID,
  isPersistedViewState,
  restoredState,
  retainLiveKeys,
  type PersistedViewState,
} from '../src/client/model.ts'
import { validateEnvelope } from '../src/host/storage.ts'

const W = (id: string): WorkspaceId => id as WorkspaceId

/** Deliberately omits pins to model an envelope written before pin support. */
function legacyEnvelope(): PersistedViewState {
  return {
    folders: {
      root: {
        folderId: ROOT_FOLDER_ID, name: 'Root', parentFolderId: null,
        children: [], createdAt: '0', updatedAt: '0',
      },
    },
    folderExpansion: {}, recentTouchById: {}, groupBy: 'workspace', orderBy: 'updated',
    groupExpansion: {}, sessionOrderByAccount: {}, sessionUpdatedAtByAccount: {},
  }
}

describe('workspace pin persistence', () => {
  it('retains live pinned expansion keys on restore and prunes dead ones', () => {
    const envelope = { ...legacyEnvelope(), pinnedWorkspaceIds: [W('w1')],
      groupExpansion: { 'pinned:w1': true, 'pinned:dead': true } }
    const restored = restoredState(envelope, [W('w1')], 'now')
    expect(restored.groupExpansion).toEqual({ 'pinned:w1': true })
    expect(validateEnvelope(restored)).toBe(true)
  })

  it('accepts missing pins on both boundaries and restores an empty runtime account', () => {
    const envelope = legacyEnvelope()
    expect(isPersistedViewState(envelope)).toBe(true)
    expect(validateEnvelope(envelope)).toBe(true)
    expect(restoredState(envelope, [], 'now').pinnedWorkspaceIds).toEqual([])
    expect(envelope).not.toHaveProperty('pinnedWorkspaceIds')
  })

  it.each([
    { value: [], valid: true },
    { value: ['w2', 'w1'], valid: true },
    { value: ['stale'], valid: true },
    { value: ['w1', 'w1'], valid: false },
    { value: ['w1', 1], valid: false },
    { value: null, valid: false },
    { value: undefined, valid: false },
    { value: 'w1', valid: false },
    { value: { w1: true }, valid: false },
  ])('validates pin account $value consistently (valid=$valid)', ({ value, valid }) => {
    const envelope = { ...legacyEnvelope(), pinnedWorkspaceIds: value }
    expect(isPersistedViewState(envelope)).toBe(valid)
    expect(validateEnvelope(envelope)).toBe(valid)
  })

  it('prunes only dead pins, preserves pin order rather than baseline order, and does not mutate input', () => {
    const state = { ...legacyEnvelope(), pinnedWorkspaceIds: [W('w2'), W('dead'), W('w1')] }
    const retained = retainLiveKeys(state, [W('w1'), W('w2')])
    expect(retained.pinnedWorkspaceIds).toEqual(['w2', 'w1'])
    expect(state.pinnedWorkspaceIds).toEqual(['w2', 'dead', 'w1'])
    expect(retainLiveKeys(retained, [W('w1'), W('w2')])).toBe(retained)
    expect(retainLiveKeys(retained, []).pinnedWorkspaceIds).toEqual([])
  })

  it('restores ordered pins through JSON without adopting dead pins or mutating the envelope', () => {
    const envelope = { ...legacyEnvelope(), pinnedWorkspaceIds: [W('w2'), W('dead'), W('w1')] }
    const restored = restoredState(JSON.parse(JSON.stringify(envelope)), [W('w1'), W('w2')], 'now')
    expect(restored.pinnedWorkspaceIds).toEqual(['w2', 'w1'])
    expect(envelope.pinnedWorkspaceIds).toEqual(['w2', 'dead', 'w1'])
    expect(isPersistedViewState(restored)).toBe(true)
    expect(validateEnvelope(restored)).toBe(true)
  })

  it('keeps legacy two-account folder migration compatible with ordered pins', () => {
    const envelope = legacyEnvelope()
    const legacy = {
      ...envelope, pinnedWorkspaceIds: ['w2', 'w1'],
      folders: { root: { ...envelope.folders.root, children: undefined, folderIds: [], workspaceIds: ['w1', 'w2'] } },
    }
    expect(isPersistedViewState(legacy)).toBe(true)
    expect(validateEnvelope(legacy)).toBe(true)
    const restored = restoredState(legacy, [W('w1'), W('w2')], 'now')
    expect(restored.pinnedWorkspaceIds).toEqual(['w2', 'w1'])
    expect(restored.folders.root?.children).toEqual([
      { kind: 'workspace', id: 'w1' }, { kind: 'workspace', id: 'w2' },
    ])
  })
})
