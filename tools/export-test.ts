// Builds the Excel export from a data file and reads it back, outside the browser.
// Usage: npx tsx tools/export-test.ts <data.json> <out.xlsx>
import { readFileSync, writeFileSync } from 'node:fs'
import { buildWorkbook, readWorkbook } from '../src/excel'
import { normalize } from '../src/store'

const [src, out] = process.argv.slice(2)
const data = normalize(JSON.parse(readFileSync(src, 'utf8')))
const buf = await buildWorkbook(data)
writeFileSync(out, Buffer.from(buf))
const back = await readWorkbook(buf)
const same = JSON.stringify({ ...back, exportedAt: undefined }) === JSON.stringify({ ...data, exportedAt: undefined })
console.log(`wrote ${out} (${buf.byteLength} bytes); round trip ${same ? 'identical' : 'DIFFERENT'}`)
