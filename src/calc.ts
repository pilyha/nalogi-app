import type { Account, AppData, Currency, MonthData, Rates, TaxKind, YearData } from './types'

export const MONTHS = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь',
]
export const MONTHS_GEN = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
]
export const TAX_LABEL: Record<TaxKind, string> = { en: 'Единый налог', esv: 'ЕСВ', mil: 'Военный сбор' }
export const TAX_SHORT: Record<TaxKind, string> = { en: 'ЕН', esv: 'ЕСВ', mil: 'ВС' }
export const TAX_KINDS: TaxKind[] = ['en', 'esv', 'mil']

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

export const monthIncome = (m: MonthData) => sum(m.entries.map((e) => e.amount))

export interface QuarterCalc {
  income: number
  usd: number
  en: number
  esv: number
  mil: number
  total: number
}

/** Taxes for quarter q (0..3), computed month by month like the spreadsheet. */
export function quarterCalc(y: YearData, q: number): QuarterCalc {
  const months = y.months.slice(q * 3, q * 3 + 3)
  const incomes = months.map(monthIncome)
  const en = sum(incomes.map((i) => i * y.enRate))
  const mil = sum(incomes.map((i) => i * y.milRate))
  const esv = y.esv[q] ?? 0
  return {
    income: sum(incomes),
    usd: sum(months.map((m) => m.usd ?? 0)),
    en,
    esv,
    mil,
    total: en + esv + mil,
  }
}

export function yearCalc(y: YearData): QuarterCalc & { quarters: QuarterCalc[] } {
  const quarters = [0, 1, 2, 3].map((q) => quarterCalc(y, q))
  const pick = (k: keyof QuarterCalc) => sum(quarters.map((x) => x[k]))
  return {
    quarters,
    income: pick('income'),
    usd: pick('usd'),
    en: pick('en'),
    esv: pick('esv'),
    mil: pick('mil'),
    total: pick('total'),
  }
}

export function sortedYears(data: AppData): YearData[] {
  return Object.values(data.years).sort((a, b) => a.year - b.year)
}

/** ₴ per one unit of the currency; accounts are valued at the bank's buy rate. */
export function rateToUAH(c: Currency, r: Rates | null): number {
  if (c === 'UAH') return 1
  if (!r) return 0
  if (c === 'USD') return r.usd.buy
  if (c === 'EUR') return r.eur.buy
  return r.pln.cross
}

export const accountUAH = (a: Account, r: Rates | null) => a.balance * rateToUAH(a.currency, r)

export function accountsTotal(accounts: Account[], r: Rates | null) {
  const uah = sum(accounts.map((a) => accountUAH(a, r)))
  return {
    uah,
    usd: r ? uah / r.usd.sell : 0,
    eur: r ? uah / r.eur.sell : 0,
  }
}

export interface UnpaidItem {
  year: number
  q: number
  kind: TaxKind
  amount: number
  /** the quarter has not ended yet, so the amount still grows */
  current: boolean
}

/** Taxes of quarters that have already started and are not marked as paid. */
export function unpaidTaxes(data: AppData, now = new Date()): UnpaidItem[] {
  const out: UnpaidItem[] = []
  const nowIdx = now.getFullYear() * 4 + Math.floor(now.getMonth() / 3)
  for (const y of sortedYears(data)) {
    for (let q = 0; q < 4; q++) {
      const idx = y.year * 4 + q
      if (idx > nowIdx) continue
      const c = quarterCalc(y, q)
      for (const kind of TAX_KINDS) {
        const amount = c[kind]
        if (amount > 0.005 && !y.paid[kind][q]) {
          out.push({ year: y.year, q, kind, amount, current: idx === nowIdx })
        }
      }
    }
  }
  return out
}

export interface MonthEndRow {
  year: number
  month: number
  balance: number
  income: number
  /** change against the previous month */
  change: number | null
  /** previous balance + income − this balance: roughly what was spent, taxes included */
  spent: number | null
}

/** Month-end balances in chronological order, with change and approximate spending. */
export function monthEndRows(data: AppData): MonthEndRow[] {
  const rows: MonthEndRow[] = []
  let prev: { year: number; month: number; balance: number } | null = null
  for (const y of sortedYears(data)) {
    y.monthEnd.forEach((bal, m) => {
      if (bal == null) return
      const income = monthIncome(y.months[m])
      const adjacent = prev && (prev.year * 12 + prev.month) === y.year * 12 + m - 1
      rows.push({
        year: y.year,
        month: m,
        balance: bal,
        income,
        change: adjacent ? bal - prev!.balance : null,
        spent: adjacent ? prev!.balance + income - bal : null,
      })
      prev = { year: y.year, month: m, balance: bal }
    })
  }
  return rows
}

export function newYear(year: number, prev?: YearData): YearData {
  const flags = () => [false, false, false, false]
  const lastEsv = prev ? Math.max(0, ...prev.esv) : 0
  return {
    year,
    enRate: prev?.enRate ?? 0.05,
    milRate: prev?.milRate ?? 0.01,
    esv: [lastEsv, lastEsv, lastEsv, lastEsv],
    months: Array.from({ length: 12 }, () => ({ entries: [], usd: null })),
    paid: { en: flags(), esv: flags(), mil: flags() },
    monthEnd: Array(12).fill(null),
  }
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)

/** Adds the year (rates copied from the closest earlier year) when it does not exist yet. */
export function ensureYear(d: AppData, year: number) {
  if (d.years[year]) return
  const prev = sortedYears(d).filter((y) => y.year < year).pop()
  d.years[year] = newYear(year, prev)
}
