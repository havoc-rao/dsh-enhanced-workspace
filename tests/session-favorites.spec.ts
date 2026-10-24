import { describe, expect, it } from 'vitest'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import {
  ROOT_FOLDER_ID,
  isPersistedViewState,
  restoredState,
  type PersistedViewState,
} from '../src/client/model.ts'
import { validateEnvelope } from '../src/host/storage.ts'

/** Envelope written before session favorites (or workspace pins) existed. */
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

describe('session favorite persistence boundaries', () => {
  it('accepts legacy envelopes and restores an empty favorite account', () => {
    const envelope = legacyEnvelope()
    expect(isPersistedViewState(envelope)).toBe(true)
    expect(validateEnvelope(envelope)).toBe(true)
    expect(restoredState(envelope, [], 'now').favoriteSessionIds).toEqual([])
    expect(envelope).not.toHaveProperty('favoriteSessionIds')
  })

  it.each([
    { value: [], valid: true },
    { value: ['s2', 's1'], valid: true },
    { value: ['not-currently-loaded'], valid: true },
    { value: ['s1', 's1'], valid: false },
    { value: ['s1', 1], valid: false },
    { value: [false], valid: false },
    { value: [null], valid: false },
    { value: [undefined], valid: false },
    { value: null, valid: false },
    { value: undefined, valid: false },
    { value: 's1', valid: false },
    { value: { s1: true }, valid: false },
  ])('validates favorites $value consistently (valid=$valid)', ({ value, valid }) => {
    const envelope = { ...legacyEnvelope(), favoriteSessionIds: value }
    expect(isPersistedViewState(envelope)).toBe(valid)
    expect(validateEnvelope(envelope)).toBe(valid)
    if (!valid) expect(() => restoredState(envelope, [], 'now')).toThrow(TypeError)
  })

  it('preserves ordered favorites across JSON restore regardless of the workspace baseline', () => {
    const envelope = { ...legacyEnvelope(), favoriteSessionIds: ['s2', 's1', 'unloaded'] }
    const restored = restoredState(JSON.parse(JSON.stringify(envelope)), ['w1' as WorkspaceId], 'now')
    expect(restored.favoriteSessionIds).toEqual(['s2', 's1', 'unloaded'])
    expect(restoredState(restored, [], 'later').favoriteSessionIds).toEqual(envelope.favoriteSessionIds)
    expect(isPersistedViewState(restored)).toBe(true)
    expect(validateEnvelope(restored)).toBe(true)
    expect(envelope.favoriteSessionIds).toEqual(['s2', 's1', 'unloaded'])
  })

  it('does not alias the restored favorite account to the input envelope', () => {
    const envelope = { ...legacyEnvelope(), favoriteSessionIds: ['s1'] }
    const restored = restoredState(envelope, [], 'now')
    restored.favoriteSessionIds!.push('s2')
    expect(envelope.favoriteSessionIds).toEqual(['s1'])
  })
})
