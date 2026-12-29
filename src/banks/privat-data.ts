/*
 * PrivatBank's operations from two sources: its letters, one for each operation,
 * and the statement file from Privat24.  Pure logic, see tools/privat-test.ts.
 *
 * A letter comes at once but may be missed, and says only part of the card number;
 * the file is complete for its days.  The same operation in both counts once, and
 * keeps the same id, so the user's corrections survive a later file.
 */

/** A row of the statement file. */
export interface PrivatRow {
  /** "5222*0007": the digits the bank shows */
  card: string
  /** "2026-12-24T11:37:17", Kyiv time */
  at: string
  category: string
  text: string
  /** in the card's currency, negative is money out */
  amount: number
  currency: string
  /** own money left after it, without the credit limit */
  balance: number | null
  /** the first and the last day of the file: between them the account's operations are complete */
  since: string
  until: string
}

/** A letter as the mail script sends it. */
export interface PrivatLetter {
  id: string
  /** when it came, ms */
  at: number
  text: string
}

export interface PrivatOp {
  /** the same whether it came by letter or from the file */
  id: string
  /** the card it was made with: "·1234" */
  card: string
  /** "2026-12-24T11:37", Kyiv time */
  at: string
  category: string
  text: string
  amount: number
  currency: string
  balance: number | null
}

/** An account; most have one card. */
export interface PrivatCard {
  hash: string
  label: string
  /** its other cards: "·1234" */
  others: string[]
  currency: string
  /** own money: a used credit limit is a debt */
  balance: number | null
  /** operations are known from this day to that one */
  since: string
  until: string
  /** days between which something is missing: the balances don't add up */
  gaps: { from: string; to: string }[]
  /** the newest first */
  ops: PrivatOp[]
}

export interface PrivatView {
  cards: PrivatCard[]
  /** letters that were not understood, the newest first */
  unread: PrivatLetter[]
}

/* ---------- Kyiv time ---------- */

const kyiv = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv', dateStyle: 'short', timeStyle: 'medium' })
/** "2026-12-24T11:37:17" */
export const kyivTime = (ms: number) => kyiv.format(ms).replace(' ', 'T')

/** Unix seconds of a moment in Kyiv, whichever time it keeps on that day. */
export function kyivUnix(at: string): number {
  const utc = Date.parse(`${at.length === 16 ? `${at}:00` : at}Z`)
  const summer = utc - 3 * 3600_000
  return (kyivTime(summer).slice(0, 16) === at.slice(0, 16) ? summer : utc - 2 * 3600_000) / 1000
}

/* ---------- letters ---------- */

const CURRENCY: Record<string, string> = { '₴': 'UAH', грн: 'UAH', $: 'USD', '€': 'EUR', zł: 'PLN' }
const currencyOf = (sign: string) => CURRENCY[sign.toLowerCase().replace(/\.$/, '')] ?? sign
const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" }
const clean = (s: string) =>
  s.replace(/&(amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e]).replace(/[\u00ad\u034f\u200b-\u200f\u2060\ufeff]/g, '').replace(/\s+/g, ' ').trim()
const number = (s: string) => Number(s.replace(/ /g, '').replace(',', '.'))

const NUM = '\\d[\\d ]*(?:[.,]\\d+)?'
const CUR = '[₴$€£]|грн\\.?|[A-Za-złŁ]{2,3}'
/** -1.5$(60.00₴) Категорія. SHOP, STREET 1 5*12 10:53 Бал. 1 000.00₴ Кред. ліміт 5 000₴ */
const LETTER = new RegExp(
  `(?:^| )([+−-]?) ?(${NUM}) ?(${CUR})(?: ?\\( ?(${NUM}) ?(${CUR}) ?\\))? (.*?) ?(\\d\\*\\d\\d) (\\d\\d?:\\d\\d)`
  + `(?: Бал\\. ?([−-]?${NUM}) ?(${CUR}))?(?: Кред\\. ?л[іi]м[іi]т ?(${NUM}))?`, 'i')

type Read = Omit<PrivatOp, 'id' | 'card'> & { mask: string }

