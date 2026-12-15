'use strict'
// CLI for the CDN archive pilot. Usage:
//   node run.js p1 [--sample 200]
//   node run.js p2 --archive <blob path of retained TAR>
//   node run.js p3 --archive <blob path of legacy TAR> [--live-copy 20]
//   node run.js verify-sample [--percent 5] [--container cdn-objects]   (read-only: re-hash stored objects)
//   node run.js reconcile   (read-only: every verified-archive sidecar entry must be present in the stores)
//   node run.js legacy-backfill --archive <legacy TAR blob path> [--container cdn-objects] [--concurrency 12]
//   node run.js live-backfill [--dry-run] [--limit N] [--batch 1000] [--concurrency 16] [--container cdn-objects] [--manifest file]
//
// Environment (never printed):
//   PILOT_BACKUP_CONNECTION_STRING  connection string for the backup account (gen7fuel)
//   PILOT_LIVE_ACCOUNT              live account name (default gen7erpmedia29b24248); read via `az login`
//   PILOT_LIVE_SAS                  optional short-lived read SAS for the live container (used for server-side copy)
// Writes only to container `cdn-pilot` (PILOT_CONTAINER). Source TARs are only read.
const crypto = require('node:crypto')
const { PassThrough } = require('node:stream')
const { BlobServiceClient } = require('@azure/storage-blob')
const { AzureCliCredential } = require('@azure/identity')
const { ingestArchive, AzureStore, sha256, key, objectPath } = require('./pilot')
const { backfillLive, azureCopier } = require('./backfill')

const args = process.argv.slice(2)
const cmd = args[0]
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i > 0 ? args[i + 1] : d }

const SOURCE_CONTAINER = 'hub'
const PILOT_CONTAINER = process.env.PILOT_CONTAINER || 'cdn-pilot'
const LIVE_ACCOUNT = process.env.PILOT_LIVE_ACCOUNT || 'gen7erpmedia29b24248'

function backup() {
  if (!process.env.PILOT_BACKUP_CONNECTION_STRING) throw new Error('PILOT_BACKUP_CONNECTION_STRING not set')
  return BlobServiceClient.fromConnectionString(process.env.PILOT_BACKUP_CONNECTION_STRING)
}
function live() {
  return new BlobServiceClient(`https://${LIVE_ACCOUNT}.blob.core.windows.net`, new AzureCliCredential()).getContainerClient('hub')
}

async function liveIndex() {
  const c = live(); const out = []
  for await (const b of c.listBlobsFlat({ prefix: 'cdn/', includeMetadata: true })) {
    out.push({ name: b.name, size: b.properties.contentLength, sha: b.metadata?.sha256 || null, contentType: b.properties.contentType || null })
  }
  return out
}

async function p1() {
  const n = Number(opt('sample', 200))
  const idx = (await liveIndex()).sort((a, b) => a.size - b.size || a.name.localeCompare(b.name))
  const step = idx.length / n
  const sample = Array.from({ length: n }, (_, i) => idx[Math.min(idx.length - 1, Math.floor(i * step))])
  const c = live(); let match = 0; const bad = []; let bytes = 0
  for (const s of sample) {
    const buf = await c.getBlockBlobClient(s.name).downloadToBuffer()
    bytes += buf.length
    if (buf.length === s.size && s.sha && sha256(buf) === s.sha) match++; else bad.push({ name: s.name, reason: !s.sha ? 'no-recorded-sha' : 'mismatch' })
  }
  return { run: 'p1', liveBlobs: idx.length, sampled: sample.length, match, mismatches: bad, bytesRead: bytes, ok: bad.length === 0 }
}

async function readSidecar(src, tarPath) {
  const j = JSON.parse((await src.getBlockBlobClient(tarPath.replace(/\.tar$/, '.json')).downloadToBuffer()).toString('utf8'))
  return j
}

