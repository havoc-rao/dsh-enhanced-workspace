import { describe, expect, it } from 'vitest'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { ROOT_FOLDER_ID, isPersistedViewState, restoredState, type PersistedViewState } from '../src/client/model.ts'
import { validateEnvelope } from '../src/host/storage.ts'

function legacyEnvelope(): PersistedViewState {
  return {
    folders: { root: { folderId: ROOT_FOLDER_ID, name: 'Root', parentFolderId: null, children: [], createdAt: '0', updatedAt: '0' } },
    folderExpansion: {}, recentTouchById: {}, groupBy: 'workspace', orderBy: 'updated',
    groupExpansion: {}, sessionOrderByAccount: {}, sessionUpdatedAtByAccount: {},
  }
}

describe('session TODO persistence boundaries', () => {
  it('accepts old envelopes and defaults TODO to an empty account without mutating input', () => {
    const envelope = legacyEnvelope()
    expect(isPersistedViewState(envelope)).toBe(true)
    expect(validateEnvelope(envelope)).toBe(true)
    expect(restoredState(envelope, [], 'now').todoSessionIds).toEqual([])
    expect(envelope).not.toHaveProperty('todoSessionIds')
  })

  it.each([
    { value: [], valid: true },
    { value: ['s2', 's1', 'unloaded'], valid: true },
    { value: ['s1', 's1'], valid: false },
    ...[null, undefined, 's1', {}, [1], [false], [null], [undefined], ['s1', 1]].map(value => ({ value, valid: false })),
  ])('validates TODO $value consistently (valid=$valid)', ({ value, valid }) => {
    const candidate = { ...legacyEnvelope(), todoSessionIds: value }
    expect(isPersistedViewState(candidate)).toBe(valid)
    expect(validateEnvelope(candidate)).toBe(valid)
    if (!valid) expect(() => restoredState(candidate, [], 'now')).toThrow(TypeError)
  })

  it('round-trips ordered TODO independently from favorites and workspace baselines, with a copied account', () => {
    const envelope = { ...legacyEnvelope(), favoriteSessionIds: ['favorite'], todoSessionIds: ['s2', 'archived', 'unloaded'] }
    const restored = restoredState(JSON.parse(JSON.stringify(envelope)), ['w1' as WorkspaceId], 'now')
    expect(restored.todoSessionIds).toEqual(envelope.todoSessionIds)
    expect(restoredState(restored, [], 'later').todoSessionIds).toEqual(envelope.todoSessionIds)
    expect(restored.favoriteSessionIds).toEqual(['favorite'])
    const copied = restoredState(envelope, [], 'now')
    expect(copied.todoSessionIds).not.toBe(envelope.todoSessionIds)
    copied.todoSessionIds!.push('s3')
    expect(envelope.todoSessionIds).toEqual(['s2', 'archived', 'unloaded'])
  })
})
