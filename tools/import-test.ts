// Checks the Excel import against real files, outside the browser.
// Usage: npx tsx tools/import-test.ts <old Налоги.xlsx> <reference.json from import_xlsx.py> <out-dir>
import { readFileSync, writeFileSync } from 'node:fs'
import { buildWorkbook, loadExcelJS } from '../src/excel'
import { readWorkbook } from '../src/excelImport'
import { normalize } from '../src/store'
import type { AppData } from '../src/types'

const [oldXlsx, refJson, outDir] = process.argv.slice(2)
let failures = 0
const expect = (label: string, ok: boolean, detail = '') => {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ' — ' + detail : ''}`)
}
const amounts = (d: AppData) =>
  Object.fromEntries(Object.values(d.years).map((y) => [y.year, y.months.map((m) => m.entries.map((e) => e.amount))]))
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const toBuf = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer

// 1. the original workbook gives the same data as the one-off Python migration
const ref = normalize(JSON.parse(readFileSync(refJson, 'utf8')))
const fromOld = await readWorkbook(toBuf(readFileSync(oldXlsx)))
writeFileSync(`${outDir}/from-old-xlsx.json`, JSON.stringify(fromOld, null, 1))
expect('old file: years', same(Object.keys(fromOld.years), Object.keys(ref.years)), Object.keys(fromOld.years).join(','))
expect('old file: payments per month', same(amounts(fromOld), amounts(ref)))
for (const y of Object.values(ref.years)) {
  const g = fromOld.years[y.year]
  expect(`old file ${y.year}: rates, ЕСВ, $`, same([g.enRate, g.milRate, g.esv, g.months.map((m) => m.usd)], [y.enRate, y.milRate, y.esv, y.months.map((m) => m.usd)]))
  expect(`old file ${y.year}: month-end balances`, same(g.monthEnd, y.monthEnd), JSON.stringify(g.monthEnd))
}
const acc = (d: AppData) => d.accounts.map((a) => [a.name, a.currency, a.balance])
expect('old file: accounts', same(acc(fromOld), acc(ref)), `${fromOld.accounts.length} accounts`)
expect('old file: rates from W cells', fromOld.rates?.usd.buy === ref.rates?.usd.buy && fromOld.rates?.pln.cross === ref.rates?.pln.cross)

// 2. the app's own book, edited "in Excel", brings the edits back
ref.years[2026].months[4].entries[0].note = 'зарплата'
const ExcelJS = await loadExcelJS()
const wb = new ExcelJS.Workbook()
await wb.xlsx.load(await buildWorkbook(ref))
const y26 = wb.getWorksheet('2026')
y26.getCell('B12').value = { formula: '100000+5000', result: 105000 } // November: two payments
y26.getCell('E12').value = 2500
y26.getCell('I5').value = 5708 // Q4 ЕСВ corrected
y26.getCell('L4').value = 'частично: ЕСВ' // Q3
y26.getCell('B33').value = 300000 // end of October
const acc2 = wb.getWorksheet('Счета')
acc2.getCell('C2').value = 12345 // first account's balance
acc2.getCell('A22').value = 'Новый счёт' // appended in the empty row after the list
acc2.getCell('B22').value = 'EUR'
acc2.getCell('C22').value = 50
const edited = await wb.xlsx.writeBuffer()
writeFileSync(`${outDir}/edited-in-excel.xlsx`, Buffer.from(edited))

const back = await readWorkbook(edited)
const b26 = back.years[2026]
expect('edited: November payments', same(b26.months[10].entries.map((e) => e.amount), [100000, 5000]))
expect('edited: November $', b26.months[10].usd === 2500)
expect('edited: Q4 ЕСВ', b26.esv[3] === 5708)
expect('edited: Q3 paid flags', b26.paid.esv[2] && !b26.paid.en[2] && !b26.paid.mil[2])
expect('edited: Q1 still paid', b26.paid.en[0] && b26.paid.esv[0] && b26.paid.mil[0])
expect('edited: October balance', b26.monthEnd[9] === 300000)
expect('edited: account balance', back.accounts[0].balance === 12345)
expect('edited: new account', same(acc(back).at(-1), ['Новый счёт', 'EUR', 50]), JSON.stringify(acc(back).at(-1)))
expect('unchanged month keeps its note', b26.months[4].entries[0].note === 'зарплата')
expect('other years untouched', same(amounts({ ...back, years: { 2025: back.years[2025] } }), amounts({ ...ref, years: { 2025: ref.years[2025] } })))

console.log(failures ? `${failures} failure(s)` : 'all import checks passed')
process.exit(failures ? 1 : 0)
