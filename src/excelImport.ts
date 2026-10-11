import { MONTHS, TAX_KINDS, TAX_SHORT, newYear, uid } from './calc'
import { BACKUP_MARK, BACKUP_SHEET, loadExcelJS } from './excel'
import { parseAmount } from './format'
import { normalize } from './store'
import type { Account, AppData, Currency, IncomeEntry, Rates, TaxKind, YearData } from './types'

/*
 * Reads the visible sheets of a workbook, so edits made in Excel come through.
 * Two layouts are understood:
 *  - the book the app exports (year sheets, «Счета», month-end table at A23);
 *  - the original «Налоги.xlsx» (accounts in N:P of a year sheet, month-end
 *    balances as label/value pairs in column Q, rates in W).
 * Year sheets share the columns: A month, B income, C/D taxes, E (or D) dollars, I ЕСВ.
 */

type Sheet = any

/* ---------- cell values ---------- */

const isFormula = (v: any) => v && typeof v === 'object' && ('formula' in v || 'sharedFormula' in v)

function text(v: any): string {
  if (v == null) return ''
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number') return String(v)
  if (v.richText) return v.richText.map((t: any) => t.text).join('').trim()
  if (isFormula(v)) return text(v.result)
  if (v.text) return String(v.text).trim()
  return ''
}

/** Evaluates plain arithmetic like "5708/3" or " 30962 + 32181" — never anything else. */
export function evalArithmetic(src: string): number | null {
  const s = src.replace(/\s+/g, '').replace(/,/g, '.')
  if (!/^[-+*/().\d]+$/.test(s)) return null
  let i = 0
  const num = (): number => {
    if (s[i] === '(') {
      i++
      const v = expr()
      if (s[i++] !== ')') throw new Error()
      return v
    }
    if (s[i] === '-') {
      i++
      return -num()
    }
    const m = /^\d+(\.\d+)?/.exec(s.slice(i))
    if (!m) throw new Error()
    i += m[0].length
    return parseFloat(m[0])
  }
  const term = (): number => {
    let v = num()
    while (s[i] === '*' || s[i] === '/') v = s[i++] === '*' ? v * num() : v / num()
    return v
  }
  const expr = (): number => {
    let v = term()
    while (s[i] === '+' || s[i] === '-') v = s[i++] === '+' ? v + term() : v - term()
    return v
  }
  try {
    const v = expr()
    return i === s.length && Number.isFinite(v) ? v : null
  } catch {
    return null
  }
}

function num(v: any): number | null {
  if (v == null || v === '') return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string') {
    const n = parseAmount(v)
    return Number.isNaN(n) ? null : n
  }
  if (isFormula(v)) {
    if (typeof v.result === 'number') return v.result
    return v.formula ? evalArithmetic(v.formula) : null
  }
  if (v.richText) return num(text(v))
  return null
}

const formulaOf = (v: any): string => (isFormula(v) ? String(v.formula ?? v.sharedFormula ?? '') : '')

/** "=135077+55950" -> [135077, 55950]; anything else -> its value as one payment. */
function payments(v: any): number[] {
  const f = formulaOf(v).replace(/\s+/g, '')
  if (/^\d+(\.\d+)?(\+\d+(\.\d+)?)*$/.test(f)) return f.split('+').map(Number).filter((n) => n !== 0)
  const n = num(v)
  return n ? [n] : []
}

const pct = (s: string) => {
  const m = /(\d+(?:[.,]\d+)?)\s*%/.exec(s)
  return m ? parseFloat(m[1].replace(',', '.')) / 100 : null
}

const MONTH_STEMS: [number, RegExp][] = [
  [0, /январ/], [1, /феврал/], [2, /март/], [3, /апрел/], [4, /ма[йя]/], [5, /июн/],
  [6, /июл/], [7, /август/], [8, /сентябр/], [9, /октябр/], [10, /ноябр/], [11, /декабр/],
]
const monthFromLabel = (label: string) => MONTH_STEMS.find(([, re]) => re.test(label.toLowerCase()))?.[0] ?? null

/* ---------- year sheets ---------- */

interface ParsedYear {
  year: YearData
  hasPaid: boolean
  /** month-end balances in the old layout may belong to earlier years */
  legacyBalances: { month: number; value: number }[][]
}

