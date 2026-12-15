const tar = require('tar-stream')
const { Readable } = require('node:stream')
const { ingestArchive, isSafeName, sha256, key, MANIFEST } = require('./pilot')

function memoryStore() {
  const objects = new Map(); const json = new Map(); const calls = { put: 0 }
  return {
    objects, json, calls,
    async putObject({ sha, size, buf }) {
      calls.put++
      if (objects.has(sha)) return 'exists'
      objects.set(sha, Buffer.from(buf)); return 'stored'
    },
    async verifyObject(sha, size) { const b = objects.get(sha); return !!b && b.length === size && sha256(b) === sha },
    async getJson(p) { return json.has(p) ? JSON.parse(json.get(p)) : null },
    async putJson(p, v) { json.set(p, JSON.stringify(v)) },
  }
}

// entries: [{name, body, type?, linkname?}]
async function makeTar(entries) {
  const pack = tar.pack()
  for (const e of entries) {
    pack.entry({ name: e.name, type: e.type || 'file', linkname: e.linkname, size: e.type && e.type !== 'file' ? 0 : Buffer.byteLength(e.body ?? '') }, e.type && e.type !== 'file' ? undefined : e.body ?? '')
  }
  pack.finalize()
  const chunks = []
  for await (const c of pack) chunks.push(c)
  return Readable.from([Buffer.concat(chunks)])
}
const sidecar = files => new Map(files.map(f => [f.name, { sha256: sha256(Buffer.from(f.body)), size: Buffer.byteLength(f.body), contentType: 'image/jpeg', lastModified: '2026-11-16T00:00:00Z' }]))

describe('isSafeName', () => {
  it('accepts flat and nested safe names, including dotfiles', () => {
    for (const n of ['a.jpg', '9e92-10.png', '.keep', 'x/y/.keep']) expect(isSafeName(n)).toBe(true)
  })
  it('rejects traversal, absolute, backslash, empty segments and junk', () => {
    for (const n of ['../a', 'a/../b', '/etc/passwd', 'a\\b', 'a//b', '', '.', '..', 'a b', 'x\u0000y', 5, null]) expect(isSafeName(n)).toBe(false)
  })
})

