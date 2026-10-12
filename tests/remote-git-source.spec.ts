/**
 * Unit spec of the remote-marker fetch layer (src/client/remote-git.ts
 * createRemoteGitSource): the same-origin GET against
 * /dsh-remote/git-workspace, the per-path memo + TTL + refresh bypass, and
 * the silent-degrade posture — every failure (HTTP 500/501, non-mirror,
 * isRepo:false, malformed body, network error) resolves to "no marker",
 * never rejects, never blocks the browser.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RemoteGitMarker } from '../src/shared/git.ts'
import { createRemoteGitSource, type RemoteGitSource } from '../src/client/remote-git.ts'

interface StubResponse {
  ok: boolean
  status: number
  body: unknown
}

type StubFetch = ReturnType<typeof vi.fn>

/** A fake `fetch` answering every call from a queue (or a fixed response). */
function stubFetch(...responses: StubResponse[]): StubFetch {
  const fetcher = vi.fn(async (input: string) => {
    const response = responses.length === 1 ? responses[0]! : responses.shift()!
    return {
      ok: response.ok,
      status: response.status,
      json: async () => response.body,
    }
  })
  return fetcher
}

const REMOTE_PATH = '/Users/u/.dsh/remote-workspaces/1.2.3.4-root-22/acme'

function repoMarker(overrides: Partial<RemoteGitMarker> = {}): RemoteGitMarker {
  return {
    isRepo: true,
    branch: 'dev',
    dirty: 3,
    staged: 1,
    ahead: 2,
    behind: 0,
    upstream: 'origin/dev',
    root: '/srv/acme',
    remotePath: '/srv/acme',
    machine: { id: 'm1', name: 'dev', host: '1.2.3.4', port: 22, username: 'root' },
    mirrorDir: REMOTE_PATH,
    at: 1234,
    ...overrides,
  }
}

const okResponse = (marker: RemoteGitMarker | null) => ({ ok: true, status: 200, body: { ok: true, marker } })