/** What a letter says, or null when it is not about an operation we know how to read. */
export function readLetter(letter: PrivatLetter): Read | null {
  const m = LETTER.exec(clean(letter.text))
  if (!m) return null
  const [, sign, given, givenSign, inCard, cardSign, middle, mask, time, left, leftSign, limit] = m
  const came = kyivTime(letter.at)
  const hhmm = time.padStart(5, '0')
  // the letter names no day: just before midnight it comes on the next one
  const day = hhmm > came.slice(11, 16) && Number(hhmm.slice(0, 2)) - Number(came.slice(11, 13)) > 12
    ? new Date(Date.parse(`${came.slice(0, 10)}T00:00:00Z`) - 86400_000).toISOString().slice(0, 10)
    : came.slice(0, 10)
  const dot = middle.indexOf('. ')
  const amount = number(inCard ?? given)
  return {
    mask,
    at: `${day}T${hhmm}`,
    category: dot > 0 ? middle.slice(0, dot) : '',
    text: (dot > 0 ? middle.slice(dot + 2) : middle).trim(),
    amount: sign === '-' || sign === '−' ? -amount : amount,
    currency: currencyOf(cardSign ?? (leftSign || givenSign)),
    // the bank adds the credit limit to what is left
    balance: left ? round(number(left.replace('−', '-')) - (limit ? number(limit) : 0)) : null,
  }
}

const round = (n: number) => Math.round(n * 100) / 100

/* ---------- both sources together ---------- */

const maskOf = (card: string) => `${card[0]}*${card.slice(-2)}`

interface Item extends Read {
  /** the card's digits, or only what a letter shows of them */
  card: string
  /** order inside a minute */
  second: number
  fromFile: boolean
}

const MINUTE = 60
const follows = (before: Item | undefined, item: Item) =>
  before?.balance == null || item.balance == null || Math.abs(before.balance + item.amount - item.balance) < 0.015
const inOrder = (items: Item[]) => [...items].sort((a, b) => a.at.localeCompare(b.at) || a.second - b.second)
const breaks = (items: Item[]) => items.filter((item, i) => !follows(items[i - 1], item)).length

/** Two cards of one account: an operation by one goes on from the balance that the other left. */
function oneAccount(a: Item[], b: Item[]): boolean {
  if (a[0].currency !== b[0].currency) return false
  const all = inOrder([...a, ...b])
  // two empty accounts have the same balance too
  const handed = all.some((item, i) => i > 0 && all[i - 1].card !== item.card && !!all[i - 1].balance && item.balance != null && follows(all[i - 1], item))
  return handed && breaks(all) <= breaks(a) + breaks(b)
}

/** The accounts with their operations; days before `first` are left out.  `mailAt` is when the letters were last checked, ms. */
export function privatView(rows: PrivatRow[], letters: PrivatLetter[], first: string, mailAt: number | null = null): PrivatView {
  const known = [...new Set(rows.map((r) => r.card))]
  const byCard = new Map<string, Item[]>()
  const add = (item: Item) => {
    const list = byCard.get(item.card)
    if (list) list.push(item)
    else byCard.set(item.card, [item])
  }
  // the file goes from the newest to the oldest, also inside one second
  for (const r of [...rows].reverse()) {
    add({
      card: r.card, mask: maskOf(r.card), at: r.at.slice(0, 16), second: Number(r.at.slice(17, 19)), category: r.category, text: clean(r.text),
      amount: r.amount, currency: r.currency, balance: r.balance, fromFile: true,
    })
  }

  const unread: PrivatLetter[] = []
  const taken = new Set<Item>()
  for (const letter of [...letters].sort((a, b) => a.at - b.at)) {
    const read = readLetter(letter)
    if (!read) {
      unread.unshift(letter)
      continue
    }
    const cards = known.filter((c) => maskOf(c) === read.mask)
    const unix = kyivUnix(read.at)
    const twin = cards.flatMap((c) => byCard.get(c)!)
      .find((i) => i.fromFile && !taken.has(i) && i.amount === read.amount && Math.abs(kyivUnix(i.at) - unix) <= MINUTE)
    if (twin) taken.add(twin)
    else add({ ...read, card: cards.length === 1 ? cards[0] : read.mask, second: Math.min(59, Math.max(0, letter.at / 1000 - unix)), fromFile: false })
  }

  const accounts = [...byCard.values()].map(inOrder)
  for (let i = 0; i < accounts.length; i++) {
    for (let k = i + 1; k < accounts.length; k++) {
      if (!oneAccount(accounts[i], accounts[k])) continue
      accounts[i] = inOrder([...accounts[i], ...accounts.splice(k, 1)[0]])
      k = i
    }
  }

  const alike = (card: string) => known.filter((c) => maskOf(c) === maskOf(card)).length > 1
  const seen = new Map<string, number>()
  const cards = accounts.map((items): PrivatCard => {
    const numbers = [...new Set(items.map((i) => i.card))]
    const uses = (card: string) => items.filter((i) => i.card === card).length
    const [main, ...others] = [...numbers].sort((a, b) => uses(b) - uses(a))
    const short = (card: string) => (known.includes(card) ? `·${card.slice(-4)}` : card)
    const files = rows.filter((r) => numbers.includes(r.card))
    const last = [...items].reverse().find((i) => i.balance != null)
    const ops = items.map(({ mask, card, at, category, text, amount, currency, balance }): PrivatOp => {
      const id = `privat:${mask.slice(-2)}:${at}:${amount}`
      const n = (seen.get(id) ?? 0) + 1
      seen.set(id, n)
      return { id: n > 1 ? `${id}:${n}` : id, card: short(card), at, category, text, amount, currency, balance }
    })
    return {
      // the card it began with: a card added or replaced later changes nothing
      hash: `privat:${known.includes(numbers[0]) && alike(numbers[0]) ? numbers[0] : items[0].mask}`,
      label: `Приват ${short(main)}`,
      others: others.map(short),
      currency: (last ?? items[0]).currency,
      balance: last?.balance ?? null,
      since: [items[0].at.slice(0, 10), ...files.map((r) => r.since)].sort()[0],
      until: [items[items.length - 1].at.slice(0, 10), ...files.map((r) => r.until), ...(mailAt ? [kyivTime(mailAt).slice(0, 10)] : [])].sort().pop()!,
      gaps: items.flatMap((item, i) => (follows(items[i - 1], item) ? [] : [{ from: items[i - 1].at.slice(0, 10), to: item.at.slice(0, 10) }])),
      ops: ops.filter((o) => o.at >= first).reverse(),
    }
  })
  return { cards: cards.sort((a, b) => a.hash.localeCompare(b.hash)), unread }
}

