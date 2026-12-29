import { useSyncExternalStore } from 'react'
import { loadExcelJS } from '../excel'
import { call, getBanks, subscribeBanks } from './erste'
import { historySince } from './history'
import { privatView, readStatement, type PrivatLetter, type PrivatRow, type PrivatView } from './privat-data'

/*
 * PrivatBank's cards.  The Worker keeps the letters and statement files
 * (worker/src/privat.ts); every signed-in device takes them from there and keeps
 * a copy for the time without a network.
 */

const FRESH = 60_000

interface Saved {
  rows: PrivatRow[]
  letters: PrivatLetter[]
  /** the mail script: null when it has no key, `at` is when it last came */
  mail: { at: number | null } | null
  /** when this was read, ms */
  at: number
}

export interface PrivatState {
  saved: Saved | null
  view: PrivatView
  busy: boolean
  error: string | null
}

const NOTHING: PrivatView = { cards: [], unread: [] }

/* ---------- storage ---------- */

let dbPromise: Promise<IDBDatabase> | null = null
function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('nalogi-privat', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('all')
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return dbPromise
}
async function dbRun<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const store = (await db()).transaction('all', mode).objectStore('all')
  return new Promise((resolve, reject) => {
    const req = run(store)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

/* ---------- state ---------- */

let state: PrivatState = { saved: null, view: NOTHING, busy: false, error: null }
const listeners = new Set<() => void>()
function setState(patch: Partial<PrivatState>) {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}
export const subscribePrivat = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}
export const getPrivat = () => state
export const usePrivat = () => useSyncExternalStore(subscribePrivat, () => state)

const show = (saved: Saved) => setState({ saved, view: privatView(saved.rows, saved.letters, historySince(), saved.mail?.at) })
const text = (e: unknown) => (e instanceof Error ? e.message : String(e))

/* ---------- what the UI calls ---------- */

export async function refreshPrivat() {
  if (state.busy || !getBanks().settings) return
  setState({ busy: true, error: null })
  try {
    const saved: Saved = { ...(await call<Omit<Saved, 'at'>>('/privat')), at: Date.now() }
    show(saved)
    await dbRun('readwrite', (s) => s.put(saved, 'saved')).catch(() => {})
  } catch (e) {
    if (getBanks().settings) setState({ error: `Приват: ${text(e)}` }) // signed out: the settings ask for the password
  } finally {
    setState({ busy: false })
  }
}

/** Adds statement files from Privat24; returns what was found in them, or throws with the reason. */
export async function addStatements(files: File[]): Promise<{ rows: number; cards: string[] }> {
  const ExcelJS = await loadExcelJS()
  const rows: PrivatRow[] = []
  for (const file of files) {
    const found = await readFile(ExcelJS, await file.arrayBuffer())
    if (!found) throw new Error(`«${file.name}» не похож на выписку из Приват24`)
    rows.push(...found)
  }
  if (!rows.length) throw new Error('В выписке нет операций: выбери период пошире')
  await call('/privat/rows', { rows })
  await refreshPrivat()
  return { rows: rows.length, cards: [...new Set(rows.map((r) => r.card.slice(-4)))] }
}

export async function readFile(ExcelJS: any, data: ArrayBuffer): Promise<PrivatRow[] | null> {
  const book = new ExcelJS.Workbook()
  try {
    await book.xlsx.load(data)
  } catch {
    return null
  }
  const cells: unknown[][] = []
  book.worksheets[0]?.eachRow((row: any) => {
    // the first element of `values` is always empty
    cells.push(Array.from(row.values as unknown[]).slice(1).map((v) => (v && typeof v === 'object' ? (v as any).richText?.map((t: any) => t.text).join('') ?? '' : v)))
  })
  return readStatement(cells)
}

/** A new key for the mail script; the script made before stops working. */
export async function newMailKey(): Promise<string> {
  const { key } = await call<{ key: string }>('/privat/key', {})
  void refreshPrivat()
  return key
}

/** Takes the copy away from this device; the Worker keeps its own. */
export async function forgetPrivat() {
  setState({ saved: null, view: NOTHING, error: null })
  await dbRun('readwrite', (s) => s.clear()).catch(() => {})
}

/** Removes everything about PrivatBank from the Worker and from this device. */
export async function removePrivat() {
  await call('/privat/remove', {})
  await forgetPrivat()
  await refreshPrivat()
}

let starting = false
export async function initPrivat() {
  if (starting) return
  starting = true
  const kept = await dbRun<Saved | undefined>('readonly', (s) => s.get('saved')).catch(() => undefined)
  if (kept && !state.saved) show(kept)
  const wake = () => {
    if (document.visibilityState === 'visible' && getBanks().settings && Date.now() - (state.saved?.at ?? 0) > FRESH) void refreshPrivat()
  }
  document.addEventListener('visibilitychange', wake)
  let signedIn = !!getBanks().settings
  subscribeBanks(() => {
    const now = !!getBanks().settings
    const back = now && !signedIn
    signedIn = now
    if (back) wake()
  })
  wake()
}