describe('createRemoteGitSource — fetch contract', () => {
  it.each([false, true])('stops a superseded sequential batch (refresh=%s)', async hard => {
    let resolve!: (value: { ok: boolean; status: number; json(): Promise<unknown> }) => void
    const fetcher = vi.fn(() => new Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>(r => { resolve = r }))
    const source = createRemoteGitSource(fetcher)
    const request = new AbortController()
    const pending = hard
      ? source.refresh([REMOTE_PATH, '/remote/removed'], request.signal)
      : source.fetchMarkers([REMOTE_PATH, '/remote/removed'], request.signal)
    request.abort()
    resolve({ ok: true, status: 200, json: async () => ({ ok: true, marker: repoMarker() }) })
    expect((await pending).size).toBe(0)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('does not start an already cancelled batch', async () => {
    const fetcher = stubFetch(okResponse(null))
    const source = createRemoteGitSource(fetcher as never)
    const request = new AbortController()
    request.abort()
    expect((await source.fetchMarkers([REMOTE_PATH], request.signal)).size).toBe(0)
    expect(fetcher).not.toHaveBeenCalled()
  })

  afterEach(() => vi.unstubAllGlobals())

  it.each(['dsh-app:', 'http:', 'https:'])('uses the %s carrier for fetch and refresh', async (protocol) => {
    vi.stubGlobal('window', { location: { protocol } })
    const fetcher = stubFetch(okResponse(repoMarker()))
    const source = createRemoteGitSource(fetcher as never)
    const prefix = protocol === 'dsh-app:' ? '/api' : ''
    const endpoint = `${prefix}/dsh-remote/git-workspace?local=${encodeURIComponent(REMOTE_PATH)}`

    expect((await source.fetchMarkers([REMOTE_PATH])).get(REMOTE_PATH)?.branch).toBe('dev')
    expect((await source.refresh([REMOTE_PATH])).get(REMOTE_PATH)?.branch).toBe('dev')
    expect(fetcher.mock.calls.map(call => call[0])).toEqual([endpoint, `${endpoint}&refresh=1`])
  })

  it('GETs the same-origin endpoint with the local mirror path and returns the repo marker', async () => {
    const fetcher = stubFetch(okResponse(repoMarker()))
    const source = createRemoteGitSource(fetcher as never, { ttlMs: 0 })
    const markers = await source.fetchMarkers([REMOTE_PATH])
    expect(fetcher).toHaveBeenCalledTimes(1)
    const url = String(fetcher.mock.calls[0]![0])
    expect(url).toMatch(/^\/dsh-remote\/git-workspace\?/)
    expect(url).toContain('local=' + encodeURIComponent(REMOTE_PATH))
    expect(markers.get(REMOTE_PATH)?.branch).toBe('dev')
    expect(markers.get(REMOTE_PATH)?.dirty).toBe(3)
  })

  it('normalizes the path (duplicate slashes / trailing slash) for URL and keys', async () => {
    const fetcher = stubFetch(okResponse(repoMarker()))
    const source = createRemoteGitSource(fetcher as never, { ttlMs: 0 })
    const markers = await source.fetchMarkers([`${REMOTE_PATH}//`, `${REMOTE_PATH}`])
    // one fetch: the two raws normalize to one key
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(markers.get(REMOTE_PATH)?.branch).toBe('dev')
  })

  it('preserves confirmed local and remote non-repo identity separately', async () => {
    const fetcher = stubFetch(
      okResponse(null),
      { ok: true, status: 200, body: { mode: 'local', remotePath: '', mirrorDir: null } },
      okResponse({ isRepo: false, root: '', remotePath: '/srv/acme', machine: null, mirrorDir: null, at: 1 }),
    )
    const source = createRemoteGitSource(fetcher as never, { ttlMs: 0 })
    expect(await source.fetchMarkers([REMOTE_PATH])).toEqual(new Map([[REMOTE_PATH, null]]))
    expect((await source.fetchMarkers([`${REMOTE_PATH}/sub`])).get(`${REMOTE_PATH}/sub`)).toMatchObject({
      isRepo: false, remotePath: '/srv/acme',
    })
  })

  it.each([500, 200])('resolves carrier identity when git fails or omits host (HTTP %s)', async status => {
    const fetcher = stubFetch(
      status === 500 ? { ok: false, status, body: {} } : {
        ok: true, status, body: { ok: true, marker: { ...repoMarker(), machine: { id: 'tunnel-machine', name: 'server', port: 22, username: 'dev' } } },
      },
      { ok: true, status: 200, body: {
        mode: 'remote', remotePath: '/home/dev/project', mirrorDir: REMOTE_PATH,
        machineId: 'tunnel-machine', transport: 'ssh', schemaVersion: 3,
        connectorTargetIdentity: 'devtunnel:cluster/tunnel:22', username: 'dev',
      } },
    )
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const marker = (await createRemoteGitSource(fetcher as never).fetchMarkers([REMOTE_PATH])).get(REMOTE_PATH)
    expect(marker).toMatchObject({ identityOnly: true, remotePath: '/home/dev/project', machine: {
      id: 'tunnel-machine', connectionLabel: 'devtunnel:cluster/tunnel:22',
    } })
    warn.mockRestore()
  })

  it('never classifies failed identity resolution as local', async () => {
    for (const response of [
      { ok: false, status: 500, body: {} },
      { ok: true, status: 200, body: {} },
    ]) {
      const fetcher = stubFetch(okResponse(null), response)
      const source = createRemoteGitSource(fetcher as never)
      expect(await source.fetchMarkers([REMOTE_PATH])).toEqual(new Map())
      expect(fetcher.mock.calls[1]?.[0]).toContain('/resolve-mirror?local=')
    }
  })

  it('degrades on HTTP 500/501 (credential / registry) without fetching a marker', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fetcher = stubFetch(
      { ok: false, status: 500, body: { ok: false, error: 'no credentials', credential: true } },
      { ok: false, status: 501, body: { ok: false, error: 'machine not saved' } },
    )
    const source = createRemoteGitSource(fetcher as never, { ttlMs: 0 })
    expect(await source.fetchMarkers([REMOTE_PATH])).toEqual(new Map())
    expect(await source.fetchMarkers([`${REMOTE_PATH}/x`])).toEqual(new Map())
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })

  it('degrades on malformed bodies (non-JSON, shape mismatch, ok:false)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fetcher = stubFetch(
      { ok: true, status: 200, body: 'not json' },
      { ok: true, status: 200, body: { ok: true, marker: { nope: 1 } } },
      { ok: true, status: 200, body: { ok: false, error: 'x' } },
    )
    const source = createRemoteGitSource(fetcher as never, { ttlMs: 0 })
    for (const path of [REMOTE_PATH, `${REMOTE_PATH}/a`, `${REMOTE_PATH}/b`]) {
      expect(await source.fetchMarkers([path])).toEqual(new Map())
    }
    expect(warn).toHaveBeenCalledTimes(3)
    warn.mockRestore()
  })

  it('degrades when fetch rejects (offline) — never rejects the caller', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fetcher = vi.fn(async () => { throw new Error('network down') })
    const source = createRemoteGitSource(fetcher as never, { ttlMs: 0 })
    await expect(source.fetchMarkers([REMOTE_PATH])).resolves.toEqual(new Map())
    warn.mockRestore()
  })
})

