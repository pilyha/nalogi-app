// Checks PrivatBank's operations: letters, the statement file, both together, and how the Worker keeps them.
// All names and figures are invented.
// Usage: npx tsx tools/privat-test.ts
import { webcrypto } from 'node:crypto'
import { createContext, runInContext } from 'node:vm'
import { incomplete, kyivUnix, privatView, readLetter, readStatement, type PrivatLetter, type PrivatRow } from '../src/banks/privat-data'
import { MANIFEST, mailScript } from '../src/banks/privat-script'
import worker, { KeyStore, LoginLimit } from '../worker/src/index'

if (!globalThis.crypto) Object.assign(globalThis, { crypto: webcrypto })
let failures = 0
const same = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : ` — ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`}`)
}

/* ---------- letters ---------- */

const TAIL = ' Хочете отримувати сповіщення про транзакції в іншому каналі?'
let n = 0
const letter = (text: string, came: string): PrivatLetter => ({ id: `letter-${++n}`, at: Date.parse(came), text: text + TAIL })
const read = (text: string, came = '2026-12-10T08:53:20Z') => {
  const r = readLetter(letter(text, came))
  return r && [r.mask, r.at, r.category, r.text, r.amount, r.currency, r.balance]
}

same('a purchase abroad: the amount in the card currency, the limit is not own money',
  read('-10.5$(441.00₴) Краса. SALON 12, STREET 5/6 4*21 10:53 Бал. 9 559.00₴ Кред. ліміт 20 000₴'),
  ['4*21', '2026-12-10T10:53', 'Краса', 'SALON 12, STREET 5/6', -441, 'UAH', -10441])
same('zloty', read('-8.7Zł(95.5₴) Супермаркети та продукти. Sklep 4*21 10:52 Бал. 100.00₴ Кред. ліміт 20 000₴')?.slice(4), [-95.5, 'UAH', -19900])
same('hryvnia, a card without a limit', read('-120.00₴ Таксі. Taxi 5*07 9:05 Бал. 1 880.50₴'), ['5*07', '2026-12-10T09:05', 'Таксі', 'Taxi', -120, 'UAH', 1880.5])
same('money that came', read('+2 500.00₴ Зарахування. Від друга 5*07 10:50 Бал. 4 380.50₴')?.slice(4), [2500, 'UAH', 4380.5])
same('a dollar card: paid in dollars, in zloty and in hryvnias', [
  '-12.50$ Кафе. Kava 4*33 10:53 Бал. 87.50$', '-40.00Zł(9.90$) Кафе. Kava 4*33 10:53 Бал. 77.60$', '-100.00₴(2.40$) Таксі. Taxi 4*33 10:53 Бал. 75.20$',
].map((t) => read(t)?.slice(4)), [[-12.5, 'USD', 87.5], [-9.9, 'USD', 77.6], [-2.4, 'USD', 75.2]])
same('a euro card', read('-40.00Zł(9.90€) Кафе. Kava 5*44 10:53 Бал. 190.10€')?.slice(4), [-9.9, 'EUR', 190.1])
same('no balance in the letter', read('-50₴ Кафе. Kava 5*07 10:50')?.slice(4), [-50, 'UAH', null])
same('no shop, no category', read('-50₴ 5*07 10:50 Бал. 1₴')?.slice(2, 5), ['', '', -50])
same('signs of the web page', read('-5₴ Кафе. Tom &amp; Jerry&#39;s 5*07 10:50 Бал. 1₴')?.[3], "Tom & Jerry's")
same('non-breaking spaces', read('-1 000.00₴ Кафе. Kava 5*07 10:50 Бал. 2 000.00₴')?.slice(4), [-1000, 'UAH', 2000])
same('it comes after midnight: the operation was yesterday', read('-5₴ Кафе. Kava 5*07 23:59 Бал. 1₴', '2026-12-10T22:01:00Z')?.[1], '2026-12-10T23:59')
same('summer time', read('-5₴ Кафе. Kava 5*07 11:50 Бал. 1₴', '2026-07-10T08:50:30Z')?.[1], '2026-07-10T11:50')
same('something before it, and the way letters are laid out', read('Операція за карткою 24 \u200b -8.7 Zł ( 95.5 ₴ ) Кафе. Kava 4*21 11:02 Бал. 100.00 ₴ Кред. ліміт 1 000 ₴')?.slice(2), ['Кафе', 'Kava', -95.5, 'UAH', -900])
same('another letter is not an operation', read('Вітаємо зі святами! Даруємо 100₴'), null)
same('Kyiv time in winter and summer', [kyivUnix('2026-12-10T10:00'), kyivUnix('2026-07-10T10:00:30')], [Date.parse('2026-12-10T08:00Z') / 1000, Date.parse('2026-07-10T07:00:30Z') / 1000])

/* ---------- the statement file ---------- */

const HEAD = ['Дата', 'Категорія', 'Картка', 'Опис операції', 'Сума в валюті картки', 'Валюта картки', 'Сума в валюті транзакції', 'Валюта транзакції', 'Залишок на кінець періоду', 'Валюта залишку']
const line = (at: string, category: string, card: string, text: string, amount: number, balance: number) => [at, category, card, text, amount, 'UAH', Math.abs(amount), 'UAH', balance, 'UAH']
const sheet = [
  ['Історія операцій за період 01.11.2026 - 10.12.2026'],
  HEAD,
  line('10.12.2026 10:53:26', 'Краса', '4111 **** **** 0021', 'SALON              12, STREET 5/6', -441, -10441),
  line('05.12.2026 09:00:01', 'Переказ на свою картку', '4111 **** **** 0021', 'На свою картку *0007', -1000, -10000),
  line('05.12.2026 09:00:01', 'Зарахування зі своєї картки', '5222 **** **** 0007', 'Зі своєї картки *0021', 1000, 3000),
]
const rows = readStatement(sheet)!
same('the days of the file', [rows[0].since, rows[0].until], ['2026-11-01', '2026-12-10'])
same('rows of the file', rows.map((r) => [r.card, r.at, r.amount, r.balance, r.since]), [
  ['4111*0021', '2026-12-10T10:53:26', -441, -10441, '2026-11-01'],
  ['4111*0021', '2026-12-05T09:00:01', -1000, -10000, '2026-11-01'],
  ['5222*0007', '2026-12-05T09:00:01', 1000, 3000, '2026-11-01'],
])
same('another workbook is refused', [readStatement([['Дата', 'Сума'], ['01.01.2026', 5]]), readStatement([])], [null, null])
same('a file without operations', readStatement(sheet.slice(0, 2)), [])

/* ---------- both together ---------- */

const FIRST = '2026-10-01'
const twin = letter('-10.5$(441.00₴) Краса. SALON 12, STREET 5/6 4*21 10:53 Бал. 9 559.00₴ Кред. ліміт 20 000₴', '2026-12-10T08:53:30Z')
const next = letter('-59.00₴ Кафе. Kava 4*21 12:00 Бал. 9 500.00₴ Кред. ліміт 20 000₴', '2026-12-10T10:00:05Z')
const alone = privatView([], [twin, next], FIRST)
const both = privatView(rows, [next, twin], FIRST)
same('letters alone make a card', alone.cards.map((c) => [c.hash, c.label, c.balance, c.ops.length]), [['privat:4*21', 'Приват 4*21', -10500, 2]])
same('the file names it, the same operation counts once', both.cards.map((c) => [c.hash, c.label, c.currency, c.balance, c.ops.length]), [
  ['privat:4*21', 'Приват ·0021', 'UAH', -10500, 3],
  ['privat:5*07', 'Приват ·0007', 'UAH', 3000, 1],
])
same('an operation keeps its id when the file comes', both.cards[0].ops.slice(0, 2).map((o) => o.id), alone.cards[0].ops.map((o) => o.id))
const TODAY = '2026-12-10'
same('nothing is missing', both.cards.map((c) => [c.gaps, incomplete(c, '2026-12', TODAY), incomplete(c, '2026-11', TODAY), incomplete(c, '2026-10', TODAY)]), [[[], false, false, true], [[], false, false, true]])
same('letters alone: the month before the first one is not known', incomplete(alone.cards[0], '2026-12', TODAY), true)
same('the days after the file are not known', [incomplete(both.cards[1], '2026-12', '2026-12-20'), incomplete(both.cards[1], '2026-11', '2026-12-20')], [true, false])
same('unless the letters are checked', incomplete(privatView(rows, [], FIRST, Date.parse('2026-12-20T07:00Z')).cards[1], '2026-12', '2026-12-20'), false)

const later = letter('-1.00₴ Кафе. Kava 4*21 9:00 Бал. 9 000.00₴ Кред. ліміт 20 000₴', '2027-01-03T07:00:05Z')
const holed = privatView(rows, [twin, next, later], FIRST).cards[0]
same('a missed letter shows in the balance', [holed.gaps, incomplete(holed, '2026-12', '2027-01-03'), incomplete(holed, '2027-01', '2027-01-03')], [[{ from: '2026-12-10', to: '2027-01-03' }], true, true])

const twice = [1, 2].map((i) => letter(`-20.00₴ Метро. Metro 5*07 10:50 Бал. ${2000 - 20 * i}.00₴`, `2026-12-11T08:50:0${i}Z`))
const metro = privatView([], twice, FIRST).cards[0]
same('two equal payments in one minute are two', [metro.ops.length, new Set(metro.ops.map((o) => o.id)).size, metro.balance, metro.gaps], [2, 2, 1960, []])
const metroRows = [1, 2].map((i): PrivatRow => ({ card: '5222*0007', at: `2026-12-11T10:50:0${i}`, category: 'Транспорт', text: 'Metro', amount: -20, currency: 'UAH', balance: 2000 - 20 * i, since: '2026-12-11', until: '2026-12-11' })).reverse()
same('and still two with the file', privatView(metroRows, twice, FIRST).cards[0].ops.map((o) => o.id).sort(), metro.ops.map((o) => o.id).sort())

const alike: PrivatRow[] = [rows[0], { ...rows[0], card: '4999*0021', at: '2026-12-10T15:00:00' }]
same('two cards that look the same in letters stay apart', privatView(alike, [twin], FIRST).cards.map((c) => [c.hash, c.ops.length]), [['privat:4111*0021', 1], ['privat:4999*0021', 1]])
const made = (card: string, at: string, amount: number, balance: number): PrivatRow => ({ card, at: `2026-12-${at}:00`, category: 'Перекази', text: 'x', amount, currency: 'UAH', balance, since: '2026-12-01', until: '2026-12-10' })
const shared = [made('4111*0055', '05T10:00', -10, 60), made('5222*0007', '04T10:00', -20, 70), made('4111*0055', '03T10:00', -10, 90), made('5222*0007', '02T10:00', 100, 100)]
same('two cards of one account are one, by the card it began with', privatView(shared, [], FIRST).cards.map((c) => [c.hash, c.label, c.others, c.balance, c.ops.map((o) => o.card), c.gaps]), [['privat:5*07', 'Приват ·0007', ['·0055'], 60, ['·0055', '·0007', '·0055', '·0007'], []]])
same('also when the second card was used only once, last', privatView(shared.slice(2), [], FIRST).cards.map((c) => [c.hash, c.balance]), [['privat:5*07', 90]])
same('a letter about the second card goes to the same account', privatView(shared, [letter('-5.00₴ Кафе. Kava 4*55 11:00 Бал. 55.00₴', '2026-12-06T09:00:05Z')], FIRST).cards.map((c) => [c.balance, c.ops.length]), [[55, 5]])
same('letters alone find it too', privatView([], [letter('-5.00₴ Кафе. Kava 5*07 11:00 Бал. 55.00₴', '2026-12-06T09:00:05Z'), letter('-5.00₴ Кафе. Kava 4*55 12:00 Бал. 50.00₴', '2026-12-06T10:00:05Z')], FIRST).cards.map((c) => [c.hash, c.label, c.others]), [['privat:5*07', 'Приват 5*07', ['4*55']]])
same('an emptied card and an empty one stay two accounts', privatView([made('5222*0007', '02T10:01', 100, 100), made('4111*0055', '02T10:00', -100, 0)], [], FIRST).cards.length, 2)
same('accounts in different currencies are never one', privatView([{ ...made('4111*0033', '02T10:01', 50, 150), currency: 'USD' }, made('5222*0007', '02T10:00', -2000, 100)], [], FIRST).cards.map((c) => [c.currency, c.balance]), [['USD', 150], ['UAH', 100]])
same('two operations in one second keep the order of the file', privatView([made('5222*0007', '02T10:00', -1, 89), made('5222*0007', '02T10:00', -10, 90)], [], FIRST).cards.map((c) => [c.gaps, c.balance]), [[[], 89]])
same('old days are left out, the balance stays', privatView(rows, [], '2026-12-06').cards.map((c) => [c.ops.length, c.balance]), [[1, -10441], [0, 3000]])
const odd = letter('Щось нове від банку', '2026-12-10T10:00:05Z')
same('a letter that is not understood is shown', privatView(rows, [odd], FIRST).unread.map((l) => l.id), [odd.id])

/* ---------- the Worker ---------- */

const HOME = 'https://app.example'
const kept = new Map<string, unknown>()
const storage = (map: Map<string, unknown>) => ({
  get: async (k: string) => map.get(k) as any, put: async (k: string, v: unknown) => void map.set(k, v), delete: async (k: string) => map.delete(k),
  list: async ({ prefix }: { prefix: string }) => new Map([...map].filter(([k]) => k.startsWith(prefix))) as Map<string, any>,
})
const binding = (one: { fetch(url: string, init?: RequestInit): Promise<Response> }) => ({ idFromName: () => '', get: () => one })
const env = { APP_PASSWORD: 'invented-password-1', KEYS: binding(new KeyStore({ storage: storage(kept) })), LOGIN_LIMIT: binding(new LoginLimit({ storage: storage(new Map()) })) }
const ask = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await worker.fetch(new Request(`${HOME}/api${path}`, { method, headers: { Origin: HOME, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }), env)
  return { status: res.status, body: (await res.json()) as any, cookie: (res.headers.get('Set-Cookie') ?? '').split(';')[0] }
}
const { cookie } = await ask('POST', '/login', { password: env.APP_PASSWORD })
const me = { Cookie: cookie }
const counts = async () => {
  const { body } = await ask('GET', '/privat', undefined, me)
  return [body.rows.length, body.letters.length, body.mail && typeof body.mail.at]
}

same('a stranger gets and changes nothing', [
  (await ask('GET', '/privat')).status, (await ask('POST', '/privat/rows', { rows })).status, (await ask('POST', '/privat/key', {})).status, (await ask('POST', '/privat/remove', {})).status,
], [401, 401, 401, 401])
same('empty at first', await counts(), [0, 0, null])
same('no key yet: letters are refused', (await ask('POST', '/privat/mail', { letters: [twin] }, { Authorization: 'Bearer ' })).status, 401)
same('a file is kept', [(await ask('POST', '/privat/rows', { rows }, me)).status, await counts()], [200, [3, 0, null]])
await ask('POST', '/privat/rows', { rows }, me)
same('the same file again adds nothing', await counts(), [3, 0, null])

const first = (await ask('POST', '/privat/key', {}, me)).body.key as string
const mail = (key: string, letters: unknown) => worker.fetch(new Request(`${HOME}/api/privat/mail`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: JSON.stringify({ letters }) }), env)
same('the script comes without a sign-in or an origin', [first.length, (await mail(first, [twin, next])).status, await counts()], [64, 200, [3, 2, 'number']])
await mail(first, [next, later])
same('a repeated letter is kept once', await counts(), [3, 3, 'number'])
same('its key opens nothing else', (await ask('GET', '/privat', undefined, { Authorization: `Bearer ${first}` })).status, 401)
same('strange letters are refused', [(await mail(first, [{ id: 'x', at: 1, text: '' }])).status, (await mail(first, 'no')).status, (await mail('0'.repeat(64), [])).status], [400, 400, 401])
const second = (await ask('POST', '/privat/key', {}, me)).body.key as string
same('a new key replaces the old one', [(await mail(first, [])).status, (await mail(second, [])).status], [401, 200])
same('strange rows are refused', (await ask('POST', '/privat/rows', { rows: [{ ...rows[0], amount: 'a lot' }] }, me)).status, 400)
await Promise.all(Array.from({ length: 4 }, (_, i) => mail(second, [{ id: `at-once-${i}`, at: Date.parse('2026-12-20T10:00Z'), text: 'x' }])))
same('letters sent at once are all kept', await counts(), [3, 7, 'number'])
same('nothing readable is stored', [...kept.values()].some((v) => /SALON|0021|Бал/.test(String(v))), false)
const back = (await ask('GET', '/privat', undefined, me)).body
same('the app gets back what was sent', privatView(back.rows, back.letters.filter((l: PrivatLetter) => !l.id.startsWith('at-once')), FIRST).cards.map((c) => [c.label, c.balance]), [['Приват ·0021', -11000], ['Приват ·0007', 3000]])
same('a month too long for one piece', (await ask('POST', '/privat/rows', { rows: Array.from({ length: 1500 }, (_, i) => ({ ...rows[0], at: '2026-10-01T10:00:00', balance: i })) }, me)).status, 200)
same('and it is read back', (await counts())[0], 1503)
same('removing takes everything', [(await ask('POST', '/privat/remove', {}, me)).status, await counts(), (await mail(second, [])).status], [200, [0, 0, null], 401])

/* ---------- the script in Google, with a fake Gmail ---------- */

const { key: scriptKey } = (await ask('POST', '/privat/key', {}, me)).body
const page = (text: string) => `<html><head><title>Операція</title><style>p{color:red}</style></head><body><!-- 1*11 --><table><tr><td><p>${text}</p></td></tr></table><p>Хочете отримувати сповіщення?</p><p>someone@example.com</p></body></html>`
const bytes = (s: string) => [...new TextEncoder().encode(s)]
const message = (at: string, text: string, asBytes: boolean) => {
  const data = asBytes ? bytes(page(text)) : Buffer.from(page(text)).toString('base64url')
  return { internalDate: String(Date.parse(at)), snippet: 'cut', payload: { mimeType: 'multipart/alternative', parts: [
    { mimeType: 'text/plain', body: { data: bytes('plain') } },
    { mimeType: 'multipart/related', parts: [{ mimeType: 'text/html', headers: [{ name: 'Content-Type', value: 'text/html; charset="UTF-8"' }], body: { data } }] },
  ] } }
}
const inbox: Record<string, ReturnType<typeof message>> = {
  aaaaaa1: message('2026-12-10T08:53:30Z', '-10.5$(441.00₴)&nbsp;Краса. SALON 12,\r\n STREET 5/6 4*21 10:53 <b>Бал.</b> 9 559.00₴ Кред. ліміт 20 000₴', true),
  aaaaaa2: message('2026-12-10T10:00:05Z', '-59.00₴ Кафе. Kava 4*21 12:00 Бал. 9 500.00₴ Кред. ліміт 20 000₴', false),
}
for (let i = 0; i < 120; i++) inbox[`bulk-${i}`] = message('2026-12-12T10:00:00Z', `-1.00₴ Кафе. Kava 5*07 ${String(i % 24).padStart(2, '0')}:00 Бал. ${1000 - i}.00₴`, true)
const memory = new Map<string, string>()
const queries: string[] = []
let triggers: string[] = []
let down = false
const waiting: Promise<unknown>[] = []
const google = createContext({
  Gmail: { Users: { Messages: {
    list: (_: string, { q, pageToken, maxResults }: { q: string; pageToken?: string; maxResults: number }) => {
      if (!pageToken) queries.push(q)
      const from = Number(pageToken ?? 0)
      const ids = Object.keys(inbox)
      return { messages: ids.slice(from, from + maxResults).map((id) => ({ id })), nextPageToken: from + maxResults < ids.length ? String(from + maxResults) : undefined }
    },
    get: (_: string, id: string) => inbox[id],
  } } },
  Utilities: { base64DecodeWebSafe: (s: string) => [...Buffer.from(s, 'base64url')], newBlob: (b: number[]) => ({ getDataAsString: () => Buffer.from(b).toString() }) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: (k: string) => memory.get(k) ?? null, setProperty: (k: string, v: string) => void memory.set(k, v) }) },
  UrlFetchApp: { fetch: (url: string, o: { method: string; headers: Record<string, string>; payload: string }) => {
    if (!down) waiting.push(worker.fetch(new Request(url, { method: o.method.toUpperCase(), headers: o.headers, body: o.payload }), env).then((r) => same('the Worker takes what the script sends', r.status, 200)))
    return { getResponseCode: () => (down ? 502 : 200) }
  } },
  ScriptApp: { getProjectTriggers: () => [...triggers], deleteTrigger: (t: string) => void (triggers = triggers.filter((x) => x !== t)), newTrigger: (name: string) => ({ timeBased: () => ({ everyMinutes: (m: number) => ({ create: () => void triggers.push(`${name} ${m}`) }) }) }) },
})
await ask('POST', '/privat/remove', {}, me)
const live = (await ask('POST', '/privat/key', {}, me)).body.key as string
runInContext(mailScript(`${HOME}/api/privat/mail`, live), google)
runInContext('start(); start()', google)
await Promise.all(waiting)
const sent = (await ask('GET', '/privat', undefined, me)).body
const fromMail = privatView([], sent.letters, FIRST)
same('every letter arrives once', [sent.letters.length, fromMail.unread.length, typeof sent.mail.at], [122, 0, 'number'])
same('read as in the bank', fromMail.cards[0].ops.map((o) => [o.at, o.text, o.amount, o.balance]), [['2026-12-10T12:00', 'Kava', -59, -10500], ['2026-12-10T10:53', 'SALON 12, STREET 5/6', -441, -10441]])
same('the owner\'s address is not sent', JSON.stringify(sent.letters).includes('@'), false)
same('one trigger, every five minutes', triggers, ['send 5'])
same('the second time only new letters are asked for', [queries[0], /^label:Приват after:\d{10}$/.test(queries[1])], ['label:Приват', true])
const mark = [...memory.values()][0]
down = true
let thrown = ''
try { runInContext('send()', google) } catch (e) { thrown = (e as Error).message }
same('the app does not answer: the letters wait', [thrown.includes('502'), [...memory.values()][0] === mark], [true, true])
same('the script may only read mail', [JSON.parse(MANIFEST).oauthScopes.filter((s: string) => s.includes('gmail')), scriptKey === live], [['https://www.googleapis.com/auth/gmail.readonly'], false])

console.log(failures ? `${failures} FAILED` : 'all Privat checks passed')
process.exit(failures ? 1 : 0)
