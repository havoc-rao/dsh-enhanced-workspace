/** Explicit palette navigation, separate from passive session activity.
 * Keep the latest request while the sidebar is unmounted or restoring. */
export interface WorkspaceNavigation {
  workspaceId: string
  sessionId: string
}

type NavigationSeat = (target: WorkspaceNavigation) => void
let seat: NavigationSeat | undefined
let pending: WorkspaceNavigation | undefined

export function revealPaletteSession(workspaceId: string, sessionId: string): void {
  const target = { workspaceId, sessionId }
  if (seat) seat(target)
  else pending = target
}

export function bindWorkspaceNavigation(next: NavigationSeat): () => void {
  seat = next
  if (pending) {
    const target = pending
    pending = undefined
    next(target)
  }
  return () => {
    if (seat === next) seat = undefined
  }
}