describe('ingestArchive', () => {
  const files = [{ name: 'a.jpg', body: 'AAA' }, { name: 'b.png', body: 'BBBB' }]
  const base = { archiveId: 'daily-1', provenance: 'daily:test' }

  it('stores every member, verifies read-back, writes indexes and the archive record last', async () => {
    const store = memoryStore()
    const r = await ingestArchive({ ...base, tarStream: await makeTar(files), expected: sidecar(files), store })
    expect(r).toMatchObject({ ok: true, entries: 2, stored: 2, inLive: 0, rejected: [], verifyFailures: [], missingFromArchive: 0 })
    expect(store.objects.size).toBe(2)
    expect((await store.getJson('index/objects/' + sha256(Buffer.from('AAA')) + '.json')).names).toEqual(['a.jpg'])
    expect((await store.getJson('index/names/a.jpg.json'))[0].sha256).toBe(sha256(Buffer.from('AAA')))
    expect((await store.getJson('index/archives/daily-1.json')).status).toBe('complete')
  })

  it('is idempotent: a rerun stores nothing new', async () => {
    const store = memoryStore()
    await ingestArchive({ ...base, tarStream: await makeTar(files), expected: sidecar(files), store })
    const r = await ingestArchive({ ...base, tarStream: await makeTar(files), expected: sidecar(files), store })
    expect(r).toMatchObject({ ok: true, stored: 0, alreadyStored: 2, bytesWritten: 0 })
    expect(store.objects.size).toBe(2)
  })

  it('counts members already in live without storing them', async () => {
    const store = memoryStore()
    const liveKeys = new Set([key(sha256(Buffer.from('AAA')), 3)])
    const r = await ingestArchive({ ...base, tarStream: await makeTar(files), expected: sidecar(files), liveKeys, store })
    expect(r).toMatchObject({ ok: true, inLive: 1, stored: 1 })
    expect(store.objects.size).toBe(1)
  })

  it('dedupes identical bytes under two names into one object with two names', async () => {
    const store = memoryStore()
    const twin = [{ name: 'a.jpg', body: 'SAME' }, { name: 'c.jpg', body: 'SAME' }]
    const r = await ingestArchive({ ...base, tarStream: await makeTar(twin), expected: sidecar(twin), store })
    expect(r).toMatchObject({ ok: true, stored: 1 })
    expect((await store.getJson('index/objects/' + sha256(Buffer.from('SAME')) + '.json')).names.sort()).toEqual(['a.jpg', 'c.jpg'])
  })

  it('rejects unsafe names, symlinks, and hard links, and marks the archive failed', async () => {
    const store = memoryStore()
    const tarStream = await makeTar([
      { name: 'a.jpg', body: 'AAA' }, { name: '../evil.jpg', body: 'x' },
      { name: 'link', type: 'symlink', linkname: '/etc/passwd' }, { name: 'hard', type: 'link', linkname: 'a.jpg' },
    ])
    const r = await ingestArchive({ ...base, tarStream, expected: null, store })
    expect(r.ok).toBe(false)
    expect(r.rejected.map(x => x.reason).sort()).toEqual(['unsafe-name', 'unsupported-type:link', 'unsupported-type:symlink'])
    expect((await store.getJson('index/archives/daily-1.json')).status).toBe('failed')
  })

  it('rejects a member whose bytes differ from the sidecar checksum', async () => {
    const store = memoryStore()
    const bad = sidecar([{ name: 'a.jpg', body: 'DIFFERENT' }])
    const r = await ingestArchive({ ...base, tarStream: await makeTar([{ name: 'a.jpg', body: 'AAA' }]), expected: bad, store })
    expect(r.ok).toBe(false)
    expect(r.rejected).toEqual([{ name: 'a.jpg', reason: 'checksum-or-size-mismatch' }])
    expect(store.objects.size).toBe(0)
  })

  it('rejects members the sidecar does not list and reports sidecar entries missing from the TAR', async () => {
    const store = memoryStore()
    const r = await ingestArchive({ ...base, tarStream: await makeTar([{ name: 'z.jpg', body: 'Z' }]), expected: sidecar(files), store })
    expect(r.ok).toBe(false)
    expect(r.rejected[0].reason).toBe('not-in-sidecar')
    expect(r.missingFromArchive).toBe(2)
  })

  it('rejects a duplicate name carrying different bytes', async () => {
    const store = memoryStore()
    const r = await ingestArchive({ ...base, tarStream: await makeTar([{ name: 'a.jpg', body: 'ONE' }, { name: 'a.jpg', body: 'TWO' }]), store })
    expect(r.rejected).toEqual([{ name: 'a.jpg', reason: 'duplicate-name-different-bytes' }])
    expect(r.ok).toBe(false)
  })

  it('reads the manifest but never stores it', async () => {
    const store = memoryStore()
    const r = await ingestArchive({ ...base, tarStream: await makeTar([{ name: MANIFEST, body: '{"month":"2026-11"}' }, ...files]), expected: sidecar(files), store })
    expect(r).toMatchObject({ ok: true, entries: 2, manifest: { month: '2026-11' } })
    expect(store.objects.size).toBe(2)
  })

  it('flags a failed read-back verification', async () => {
    const store = memoryStore(); store.verifyObject = async () => false
    const r = await ingestArchive({ ...base, tarStream: await makeTar(files), expected: sidecar(files), store })
    expect(r.ok).toBe(false)
    expect(r.verifyFailures).toHaveLength(2)
  })

  describe('streaming mode', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ name: `f${i}.jpg`, body: `body-${i}` }))

    it('uploads with bounded parallelism and ends with the same result as serial mode', async () => {
      const store = memoryStore(); let active = 0, peak = 0
      const put = store.putObject.bind(store)
      store.putObject = async a => { active++; peak = Math.max(peak, active); await new Promise(r => setTimeout(r, 5)); const r = await put(a); active--; return r }
      const r = await ingestArchive({ ...base, tarStream: await makeTar(many), store, concurrency: 4 })
      expect(r).toMatchObject({ ok: true, stored: 12, entries: 12 })
      expect(peak).toBeGreaterThan(1)
      expect(peak).toBeLessThanOrEqual(4)
      expect(store.objects.size).toBe(12)
    })

    it('skips the upload when the store already has the object', async () => {
      const store = memoryStore(); store.has = async sha => store.objects.has(sha)
      await ingestArchive({ ...base, tarStream: await makeTar(many), store })
      store.calls.put = 0
      const r = await ingestArchive({ ...base, tarStream: await makeTar(many), store })
      expect(r).toMatchObject({ ok: true, stored: 0, alreadyStored: 12 })
      expect(store.calls.put).toBe(0)
    })

    it('read-back sampling checks a fraction of new objects, none, or all', async () => {
      const run = async readBack => ingestArchive({ ...base, tarStream: await makeTar(many), store: memoryStore(), readBack, sampleEvery: 4 })
      expect((await run('sample')).readBackChecked).toBe(3)
      expect((await run('none')).readBackChecked).toBe(0)
      expect((await run('all')).readBackChecked).toBe(12)
    })

    it('propagates a storage error instead of reporting success', async () => {
      const store = memoryStore(); store.putObject = async () => { throw new Error('boom') }
      await expect(ingestArchive({ ...base, tarStream: await makeTar(many), store, concurrency: 3 })).rejects.toThrow('boom')
    })
  })
})
