'use strict'
// Pilot: extract CDN TAR archives into individually readable, content-addressed blobs.
// Design: docs/migration-prep/cdn-pilot-extraction-design.md (workspace root).
// This module is pure logic over an injected `store`, so it is testable without Azure.
// It never deletes or overwrites objects, and never logs file contents.
const crypto = require('node:crypto')
const tar = require('tar-stream')

const MANIFEST = '.cdn-backup-manifest.json'
const SEGMENT = /^[A-Za-z0-9._-]{1,200}$/

const TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  pdf: 'application/pdf', svg: 'image/svg+xml', txt: 'text/plain', csv: 'text/csv',
}

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex') }

// Relative path of safe segments only: no traversal, absolute, backslash or empty segments.
function isSafeName(name) {
  if (typeof name !== 'string' || !name || name.length > 400) return false
  return name.split('/').every(s => s !== '.' && s !== '..' && SEGMENT.test(s))
}

function guessContentType(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name)
  return (m && TYPES[m[1].toLowerCase()]) || 'application/octet-stream'
}

const objectPath = sha => `objects/${sha.slice(0, 2)}/${sha}`
const key = (sha, size) => `${sha}:${size}`

/**
 * Stream one TAR through validation and ingestion. Files are uploaded as they arrive (bounded parallelism),
 * so memory stays at about `concurrency` files regardless of archive size.
 * @param {object} o
 * @param {NodeJS.ReadableStream} o.tarStream
 * @param {string} o.archiveId
 * @param {string} o.provenance           e.g. "daily:2026-11-17/612914ff"
 * @param {Map<string,{sha256,size,contentType?,lastModified?}>|null} o.expected  sidecar entries by name (null for legacy)
 * @param {Set<string>|null} o.liveKeys   "sha:size" keys already present in live; counted, not stored
 * @param {object} o.store                putObject, verifyObject, getJson, putJson, optional has(sha,size)
 * @param {number} o.concurrency          uploads in flight (default 1)
 * @param {'all'|'sample'|'none'} o.readBack  full read-back of every / every Nth / no new object (default 'all')
 * @param {(p:object)=>void} o.onProgress called about every 250 entries
 */
