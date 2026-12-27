import { ARCHIVE_KEY, SyncError, api, explain, getConfig, seal, setAlsoSync, unseal, type Sealed, type SyncConfig } from '../sync'
import { ersteStored, getBanks, rawDate, saveAccount, type AccountData, type StoredTx } from './erste'
import { extendSince, historySince, setLookup } from './history'
import { getMono, keepMono, monoStored, rowDate, type MonoData, type MonoRow } from './mono'

/*
 * The banks' operations, shared between the user's devices, so that each one asks
 * the banks only for what no device has loaded yet.
 *
 * They lie in the private repo of the sync (sync.ts), encrypted with the same
 * password: one file a month, so a finished month is not written again and again.
 * A file says for every account up to which moment its operations were read.  When
 * two devices differ, the one that read later is right about the days it has read;
 * nothing is ever deleted because a device lacks it.
 */

const FOLDER = 'operations'
/** a device tells the others at least this often how far it has read, even without new operations */
const TELL_EVERY = 12 * 3600
/** while the first load runs, uploads wait for each other this long */
const UPLOAD_GAP = 10 * 60_000
/** the banks are not kept waiting for GitHub longer than this */
const LOOKUP_LIMIT = 15_000

/** One account's operations of one month, and how far the account had been read when this was written. */
export type MonoPart = Pick<MonoData, 'from' | 'to' | 'empty' | 'balance' | 'rows'>
export type ErstePart = Pick<AccountData, 'fetchedAt' | 'historyComplete' | 'recentOnly' | 'balance' | 'balanceAt' | 'pending'> & { rows: StoredTx[] }

export interface MonthFile {
  since: string
  /** written last in its round: the other months hold everything it says was read */
  final: boolean
  mono: Record<string, MonoPart>
  erste: Record<string, ErstePart>
}

/** What was in a file when this device last saw it: a short print of each account's rows, and how far it was read. */
export interface Known {
  sha: string
  prints: Record<string, string>
  /** unix seconds; empty for a file that was not the last of its round */
  read: Record<string, number>
}

/** The connected accounts with their operations. */
export interface Device {
  since: string
  mono: MonoData[]
  erste: AccountData[]
}

export interface Store {
  /** month ("YYYY-MM") -> the file's sha */
  list(): Promise<Record<string, string>>
  get(month: string): Promise<MonthFile>
  /** the new sha, or null when another device wrote first */
  put(month: string, file: MonthFile, sha: string | undefined): Promise<string | null>
}

/* ---------- pure logic, see tools/archive-test.ts ---------- */

const byTime = (a: MonoRow, b: MonoRow) => b.time - a.time || (a.id < b.id ? 1 : -1)
const byDate = (a: StoredTx, b: StoredTx) => rawDate(b.raw).localeCompare(rawDate(a.raw)) || (a.key < b.key ? 1 : -1)

/** Which of the two read the bank later. */
const order = <T,>(a: T, b: T, read: (x: T) => number | undefined) => ((read(a) ?? 0) >= (read(b) ?? 0) ? [a, b] : [b, a])

export function mergeMono(a: MonoPart, b: MonoPart): MonoPart {
  const [newer, older] = order(a, b, (x) => x.to)
  const ids = new Set(newer.rows.map((r) => r.id))
  // a hold that the later one no longer has was cancelled
  const seen = (t: number) => newer.to != null && t >= newer.from! && t <= newer.to
  const rows = [...newer.rows, ...older.rows.filter((r) => !ids.has(r.id) && !seen(r.time))].sort(byTime)
  const joined = older.to != null && older.to >= newer.from! && older.from! < newer.from!
  const { from, empty } = joined ? older : newer
  return { from, to: newer.to, empty, balance: newer.balance, rows }
}

