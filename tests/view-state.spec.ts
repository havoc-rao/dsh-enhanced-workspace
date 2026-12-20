import { describe, expect, it, vi } from 'vitest'
import { createSharedViewState } from '../src/client/view-state.ts'

describe('createSharedViewState', () => {
  it('publishes mark-filter and panel-view changes to subscribers', () => {
    const state = createSharedViewState()
    const listener = vi.fn()
    const off = state.subscribe(listener)
    expect(state.getSnapshot()).toEqual({ markFilter: 'all', panelView: 'recents' })
    state.setMarkFilter('todo')
    state.setPanelView('all')
    expect(state.getSnapshot()).toEqual({ markFilter: 'todo', panelView: 'all' })
    expect(listener).toHaveBeenCalledTimes(2)
    off()
    state.setMarkFilter('favorite')
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('keeps the snapshot identity stable on no-op writes', () => {
    const state = createSharedViewState()
    const listener = vi.fn()
    state.subscribe(listener)
    const before = state.getSnapshot()
    state.setMarkFilter('all')
    state.setPanelView('recents')
    expect(state.getSnapshot()).toBe(before)
    expect(listener).not.toHaveBeenCalled()
  })
})