async function ingestArchive({ tarStream, archiveId, provenance, expected = null, liveKeys = null, store, concurrency = 1,
  readBack = 'all', sampleEvery = 20, onProgress = () => {}, now = () => new Date() }) {
  const report = {
    archiveId, provenance, startedAt: now().toISOString(), entries: 0, bytesRead: 0, bytesWritten: 0,
    inLive: 0, stored: 0, alreadyStored: 0, readBackChecked: 0, rejected: [], verifyFailures: [], missingFromArchive: 0,
    manifest: null, ok: false,
  }
  const seen = new Map() // name -> sha
  const objects = new Map() // sha:size -> {sha,size,names:Set,contentType,originalDate}
  const extract = tar.extract()
  const inflight = new Set()
  let firstError = null
  let newCount = 0
  const reject = (name, reason) => report.rejected.push({ name: String(name).slice(0, 120), reason })

  async function storeNew(o, buf) {
    try {
      const have = typeof store.has === 'function' ? await store.has(o.sha, o.size) : false
      let outcome = 'exists'
      if (!have) {
        outcome = await store.putObject({
          sha: o.sha, size: o.size, buf, contentType: o.contentType,
          metadata: { sha256: o.sha, provenance, originalmtime: o.originalDate || 'unknown' },
        })
      }
      if (outcome === 'stored') { report.stored++; report.bytesWritten += o.size } else report.alreadyStored++
      const check = readBack === 'all' || (readBack === 'sample' && outcome === 'stored' && (++newCount % sampleEvery === 0))
      if (check) { report.readBackChecked++; if (!(await store.verifyObject(o.sha, o.size))) report.verifyFailures.push(o.sha) }
    } catch (err) { firstError = firstError || err }
  }

  extract.on('entry', (header, stream, next) => {
    const chunks = []
    stream.on('data', c => chunks.push(c))
    stream.on('error', next)
    stream.on('end', async () => {
      try {
        const buf = Buffer.concat(chunks)
        const name = header.name.replace(/^\.\//, '')
        if (header.type === 'directory') return next()
        if (header.type !== 'file') { reject(name, `unsupported-type:${header.type}`); return next() }
        if (!isSafeName(name)) { reject(name, 'unsafe-name'); return next() }
        report.bytesRead += buf.length
        if (name === MANIFEST) {
          try { report.manifest = JSON.parse(buf.toString('utf8')) } catch { reject(name, 'manifest-unparseable') }
          return next()
        }
        report.entries++
        if (report.entries % 250 === 0) onProgress({ entries: report.entries, bytesRead: report.bytesRead, stored: report.stored, alreadyStored: report.alreadyStored })
        const sha = sha256(buf)
        if (expected) {
          const want = expected.get(name)
          if (!want) { reject(name, 'not-in-sidecar'); return next() }
          if (want.sha256 !== sha || want.size !== buf.length) { reject(name, 'checksum-or-size-mismatch'); return next() }
        }
        if (seen.has(name)) {
          if (seen.get(name) !== sha) reject(name, 'duplicate-name-different-bytes')
          return next()
        }
        seen.set(name, sha)
        const k = key(sha, buf.length)
        let o = objects.get(k)
        if (o) { o.names.add(name); return next() }
        o = { sha, size: buf.length, names: new Set([name]), contentType: expected?.get(name)?.contentType || guessContentType(name),
          originalDate: expected?.get(name)?.lastModified || null }
        objects.set(k, o)
        if (liveKeys && liveKeys.has(k)) { report.inLive += 1; return next() }
        const task = storeNew(o, buf).finally(() => inflight.delete(task))
        inflight.add(task)
        if (inflight.size >= concurrency) await Promise.race(inflight)
        if (firstError) return next(firstError)
        next()
      } catch (err) { next(err) }
    })
  })

  await new Promise((resolve, reject2) => {
    extract.on('finish', resolve)
    extract.on('error', reject2)
    tarStream.on('error', reject2)
    tarStream.pipe(extract)
  })
  await Promise.all(inflight)
  if (firstError) throw firstError

  if (expected) report.missingFromArchive = [...expected.keys()].filter(n => !seen.has(n)).length

  // inLive counts distinct objects; names already in live need no index here (the live backfill indexed them).
  const toIndex = [...objects.values()].filter(o => !(liveKeys && liveKeys.has(key(o.sha, o.size))))
  let ix = 0
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, async () => {
    while (ix < toIndex.length) {
      const o = toIndex[ix++]
      const existing = await store.getJson(`index/objects/${o.sha}.json`)
      const names = new Set([...(existing?.names || []), ...o.names])
      const archives = new Set([...(existing?.archives || []), archiveId])
      await store.putJson(`index/objects/${o.sha}.json`, {
        sha256: o.sha, size: o.size, contentType: existing?.contentType || o.contentType,
        originalDate: existing?.originalDate || o.originalDate || 'unknown',
        provenance: existing?.provenance || provenance, names: [...names], archives: [...archives],
      })
      for (const n of o.names) {
        const rec = (await store.getJson(`index/names/${n}.json`)) || []
        const hit = rec.find(r => r.sha256 === o.sha)
        if (!hit) rec.push({ sha256: o.sha, size: o.size, contentType: o.contentType, originalDate: o.originalDate || 'unknown', archives: [archiveId] })
        else hit.archives = [...new Set([...hit.archives, archiveId])]
        await store.putJson(`index/names/${n}.json`, rec)
      }
    }
  }))

  report.finishedAt = now().toISOString()
  report.ok = report.rejected.length === 0 && report.verifyFailures.length === 0 && report.missingFromArchive === 0
  // Archive record is written last, and only when the run passed.
  await store.putJson(`index/archives/${archiveId}.json`, { ...report, status: report.ok ? 'complete' : 'failed' })
  return report
}

/** Azure-backed store for one private container. */
class AzureStore {
  constructor(containerClient) { this.c = containerClient }
  async putObject({ sha, size, buf, contentType, metadata }) {
    const blob = this.c.getBlockBlobClient(objectPath(sha))
    try {
      await blob.uploadData(buf, {
        blobHTTPHeaders: { blobContentType: contentType, blobContentMD5: crypto.createHash('md5').update(buf).digest() },
        metadata, tier: 'Cool', conditions: { ifNoneMatch: '*' },
      })
      return 'stored'
    } catch (err) {
      if (err.statusCode !== 409 && err.statusCode !== 412) throw err
      const p = await blob.getProperties()
      if (p.contentLength !== size) throw new Error(`Existing object ${sha} has a different size`)
      return 'exists'
    }
  }
  async has(sha, size) {
    try { return (await this.c.getBlockBlobClient(objectPath(sha)).getProperties()).contentLength === size }
    catch (err) { if (err.statusCode === 404) return false; throw err }
  }
  async verifyObject(sha, size) {
    const buf = await this.c.getBlockBlobClient(objectPath(sha)).downloadToBuffer()
    return buf.length === size && sha256(buf) === sha
  }
  async getJson(path) {
    try { return JSON.parse((await this.c.getBlockBlobClient(path).downloadToBuffer()).toString('utf8')) }
    catch (err) { if (err.statusCode === 404) return null; throw err }
  }
  async putJson(path, value) {
    await this.c.getBlockBlobClient(path).uploadData(Buffer.from(JSON.stringify(value, null, 2)), {
      blobHTTPHeaders: { blobContentType: 'application/json' }, tier: 'Cool',
    })
  }
}

module.exports = { ingestArchive, AzureStore, isSafeName, guessContentType, sha256, objectPath, key, MANIFEST }
