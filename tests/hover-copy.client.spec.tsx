// @vitest-environment jsdom
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkspaceHoverContent } from '../src/client/HoverCards.tsx'
import { HoverCopyRow } from '../src/client/HoverCopyRow.tsx'
import { en } from '../src/client/locales.ts'
import type { EnhancedWorkspaceBrowserProps } from '../src/client/contract.ts'

const t = ((key: keyof typeof en, params: Record<string, unknown> = {}) => en[key].replace(/\{(\w+)\}/g, (_, key) => String(params[key]))) as EnhancedWorkspaceBrowserProps['t']
let host: HTMLDivElement
let root: Root
const writeText = vi.fn<(value: string) => Promise<void>>()
beforeEach(() => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  writeText.mockReset().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })

it('copies each local KV value without triggering the card path-copy handler', async () => {
  const parentCopy = vi.fn()
  await act(async () => root.render(<div onClick={parentCopy}>
    <WorkspaceHoverContent label="acme" cwd="/work/acme" createdAt={0} t={t} remote={null}
      git={{ tree: { repoKey: 'acme', root: '/work/acme', branch: 'main', role: 'main' }, peers: [] }} />
  </div>))
  for (const [label, value] of [['Machine', 'Local (DSH host)'], ['Branch', 'main'], ['Role', 'Main tree (outer space)']]) {
    const row = [...host.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === `Copy ${label}`)
    expect(row, label).toBeDefined()
    await act(async () => row!.click())
    expect(writeText).toHaveBeenLastCalledWith(value)
    expect(row!.querySelector('[role="status"]')?.textContent).toBe('Copied')
  }
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Copy /work/acme"]')!.click())
  expect(writeText).toHaveBeenLastCalledWith('/work/acme')
  expect(parentCopy).not.toHaveBeenCalled()
})

it('reports clipboard failure and keeps the original value visible', async () => {
  writeText.mockRejectedValue(new Error('denied'))
  await act(async () => root.render(<HoverCopyRow t={t} value="main" label="Branch"><span>main</span></HoverCopyRow>))
  await act(async () => host.querySelector('button')!.click())
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Copy failed')
  expect(host.querySelector('button > span')?.textContent).toBe('main')
})