export function mergeErste(a: ErstePart, b: ErstePart): ErstePart {
  const [newer, older] = order(a, b, (x) => x.fetchedAt)
  const money = order(a, b, (x) => x.balanceAt)[0]
  const whole = [a, b].some((x) => x.historyComplete && !x.recentOnly)
  return {
    fetchedAt: newer.fetchedAt,
    historyComplete: a.historyComplete || b.historyComplete,
    recentOnly: whole ? false : newer.recentOnly,
    balance: money.balance,
    balanceAt: money.balanceAt,
    pending: newer.pending,
    rows: [...new Map([...older.rows, ...newer.rows].map((s) => [s.key, s])).values()].sort(byDate),
  }
}

const monoPart = (d: MonoData, month?: string): MonoPart => ({
  from: d.from, to: d.to, empty: d.empty, balance: d.balance,
  rows: d.rows.filter((r) => !month || rowDate(r).startsWith(month)).sort(byTime),
})
const erstePart = (d: AccountData, month?: string): ErstePart => ({
  fetchedAt: d.fetchedAt, historyComplete: d.historyComplete, recentOnly: d.recentOnly, balance: d.balance, balanceAt: d.balanceAt, pending: d.pending,
  rows: d.booked.filter((s) => !month || rawDate(s.raw).startsWith(month)).sort(byDate),
})

function print(rows: unknown[] | undefined): string {
  if (!rows?.length) return ''
  const s = JSON.stringify(rows)
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return `${rows.length}.${s.length}.${(h >>> 0).toString(36)}`
}

type Parts = Pick<MonthFile, 'mono' | 'erste'>
const split = (d: Device, month?: string): Parts => ({
  mono: Object.fromEntries(d.mono.map((x) => [x.id, monoPart(x, month)])),
  erste: Object.fromEntries(d.erste.map((x) => [x.hash, erstePart(x, month)])),
})
const each = <T,>(p: Parts, f: (key: string, part: MonoPart | ErstePart, read: number | undefined) => T): T[] => [
  ...Object.entries(p.mono).map(([id, x]) => f(`mono ${id}`, x, x.to)),
  ...Object.entries(p.erste).map(([hash, x]) => f(`erste ${hash}`, x, x.fetchedAt && Math.floor(x.fetchedAt / 1000))),
]
const describe = (sha: string, file: MonthFile): Known => {
  const known: Known = { sha, prints: {}, read: {} }
  each(file, (key, part, read) => {
    if (part.rows.length) known.prints[key] = print(part.rows)
    if (read && file.final) known.read[key] = read
  })
  return known
}
const samePrints = (a: Known, b: Known) => [...Object.keys(a.prints), ...Object.keys(b.prints)].every((key) => a.prints[key] === b.prints[key])

const monthsOf = (d: Device) => new Set([...d.mono.flatMap((x) => x.rows.map((r) => rowDate(r).slice(0, 7))), ...d.erste.flatMap((x) => x.booked.map((s) => rawDate(s.raw).slice(0, 7)))].filter(Boolean))

/**
 * One round: takes what other devices added, then adds what they lack.
 * `known` is kept between rounds and updated here.  False when another device
 * wrote at the same moment: the round has to be repeated.
 */