function isYearSheet(ws: Sheet) {
  return /^\d{4}$/.test(ws.name) && /^(месяц|month)$/i.test(text(ws.getCell('A1').value)) && monthFromLabel(text(ws.getCell('A2').value)) === 0
}

function parsePaid(s: string): Record<TaxKind, boolean> {
  const t = s.toLowerCase()
  if (t === 'да') return { en: true, esv: true, mil: true }
  const all = { en: false, esv: false, mil: false }
  if (t.startsWith('частично')) for (const k of TAX_KINDS) all[k] = t.includes(TAX_SHORT[k].toLowerCase())
  return all
}

function parseYearSheet(ws: Sheet): ParsedYear {
  const cell = (a: string) => ws.getCell(a).value
  const yearNum = Number(ws.name)
  const y = newYear(yearNum)
  const c1 = cell('C1')
  // 2025+ sheets and the app's export: C = военный, D = ЕН, E = $; 2022–2024: C = ЕН, D = $
  const newLayout = /воен/i.test(text(c1))
  y.enRate = newLayout ? pct(text(cell('D1'))) ?? 0.05 : typeof c1 === 'number' ? c1 : pct(text(c1)) ?? 0.05
  y.milRate = newLayout ? pct(text(cell('C1'))) ?? 0.01 : 0
  const usdCol = newLayout ? 'E' : 'D'

  y.months = y.months.map((_, m) => ({
    entries: payments(cell(`B${m + 2}`)).map((amount) => ({ id: uid(), amount })),
    usd: num(cell(`${usdCol}${m + 2}`)),
  }))
  y.esv = [2, 3, 4, 5].map((r) => num(cell(`I${r}`)) ?? 0)

  const hasPaid = /оплач/i.test(text(cell('L1')))
  if (hasPaid) {
    for (let q = 0; q < 4; q++) {
      const p = parsePaid(text(cell(`L${q + 2}`)))
      for (const k of TAX_KINDS) y.paid[k][q] = p[k]
    }
  }

  const legacyBalances: ParsedYear['legacyBalances'] = []
  if (/остаток/i.test(text(cell('A23')))) {
    // the app's layout: months in A24:A35, balances in B
    y.monthEnd = y.monthEnd.map((_, m) => num(cell(`B${m + 24}`)))
  } else {
    // the old layout: "Остаток на конец месяца …" in Q, the value right below;
    // the list may restart with the previous year's months
    let prev = 13
    for (let r = 1; r <= ws.rowCount; r++) {
      const label = text(cell(`Q${r}`))
      if (!/остаток/i.test(label)) continue
      const m = monthFromLabel(label)
      const value = num(cell(`Q${r + 1}`))
      if (m == null || value == null) continue
      if (m <= prev) legacyBalances.push([])
      legacyBalances[legacyBalances.length - 1].push({ month: m, value })
      prev = m
    }
  }
  return { year: y, hasPaid, legacyBalances }
}

/* ---------- accounts and rates ---------- */

const CURRENCIES: Currency[] = ['UAH', 'USD', 'EUR', 'PLN']

function accountsFromSheet(ws: Sheet): Account[] {
  const out: Account[] = []
  for (let r = 2; r <= ws.rowCount; r++) {
    const name = text(ws.getCell(`A${r}`).value)
    if (!name || /^(итого|пересч)/i.test(name)) break
    const cur = text(ws.getCell(`B${r}`).value).toUpperCase() as Currency
    out.push({ id: uid(), name, currency: CURRENCIES.includes(cur) ? cur : 'UAH', balance: num(ws.getCell(`C${r}`).value) ?? 0 })
  }
  return out
}

/** Old layout: name in N, amount in O, and P = O × the rate cell, which tells the currency. */
function legacyAccounts(ws: Sheet): Account[] {
  const out: Account[] = []
  for (let r = 2; r <= 40; r++) {
    const name = text(ws.getCell(`N${r}`).value)
    const p = ws.getCell(`P${r}`).value
    if (!name || p == null) continue
    const f = formulaOf(p)
    const currency: Currency = /\*W[23]\b/.test(f) ? 'USD' : /\*W[67]\b/.test(f) ? 'EUR' : /\*W1[01]\b/.test(f) ? 'PLN' : 'UAH'
    out.push({ id: uid(), name: name.replace(/\s+/g, ' '), currency, balance: num(ws.getCell(`O${r}`).value) ?? 0 })
  }
  return out
}

