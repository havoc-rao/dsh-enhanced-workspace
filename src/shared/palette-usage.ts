/**
 * Bounded, JSON-only usage history for command-palette picker items.
 *
 * The palette package already records command-level usage; this module is the
 * workspace-picker equivalent. Entries are keyed by stable Workspace IDs and
 * store only a timestamp plus daily counters — never titles, paths, queries or
 * captured action payloads. Both halves share the validation and frecency math
 * so the Host file and the browser ranking cannot drift.
 * @module dsh-enhanced-workspace/shared/palette-usage
 */

/** Channel-relative endpoint reading the workspace usage history. */
export const PALETTE_USAGE_LOAD_ENDPOINT = 'palette-usage/load'

/** Channel-relative endpoint recording one successful workspace operation. */
export const PALETTE_USAGE_RECORD_ENDPOINT = 'palette-usage/record'

/** File name of the usage history inside the Host storages directory. */
export const PALETTE_USAGE_FILE_NAME = 'dsh-enhanced-workspace-palette-usage.json'

export const PALETTE_USAGE_VERSION = 1 as const
export const PALETTE_USAGE_DAY_MS = 86_400_000
export const PALETTE_USAGE_WINDOW_DAYS = 30
export const PALETTE_USAGE_HALF_LIFE_DAYS = 7
export const PALETTE_USAGE_MAX_ENTRIES = 200
export const PALETTE_USAGE_MAX_ID_LENGTH = 512
export const PALETTE_USAGE_MAX_DAILY_COUNT = 1_000_000

export interface PaletteUsageDay {
  readonly day: number
  readonly count: number
}

export interface PaletteUsageEntry {
  readonly id: string
  readonly lastUsedAt: number
  readonly days: readonly PaletteUsageDay[]
}

export interface PaletteUsageSnapshot {
  readonly version: typeof PALETTE_USAGE_VERSION
  readonly entries: readonly PaletteUsageEntry[]
}

/** Fresh empty snapshot; callers never share a mutable history container. */
export function emptyPaletteUsage(): PaletteUsageSnapshot {
  return { version: PALETTE_USAGE_VERSION, entries: [] }
}

/** Stable item identity accepted at the RPC and file boundaries. */
export function isPaletteUsageId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= PALETTE_USAGE_MAX_ID_LENGTH
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

interface MutableEntry {
  lastUsedAt: number
  days: Map<number, number>
}

function dayBucket(value: unknown, oldest: number, today: number): PaletteUsageDay | null {
  if (!isPlainRecord(value)) return null
  const day = value.day
  const count = value.count
  if (typeof day !== 'number' || typeof count !== 'number') return null
  if (!Number.isSafeInteger(day) || !Number.isSafeInteger(count)) return null
  if (day <= oldest || day > today || count <= 0) return null
  return { day, count: Math.min(count, PALETTE_USAGE_MAX_DAILY_COUNT) }
}

function sortedSnapshot(entries: Map<string, MutableEntry>): PaletteUsageSnapshot {
  const ordered = [...entries].sort(([aId, a], [bId, b]) => b.lastUsedAt - a.lastUsedAt || aId.localeCompare(bId))
    .slice(0, PALETTE_USAGE_MAX_ENTRIES)
  return {
    version: PALETTE_USAGE_VERSION,
    entries: ordered.map(([id, entry]) => ({
      id,
      lastUsedAt: entry.lastUsedAt,
      days: [...entry.days].sort(([a], [b]) => a - b).map(([day, count]) => ({ day, count })),
    })),
  }
}

/**
 * Validate and normalize a persisted usage snapshot. Malformed entries are
 * dropped rather than poisoning the picker; a wrong envelope shape returns
 * null so the Host can distinguish corruption from an empty history.
 * @param value - candidate JSON value.
 * @param now - clock used to prune expired daily buckets.
 */
