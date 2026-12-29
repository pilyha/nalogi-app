/*
 * PrivatBank's operations.  The bank has no API for personal cards, so they come
 * from its letters, sent here by a script in the owner's Gmail, and from statement
 * files loaded in the app.  Both are kept as they came, encrypted, one record a
 * month; the app makes operations of them.
 *
 * The script has a key of its own, which can only add letters: it reads nothing.
 */
import { change, readAll, remove, secretOf, type KeysAnswer, type KeysEnv } from './keys'
import { sameText } from './text'

const MONTH = 'privat-'
const MAIL = 'privatmail'
const MAX_ROWS = 5000
const MAX_LETTERS = 200

interface Row {
  card: string
  at: string
  category: string
  text: string
  amount: number
  currency: string
  balance: number | null
  since: string
  until: string
}
interface Letter {
  id: string
  at: number
  text: string
}
interface Month {
  rows: Record<string, Row>
  letters: Record<string, Letter>
}
interface Mail {
  key: string
  /** when the script last came, ms */
  at: number | null
}

const short = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
const money = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

const isDay = (v: unknown) => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v)
const isRow = (r: any): r is Row =>
  !!r && short(r.card, 20) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(r.at) && short(r.category, 100) && short(r.text, 500)
  && money(r.amount) && short(r.currency, 8) && (r.balance === null || money(r.balance)) && isDay(r.since) && isDay(r.until)
const isLetter = (l: any): l is Letter => !!l && typeof l.id === 'string' && /^[\w-]{6,64}$/.test(l.id) && money(l.at) && l.at > 1.5e12 && l.at < 4e12 && short(l.text, 600)

/** Two operations of one card never leave the same balance at the same second. */
const rowKey = (r: Row) => `${r.card} ${r.at} ${r.amount} ${r.balance}`

async function add(env: KeysEnv, rows: Row[], letters: Letter[]): Promise<void> {
  const months = new Map<string, Month>()
  const month = (name: string) => {
    if (!months.has(name)) months.set(name, { rows: {}, letters: {} })
    return months.get(name)!
  }
  for (const r of rows) month(r.at.slice(0, 7)).rows[rowKey(r)] = pick(r)
  for (const l of letters) month(new Date(l.at).toISOString().slice(0, 7)).letters[l.id] = { id: l.id, at: l.at, text: l.text }
  for (const [name, more] of months) {
    await change<Month>(env, MONTH + name, (old) => {
      const all: Month = { rows: { ...old?.rows }, letters: { ...old?.letters, ...more.letters } }
      for (const [key, r] of Object.entries(more.rows)) {
        const before = all.rows[key]
        all.rows[key] = before ? { ...r, since: before.since < r.since ? before.since : r.since, until: before.until > r.until ? before.until : r.until } : r
      }
      return all
    })
  }
}

const pick = (r: Row): Row => ({
  card: r.card, at: r.at, category: r.category, text: r.text, amount: r.amount, currency: r.currency, balance: r.balance, since: r.since, until: r.until,
})

const bad: KeysAnswer = { status: 400, body: { error: 'BAD_REQUEST' } }
const ok: KeysAnswer = { status: 200, body: {} }

/** Answers /privat... for a signed-in device. */
export async function privat(method: string, path: string, body: Record<string, unknown> | null, env: KeysEnv): Promise<KeysAnswer> {
  if (!env.KEYS) return { status: 500, body: { error: 'KEYS_NOT_AVAILABLE' } }

  if (method === 'GET' && path === '/privat') {
    const [months, mail] = await Promise.all([readAll<Month>(env, MONTH), secretOf<Mail>(env, MAIL)])
    return {
      status: 200,
      body: {
        rows: months.flatMap((m) => Object.values(m.rows)),
        letters: months.flatMap((m) => Object.values(m.letters)),
        mail: mail && { at: mail.at },
      },
    }
  }

  if (method === 'POST' && path === '/privat/rows') {
    const rows = body?.rows
    if (!Array.isArray(rows) || rows.length > MAX_ROWS || !rows.every(isRow)) return bad
    await add(env, rows, [])
    return ok
  }

  // a new key for the mail script; the one before stops working
  if (method === 'POST' && path === '/privat/key') {
    const key = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('')
    await change<Mail>(env, MAIL, () => ({ key, at: null }))
    return { status: 200, body: { key } }
  }

  if (method === 'POST' && path === '/privat/remove') {
    await Promise.all([remove(env, `${MONTH}*`), remove(env, MAIL)])
    return ok
  }
  return { status: 404, body: { error: 'NOT_FOUND' } }
}

/** Takes letters from the mail script, which shows its key instead of a sign-in. */
export async function privatMail(request: Request, env: KeysEnv): Promise<KeysAnswer> {
  const given = (request.headers.get('Authorization') ?? '').replace(/^Bearer /, '')
  const mail = env.KEYS && given ? await secretOf<Mail>(env, MAIL) : null
  if (!mail || !sameText(given, mail.key)) return { status: 401, body: { error: 'BAD_MAIL_KEY' } }
  const body = (await request.json().catch(() => null)) as { letters?: unknown } | null
  const letters = body?.letters
  if (!Array.isArray(letters) || letters.length > MAX_LETTERS || !letters.every(isLetter)) return bad
  await add(env, [], letters)
  await change<Mail>(env, MAIL, (old) => ({ key: old?.key ?? mail.key, at: Date.now() }))
  return ok
}
