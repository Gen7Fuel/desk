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
 * Stream one TAR through validation and ingestion.
 * @param {object} o
 * @param {NodeJS.ReadableStream} o.tarStream
 * @param {string} o.archiveId
 * @param {string} o.provenance           e.g. "daily:2026-11-17/612914ff"
 * @param {Map<string,{sha256,size,contentType?,lastModified?}>|null} o.expected  sidecar entries by name (null for legacy)
 * @param {Set<string>|null} o.liveKeys   "sha:size" keys already present in the live CDN; those are counted, not stored
 * @param {object} o.store
 */
async function ingestArchive({ tarStream, archiveId, provenance, expected = null, liveKeys = null, store, now = () => new Date() }) {
  const report = {
    archiveId, provenance, startedAt: now().toISOString(), entries: 0, bytesRead: 0, bytesWritten: 0,
    inLive: 0, stored: 0, alreadyStored: 0, rejected: [], verifyFailures: [], missingFromArchive: 0,
    manifest: null, ok: false,
  }
  const seen = new Map() // name -> sha
  const accepted = new Map() // sha:size -> {sha,size,names:Set,contentType,originalDate}
  const extract = tar.extract()
  const work = []
  const reject = (name, reason) => report.rejected.push({ name: String(name).slice(0, 120), reason })

  extract.on('entry', (header, stream, next) => {
    const chunks = []
    stream.on('data', c => chunks.push(c))
    stream.on('error', next)
    stream.on('end', () => {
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
        let a = accepted.get(k)
        if (!a) {
          a = { sha, size: buf.length, names: new Set(), contentType: expected?.get(name)?.contentType || guessContentType(name),
            originalDate: expected?.get(name)?.lastModified || null, buf }
          accepted.set(k, a)
        }
        a.names.add(name)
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
  void work

  if (expected) report.missingFromArchive = [...expected.keys()].filter(n => !seen.has(n)).length

  for (const a of accepted.values()) {
    const k = key(a.sha, a.size)
    if (liveKeys && liveKeys.has(k)) { report.inLive += a.names.size; continue }
    const outcome = await store.putObject({
      sha: a.sha, size: a.size, buf: a.buf, contentType: a.contentType,
      metadata: { sha256: a.sha, provenance, originalmtime: a.originalDate || 'unknown' },
    })
    if (outcome === 'stored') { report.stored++; report.bytesWritten += a.size } else report.alreadyStored++
    const back = await store.verifyObject(a.sha, a.size)
    if (!back) report.verifyFailures.push(a.sha)
    const existing = await store.getJson(`index/objects/${a.sha}.json`)
    const names = new Set([...(existing?.names || []), ...a.names])
    const archives = new Set([...(existing?.archives || []), archiveId])
    await store.putJson(`index/objects/${a.sha}.json`, {
      sha256: a.sha, size: a.size, contentType: existing?.contentType || a.contentType,
      originalDate: existing?.originalDate || a.originalDate || 'unknown',
      provenance: existing?.provenance || provenance, names: [...names], archives: [...archives],
    })
    for (const n of a.names) {
      const rec = (await store.getJson(`index/names/${n}.json`)) || []
      if (!rec.some(r => r.sha256 === a.sha)) rec.push({ sha256: a.sha, size: a.size, contentType: a.contentType, originalDate: a.originalDate || 'unknown', archives: [archiveId] })
      else rec.find(r => r.sha256 === a.sha).archives = [...new Set([...rec.find(r => r.sha256 === a.sha).archives, archiveId])]
      await store.putJson(`index/names/${n}.json`, rec)
    }
  }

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