function ratesFrom(get: (a: string) => number | null, cells: [string, string, string, string, string]): Rates | null {
  const [ub, us, eb, es, pc] = cells.map(get)
  if (!ub || !us || !eb || !es || !pc) return null
  return { usd: { buy: ub, sell: us }, eur: { buy: eb, sell: es }, pln: { cross: pc }, date: 0, fetchedAt: 0, source: 'excel' }
}

/* ---------- hidden copy ---------- */

function readBackup(wb: any): AppData | null {
  const ws = wb.getWorksheet(BACKUP_SHEET)
  if (!ws || ws.getCell('A1').value !== BACKUP_MARK) return null
  let json = ''
  for (let r = 2; ; r++) {
    const v = ws.getCell(`A${r}`).value
    if (typeof v !== 'string') break
    json += v
  }
  try {
    return normalize(JSON.parse(json))
  } catch {
    return null
  }
}

/** Keep payment notes and ids from the hidden copy when Excel left that month's amounts unchanged. */
function keepNotes(entries: IncomeEntry[], before: IncomeEntry[] | undefined): IncomeEntry[] {
  if (!before || before.length !== entries.length) return entries
  return entries.every((e, i) => Math.abs(e.amount - before[i].amount) < 0.005) ? before : entries
}

/* ---------- entry point ---------- */

/**
 * Builds app data from a workbook.  `current` supplies what Excel doesn't carry
 * (paid flags for the old layout, the last backup date).
 */
export async function readWorkbook(buf: ArrayBuffer, current?: AppData): Promise<AppData> {
  const ExcelJS = await loadExcelJS()
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buf)

  const sheets: Sheet[] = wb.worksheets.filter(isYearSheet)
  if (!sheets.length) {
    throw new Error(`В файле нет листов-годов (например «2026» со столбцами «${MONTHS[0]}…» в A). Нужна книга из приложения или старый «Налоги.xlsx».`)
  }
  const backup = readBackup(wb)
  const parsed = sheets.map(parseYearSheet).sort((a, b) => a.year.year - b.year.year)

  const years: Record<string, YearData> = {}
  for (const p of parsed) years[p.year.year] = p.year

  // old layout: month-end runs, the last one belongs to the sheet's own year
  for (const p of parsed) {
    p.legacyBalances.slice().reverse().forEach((run, back) => {
      const target = years[p.year.year - back]
      if (target) for (const { month, value } of run) target.monthEnd[month] = value
    })
  }

  const now = new Date()
  const nowQ = now.getFullYear() * 4 + Math.floor(now.getMonth() / 3)
  for (const p of parsed) {
    const y = p.year
    const prior = backup?.years[y.year] ?? current?.years[y.year]
    y.months = y.months.map((m, i) => ({ ...m, entries: keepNotes(m.entries, backup?.years[y.year]?.months[i].entries) }))
    if (!p.hasPaid) {
      // the old file has no paid marks: keep the app's, otherwise assume everything
      // before the last finished quarter is paid
      for (const k of TAX_KINDS) {
        y.paid[k] = prior ? [...prior.paid[k]] : [0, 1, 2, 3].map((q) => y.year * 4 + q < nowQ - 1)
      }
    }
  }

  const accountsSheet = wb.getWorksheet('Счета')
  let accounts: Account[]
  let fileRates: Rates | null
  if (accountsSheet && /^сч[её]т$/i.test(text(accountsSheet.getCell('A1').value))) {
    accounts = accountsFromSheet(accountsSheet)
    fileRates = ratesFrom((a) => num(accountsSheet.getCell(a).value), ['H2', 'H3', 'H4', 'H5', 'H6'])
  } else {
    const latest = [...sheets].sort((a, b) => Number(b.name) - Number(a.name)).find((ws) => legacyAccounts(ws).length)
    accounts = latest ? legacyAccounts(latest) : []
    fileRates = latest ? ratesFrom((a) => num(latest.getCell(a).value), ['W25', 'W26', 'W40', 'W41', 'W33']) : null
  }

  return normalize({
    app: 'nalogi',
    version: 1,
    // Excel stamps the save time into the file; more reliable than the phone's file date
    exportedAt: wb.modified instanceof Date ? wb.modified.toISOString() : undefined,
    lastBackupAt: current?.lastBackupAt,
    years,
    accounts,
    rates: current?.rates ?? backup?.rates ?? fileRates,
  })
}
