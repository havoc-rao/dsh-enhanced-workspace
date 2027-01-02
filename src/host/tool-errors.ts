/** Structured failure surfaced by the workspace organizer tools. */
export class WorkspaceToolError extends Error {
  readonly code: string
  readonly details?: unknown

  constructor(code: string, message: string, details?: unknown) {
    super(message)
    this.name = 'WorkspaceToolError'
    this.code = code
    this.details = details
  }
}

/** Convert any thrown value into a stable code/message pair for tool results. */
export function toolErrorParts(error: unknown): { code: string; message: string; details?: unknown } {
  if (error instanceof WorkspaceToolError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
    }
  }
  if (error instanceof Error) return { code: 'INTERNAL', message: error.message }
  return { code: 'INTERNAL', message: String(error) }
}
