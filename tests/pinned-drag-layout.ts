import { readFileSync } from 'node:fs'
import { expect } from 'vitest'
import css from '../src/client/Browser.module.css'

/** jsdom has no layout engine. Load the actual positioning rules and assert
 * normal-flow children + source ancestry instead of passing on zero DOMRects. */
export function expectStablePinnedDragLayout(source: HTMLElement, start: () => void, end: () => void): void {
  const grouped = source.closest<HTMLElement>(`.${css.grouped}`)!
  const stylesheet = readFileSync('src/client/Browser.module.css', 'utf8')
  const style = document.createElement('style')
  for (const name of ['grouped', 'emptyPinnedDropTarget'] as const) {
    const rule = stylesheet.match(new RegExp(`\\.${name} \\{[^}]+\\}`))![0]
    style.textContent += rule.replace(`.${name}`, `.${css[name]}`)
  }
  document.head.append(style)
  const ancestors = (): Element[] => {
    const result: Element[] = []
    for (let node: Element | null = source; node !== grouped; node = node!.parentElement) result.push(node!)
    return result
  }
  const inFlow = (): Element[] => [...grouped.querySelectorAll('[data-workspace-section]')]
    .filter(section => getComputedStyle(section).position !== 'absolute')
  const beforeAncestors = ancestors()
  const beforeSections = inFlow()
  const expectIdentity = (actual: Element[], expected: Element[]): void => {
    expect(actual).toHaveLength(expected.length)
    actual.forEach((node, index) => expect(node).toBe(expected[index]))
  }
  try {
    start()
    expect(source.isConnected, 'native drag source must not be remounted').toBe(true)
    expectIdentity(ancestors(), beforeAncestors)
    expectIdentity(inFlow(), beforeSections)
    const target = grouped.querySelector<HTMLElement>('[data-workspace-section="pinned"]')!
    expect(target).not.toBeNull()
    if (target.querySelector('[role="treeitem"]') === null) {
      expect(getComputedStyle(grouped).position).toBe('relative')
      expect(getComputedStyle(target).position).toBe('absolute')
      expect(getComputedStyle(target).height).toBe('28px')
      expect(target.querySelector('button'), 'overlay must not add focusable controls').toBeNull()
    }
    end()
    expect(source.isConnected).toBe(true)
    expectIdentity(ancestors(), beforeAncestors)
    expectIdentity(inFlow(), beforeSections)
  } finally {
    style.remove()
  }
}
