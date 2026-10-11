export type Currency = 'UAH' | 'USD' | 'EUR' | 'PLN'

export interface IncomeEntry {
  id: string
  amount: number
  note?: string
}

export interface MonthData {
  entries: IncomeEntry[]
  /** the same income in dollars, as received before conversion */
  usd: number | null
}

export type TaxKind = 'en' | 'esv' | 'mil'

export interface YearData {
  year: number
  /** единый налог, 0.05 = 5% */
  enRate: number
  /** военный сбор, 0.01 = 1% */
  milRate: number
  /** ЕСВ per quarter, fixed amounts */
  esv: number[]
  months: MonthData[]
  paid: Record<TaxKind, boolean[]>
  /** total money left at the end of each month, ₴ */
  monthEnd: (number | null)[]
}

export interface Account {
  id: string
  name: string
  currency: Currency
  balance: number
}

export interface Rates {
  usd: { buy: number; sell: number }
  eur: { buy: number; sell: number }
  pln: { cross: number }
  /** unix seconds of the bank's quote */
  date: number
  /** ms when the app fetched it */
  fetchedAt: number
  source: 'monobank' | 'excel'
}

export interface AppData {
  app: 'nalogi'
  version: 1
  exportedAt?: string
  lastBackupAt?: number
  /** version for sync: grows with every edit or import on any device (rate refreshes don't count) */
  updatedAt?: number
  /** wall-clock time of the last edit contained in this data — compared with a file's save time on import */
  editedAt?: number
  years: Record<string, YearData>
  accounts: Account[]
  rates: Rates | null
}