async function ingestFrom({ tarPath, expected, liveKeys, provenance }) {
  const src = backup().getContainerClient(SOURCE_CONTAINER)
  const blob = src.getBlockBlobClient(tarPath)
  const props = await blob.getProperties()
  const dl = await blob.download(0, undefined, { conditions: { ifMatch: props.etag } })
  const hash = crypto.createHash('sha256'); let length = 0
  const tee = new PassThrough()
  dl.readableStreamBody.on('data', c => { hash.update(c); length += c.length })
  dl.readableStreamBody.pipe(tee)
  const store = new AzureStore(backup().getContainerClient(PILOT_CONTAINER))
  const archiveId = tarPath.replace(/^cdn_backup\//, '').replace(/^(retained\/[^/]+\/)?(automated\/)?/, '').replace(/\.tar$/, '').replace(/\//g, '_')
  const report = await ingestArchive({ tarStream: tee, archiveId, provenance, expected, liveKeys, store })
  report.tar = { path: tarPath, etag: props.etag, length, sha256: hash.digest('hex') }
  return report
}

async function legacyBackfill() {
  const container = opt('container', 'cdn-objects')
  if (container === 'hub') throw new Error('Refusing to write into the source container')
  const dest = backup().getContainerClient(container)
  if ((await dest.getProperties()).blobPublicAccess) throw new Error('Destination container is not private')
  const tarPath = opt('archive')
  if (!/^cdn_backup\/cdn-\d{4}-\d{2}\.tar$/.test(tarPath || '')) throw new Error('Not a legacy monthly TAR path')
  const src = backup().getContainerClient(SOURCE_CONTAINER).getBlockBlobClient(tarPath)
  const props = await src.getProperties()
  const dl = await src.download(0, undefined, { conditions: { ifMatch: props.etag } })
  const hash = crypto.createHash('sha256'); let length = 0; const t0 = Date.now()
  const tee = new PassThrough()
  dl.readableStreamBody.on('data', c => { hash.update(c); length += c.length })
  dl.readableStreamBody.pipe(tee)
  const archiveId = tarPath.replace(/^cdn_backup\//, '').replace(/\.tar$/, '')
  const r = await ingestArchive({
    tarStream: tee, archiveId, provenance: `legacy:${archiveId}`, expected: null, liveKeys: null, store: new AzureStore(dest),
    concurrency: Number(opt('concurrency', 12)), readBack: 'sample', sampleEvery: 20,
    onProgress: p => console.error(`${archiveId}: ${p.entries} files, ${(length / 2 ** 30).toFixed(2)}/${(props.contentLength / 2 ** 30).toFixed(2)} GiB read, stored=${p.stored} existing=${p.alreadyStored}`),
  })
  const seconds = (Date.now() - t0) / 1000
  r.tar = { path: tarPath, etag: props.etag, length, sha256: hash.digest('hex'), sizeMatchesBlob: length === props.contentLength }
  r.ok = r.ok && r.tar.sizeMatchesBlob
  return { run: 'legacy-backfill', container, seconds: Math.round(seconds), mibPerSecond: Number(((length / 2 ** 20) / Math.max(seconds, 1)).toFixed(2)), ...r }
}

async function p2() {
  const tarPath = opt('archive')
  const src = backup().getContainerClient(SOURCE_CONTAINER)
  const sc = await readSidecar(src, tarPath)
  const expected = new Map(sc.files.map(f => [f.name, f]))
  const idx = await liveIndex()
  const liveKeys = opt('no-live-skip') ? null : new Set(idx.filter(b => b.sha).map(b => key(b.sha, b.size)))
  const r = await ingestFrom({ tarPath, expected, liveKeys, provenance: `daily:${tarPath.split('/').slice(-3, -1).join('/')}` })
  r.tarMatchesSidecar = r.tar.sha256 === sc.sha256 && r.tar.length === sc.size
  r.ok = r.ok && r.tarMatchesSidecar && r.entries === sc.files.length
  return { run: 'p2', expectedEntries: sc.files.length, ...r }
}

async function p3() {
  const tarPath = opt('archive')
  const idx = await liveIndex()
  const liveKeys = new Set(idx.filter(b => b.sha).map(b => key(b.sha, b.size)))
  const r = opt('skip-ingest') ? { ok: true, skippedIngest: true } : await ingestFrom({ tarPath, expected: null, liveKeys, provenance: `legacy:${tarPath.split('/').pop().replace('.tar', '')}` })
  // Server-side copy of N live objects into objects/ by checksum, to prove the production backfill path.
  const n = Number(opt('live-copy', 20)); const copy = { attempted: 0, ok: 0, failed: [] }
  if (n > 0) {
    const store = backup().getContainerClient(PILOT_CONTAINER)
    const sas = process.env.PILOT_LIVE_SAS
    const token = sas ? null : (await new AzureCliCredential().getToken('https://storage.azure.com/.default')).token
    const pick = idx.filter(b => b.sha).sort((a, b) => a.name.localeCompare(b.name)).filter((_, i) => i % Math.max(1, Math.floor(idx.length / n)) === 0).slice(0, n)
    for (const b of pick) {
      copy.attempted++
      try {
        const dst = store.getBlockBlobClient(objectPath(b.sha))
        try { await dst.syncUploadFromURL(`https://${LIVE_ACCOUNT}.blob.core.windows.net/hub/${encodeURI(b.name)}${sas ? '?' + sas : ''}`, { ...(token ? { copySourceAuthorization: `Bearer ${token}` } : {}), conditions: { ifNoneMatch: '*' }, tier: 'Cool', metadata: { sha256: b.sha, provenance: 'live-copy-test' } }) }
        catch (e) { if (e.statusCode !== 409 && e.statusCode !== 412) throw e }
        const back = await dst.downloadToBuffer()
        if (back.length === b.size && sha256(back) === b.sha) copy.ok++; else copy.failed.push({ name: b.name, reason: 'readback-mismatch' })
      } catch (e) { copy.failed.push({ name: b.name, reason: String(e.code || e.statusCode || e.message).slice(0, 80) }) }
    }
  }
  r.ok = r.ok && copy.failed.length === 0
  return { run: 'p3', liveCopyTest: copy, ...r }
}

async function liveBackfill() {
  const container = opt('container', 'cdn-objects')
  if (container === 'hub') throw new Error('Refusing to write into the source container')
  const dest = backup().getContainerClient(container)
  const props = await dest.getProperties()
  if (props.blobPublicAccess) throw new Error('Destination container is not private')
  const entries = await liveIndex()
  if (opt('manifest')) require('node:fs').writeFileSync(opt('manifest'), JSON.stringify(entries.map(e => ({ name: e.name, size: e.size, sha: e.sha })), null, 1))
  const dryRun = args.includes('--dry-run')
  const sas = process.env.PILOT_LIVE_SAS
  if (!dryRun && !sas) throw new Error('PILOT_LIVE_SAS not set')
  const expiry = sas && /(?:^|&)se=([^&]+)/.exec(sas)
  const deadline = expiry ? Date.parse(decodeURIComponent(expiry[1])) : null
  const store = new AzureStore(dest)
  const copier = azureCopier({ destContainer: dest, liveBase: `https://${LIVE_ACCOUNT}.blob.core.windows.net/hub`, sas })
  const r = await backfillLive({ entries, copier, store, dryRun, deadline,
    limit: Number(opt('limit', Infinity)), batchSize: Number(opt('batch', 1000)), concurrency: Number(opt('concurrency', 16)),
    onBatch: b => console.error(`batch ${b.done}/${b.of} copied=${b.copied} existing=${b.alreadyStored} failed=${b.failed}`) })
  return { run: 'live-backfill', container, ...r, noSha: r.noSha.length }
}

async function verifySample() {
  const dest = backup().getContainerClient(opt('container', 'cdn-objects'))
  const percent = Number(opt('percent', 5))
  const byKey = new Map()
  for (const e of await liveIndex()) if (e.sha) byKey.set(key(e.sha, e.size), e)
  const objs = [...byKey.values()].sort((a, b) => a.sha.localeCompare(b.sha))
  const n = Math.max(1, Math.round(objs.length * percent / 100)); const step = objs.length / n
  const sample = Array.from({ length: n }, (_, i) => objs[Math.floor(i * step)])
  const bad = []; let bytes = 0, i = 0
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (i < sample.length) {
      const o = sample[i++]
      try {
        const buf = await dest.getBlockBlobClient(objectPath(o.sha)).downloadToBuffer(); bytes += buf.length
        if (buf.length !== o.size || sha256(buf) !== o.sha) bad.push({ sha: o.sha, reason: 'mismatch' })
      } catch (e) { bad.push({ sha: o.sha, reason: String(e.statusCode || e.code || e.message).slice(0, 60) }) }
    }
  }))
  return { run: 'verify-sample', distinctObjects: objs.length, sampled: sample.length, bytesRead: bytes, mismatches: bad, ok: bad.length === 0 }
}