export async function exchange(
  store: Store, device: { read(): Device; save(d: Device): void }, known: Record<string, Known>, now: number, mayUpload: boolean,
): Promise<boolean> {
  const shas = await store.list()
  for (const month of Object.keys(known)) if (!shas[month]) delete known[month]

  const before = device.read()
  const differs = (month: string) => each(split(before, month), (key, part) => print(part.rows) !== (known[month]?.prints[key] ?? '')).some(Boolean)
  const told = (key: string) => Math.max(0, ...Object.values(known).map((k) => k.read[key] ?? 0))
  const late = mayUpload && each(split(before, 'none'), (key, _, read) => !!read && read - told(key) > TELL_EVERY).some(Boolean)
  // a bank connected anew, or operations lost on this device: known files are read again
  const behind = each(split(before, 'none'), (key, _, read) => (read ?? 0) < told(key)).some(Boolean)
  const thisMonth = new Date(now).toISOString().slice(0, 7)
  const months = [...new Set([...Object.keys(shas), ...monthsOf(before), ...(late ? [thisMonth] : [])])]
    .filter((m) => (shas[m] && (behind || shas[m] !== known[m]?.sha)) || (late && m === thisMonth) || (mayUpload && differs(m)))
    .sort()
  if (!months.length) return true

  // every file is read before anything changes: a half-read archive must not look complete
  const files = new Map(await Promise.all(months.map(async (m) => [m, shas[m] ? await store.get(m) : null] as const)))
  const mine = device.read() // the banks may have answered meanwhile
  const all = split(mine)
  const since = [mine.since, ...[...files.values()].flatMap((f) => (f ? [f.since] : []))].sort()[0]
  const want = new Map<string, MonthFile>()
  for (const [month, file] of files) {
    const here = split(mine, month)
    const both: MonthFile = { since, final: false, mono: { ...file?.mono }, erste: { ...file?.erste } }
    for (const [id, part] of Object.entries(here.mono)) {
      const theirs = file?.mono[id]
      both.mono[id] = theirs ? mergeMono(part, theirs) : part
      if (theirs && file?.final) all.mono[id] = { ...mergeMono({ ...all.mono[id], rows: [] }, { ...theirs, rows: [] }), rows: all.mono[id].rows }
    }
    for (const [hash, part] of Object.entries(here.erste)) {
      const theirs = file?.erste[hash]
      both.erste[hash] = theirs ? mergeErste(part, theirs) : part
      if (theirs && file?.final) all.erste[hash] = { ...mergeErste({ ...all.erste[hash], rows: [] }, { ...theirs, rows: [] }), rows: all.erste[hash].rows }
    }
    want.set(month, both)
  }

  const other = (date: string) => !want.has(date.slice(0, 7))
  device.save({
    since,
    mono: mine.mono.map((d) => {
      const { rows: _, ...read } = all.mono[d.id]
      return { ...d, ...read, rows: [...d.rows.filter((r) => other(rowDate(r))), ...[...want.values()].flatMap((f) => f.mono[d.id].rows)].sort(byTime) }
    }),
    erste: mine.erste.map((d) => {
      const { rows: _, ...read } = all.erste[d.hash]
      return { ...d, ...read, booked: [...d.booked.filter((s) => other(rawDate(s.raw))), ...[...want.values()].flatMap((f) => f.erste[d.hash].rows)].sort(byDate) }
    }),
  })

  const upload: string[] = []
  for (const [month, file] of want) {
    for (const id of Object.keys(all.mono)) file.mono[id] = { ...all.mono[id], rows: file.mono[id].rows }
    for (const hash of Object.keys(all.erste)) file.erste[hash] = { ...all.erste[hash], rows: file.erste[hash].rows }
    const theirs = files.get(month)
    const old = theirs && describe(shas[month], theirs)
    const same = old && samePrints(old, describe('', file)) && !(late && month === thisMonth)
    if (mayUpload && !same) upload.push(month)
    else if (old) known[month] = old
  }
  // only the last file says how far the accounts are read: by then the rows of the others are there
  for (const month of upload) {
    const file = { ...want.get(month)!, final: month === upload[upload.length - 1] }
    const sha = await store.put(month, file, shas[month])
    if (!sha) return false
    known[month] = describe(sha, file)
  }
  return true
}

/* ---------- the files in GitHub ---------- */

interface Envelope extends Sealed {
  app: 'nalogi-operations'
  v: 1
}

const pass = async (bytes: Uint8Array, through: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(through)).arrayBuffer())

/** a salt already in use, so the key is not derived again */
let salt: string | undefined

export async function pack(file: MonthFile, password: string): Promise<string> {
  const packed = await pass(new TextEncoder().encode(JSON.stringify(file)), new CompressionStream('gzip'))
  const sealed = await seal(packed, password, salt)
  salt = sealed.salt
  return JSON.stringify({ app: 'nalogi-operations', v: 1, ...sealed } satisfies Envelope)
}