export const kyivToday = () => kyivTime(Date.now()).slice(0, 10)

/** Whether some of the account's operations of the month ("YYYY-MM") are not known. */
export function incomplete(card: PrivatCard, month: string, today = kyivToday()): boolean {
  return card.since > `${month}-01` || (card.until < today && card.until < lastDay(month))
    || card.gaps.some((g) => g.from.slice(0, 7) <= month && g.to.slice(0, 7) >= month)
}
const lastDay = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10)

/* ---------- the statement file ---------- */

const COLUMNS = {
  at: 'дата', category: 'категорія', card: 'картка', text: 'опис операції', amount: 'сума в валюті картки',
  currency: 'валюта картки', balance: 'залишок на кінець періоду',
} as const
const DATE = /^(\d\d)\.(\d\d)\.(\d{4})(?: (\d\d:\d\d(?::\d\d)?))?/
const PERIOD = /(\d\d\.\d\d\.\d{4}) ?[-–—] ?(\d\d\.\d\d\.\d{4})/

const isoDay = (s: string) => {
  const m = DATE.exec(s)
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null
}

/** Rows of the file's sheet, given as plain cell values; null when it is not a Privat24 statement. */
export function readStatement(cells: unknown[][]): PrivatRow[] | null {
  const word = (v: unknown) => clean(String(v ?? '')).toLowerCase()
  const head = cells.findIndex((r) => Object.values(COLUMNS).every((name) => r.some((v) => word(v) === name)))
  if (head < 0) return null
  const col = Object.fromEntries(Object.entries(COLUMNS).map(([key, name]) => [key, cells[head].findIndex((v) => word(v) === name)])) as Record<keyof typeof COLUMNS, number>
  const period = cells.slice(0, head).flat().map((v) => PERIOD.exec(String(v ?? ''))).find(Boolean)
  const value = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? number(clean(v).replace('−', '-')) : NaN)
  const rows = cells.slice(head + 1).flatMap((r): PrivatRow[] => {
    const when = DATE.exec(String(r[col.at] ?? ''))
    const digits = String(r[col.card] ?? '').match(/\d+/g)
    const amount = value(r[col.amount])
    if (!when || !digits || Number.isNaN(amount)) return []
    const balance = value(r[col.balance])
    return [{
      card: digits.length > 1 ? `${digits[0]}*${digits[digits.length - 1]}` : digits[0],
      at: `${when[3]}-${when[2]}-${when[1]}T${(when[4] ?? '00:00').padEnd(8, ':00')}`,
      category: clean(String(r[col.category] ?? '')),
      text: clean(String(r[col.text] ?? '')),
      amount: round(amount),
      currency: clean(String(r[col.currency] ?? '')) || 'UAH',
      balance: Number.isNaN(balance) ? null : round(balance),
      since: '',
      until: '',
    }]
  })
  const days = rows.map((r) => r.at.slice(0, 10)).sort()
  const since = (period && isoDay(period[1])) ?? days[0]
  const until = (period && isoDay(period[2])) ?? days[days.length - 1]
  return rows.map((r) => ({ ...r, since, until }))
}
