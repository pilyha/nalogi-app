import { MONTHS, TAX_KINDS, TAX_SHORT, monthEndRows, monthIncome, quarterCalc, rateToUAH, sortedYears, unpaidTaxes, yearCalc } from './calc'
import { normalize } from './store'
import type { AppData, YearData } from './types'

// ExcelJS is ~1 MB, so it is loaded only when a file is exported or imported.
async function loadExcelJS() {
  const mod: any = await import('exceljs')
  return mod.default ?? mod
}

const MONEY = '#,##0.00'
const INT = '#,##0'
const BACKUP_SHEET = '_backup'
const BACKUP_MARK = 'nalogi-backup-v1'
const CHUNK = 30000 // an Excel cell holds at most 32 767 characters

const pct = (r: number) => `${Math.round(r * 10000) / 100}%`
const ref = (year: number, cell: string) => `'${year}'!${cell}`

type Cell = any
type Sheet = any

function header(ws: Sheet, cells: Record<string, string>) {
  for (const [addr, text] of Object.entries(cells)) {
    const c: Cell = ws.getCell(addr)
    c.value = text
    c.font = { bold: true }
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEDEDF2' } }
  }
}

function formula(ws: Sheet, addr: string, f: string, result: number, fmt = MONEY) {
  const c: Cell = ws.getCell(addr)
  c.value = { formula: f, result: Math.round(result * 1e6) / 1e6 }
  c.numFmt = fmt
}

function num(ws: Sheet, addr: string, v: number | null | undefined, fmt = MONEY) {
  if (v == null) return
  const c: Cell = ws.getCell(addr)
  c.value = v
  c.numFmt = fmt
}

function paidText(y: YearData, q: number): string {
  const c = quarterCalc(y, q)
  const due = TAX_KINDS.filter((k) => c[k] > 0.005)
  if (!due.length) return ''
  const paid = due.filter((k) => y.paid[k][q])
  if (paid.length === due.length) return 'да'
  if (!paid.length) return 'нет'
  return 'частично: ' + paid.map((k) => TAX_SHORT[k]).join(', ')
}

function yearSheet(wb: any, data: AppData, y: YearData) {
  const ws = wb.addWorksheet(String(y.year), { views: [{ state: 'frozen', ySplit: 1 }] })
  ws.columns = [12, 15, 13, 13, 10, 3, 12, 13, 12, 13, 14, 16].map((width) => ({ width }))
  header(ws, {
    A1: 'Месяц', B1: 'Получено ₴', C1: `Военный ${pct(y.milRate)}`, D1: `ЕН ${pct(y.enRate)}`, E1: '$',
    G1: 'Налоги', H1: 'ЕН', I1: 'ЕСВ', J1: 'Военный', K1: 'Итого', L1: 'Оплачено',
  })

  y.months.forEach((m, i) => {
    const r = i + 2
    const income = monthIncome(m)
    ws.getCell(`A${r}`).value = MONTHS[i]
    if (m.entries.length > 1) formula(ws, `B${r}`, m.entries.map((e) => e.amount).join('+'), income)
    else if (m.entries.length === 1) num(ws, `B${r}`, income)
    formula(ws, `C${r}`, `B${r}*${y.milRate}`, income * y.milRate)
    formula(ws, `D${r}`, `B${r}*${y.enRate}`, income * y.enRate)
    num(ws, `E${r}`, m.usd, INT)
  })

  const yc = yearCalc(y)
  yc.quarters.forEach((c, q) => {
    const r = q + 2
    const a = q * 3 + 2
    const b = a + 2
    ws.getCell(`G${r}`).value = `${q + 1} квартал`
    formula(ws, `H${r}`, `SUM(D${a}:D${b})`, c.en)
    num(ws, `I${r}`, c.esv)
    formula(ws, `J${r}`, `SUM(C${a}:C${b})`, c.mil)
    formula(ws, `K${r}`, `SUM(H${r}:J${r})`, c.total)
    ws.getCell(`L${r}`).value = paidText(y, q)
  })
  ws.getCell('G6').value = 'Итого'
  ws.getCell('G6').font = { bold: true }
  formula(ws, 'H6', 'SUM(H2:H5)', yc.en)
  formula(ws, 'I6', 'SUM(I2:I5)', yc.esv)
  formula(ws, 'J6', 'SUM(J2:J5)', yc.mil)
  formula(ws, 'K6', 'SUM(K2:K5)', yc.total)
  for (const c of ['H6', 'I6', 'J6', 'K6']) ws.getCell(c).font = { bold: true }

  header(ws, { A15: 'Доход', B15: '₴', E15: '$' })
  yc.quarters.forEach((c, q) => {
    const r = q + 16
    const a = q * 3 + 2
    ws.getCell(`A${r}`).value = `${q + 1} квартал`
    formula(ws, `B${r}`, `SUM(B${a}:B${a + 2})`, c.income)
    formula(ws, `E${r}`, `SUM(E${a}:E${a + 2})`, c.usd, INT)
  })
  ws.getCell('A20').value = 'Всего'
  ws.getCell('A20').font = { bold: true }
  formula(ws, 'B20', 'SUM(B16:B19)', yc.income)
  formula(ws, 'E20', 'SUM(E16:E19)', yc.usd, INT)
  ws.getCell('B20').font = { bold: true }

  // month-end balances: B = balance, C = change, D = previous + income − balance
  header(ws, { A23: 'Остаток на конец месяца', B23: 'Остаток ₴', C23: 'Изменение', D23: 'Ушло ≈' })
  const rows = new Map(monthEndRows(data).map((r) => [`${r.year}-${r.month}`, r]))
  y.monthEnd.forEach((bal, i) => {
    const r = i + 24
    ws.getCell(`A${r}`).value = MONTHS[i]
    if (bal == null) return
    num(ws, `B${r}`, bal, INT)
    const row = rows.get(`${y.year}-${i}`)
    if (!row || row.change == null || row.spent == null) return
    const prev = i === 0 ? ref(y.year - 1, 'B35') : `B${r - 1}`
    formula(ws, `C${r}`, `B${r}-${prev}`, row.change, INT)
    formula(ws, `D${r}`, `${prev}+B${i + 2}-B${r}`, row.spent, INT)
  })
  return ws
}

