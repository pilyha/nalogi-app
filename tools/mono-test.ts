// Checks the Monobank part, outside the browser: the Worker's routes against a fake
// Monobank, and how statement windows are chosen and put together. All data is invented.
// Usage: npx tsx tools/mono-test.ts
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { addPage, dropOld, monoItems, nextWindow, rowDate, startOf, windowsLeft, type MonoData, type MonoRow } from '../src/banks/mono'
import worker from '../worker/src/index'

let failures = 0
const same = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : ` — ${JSON.stringify(got)?.slice(0, 300)}, expected ${JSON.stringify(want)?.slice(0, 300)}`}`)
}

const DAY = 86400
const NOW = 1_800_000_000
const TOKEN = 'invented-token'
const ACCOUNT = 'invented_account-1'

/* ---------- the Worker ---------- */

// 1200 operations inside one window, two of them in the same second at a page's edge
const many: MonoRow[] = Array.from({ length: 1200 }, (_, i) => ({ id: `op${i}`, time: NOW - 10 - (i === 500 ? 499 : i) * 60, amount: -100 }))
let answer429 = false
let answer403 = false
const seen: string[] = []
const fake = createServer((req, res) => {
  seen.push(req.url ?? '')
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  if (req.headers['x-token'] !== TOKEN || answer403) return send(403, { errorDescription: "Unknown 'X-Token'" })
  if (answer429) return send(429, { errorDescription: 'Too many requests' })
  if (req.url === '/personal/client-info') {
    return send(200, {
      name: 'Имя', webHookUrl: 'https://hook.example', permissions: 'ps',
      accounts: [{ id: ACCOUNT, type: 'black', currencyCode: 980, balance: 1500000, creditLimit: 1000000, iban: 'UA00', maskedPan: ['123456******7890'], sendId: 'x' }],
      jars: [{ id: 'jar1', title: 'Отпуск', currencyCode: 980, balance: 25050, goal: 1 }],
    })
  }
  const m = /statement[/][^/]+[/]([0-9]+)[/]([0-9]+)$/.exec(req.url ?? '')
  if (m) return send(200, many.filter((r) => r.time >= +m[1] && r.time <= +m[2]).slice(0, 500))
  send(404, {})
})
await new Promise<void>((ok) => fake.listen(0, '127.0.0.1', ok))
const env = {
  EB_APP_ID: '', EB_PRIVATE_KEY: '', APP_SECRET: 's'.repeat(24), MONO_TOKEN: ` ${TOKEN}\n`,
  MONO_API: `http://127.0.0.1:${(fake.address() as AddressInfo).port}`, ALLOWED_ORIGINS: 'https://app.example',
}
const call = async (path: string, init: RequestInit = {}, e: Partial<typeof env> = {}) => {
  const res = await worker.fetch(new Request(`https://worker.test${path}`, { headers: { Authorization: `Bearer ${env.APP_SECRET}` }, ...init }), { ...env, ...e })
  return { status: res.status, body: (await res.json()) as any }
}

const info = await call('/mono/client-info')
same('client-info works without Enable Banking set up', info.status, 200)
same('client-info: only the fields the app needs', [Object.keys(info.body), Object.keys(info.body.accounts[0]), Object.keys(info.body.jars[0])],
  [['accounts', 'jars'], ['id', 'type', 'currencyCode', 'balance', 'creditLimit', 'iban', 'last4'], ['id', 'title', 'currencyCode', 'balance']])
same('own money is without the credit limit, jars are left out', monoItems(info.body).map((i) => [i.hash, i.label, i.currency, i.balance]),
  [[`mono:${ACCOUNT}`, 'Чёрная ·7890', 'UAH', 5000]])

const before = seen.length
const refused = [
  await call('/mono/webhook', { method: 'POST', body: '{}', headers: { Authorization: `Bearer ${env.APP_SECRET}` } }),
  await call('/mono/client-info', { method: 'POST', body: '{}', headers: { Authorization: `Bearer ${env.APP_SECRET}` } }),
  await call('/mono/statement/bad%2Fid/1700000000/1700000001'),
  await call(`/mono/statement/${ACCOUNT}/1700000000`),
  await call('/mono/client-info', { headers: {} }),
  await call('/mono/client-info', { headers: { Authorization: `Bearer ${env.APP_SECRET}`, Origin: 'https://evil.example' } }),
]
same('everything else is refused', refused.map((r) => r.status), [404, 404, 404, 404, 401, 403])
same('and never reaches Monobank', seen.length, before)
const noToken = await call('/mono/client-info', {}, { MONO_TOKEN: undefined })
same('no token', [noToken.status, noToken.body.error], [500, 'MONO_NOT_CONFIGURED'])
answer429 = true
const busy = await call('/mono/client-info')
same('too early', [busy.status, busy.body.error], [429, 'MONO_RATE_LIMIT'])
answer429 = false
answer403 = true
same('bad token', (await call('/mono/client-info')).body.error, 'MONO_BAD_TOKEN')
answer403 = false

/* ---------- windows ---------- */