describe('createRemoteGitSource — memo, TTL, refresh', () => {
  it('memoizes within the TTL (one fetch per path) and re-fetches after expiry', async () => {
    const fetcher = stubFetch(okResponse(repoMarker()))
    const source = createRemoteGitSource(fetcher as never, { ttlMs: 1000 })
    await source.fetchMarkers([REMOTE_PATH])
    await source.fetchMarkers([REMOTE_PATH])
    expect(fetcher).toHaveBeenCalledTimes(1)
    await new Promise(resolve => setTimeout(resolve, 1050))
    await source.fetchMarkers([REMOTE_PATH])
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('refresh bypasses the memo AND sends ?refresh=1', async () => {
    const fetcher = stubFetch(okResponse(repoMarker()), okResponse(repoMarker({ branch: 'hotfix' })))
    const source = createRemoteGitSource(fetcher as never, { ttlMs: 60_000 })
    const first = await source.fetchMarkers([REMOTE_PATH])
    const second = await source.refresh([REMOTE_PATH])
    expect(first.get(REMOTE_PATH)?.branch).toBe('dev')
    expect(second.get(REMOTE_PATH)?.branch).toBe('hotfix')
    expect(fetcher).toHaveBeenCalledTimes(2)
    const urls = fetcher.mock.calls.map(call => String(call[0]))
    expect(urls[1]).toContain('refresh=1')
    expect(urls[0]).not.toContain('refresh=1')
  })

  it('empty path lists never fetch; garbage paths degrade via the server (never throw)', async () => {
    const fetcher = stubFetch(okResponse(repoMarker()))
    const source = createRemoteGitSource(fetcher as never)
    expect(await source.fetchMarkers([])).toEqual(new Map())
    expect(fetcher).not.toHaveBeenCalled()
    // Whitespace-only input is not a path the endpoint owns — the server's
    // call is attempted and its verdict (here: a marker for any path) comes
    // back; the layer itself never rejects.
    const weird = await source.fetchMarkers(['   '])
    expect(weird.size).toBe(1)
  })

  it('keeps the response map independent between calls (shared memo, fresh map)', async () => {
    const fetcher = stubFetch(okResponse(repoMarker()))
    const source: RemoteGitSource = createRemoteGitSource(fetcher as never, { ttlMs: 60_000 })
    const first = await source.fetchMarkers([REMOTE_PATH])
    const second = await source.fetchMarkers([REMOTE_PATH])
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(first).not.toBe(second)
    expect(first.get(REMOTE_PATH)).toEqual(second.get(REMOTE_PATH))
  })
})


describe('unavailable probe recovery', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })
  const identity = { ok: true, status: 200, body: {
    mode: 'remote', remotePath: '/srv/acme', mirrorDir: REMOTE_PATH,
    machineId: 'm1', host: '1.2.3.4', username: 'root', port: 22,
  } }
  it('times out a hung shared transport instead of pausing forever', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fetcher = vi.fn(() => new Promise<never>(() => {}))
    const source = createRemoteGitSource(fetcher)
    const pending = source.fetchMarkers([REMOTE_PATH])
    await vi.advanceTimersByTimeAsync(15_000)
    expect(await pending).toEqual(new Map())
    expect(source.getRetryDelay!([REMOTE_PATH])).toBe(30_000)
    expect(fetcher.mock.calls).toHaveLength(1)
  })
  it('pauses explicit unavailable responses across TTL/focus calls and recovers after deadline', async () => {
    vi.useFakeTimers()
    const fetcher = stubFetch({ ok: true, status: 200, body: {
      ok: true, marker: null, probe: { state: 'unavailable', reason: 'tunnel_unavailable', retryAfterMs: 60_000 },
    } }, identity, okResponse(repoMarker()))
    const source = createRemoteGitSource(fetcher as never)
    expect((await source.fetchMarkers([REMOTE_PATH])).get(REMOTE_PATH)).toMatchObject({ identityOnly: true })
    expect(source.getRetryDelay!([REMOTE_PATH])).toBe(60_000)
    vi.advanceTimersByTime(10_000)
    await source.fetchMarkers([REMOTE_PATH])
    expect(fetcher).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(50_000)
    expect((await source.fetchMarkers([REMOTE_PATH])).get(REMOTE_PATH)?.branch).toBe('dev')
    expect(source.getRetryDelay!([REMOTE_PATH])).toBeUndefined()
  })
  it.each([500, 501])('backs off legacy HTTP %s exponentially, caps retries, warns once, allows manual retry', async status => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fetcher = vi.fn(async (url: string) => ({ ok: url.includes('resolve-mirror'), status,
      json: async () => identity.body }))
    const source = createRemoteGitSource(fetcher)
    await source.fetchMarkers([REMOTE_PATH])
    vi.advanceTimersByTime(5001)
    await source.fetchMarkers([REMOTE_PATH])
    expect(fetcher).toHaveBeenCalledTimes(2)
    await source.refresh([REMOTE_PATH])
    expect(source.getRetryDelay!([REMOTE_PATH])).toBe(60_000)
    for (let i = 0; i < 8; i++) await source.refresh([REMOTE_PATH])
    expect(source.getRetryDelay!([REMOTE_PATH])).toBe(300_000)
    expect(warn).toHaveBeenCalledTimes(1)
  })
  it('deduplicates hard/soft concurrent requests even after TTL elapsed, starts TTL on completion', async () => {
    vi.useFakeTimers()
    let resolve!: (response: { ok: boolean; status: number; json(): Promise<unknown> }) => void
    const fetcher = vi.fn(() => new Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>(r => { resolve = r }))
    const source = createRemoteGitSource(fetcher)
    const first = source.fetchMarkers([REMOTE_PATH])
    vi.advanceTimersByTime(10_000)
    const second = source.refresh([REMOTE_PATH])
    expect(fetcher).toHaveBeenCalledTimes(1)
    resolve({ ok: true, status: 200, json: async () => ({ ok: true, marker: repoMarker() }) })
    await Promise.all([first, second])
    await source.fetchMarkers([REMOTE_PATH])
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('host reset clears pause and notifies subscribers without starting a carrier', async () => {
    const fetcher = stubFetch({ ok: true, status: 200, body: {
      ok: true, marker: null, probe: { state: 'unavailable', reason: 'offline', retryAfterMs: 1 },
    } }, identity, okResponse(repoMarker()))
    const source = createRemoteGitSource(fetcher as never)
    await source.fetchMarkers([REMOTE_PATH])
    const listener = vi.fn()
    const dispose = source.subscribeRecovery!(listener)
    source.resetUnavailable!()
    expect(listener).toHaveBeenCalledOnce()
    expect((await source.fetchMarkers([REMOTE_PATH])).get(REMOTE_PATH)?.branch).toBe('dev')
    dispose()
    source.resetUnavailable!()
    expect(listener).toHaveBeenCalledOnce()
  })
})
