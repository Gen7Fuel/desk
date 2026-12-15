const { planLive, backfillLive } = require('./backfill')

const sha = c => c.repeat(64)
const entry = (name, c, size = 10) => ({ name: `cdn/${name}`, size, sha: sha(c), contentType: 'image/jpeg' })

function fakes({ existing = new Set(), failOn = new Set(), verifyBad = new Set(), transient = {} } = {}) {
  const stored = new Set(existing); const json = new Map(); const calls = { copy: 0 }
  return {
    stored, json, calls,
    copier: {
      async copy(o) {
        calls.copy++
        if (transient[o.sha] > 0) { transient[o.sha]--; const e = new Error('busy'); e.statusCode = 503; throw e }
        if (failOn.has(o.sha)) { const e = new Error('nope'); e.statusCode = 403; throw e }
        if (stored.has(o.sha)) return 'exists'
        stored.add(o.sha); return 'copied'
      },
      async verify(o) { return !verifyBad.has(o.sha) },
    },
    store: {
      async getJson(p) { return json.has(p) ? JSON.parse(json.get(p)) : null },
      async putJson(p, v) { json.set(p, JSON.stringify(v)) },
    },
  }
}
const run = (entries, f, extra = {}) => backfillLive({ entries, copier: f.copier, store: f.store, sleep: async () => {}, ...extra })

describe('planLive', () => {
  it('groups identical bytes under several names and reports entries without a sha', () => {
    const p = planLive([entry('b.jpg', 'a'), entry('a.jpg', 'a'), entry('c.jpg', 'b', 5), { name: 'cdn/d.jpg', size: 1, sha: null }])
    expect(p.objects).toHaveLength(2)
    expect(p.objects[0].names).toEqual(['a.jpg', 'b.jpg'])
    expect(p.noSha).toEqual(['cdn/d.jpg'])
    expect(p.bytes).toBe(15)
  })
  it('flags the same sha recorded with two sizes', () => {
    expect(planLive([entry('a.jpg', 'a', 1), entry('b.jpg', 'a', 2)]).conflicts).toEqual([sha('a')])
  })
})

describe('backfillLive', () => {
  const entries = [entry('a.jpg', 'a'), entry('b.jpg', 'b'), entry('c.jpg', 'c'), entry('twin.jpg', 'a')]

  it('dry run plans without calling the copier', async () => {
    const f = fakes()
    const r = await run(entries, f, { dryRun: true })
    expect(r).toMatchObject({ dryRun: true, objects: 3, copied: 0, ok: true })
    expect(f.calls.copy).toBe(0)
  })

  it('copies, verifies and indexes every object with all its names', async () => {
    const f = fakes()
    const r = await run(entries, f)
    expect(r).toMatchObject({ ok: true, copied: 3, alreadyStored: 0, indexed: 3, remaining: 0 })
    expect(JSON.parse(f.json.get(`index/objects/${sha('a')}.json`)).names).toEqual(['a.jpg', 'twin.jpg'])
    expect(JSON.parse(f.json.get('index/names/twin.jpg.json'))[0].sha256).toBe(sha('a'))
  })

  it('is idempotent: a rerun copies nothing', async () => {
    const f = fakes()
    await run(entries, f)
    const r = await run(entries, f)
    expect(r).toMatchObject({ ok: true, copied: 0, alreadyStored: 3 })
  })

  it('canary limit processes only the first N objects', async () => {
    const f = fakes()
    const r = await run(entries, f, { limit: 1 })
    expect(r.copied).toBe(1)
    expect(f.stored.size).toBe(1)
  })

  it('stops after the batch with a failure and does not start later batches', async () => {
    const many = Array.from({ length: 6 }, (_, i) => entry(`f${i}.jpg`, 'abcdef'[i]))
    const f = fakes({ failOn: new Set([sha('a')]) })
    const r = await run(many, f, { batchSize: 2, concurrency: 1 })
    expect(r.ok).toBe(false)
    expect(r.failed).toEqual([{ sha: sha('a'), reason: '403' }])
    expect(f.calls.copy).toBeLessThan(6)
  })

  it('reports a verify failure and does not index that object', async () => {
    const f = fakes({ verifyBad: new Set([sha('b')]) })
    const r = await run(entries, f, { concurrency: 1 })
    expect(r.ok).toBe(false)
    expect(r.verifyFailures).toEqual([sha('b')])
    expect(f.json.has(`index/objects/${sha('b')}.json`)).toBe(false)
  })

  it('retries transient 503s and then succeeds', async () => {
    const f = fakes({ transient: { [sha('a')]: 2 } })
    const r = await run(entries, f)
    expect(r.ok).toBe(true)
  })

  it('stops cleanly before the SAS expires and reports what remains', async () => {
    const f = fakes()
    const r = await run(entries, f, { deadline: 1000, now: () => 900, safetyMs: 500 })
    expect(r).toMatchObject({ stoppedEarly: true, ok: false, copied: 0, remaining: 3 })
  })

  it('refuses to copy when one sha is recorded with two sizes', async () => {
    const f = fakes()
    const r = await run([entry('a.jpg', 'a', 1), entry('b.jpg', 'a', 2)], f)
    expect(r.ok).toBe(false)
    expect(f.calls.copy).toBe(0)
  })

  it('does not report ok when entries have no sha', async () => {
    const f = fakes()
    const r = await run([...entries, { name: 'cdn/x.jpg', size: 1, sha: null }], f)
    expect(r.copied).toBe(3)
    expect(r.ok).toBe(false)
  })
})
