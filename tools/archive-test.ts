// Checks how devices share the banks' operations through the private repo. All data is invented.
// Usage: npx tsx tools/archive-test.ts
import { webcrypto } from 'node:crypto'
import type { Device, Known, MonthFile, Store } from '../src/banks/archive'

if (!globalThis.crypto) Object.assign(globalThis, { crypto: webcrypto })
Object.assign(globalThis, { localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } })
const { exchange, pack, unpack } = await import('../src/banks/archive')

let failures = 0
const same = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : ` — ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`}`)
}

const HOUR = 3600
const at = (day: string) => Date.parse(`${day}T12:00:00Z`) / 1000
const NOW = at('2026-12-27')
const START = at('2026-10-01')
const row = (id: string, day: string, more = {}) => ({ id, time: at(day), amount: -100, ...more })
const booking = (key: string, day: string) => ({ key, raw: { entry_reference: key, booking_date: day, status: 'BOOK' } })

/** The repo: every write gets a new sha, a write over a file seen in another state is refused. */
const repo = new Map<string, { sha: string; text: string }>()
let log: string[] = []
let writes = 0
let beforePut: (() => void) | null = null
const PASSWORD = 'invented password'
const store: Store = {
  async list() {
    return Object.fromEntries([...repo].map(([m, f]) => [m, f.sha]))
  },
  async get(month) {
    log.push(`get ${month}`)
    return unpack(repo.get(month)!.text, PASSWORD)
  },
  async put(month, file, sha) {
    beforePut?.()
    if (repo.get(month)?.sha !== sha) return null
    log.push(`put ${month}`)
    repo.set(month, { sha: `s${++writes}`, text: await pack(file, PASSWORD) })
    return `s${writes}`
  },
}
const file = async (month: string): Promise<MonthFile> => unpack(repo.get(month)!.text, PASSWORD)

const make = (d: Partial<Device>) => {
  const known: Record<string, Known> = {}
  const self = {
    now: { since: '2026-10-01', mono: [], erste: [], ...d } as Device,
    known,
    read: () => self.now,
    save: (x: Device) => void (self.now = x),
    async round(now = NOW, mayUpload = true) {
      log = []
      for (let i = 0; i < 3; i++) if (await exchange(store, self, known, now * 1000, mayUpload)) break
      return log
    },
    ids: () => self.now.mono.map((m) => m.rows.map((r) => r.id)),
  }
  return self
}

/* ---------- a first device, then a second one ---------- */

const laptop = make({
  mono: [{ id: 'card', from: START, to: NOW, balance: 5, empty: 0, rows: [row('dec', '2026-12-20'), row('hold', '2026-12-26', { hold: true }), row('nov', '2026-11-05'), row('oct', '2026-10-10')] }],
  erste: [{ hash: 'pln', fetchedAt: NOW * 1000, historyComplete: true, balanceAt: 7, booked: [booking('b2', '2026-12-01'), booking('b1', '2026-10-02')], pending: [booking('p', '2026-12-26')] }],
})
same('one file a month', await laptop.round(), ['put 2026-10', 'put 2026-11', 'put 2026-12'])
same('only the last file says how far the accounts are read', [(await file('2026-10')).final, (await file('2026-12')).final], [false, true])
same('nothing changed: nothing is read or written', await laptop.round(), [])
same('the repo holds no readable text', [...repo.values()].some((f) => /card"|entry_reference|amount/.test(f.text)), false)

const phone = make({ since: '2026-11-01', mono: [{ id: 'card', rows: [] }], erste: [{ hash: 'pln', booked: [], pending: [] }] })
same('a new device only reads', await phone.round(), ['get 2026-10', 'get 2026-11', 'get 2026-12'])
same('it has every operation', phone.ids(), [['hold', 'dec', 'nov', 'oct']])
same('it knows how far Mono is read, so the bank is not asked again', [phone.now.mono[0].from, phone.now.mono[0].to, phone.now.mono[0].balance], [START, NOW, 5])
same('Erste too, with the balance and what is not booked yet', phone.now.erste.map((e) => [e.booked.map((b) => b.key), e.pending.map((b) => b.key), e.fetchedAt, e.historyComplete, e.balanceAt]), [[['b2', 'b1'], ['p'], NOW * 1000, true, 7]])
same('the earlier first day wins', phone.now.since, '2026-10-01')

/* ---------- both go on ---------- */

const LATER = NOW + 2 * HOUR
phone.now = { ...phone.now, mono: [{ ...phone.now.mono[0], to: LATER, balance: 4, rows: [row('new', '2026-12-27'), ...phone.now.mono[0].rows.filter((r) => r.id !== 'hold')] }] }
same('only the current month is written', await phone.round(), ['get 2026-12', 'put 2026-12'])
same('the other device takes it', await laptop.round(), ['get 2026-12'])
same('a cancelled hold goes, a new operation comes', laptop.ids(), [['new', 'dec', 'nov', 'oct']])
same('with the newer moment and balance', [laptop.now.mono[0].to, laptop.now.mono[0].balance], [LATER, 4])
same('both rest', [await phone.round(), await laptop.round()], [[], []])

laptop.now = { ...laptop.now, erste: [{ ...laptop.now.erste[0], booked: [booking('b3', '2026-12-27'), ...laptop.now.erste[0].booked] }] }
phone.now = { ...phone.now, mono: [{ ...phone.now.mono[0], to: LATER + 60, rows: [row('new2', '2026-12-27'), ...phone.now.mono[0].rows] }] }
beforePut = () => {
  beforePut = null
  const f = repo.get('2026-12')!
  repo.set('2026-12', { ...f, sha: 'other' })
}
same('written at the same moment: the round is repeated', await laptop.round(), ['get 2026-12', 'get 2026-12', 'put 2026-12'])
await phone.round()
await laptop.round()
const view = (d: typeof phone) => [d.ids(), d.now.erste[0].booked.map((b) => b.key)]
same('operations of both are kept', view(phone), [[['new2', 'new', 'dec', 'nov', 'oct']], ['b3', 'b2', 'b1']])
same('and both devices are the same', view(laptop), view(phone))

/* ---------- special moments ---------- */

same('new days without operations are not told at once', (phone.now = { ...phone.now, mono: [{ ...phone.now.mono[0], to: LATER + 6 * HOUR }] }, await phone.round()), [])
same('but twice a day they are', (phone.now = { ...phone.now, mono: [{ ...phone.now.mono[0], to: LATER + 13 * HOUR }] }, await phone.round()), ['get 2026-12', 'put 2026-12'])
await laptop.round()
same('the other one knows', laptop.now.mono[0].to, LATER + 13 * HOUR)

const JAN = at('2027-01-02')
phone.now = { ...phone.now, mono: [{ ...phone.now.mono[0], to: JAN }] }
same('a new month without operations gets a file as well', await phone.round(JAN), ['put 2027-01'])
await laptop.round(JAN)
same('and is understood', [laptop.now.mono[0].to, laptop.now.mono[0].from], [JAN, START])

laptop.now = { ...laptop.now, mono: [] }
same('a disconnected bank stays in the repo', [await laptop.round(JAN), (await file('2026-11')).mono.card.rows.length], [[], 1])
laptop.now = { ...laptop.now, mono: [{ id: 'card', rows: [] }] }
await laptop.round(JAN)
same('connected again, it comes back from there', [laptop.ids(), laptop.now.mono[0].to], [[['new2', 'new', 'dec', 'nov', 'oct']], JAN])

const other = make({ mono: [{ id: 'other card', from: START, to: JAN, rows: [row('x', '2026-11-11')] }] })
await other.round(JAN)
same('a card of another device is not touched', [Object.keys((await file('2026-11')).mono), (await file('2026-11')).mono.card.rows.length], [['card', 'other card'], 1])

phone.now = { ...phone.now, mono: [{ ...phone.now.mono[0], to: JAN + 60, rows: [row('jan', '2027-01-02'), ...phone.now.mono[0].rows] }] }
same('while the first load runs nothing is written', (await phone.round(JAN, false)).filter((x) => x.startsWith('put')), [])
same('it is written afterwards', (await phone.round(JAN)).filter((x) => x.startsWith('put')), ['put 2027-01'])

/* ---------- an interrupted upload ---------- */

repo.clear()
const broken = make({ mono: [{ id: 'card', from: START, to: NOW, rows: [row('dec', '2026-12-20'), row('nov', '2026-11-05')] }] })
let puts = 0
beforePut = () => {
  if (++puts === 2) throw new Error('offline')
}
await broken.round().catch(() => {})
beforePut = null
const reader = make({ mono: [{ id: 'card', rows: [] }] })
await reader.round()
same('half an upload does not look complete', [reader.ids(), reader.now.mono[0].to ?? null], [[['nov']], null])
await broken.round()
await reader.round()
same('the rest makes it complete', [reader.ids(), reader.now.mono[0].to], [[['dec', 'nov']], NOW])

/* ---------- two devices that loaded apart ---------- */

repo.clear()
const old = make({ mono: [{ id: 'card', from: START, to: at('2026-11-20'), rows: [row('o', '2026-10-10')] }] })
const recent = make({ mono: [{ id: 'card', from: at('2026-12-01'), to: NOW, rows: [row('r', '2026-12-20')] }] })
await old.round()
await recent.round()
same('days nobody has read stay to be loaded', [recent.ids(), recent.now.mono[0].from], [[['r', 'o']], at('2026-12-01')])

const many = Array.from({ length: 1000 }, (_, i) => ({ ...row(`id${i}${Math.random()}`, '2026-12-20'), description: `Магазин ${i % 50}`, mcc: 5411, balance: i * 7 }))
const size = (await pack({ since: '2026-10-01', final: true, mono: { card: { rows: many } }, erste: {} }, PASSWORD)).length
same('a month of 1000 operations is a small file', size < 120_000, true)
let refused = ''
await unpack(repo.get('2026-12')!.text, 'another password').catch((e) => (refused = e.message))
same('a wrong password is told', refused.startsWith('Неверный пароль'), true)

console.log(failures ? `${failures} failure(s)` : 'all archive checks passed')
process.exit(failures ? 1 : 0)