let data: Record<string, MonoData> = {}
let requests = 0
const START = NOW - 365 * DAY
const card = [{ id: ACCOUNT, balance: 5, at: NOW }]
while (requests < 40) {
  const next = nextWindow(card, data, NOW, START)
  if (!next) break
  const page = await call(`/mono/statement/${ACCOUNT}/${next.window.from}/${next.window.to}`)
  data = { [ACCOUNT]: { ...addPage(data[ACCOUNT] ?? { id: ACCOUNT, rows: [] }, next.window, page.body), balance: 5 } }
  requests++
}
same('pages of 500: every operation once', [data[ACCOUNT].rows.length, new Set(data[ACCOUNT].rows.map((r) => r.id)).size], [1200, 1200])
same('newest first', data[ACCOUNT].rows[0].id, 'op0')
same('three pages, then three empty windows, then it stops', requests, 6)
same('nothing is left', windowsLeft(card, data, NOW, START), 0)
same('a window never exceeds 31 days', seen.every((u) => {
  const m = /([0-9]+)[/]([0-9]+)$/.exec(u)
  return !m || +m[2] - +m[1] <= 31 * DAY
}), true)

const a = { id: 'a', balance: 5, at: NOW }
const loaded: MonoData = {
  id: 'a', balance: 5, from: NOW - 400 * DAY, to: NOW - 2 * DAY, rows: [
    { id: 'hold-gone', time: NOW - 3 * DAY, amount: -5, hold: true },
    { id: 'hold-same', time: NOW - 4 * DAY, amount: -6, hold: true },
    { id: 'hold-old', time: NOW - 60 * DAY, amount: -7, hold: true },
    { id: 'done', time: NOW - 5 * DAY, amount: -8 },
  ],
}
const again = nextWindow([a], { a: loaded }, NOW, START)!
same('a later visit reads the last days again', again.window, { from: NOW - 12 * DAY, to: NOW, end: NOW })
const merged = addPage(loaded, again.window, [{ id: 'new', time: NOW - DAY, amount: -1 }, { id: 'hold-same', time: NOW - 4 * DAY, amount: -6 }])
same('cancelled hold goes, settled one is updated, the rest stays', merged.rows.map((r) => [r.id, !!r.hold]),
  [['new', false], ['hold-same', false], ['done', false], ['hold-old', true]])
same('up to date afterwards', nextWindow([a], { a: merged }, NOW, START), null)
const away = nextWindow([a], { a: { ...loaded, to: NOW - 100 * DAY } }, NOW, START)!
same('after a long break the gap is read in order', away.window.to, NOW - 80 * DAY)
same('recent days of every account come before old history', nextWindow([a, { id: 'b', balance: 0, at: NOW }], { a: { id: 'a', rows: [], from: NOW - 30 * DAY, to: NOW } }, NOW, START)!.id, 'b')

// the first load goes back to the first kept day and no further
const since = '2026-10-01'
const start = startOf(since)
const today = Date.UTC(2026, 11, 27, 12) / 1000
let fresh: Record<string, MonoData> = {}
const asked: [number, number][] = []
same('about three requests an account', windowsLeft([a], fresh, today, start), 3)
for (let next = nextWindow([a], fresh, today, start); next && asked.length < 20; next = nextWindow([a], fresh, today, start)) {
  asked.push([next.window.from, next.window.to])
  const row = { id: `r${asked.length}`, time: next.window.to - 60, amount: -1 }
  fresh = { a: { ...addPage(fresh.a ?? { id: 'a', rows: [] }, next.window, [row]), balance: 5 } }
}
same('three requests, the last one stops at 1 October', [asked.length, asked[2][0], fresh.a.from], [3, start, start])
same('that moment is still September in Kyiv, a second later in summer time it is not', [start, start + 1].map((time) => rowDate({ id: '', amount: 0, time })), ['2026-09-30', '2026-10-01'])
same('nothing is asked while the balance stays the same', nextWindow([a], fresh, today + 6 * 3600, start), null)
same('a changed balance asks for the new days only', nextWindow([{ ...a, balance: 4, at: today + 6 * 3600 }], fresh, today + 6 * 3600, start)!.window.from, today - 10 * DAY)
same('a balance older than the operations asks for nothing', nextWindow([{ ...a, balance: 4, at: today - 60 }], fresh, today + 6 * 3600, start), null)
same('once a day every account is read', nextWindow([a], fresh, today + 25 * 3600, start)!.id, 'a')
const old = dropOld({ id: 'a', from: today - 300 * DAY, to: today, rows: [{ id: 'n', time: today, amount: 1 }, { id: 'o', time: start - 60, amount: 1 }] }, since)
same('days before the first kept one are dropped', [old.from, old.rows.map((r) => r.id)], [start, ['n']])
const apart = addPage({ id: 'a', from: today - 90 * DAY, to: today - 60 * DAY, rows: [] }, { from: today - 30 * DAY, to: today, end: today }, [])
same('a window that does not touch the known days does not hide the gap', [apart.from, apart.to], [today - 30 * DAY, today])

same('the day is Kyiv\'s', rowDate({ id: '', amount: 0, time: Date.UTC(2026, 11, 24, 22, 30) / 1000 }), '2026-12-25')

fake.close()
console.log(failures ? `${failures} failure(s)` : 'all Monobank checks passed')
process.exit(failures ? 1 : 0)