function summarySheet(wb: any, data: AppData, years: YearData[]) {
  const ws = wb.addWorksheet('Сводка', { views: [{ state: 'frozen', ySplit: 1 }] })
  ws.columns = [8, 15, 11, 13, 12, 12, 14, 15].map((width) => ({ width }))
  header(ws, { A1: 'Год', B1: 'Доход ₴', C1: 'Доход $', D1: 'ЕН', E1: 'ЕСВ', F1: 'Военный', G1: 'Налоги всего', H1: 'Не оплачено' })
  const unpaid = unpaidTaxes(data)
  years.forEach((y, i) => {
    const r = i + 2
    const yc = yearCalc(y)
    ws.getCell(`A${r}`).value = y.year
    formula(ws, `B${r}`, ref(y.year, 'B20'), yc.income)
    formula(ws, `C${r}`, ref(y.year, 'E20'), yc.usd, INT)
    formula(ws, `D${r}`, ref(y.year, 'H6'), yc.en)
    formula(ws, `E${r}`, ref(y.year, 'I6'), yc.esv)
    formula(ws, `F${r}`, ref(y.year, 'J6'), yc.mil)
    formula(ws, `G${r}`, ref(y.year, 'K6'), yc.total)
    num(ws, `H${r}`, unpaid.filter((u) => u.year === y.year).reduce((a, u) => a + u.amount, 0))
  })
  const t = years.length + 2
  const all = years.map(yearCalc)
  const total = (k: 'income' | 'usd' | 'en' | 'esv' | 'mil' | 'total') => all.reduce((a, yc) => a + yc[k], 0)
  const totals: [string, number][] = [
    ['B', total('income')], ['C', total('usd')], ['D', total('en')], ['E', total('esv')],
    ['F', total('mil')], ['G', total('total')], ['H', unpaid.reduce((a, u) => a + u.amount, 0)],
  ]
  ws.getCell(`A${t}`).value = 'Всего'
  ws.getCell(`A${t}`).font = { bold: true }
  for (const [col, result] of totals) {
    formula(ws, `${col}${t}`, `SUM(${col}2:${col}${t - 1})`, result, col === 'C' ? INT : MONEY)
    ws.getCell(`${col}${t}`).font = { bold: true }
  }
}

