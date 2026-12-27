// Checks how bank accounts are tied to the app's accounts, outside the browser.
// Usage: npx tsx tools/bank-links-test.ts
import { reconcile, setHidden, type BankLink } from '../src/banks/links'
import { getData, normalize } from '../src/store'
import type { Account } from '../src/types'

let failures = 0
const same = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : ` — ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`}`)
}

const card: Account = { id: 'a1', name: 'Карта А', currency: 'EUR', balance: 10 }
const cash: Account = { id: 'a2', name: 'Наличные', currency: 'EUR', balance: 5 }
const links: BankLink[] = [{ hash: 'h1', accountId: 'a1', name: 'Карта А', currency: 'EUR' }]
const bank = (balance: number | null, currency = 'EUR') => [{ hash: 'h1', currency, balance }]

same('bank balance goes to the linked account only', reconcile(links, [card, cash], bank(12.5)).changes, [{ accountId: 'a1', balance: 12.5 }])
same('nothing to do when equal', reconcile(links, [card, cash], bank(10)), { links, changes: [] })
same('no balance yet', reconcile(links, [card], bank(null)).changes, [])
same('no bank login on this device', reconcile(links, [card], []).changes, [])
same('another currency is never written', reconcile(links, [card], bank(12.5, 'PLN')).changes, [])

const imported = [{ ...card, id: 'new1' }, { ...cash, id: 'new2' }]
const after = reconcile(links, imported, bank(12.5))
same('Excel import: the link finds the account under its new id', after.links[0].accountId, 'new1')
same('Excel import: the bank balance is put back', after.changes, [{ accountId: 'new1', balance: 12.5 }])
const twins = [{ ...card, id: 'n1' }, { ...card, id: 'n2' }]
same('two accounts with one name: no guess', reconcile(links, twins, bank(12.5)), { links, changes: [] })
same('deleted account: nothing is written', reconcile(links, [cash], bank(12.5)), { links, changes: [] })
same('rename is remembered', reconcile(links, [{ ...card, name: 'Карта Б' }], bank(10)).links[0].name, 'Карта Б')

const before = getData().updatedAt ?? 0
setHidden('h1', true)
setHidden('h2', true)
setHidden('h1', true)
same('hidden accounts are kept once', getData().hiddenAccounts, ['h2', 'h1'])
same('hiding is an edit, so other devices get it', (getData().updatedAt ?? 0) > before, true)
same('and it survives saving and syncing', normalize(JSON.parse(JSON.stringify(getData()))).hiddenAccounts, ['h2', 'h1'])
setHidden('h1', false)
setHidden('h2', false)
same('put back: nothing is left behind', 'hiddenAccounts' in getData(), false)
same('a damaged list is ignored', normalize({ app: 'nalogi', years: {}, hiddenAccounts: [1, null, 'h3'] }).hiddenAccounts, ['h3'])

console.log(failures ? `${failures} failure(s)` : 'all bank link checks passed')
process.exit(failures ? 1 : 0)