export async function unpack(text: string, password: string): Promise<MonthFile> {
  const env = JSON.parse(text) as Envelope
  if (env.app !== 'nalogi-operations') throw new SyncError(`В папке ${FOLDER} лежит чужой файл`)
  const packed = await unseal(env, password)
  salt = env.salt
  return JSON.parse(new TextDecoder().decode(await pass(packed, new DecompressionStream('gzip'))))
}

let uploadedAt = 0

const github = (cfg: SyncConfig): Store => ({
  async list() {
    const res = await api(cfg, `/contents/${FOLDER}`)
    if (res.status === 404) return {}
    if (!res.ok) throw explain(res.status)
    const files = (await res.json()) as { name: string; sha: string }[]
    return Object.fromEntries(files.flatMap((f) => (/^\d{4}-\d\d\.enc\.json$/.test(f.name) ? [[f.name.slice(0, 7), f.sha]] : [])))
  },
  async get(month) {
    const res = await api(cfg, `/contents/${FOLDER}/${month}.enc.json`, {}, 'application/vnd.github.raw+json')
    if (!res.ok) throw explain(res.status)
    return unpack(await res.text(), cfg.password)
  },
  async put(month, file, sha) {
    const content = btoa(await pack(file, cfg.password))
    const res = await api(cfg, `/contents/${FOLDER}/${month}.enc.json`, { method: 'PUT', body: JSON.stringify({ message: `operations ${month}`, content, ...(sha ? { sha } : {}) }) })
    if (res.status === 409 || res.status === 422) return null
    if (!res.ok) throw explain(res.status)
    uploadedAt = Date.now()
    return (await res.json()).content.sha
  },
})

/* ---------- this device ---------- */

/** how many bank loads wait for the archive now */
let waiting = 0

const device = {
  read(): Device {
    const mono = getMono()
    const banks = getBanks()
    return {
      since: historySince(),
      mono: (mono.saved?.accounts ?? []).map((a) => mono.data[a.id] ?? { id: a.id, rows: [] }),
      erste: (banks.session?.accounts ?? []).map((a) => banks.data[a.hash] ?? { hash: a.hash, booked: [], pending: [] }),
    }
  },
  save(d: Device) {
    const text = (x: unknown) => JSON.stringify(x)
    const now = device.read()
    extendSince(d.since)
    const changed = d.mono.filter((x, i) => text(monoPart(x)) !== text(monoPart(now.mono[i])))
    if (changed.length) void keepMono(changed)
    d.erste.forEach((x, i) => {
      if (text(erstePart(x)) !== text(erstePart(now.erste[i]))) void saveAccount(x)
    })
  },
}

async function round() {
  const cfg = getConfig()
  if (!cfg) return
  await Promise.all([monoStored, ersteStored])
  if (!getMono().saved && !getBanks().session) return
  let known: Record<string, Known> = {}
  try {
    known = JSON.parse(localStorage.getItem(ARCHIVE_KEY) ?? '{}')
  } catch {
    /* read everything again */
  }
  const mayUpload = waiting > 0 || !getMono().left || Date.now() - uploadedAt > UPLOAD_GAP
  try {
    for (let tries = 3; tries > 0; tries--) if (await exchange(github(cfg), device, known, Date.now(), mayUpload)) break
  } finally {
    // the sync may have been switched off or moved meanwhile
    const same = getConfig()
    if (same?.repo === cfg.repo && same.password === cfg.password) {
      try {
        localStorage.setItem(ARCHIVE_KEY, JSON.stringify(known))
      } catch {
        /* storage unavailable: the next start reads everything again */
      }
    }
  }
}

let last: Promise<void> = Promise.resolve()
/** Rounds never overlap: each starts when the one before has ended. */
const share = () => (last = last.catch(() => {}).then(round))

export function startArchive() {
  setAlsoSync(share)
  setLookup(async () => {
    if (!getConfig() || navigator.onLine === false) return
    waiting++
    try {
      await Promise.race([share(), new Promise((ok) => setTimeout(ok, LOOKUP_LIMIT))])
    } finally {
      waiting--
    }
  })
}
