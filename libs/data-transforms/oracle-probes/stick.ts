import fc from '../../../node_modules/fast-check'
import { DateTime } from '../../../node_modules/luxon'
import { getFourwingsInterval } from '../../deck-loaders/src/fourwings/helpers/time.ts'
import { stickToClosestInterval } from '../src/dates/dates.ts'

const t = (ms: number) => new Date(ms).toISOString()
const arb = fc
  .tuple(
    fc.integer({ min: Date.UTC(2012, 0, 1), max: Date.UTC(2030, 0, 1) }),
    fc.oneof(
      fc.integer({ min: 1, max: 3 * 3600e3 }),
      fc.integer({ min: 1, max: 40 * 86400e3 }),
      fc.integer({ min: 1, max: 3 * 365 * 86400e3 }),
      fc.integer({ min: 1, max: 12 * 365 * 86400e3 })
    )
  )
  .map(([s, d]) => ({ start: t(s), end: t(s + d) }))
const c = { order: 0, notIdem: 0, offBoundary: 0, notUTC: 0, n: 0 }
const ex: Record<string, string> = {}
fc.assert(
  fc.property(arb, (r) => {
    c.n++
    const o = stickToClosestInterval(r)
    if (!(Date.parse(o.end) > Date.parse(o.start))) {
      c.order++
      ex.order ??= JSON.stringify([r, o])
    }
    const o2 = stickToClosestInterval(o)
    if (o2.start !== o.start || o2.end !== o.end) {
      c.notIdem++
      ex.idem ??= JSON.stringify([r, o, o2])
    }
    if (!o.start.endsWith('Z') || !o.end.endsWith('Z')) {
      c.notUTC++
      ex.utc ??= JSON.stringify(o)
    }
    const unit = getFourwingsInterval(r.start, r.end).toLowerCase() as any
    for (const v of [o.start, o.end]) {
      const d = DateTime.fromISO(v, { zone: 'utc' })
      if (+d.startOf(unit) !== +d) {
        c.offBoundary++
        ex.boundary ??= JSON.stringify([r, unit, o])
      }
    }
    return true
  }),
  { seed: 20261215, numRuns: 3000 }
)
console.log(process.env.TZ, JSON.stringify(c))
console.log(ex)
