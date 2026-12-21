const { refreshPricebook, refreshAll, CHECK_EVERY_MS, GIVE_UP_MS } = require('./fleet-application.pricebook')

const NOW = new Date('2026-12-21T16:00:00Z')
const ago = (ms) => new Date(NOW.getTime() - ms)

function run(book, over = {}) {
  const app = { _id: 'a1', pricebook: { jobId: 'job1', state: 'running', startedAt: ago(60000), checkedAt: ago(60000), ...book } }
  const model = { findByIdAndUpdate: vi.fn().mockImplementation(async (_id, update) => ({ _id, update })) }
  const get = vi.fn().mockResolvedValue({ id: 'job1', state: 'running' })
  return { app, model, get, deps: { model, get, now: () => NOW, ...over } }
}

describe('refreshPricebook', () => {
  it('leaves lines that are not running alone, without calling Hub', async () => {
    for (const state of ['idle', 'done', 'failed', 'unknown']) {
      const t = run({ state })
      expect(await refreshPricebook(t.app, t.deps)).toBe(t.app)
      expect(t.get).not.toHaveBeenCalled()
    }
  })

  it('does not ask Hub again within a few seconds', async () => {
    const t = run({ checkedAt: ago(CHECK_EVERY_MS - 1000) })
    await refreshPricebook(t.app, t.deps)
    expect(t.get).not.toHaveBeenCalled()
  })

  it('records a finished push, with whether the promotion warning was shown', async () => {
    const t = run({})
    t.get.mockResolvedValue({ id: 'job1', state: 'done', warned: true })
    await refreshPricebook(t.app, t.deps)
    expect(t.model.findByIdAndUpdate).toHaveBeenCalledWith('a1', { 'pricebook.state': 'done', 'pricebook.finishedAt': NOW, 'pricebook.warned': true, 'pricebook.pushed': true, 'pricebook.checkedAt': NOW }, { new: true })
  })

  it('records a failed push with its code only', async () => {
    const t = run({})
    t.get.mockResolvedValue({ id: 'job1', state: 'failed', error: 'login_failed' })
    await refreshPricebook(t.app, t.deps)
    expect(t.model.findByIdAndUpdate).toHaveBeenCalledWith('a1', expect.objectContaining({ 'pricebook.state': 'failed', 'pricebook.error': 'login_failed' }), { new: true })
  })

  it('says unknown when Hub has lost track of the push', async () => {
    const t = run({})
    t.get.mockResolvedValue(null)
    await refreshPricebook(t.app, t.deps)
    expect(t.model.findByIdAndUpdate).toHaveBeenCalledWith('a1', expect.objectContaining({ 'pricebook.state': 'unknown' }), { new: true })
  })

  it('keeps asking while it runs, and when Hub cannot be reached', async () => {
    const t = run({})
    await refreshPricebook(t.app, t.deps)
    t.get.mockRejectedValue(new Error('unreachable'))
    await refreshPricebook(t.app, t.deps)
    for (const call of t.model.findByIdAndUpdate.mock.calls) expect(call[1]).toEqual({ 'pricebook.checkedAt': NOW })
  })

  it('gives up with unknown after a very long time', async () => {
    const t = run({ startedAt: ago(GIVE_UP_MS + 1000) })
    await refreshPricebook(t.app, t.deps)
    expect(t.model.findByIdAndUpdate).toHaveBeenCalledWith('a1', expect.objectContaining({ 'pricebook.state': 'unknown' }), { new: true })
  })

  it('refreshAll never fails the list when one line fails', async () => {
    const t = run({})
    t.model.findByIdAndUpdate.mockRejectedValue(new Error('db'))
    const out = await refreshAll([t.app], t.deps)
    expect(out).toEqual([t.app])
  })
})