export function parsePaletteUsage(value: unknown, now = Date.now()): PaletteUsageSnapshot | null {
  if (!isPlainRecord(value) || value.version !== PALETTE_USAGE_VERSION || !Array.isArray(value.entries)) return null
  const today = Math.floor(now / PALETTE_USAGE_DAY_MS)
  const oldest = today - PALETTE_USAGE_WINDOW_DAYS
  const entries = new Map<string, MutableEntry>()
  for (const raw of value.entries.slice(0, PALETTE_USAGE_MAX_ENTRIES * 4)) {
    if (!isPlainRecord(raw) || !isPaletteUsageId(raw.id)) continue
    const days = new Map<number, number>()
    let latestDay = -1
    if (Array.isArray(raw.days)) {
      for (const candidate of raw.days.slice(0, 64)) {
        const bucket = dayBucket(candidate, oldest, today)
        if (bucket === null) continue
        days.set(bucket.day, Math.min((days.get(bucket.day) ?? 0) + bucket.count, PALETTE_USAGE_MAX_DAILY_COUNT))
        latestDay = Math.max(latestDay, bucket.day)
      }
    }
    if (days.size === 0) continue
    const storedLastUsed = raw.lastUsedAt
    const lastUsedAt = typeof storedLastUsed === 'number' && Number.isFinite(storedLastUsed) && storedLastUsed >= 0
      ? storedLastUsed
      : latestDay * PALETTE_USAGE_DAY_MS
    const existing = entries.get(raw.id)
    if (existing === undefined) {
      entries.set(raw.id, { lastUsedAt, days })
      continue
    }
    for (const [day, count] of days) {
      existing.days.set(day, Math.min((existing.days.get(day) ?? 0) + count, PALETTE_USAGE_MAX_DAILY_COUNT))
    }
    existing.lastUsedAt = Math.max(existing.lastUsedAt, lastUsedAt)
  }
  return sortedSnapshot(entries)
}

/**
 * Record one successful operation. Returns a new snapshot; the input is never
 * mutated. Expired days and entries beyond the bounded history are pruned.
 * @param snapshot - current validated history.
 * @param id - stable Workspace ID.
 * @param now - operation timestamp.
 */
export function recordPaletteUsage(
  snapshot: PaletteUsageSnapshot,
  id: string,
  now = Date.now(),
): PaletteUsageSnapshot {
  if (!isPaletteUsageId(id)) throw new TypeError('invalid palette usage id')
  const timestamp = Number.isFinite(now) ? now : Date.now()
  const today = Math.floor(timestamp / PALETTE_USAGE_DAY_MS)
  const oldest = today - PALETTE_USAGE_WINDOW_DAYS
  const entries = new Map<string, MutableEntry>()
  for (const entry of snapshot.entries) {
    const days = new Map<number, number>()
    for (const bucket of entry.days) {
      if (bucket.day <= oldest || bucket.day > today || bucket.count <= 0) continue
      days.set(bucket.day, Math.min((days.get(bucket.day) ?? 0) + bucket.count, PALETTE_USAGE_MAX_DAILY_COUNT))
    }
    if (days.size > 0) entries.set(entry.id, { lastUsedAt: entry.lastUsedAt, days })
  }
  const current = entries.get(id) ?? { lastUsedAt: timestamp, days: new Map<number, number>() }
  current.days.set(today, Math.min((current.days.get(today) ?? 0) + 1, PALETTE_USAGE_MAX_DAILY_COUNT))
  current.lastUsedAt = timestamp
  entries.set(id, current)
  return sortedSnapshot(entries)
}

/**
 * Frecency score: daily counts with a 7-day half-life. Matches the palette
 * package's command-usage model so both layers of the palette age alike.
 * @param snapshot - current history.
 * @param id - stable Workspace ID.
 * @param now - reference time.
 */
export function paletteUsageScore(snapshot: PaletteUsageSnapshot, id: string, now = Date.now()): number {
  const entry = snapshot.entries.find(candidate => candidate.id === id)
  if (entry === undefined) return 0
  const today = Math.floor(now / PALETTE_USAGE_DAY_MS)
  let score = 0
  for (const bucket of entry.days) {
    if (bucket.day > today) continue
    const ageDays = today - bucket.day
    if (ageDays >= PALETTE_USAGE_WINDOW_DAYS) continue
    score += bucket.count * 2 ** (-ageDays / PALETTE_USAGE_HALF_LIFE_DAYS)
  }
  return score
}

/** Last successful operation timestamp, or 0 when the item has no history. */
export function paletteUsageLastUsed(snapshot: PaletteUsageSnapshot, id: string): number {
  return snapshot.entries.find(candidate => candidate.id === id)?.lastUsedAt ?? 0
}
