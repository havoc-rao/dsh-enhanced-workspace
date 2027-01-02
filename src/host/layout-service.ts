/**
 * Host-owned authoritative view of the enhanced-workspace layout envelope.
 *
 * The browser no longer writes the JSON file directly. It reads a revisioned
 * snapshot and submits a revision-checked save; agent tools mutate the same
 * service through {@link LayoutService.mutate}. Every successful write bumps
 * an in-memory revision and wakes long-poll waiters, so an open browser can
 * refresh when a tool changes the tree.
 *
 * @module dsh-enhanced-workspace/host/layout-service
 */

import { readEnvelopeFile, validateEnvelope, writeEnvelopeFile, envelopeByteSize, MAX_ENVELOPE_BYTES, type PersistedEnvelope } from './storage.ts'
import { envelopeFilePath, resolveDshHome } from './storage.ts'

/** One revisioned snapshot handed to the browser. */
export interface LayoutSnapshot {
  revision: number
  envelope: PersistedEnvelope | null
}

/** Result of a browser save request. */
export type LayoutSaveResult =
  | { applied: true; revision: number; envelope: PersistedEnvelope }
  | { applied: false; revision: number; envelope: PersistedEnvelope }

/** Resolve the envelope path for a DSH home. */
export function layoutEnvelopePath(dshHome = resolveDshHome()): string {
  return envelopeFilePath(dshHome)
}

/** A structurally valid empty envelope (matches the browser store's initial state). */
export function emptyLayoutEnvelope(): PersistedEnvelope {
  return {
    favoriteSessionIds: [],
    todoSessionIds: [],
    pinnedWorkspaceIds: [],
    archivedWorkspaceIds: [],
    folders: {
      root: {
        folderId: 'root',
        name: 'Root',
        parentFolderId: null,
        children: [],
        createdAt: '0',
        updatedAt: '0',
      },
    },
    folderExpansion: {},
    recentTouchById: {},
    groupBy: 'workspace',
    orderBy: 'updated',
    archivedFilter: 'default',
    groupExpansion: {},
    sessionOrderByAccount: {},
    sessionUpdatedAtByAccount: {},
  }
}

interface Waiter {
  since: number
  resolve: (snapshot: LayoutSnapshot) => void
  timer: ReturnType<typeof setTimeout>
}

/**
 * Serialized owner of the durable envelope. A failed load enters a closed
 * state: reads reject and no write may replace an unreadable file.
 */
export class LayoutService {
  private readonly filePath: string
  private envelope: PersistedEnvelope = emptyLayoutEnvelope()
  private hasFile = false
  private revision = 0
  private failed: Error | null = null
  private loadPromise: Promise<void> | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private readonly waiters = new Set<Waiter>()

  constructor(filePath: string = layoutEnvelopePath()) {
    this.filePath = filePath
  }

  /** Load once; a failed read is sticky for this host process. */
  ensureLoaded(): Promise<void> {
    this.loadPromise ??= this.loadFromDisk()
    return this.loadPromise
  }

  private async loadFromDisk(): Promise<void> {
    try {
      const loaded = await readEnvelopeFile(this.filePath)
      if (loaded === null) {
        this.envelope = emptyLayoutEnvelope()
        this.hasFile = false
        this.revision = 0
        return
      }
      this.envelope = loaded
      this.hasFile = true
      this.revision = 0
    } catch (error) {
      this.failed = error instanceof Error ? error : new Error(String(error))
      throw this.failed
    }
  }

  private assertWritable(): void {
    if (this.failed !== null) throw this.failed
  }

  /** Current snapshot for a browser load. */
  async snapshot(): Promise<LayoutSnapshot> {
    await this.ensureLoaded()
    return {
      revision: this.revision,
      envelope: this.hasFile ? structuredClone(this.envelope) : null,
    }
  }

  /** Current envelope for an in-process tool; empty until the first save. */
  async current(): Promise<PersistedEnvelope> {
    await this.ensureLoaded()
    this.assertWritable()
    return structuredClone(this.envelope)
  }

  /** Current revision (after loading). */
  async currentRevision(): Promise<number> {
    await this.ensureLoaded()
    return this.revision
  }

  private async write(candidate: PersistedEnvelope): Promise<void> {
    if (!validateEnvelope(candidate)) {
      throw new TypeError('dsh-enhanced-workspace: envelope validation rejected the write')
    }
    if (envelopeByteSize(candidate) > MAX_ENVELOPE_BYTES) {
      throw new RangeError(`dsh-enhanced-workspace: envelope exceeds the ${MAX_ENVELOPE_BYTES}-byte cap`)
    }
    await writeEnvelopeFile(this.filePath, candidate)
    this.envelope = structuredClone(candidate)
    this.hasFile = true
    this.revision += 1
    this.notify()
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation, operation)
    this.queue = next.then(() => undefined, () => undefined)
    return next
  }

  /**
   * Browser save with optimistic concurrency. A stale revision never writes;
   * the caller receives the current snapshot to refresh from.
   */
  async saveFromClient(state: unknown, expectedRevision: number): Promise<LayoutSaveResult> {
    await this.ensureLoaded()
    this.assertWritable()
    return this.enqueue(async () => {
      this.assertWritable()
      if (expectedRevision !== this.revision) {
        return { applied: false, revision: this.revision, envelope: structuredClone(this.envelope) }
      }
      if (!validateEnvelope(state)) {
        throw new TypeError('dsh-enhanced-workspace: envelope validation rejected the save')
      }
      await this.write(state)
      return { applied: true, revision: this.revision, envelope: structuredClone(this.envelope) }
    })
  }

  /**
   * In-process mutation used by tools. The callback receives a detached copy;
   * returning a new envelope or mutating the copy are both accepted. A thrown
   * callback or write failure leaves the authoritative revision untouched.
   */
  async mutate(
    operation: (draft: PersistedEnvelope) => PersistedEnvelope | void,
  ): Promise<{ revision: number; envelope: PersistedEnvelope }> {
    await this.ensureLoaded()
    this.assertWritable()
    return this.enqueue(async () => {
      this.assertWritable()
      const draft = structuredClone(this.envelope)
      const result = operation(draft)
      const next = result ?? draft
      if (!validateEnvelope(next)) {
        throw new TypeError('dsh-enhanced-workspace: tool layout mutation produced an invalid envelope')
      }
      await this.write(next)
      return { revision: this.revision, envelope: structuredClone(this.envelope) }
    })
  }

  /**
   * Wait until the revision moves past `sinceRevision`, or the timeout fires.
   * The returned snapshot is always the current authoritative one.
   */
  async wait(sinceRevision: number, timeoutMs = 20_000): Promise<LayoutSnapshot> {
    await this.ensureLoaded()
    this.assertWritable()
    if (this.revision > sinceRevision) return this.snapshot()
    const snapshot = await new Promise<LayoutSnapshot>((resolve) => {
      const waiter: Waiter = {
        since: sinceRevision,
        resolve,
        timer: setTimeout(() => {
          this.waiters.delete(waiter)
          resolve({ revision: this.revision, envelope: this.hasFile ? structuredClone(this.envelope) : null })
        }, Math.max(1, timeoutMs)),
      }
      this.waiters.add(waiter)
    })
    return snapshot
  }

  private notify(): void {
    for (const waiter of [...this.waiters]) {
      if (this.revision <= waiter.since) continue
      clearTimeout(waiter.timer)
      this.waiters.delete(waiter)
      waiter.resolve({
        revision: this.revision,
        envelope: this.hasFile ? structuredClone(this.envelope) : null,
      })
    }
  }
}