function accountsSheet(wb: any, data: AppData) {
  const ws = wb.addWorksheet('Счета', { views: [{ state: 'frozen', ySplit: 1 }] })
  ws.columns = [24, 8, 13, 10, 15, 3, 16, 11].map((width) => ({ width }))
  header(ws, { A1: 'Счёт', B1: 'Валюта', C1: 'Сумма', D1: 'Курс', E1: 'В гривне', G1: 'Курсы Монобанка', H1: '' })
  const r = data.rates
  const rateRows: [string, number | undefined, string][] = [
    ['USD покупка', r?.usd.buy, 'H2'], ['USD продажа', r?.usd.sell, 'H3'],
    ['EUR покупка', r?.eur.buy, 'H4'], ['EUR продажа', r?.eur.sell, 'H5'], ['PLN кросс', r?.pln.cross, 'H6'],
  ]
  rateRows.forEach(([label, v, addr], i) => {
    ws.getCell(`G${i + 2}`).value = label
    num(ws, addr, v ?? 0, '0.0000')
  })
  if (r) {
    ws.getCell('G7').value = 'Дата курса'
    const c = ws.getCell('H7')
    c.value = new Date(r.date * 1000)
    c.numFmt = 'dd.mm.yyyy hh:mm'
  }
  ws.getColumn('H').width = 17
  const rateCell: Record<string, string> = { USD: '$H$2', EUR: '$H$4', PLN: '$H$6' }

  data.accounts.forEach((a, i) => {
    const row = i + 2
    ws.getCell(`A${row}`).value = a.name
    ws.getCell(`B${row}`).value = a.currency
    num(ws, `C${row}`, a.balance)
    const rate = rateToUAH(a.currency, r)
    if (a.currency === 'UAH') num(ws, `D${row}`, 1, '0.0000')
    else formula(ws, `D${row}`, rateCell[a.currency], rate, '0.0000')
    formula(ws, `E${row}`, `C${row}*D${row}`, a.balance * rate)
  })
  const last = data.accounts.length + 1
  const t = last + 2
  const totalUah = data.accounts.reduce((s, a) => s + a.balance * rateToUAH(a.currency, r), 0)
  const rows: [string, string, number][] = [
    ['Итого в гривне', `SUM(E2:E${Math.max(2, last)})`, totalUah],
    ['Пересчёт в долларах', `E${t}/$H$3`, r ? totalUah / r.usd.sell : 0],
    ['Пересчёт в евро', `E${t}/$H$5`, r ? totalUah / r.eur.sell : 0],
  ]
  rows.forEach(([label, f, v], i) => {
    ws.getCell(`A${t + i}`).value = label
    ws.getCell(`A${t + i}`).font = { bold: true }
    formula(ws, `E${t + i}`, f, v)
    ws.getCell(`E${t + i}`).font = { bold: true }
  })
}

/** The whole workbook: summary, one sheet per year, accounts, plus a hidden copy of the data for re-import. */
export async function buildWorkbook(data: AppData): Promise<ArrayBuffer> {
  const ExcelJS = await loadExcelJS()
  const wb = new ExcelJS.Workbook()
  wb.creator = 'Налоги'
  wb.created = new Date()
  wb.calcProperties = { fullCalcOnLoad: true }

  const years = sortedYears(data)
  summarySheet(wb, data, years)
  for (const y of years) yearSheet(wb, data, y)
  accountsSheet(wb, data)

  const backup = wb.addWorksheet(BACKUP_SHEET, { state: 'veryHidden' })
  const json = JSON.stringify({ ...data, exportedAt: new Date().toISOString() })
  backup.getCell('A1').value = BACKUP_MARK
  for (let i = 0; i * CHUNK < json.length; i++) backup.getCell(`A${i + 2}`).value = json.slice(i * CHUNK, (i + 1) * CHUNK)

  const thisYear = years.findIndex((y) => y.year === new Date().getFullYear())
  wb.views = [{ activeTab: thisYear >= 0 ? thisYear + 1 : 0, x: 0, y: 0, width: 20000, height: 12000 }]
  return wb.xlsx.writeBuffer()
}

/** Reads the hidden data sheet of a workbook exported by the app. */
export async function readWorkbook(buf: ArrayBuffer): Promise<AppData> {
  const ExcelJS = await loadExcelJS()
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buf)
  const ws = wb.getWorksheet(BACKUP_SHEET)
  if (!ws || ws.getCell('A1').value !== BACKUP_MARK) {
    throw new Error('В этом Excel нет данных приложения. Импортировать можно только файл, выгруженный из приложения.')
  }
  let json = ''
  for (let r = 2; ; r++) {
    const v = ws.getCell(`A${r}`).value
    if (typeof v !== 'string') break
    json += v
  }
  return normalize(JSON.parse(json))
}

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
