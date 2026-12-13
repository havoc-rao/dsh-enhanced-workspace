// @vitest-environment jsdom
/**
 * Contract spec of the owner-local search surface: the stable DOM markers,
 * the shared handle's unmounted semantics, and the DOM fallback helper —
 * the guarantees an external trigger relies on before/after the browser
 * region mounts.
 *
 * The in-field keycap hint is no longer a slot: the browser reads the core
 * `ctx.shortcuts.catalog` directly (see `search-hotkey.spec.ts` for the
 * catalog source and `browser.client.spec.tsx` for the rendered hint).
 */
import { describe, expect, it, vi } from 'vitest'
import {
  DIRECTORY_FLOW_SLOT,
  SEARCH_ATTR,
  SEARCH_GLOBAL_KEY,
  SEARCH_INPUT_ATTR_VALUE,
  SEARCH_INPUT_SELECTOR,
  SEARCH_RAIL_BUTTON_ATTR_VALUE,
  SEARCH_RAIL_BUTTON_SELECTOR,
  commitSearchQueryFromDom,
  searchHandle,
} from '../src/client/contract.ts'

describe('search surface contract (external trigger surface)', () => {
  it('uses the plugin namespace and the stable DOM markers', () => {
    expect(DIRECTORY_FLOW_SLOT).toBe('enhanced-workspace.workspace.directoryFlow')
    expect(SEARCH_GLOBAL_KEY).toBe('__DSH_ENHANCED_WORKSPACE__')
    expect(SEARCH_ATTR).toBe('data-dsh-enhanced-workspace')
    expect(SEARCH_INPUT_ATTR_VALUE).toBe('search')
    expect(SEARCH_RAIL_BUTTON_ATTR_VALUE).toBe('search-button')
    expect(SEARCH_INPUT_SELECTOR).toBe('[data-dsh-enhanced-workspace="search"]')
    expect(SEARCH_RAIL_BUTTON_SELECTOR).toBe('[data-dsh-enhanced-workspace="search-button"]')
  })

  it('unmounted handle is inert: available false, focus/setQuery no-ops, input null (no throw)', () => {
    expect(searchHandle.available).toBe(false)
    expect(searchHandle.input()).toBeNull()
    expect(() => { searchHandle.focus(); searchHandle.setQuery('anything') }).not.toThrow()
  })

  it('DOM fallback finds nothing and reports false while no input is mounted', () => {
    expect(document.querySelector(SEARCH_INPUT_SELECTOR)).toBeNull()
    expect(commitSearchQueryFromDom('文档')).toBe(false)
  })

  it('DOM fallback commits through the React-compatible path once an input is marked', () => {
    const input = document.createElement('input')
    input.setAttribute('data-dsh-enhanced-workspace', 'search')
    const onChange = vi.fn()
    input.addEventListener('input', onChange)
    document.body.appendChild(input)
    try {
      expect(commitSearchQueryFromDom('绘画')).toBe(true)
      expect(input.value).toBe('绘画')
      expect(onChange, 'the bubbling input event reaches listeners (React onChange)').toHaveBeenCalledTimes(1)
    } finally {
      input.remove()
    }
  })
})
