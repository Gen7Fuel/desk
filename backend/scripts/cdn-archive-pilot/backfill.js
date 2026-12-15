'use strict'
// Live-set backfill: server-side copy of live CDN blobs into the content-addressed store.
// Plan: docs/migration-prep/cdn-backfill-plan.md. Pure logic over injected `copier` and `store`.
// Never deletes or overwrites; identical bytes under several names become one object.
const { objectPath } = require('./pilot')

const SHA = /^[0-9a-f]{64}$/
const sleepDefault = ms => new Promise(r => setTimeout(r, ms))

/** Group live listing entries by sha: one object, many names. Entries without a usable sha are reported, not copied. */
function planLive(entries) {
  const byKey = new Map(); const noSha = []
  for (const e of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
    if (!e.sha || !SHA.test(e.sha)) { noSha.push(e.name); continue }
    const k = `${e.sha}:${e.size}`
    if (!byKey.has(k)) byKey.set(k, { sha: e.sha, size: e.size, names: [], contentType: e.contentType || null })
    byKey.get(k).names.push(e.name.replace(/^cdn\//, ''))
  }
  const shaSizes = new Map()
  for (const o of byKey.values()) { if (!shaSizes.has(o.sha)) shaSizes.set(o.sha, new Set()); shaSizes.get(o.sha).add(o.size) }
  const conflicts = [...shaSizes].filter(([, s]) => s.size > 1).map(([sha]) => sha)
  return { objects: [...byKey.values()], noSha, conflicts, bytes: [...byKey.values()].reduce((a, o) => a + o.size, 0) }
}

async function withRetry(fn, sleep) {
  for (let attempt = 0; ; attempt++) {
    try { return await fn() }
    catch (err) {
      const transient = [429, 500, 502, 503, 504].includes(err.statusCode)
      if (!transient || attempt >= 3) throw err
      await sleep(500 * 2 ** attempt)
    }
  }
}

async function pool(items, limit, worker, shouldStop) {
  let i = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length && !shouldStop()) { const item = items[i++]; await worker(item) }
  }))
}

/**
 * @param {object} o
 * @param {Array} o.entries      live listing [{name, size, sha, contentType?}]
 * @param {object} o.copier      { copy(obj) -> 'copied'|'exists', verify(obj) -> boolean }
 * @param {object} o.store       { getJson, putJson }
 * @param {boolean} o.dryRun
 * @param {number} o.limit       only the first N objects (canary)
 * @param {number} o.batchSize   report and stop-check after each batch
 * @param {number} o.concurrency
 * @param {number|null} o.deadline  epoch ms; no new work starts within `safetyMs` of it
 */
async function backfillLive({ entries, copier, store, dryRun = false, limit = Infinity, batchSize = 1000, concurrency = 16,
  deadline = null, safetyMs = 10 * 60 * 1000, now = Date.now, sleep = sleepDefault, onBatch = () => {} }) {
  const plan = planLive(entries)
  const report = {
    liveEntries: entries.length, objects: plan.objects.length, bytes: plan.bytes, noSha: plan.noSha, shaSizeConflicts: plan.conflicts,
    dryRun, copied: 0, alreadyStored: 0, verifyFailures: [], failed: [], indexed: 0, stoppedEarly: false, remaining: 0, ok: false,
  }
  if (dryRun) { report.ok = plan.noSha.length === 0 && plan.conflicts.length === 0; return report }
  if (plan.conflicts.length) { report.failed.push({ reason: 'same-sha-different-size', count: plan.conflicts.length }); return report }
  const work = plan.objects.slice(0, limit)
  let halted = false
  const expired = () => deadline !== null && now() > deadline - safetyMs

  for (let at = 0; at < work.length && !halted; at += batchSize) {
    const batch = work.slice(at, at + batchSize)
    const failedBefore = report.failed.length + report.verifyFailures.length
    await pool(batch, concurrency, async obj => {
      try {
        const outcome = await withRetry(() => copier.copy(obj), sleep)
        if (outcome === 'copied') report.copied++; else report.alreadyStored++
        if (!(await withRetry(() => copier.verify(obj), sleep))) { report.verifyFailures.push(obj.sha); return }
        const path = `index/objects/${obj.sha}.json`
        const existing = await store.getJson(path)
        const names = [...new Set([...(existing?.names || []), ...obj.names])]
        await store.putJson(path, {
          sha256: obj.sha, size: obj.size, contentType: existing?.contentType || obj.contentType || 'unknown',
          originalDate: existing?.originalDate || 'unknown', provenance: existing?.provenance || 'live', names,
          archives: existing?.archives || [],
        })
        for (const n of obj.names) {
          const rec = (await store.getJson(`index/names/${n}.json`)) || []
          if (!rec.some(r => r.sha256 === obj.sha)) rec.push({ sha256: obj.sha, size: obj.size, contentType: obj.contentType || 'unknown', originalDate: 'unknown', archives: [] })
          await store.putJson(`index/names/${n}.json`, rec)
        }
        report.indexed++
      } catch (err) {
        report.failed.push({ sha: obj.sha, reason: String(err.code || err.statusCode || err.message).slice(0, 80) })
      }
    }, () => expired() || report.failed.length + report.verifyFailures.length > failedBefore)
    onBatch({ done: Math.min(at + batchSize, work.length), of: work.length, copied: report.copied, alreadyStored: report.alreadyStored,
      failed: report.failed.length + report.verifyFailures.length })
    if (report.failed.length + report.verifyFailures.length > failedBefore) halted = true // stop on first unexplained failure
    if (expired()) { report.stoppedEarly = true; halted = true }
  }
  const processed = report.copied + report.alreadyStored
  report.remaining = work.length - processed
  report.ok = !halted && report.failed.length === 0 && report.verifyFailures.length === 0 && report.noSha.length === 0 && report.remaining === 0
  return report
}

/** Azure copier: syncUploadFromURL from the live container using a read SAS. */
function azureCopier({ destContainer, liveBase, sas }) {
  return {
    async copy(o) {
      const dst = destContainer.getBlockBlobClient(objectPath(o.sha))
      const src = `${liveBase}/cdn/${encodeURI(o.names[0])}?${sas}`
      try {
        await dst.syncUploadFromURL(src, {
          conditions: { ifNoneMatch: '*' }, tier: 'Cool', copySourceBlobProperties: true,
          metadata: { sha256: o.sha, provenance: 'live' },
        })
        return 'copied'
      } catch (err) {
        if (err.statusCode !== 409 && err.statusCode !== 412) throw err
        return 'exists'
      }
    },
    async verify(o) {
      const p = await destContainer.getBlockBlobClient(objectPath(o.sha)).getProperties()
      return p.contentLength === o.size && p.metadata?.sha256 === o.sha
    },
  }
}

module.exports = { planLive, backfillLive, azureCopier }