async function reconcile() {
  const svc = backup()
  const stored = new Set()
  for (const name of [opt('container', 'cdn-objects'), PILOT_CONTAINER]) {
    for await (const b of svc.getContainerClient(name).listBlobsFlat({ prefix: 'objects/' })) {
      const sha = b.name.split('/').pop()
      if (/^[0-9a-f]{64}$/.test(sha) ) stored.add(key(sha, b.properties.contentLength))
    }
  }
  const src = svc.getContainerClient(SOURCE_CONTAINER)
  const archives = []; let totalEntries = 0; const missingKeys = new Map()
  for await (const b of src.listBlobsFlat({ prefix: 'cdn_backup/automated/' })) {
    if (!/\/(daily|monthly)\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]+\/cdn-\d{4}-\d{2}\.json$/.test(b.name)) continue
    const j = JSON.parse((await src.getBlockBlobClient(b.name).downloadToBuffer()).toString('utf8'))
    let miss = 0
    for (const f of j.files) { totalEntries++; const k = key(f.sha256, f.size); if (!stored.has(k)) { miss++; if (!missingKeys.has(k)) missingKeys.set(k, f.name) } }
    archives.push({ archive: b.name.replace('cdn_backup/automated/', '').replace(/\.json$/, ''), entries: j.files.length, missing: miss })
  }
  const withMissing = archives.filter(a => a.missing)
  return { run: 'reconcile', storedObjects: stored.size, archives: archives.length, entries: totalEntries,
    fullyCovered: archives.length - withMissing.length, archivesWithMissing: withMissing,
    uniqueMissing: missingKeys.size, missingNames: [...missingKeys.values()].slice(0, 25), ok: missingKeys.size === 0 }
}

;(async () => {
  const fn = { p1, p2, p3, 'live-backfill': liveBackfill, 'verify-sample': verifySample, reconcile, 'legacy-backfill': legacyBackfill }[cmd]
  if (!fn) { console.error('usage: node run.js p1|p2|p3 ...'); process.exit(2) }
  const out = await fn()
  // Report holds counts, names, hashes and byte totals only.
  console.log(JSON.stringify(out, (k, v) => (k === 'buf' ? undefined : v), 2))
  process.exit(out.ok ? 0 : 1)
})().catch(err => { console.error('FAILED:', err.code || err.statusCode || '', String(err.message).split('\n')[0].slice(0, 200)); process.exit(3) })
