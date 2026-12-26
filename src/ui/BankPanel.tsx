import { useMemo, useState } from 'react'
import {
  accountLabel, accountMonths, cancelLogin, disconnectErste, finishLogin, forgetSettings, monthSummary, refreshNow, saveSettings,
  sessionExpired, startLogin, useBanks, workerAddress, type ErsteAccount, type ErsteSession,
} from '../banks/erste'
import { link, unlink, useLinks } from '../banks/links'
import { uid } from '../calc'
import { dateTime, money, withCur } from '../format'
import { update, useData } from '../store'
import type { Account, Currency } from '../types'
import { disconnectMono } from '../banks/mono'
import { MonoConnect } from './MonoPanel'
import { Card, ConfirmButton, IconButton, Icons, Sheet } from './common'

const CURRENCY_SIGN: Record<string, string> = { PLN: 'zł', EUR: '€', USD: '$', UAH: '₴' }

export const amount = (n: number, currency: string, plus = false) =>
  `${n < 0 ? '−' : plus && n > 0 ? '+' : ''}${money(Math.abs(n))} ${CURRENCY_SIGN[currency] ?? currency}`

/** "2026-12-24" -> "24.12" */
export const dayMonth = (date: string) => `${date.slice(8, 10)}.${date.slice(5, 7)}`
const fullDate = (iso: string) => (iso ? new Date(iso).toLocaleDateString('ru-RU') : '?')
export const monthTitle = (month: string) => new Date(`${month}-01T12:00:00`).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' })

/* ---------- settings sheet ---------- */

function WorkerForm() {
  const [url, setUrl] = useState('')
  const [secret, setSecret] = useState('')
  const problem = !/^https?:[/][/][^/ ]+[.:][^/ ]+/i.test(workerAddress(url))
    ? 'Впиши адрес Worker, например nalogi-banks.имя.workers.dev'
    : secret.trim().length < 16
      ? `Впиши секрет целиком${secret.trim() ? `: сейчас символов ${secret.trim().length}, нужно не меньше 16` : ''}`
      : null
  return (
    <>
      <p className="small">
        Erste и Mono подключаются через твой Cloudflare Worker (папка worker/ в репозитории): ключи банков хранятся
        в нём, а не в приложении. Операции сохраняются только на этом устройстве.
      </p>
      <label className="field">
        Адрес Worker
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://nalogi-banks.…workers.dev" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
      </label>
      <label className="field">
        Секрет Worker (APP_SECRET)
        <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} />
      </label>
      <button type="button" className="btn primary" disabled={problem !== null} onClick={() => saveSettings({ workerUrl: url, secret })}>
        Сохранить
      </button>
      {problem && <p className="muted small">{problem}</p>}
    </>
  )
}

function ErsteConnect() {
  const s = useBanks()
  const [address, setAddress] = useState('')
  const busy = s.busy !== null

  const login = async () => {
    const started = await startLogin()
    // only a page that comes back here can finish the login by itself
    if (started?.returnsHere) location.href = started.url
  }

  if (s.pending) {
    return (
      <>
        <p className="small">
          Войди в банк на его странице и подтверди доступ. Если после этого браузер не вернулся в приложение, а показал ошибку
          или пустую страницу, скопируй адрес той страницы целиком и вставь сюда.
        </p>
        <a className="btn primary" href={s.pending.url} target="_blank" rel="noreferrer">Открыть вход в банк</a>
        <label className="field">
          Адрес страницы после входа
          <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="https://localhost:8765/?state=…&code=…" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
        </label>
        <div className="btn-row">
          <button type="button" className="btn" disabled={busy} onClick={cancelLogin}>Отмена</button>
          <button type="button" className="btn primary" disabled={busy || !address.trim()} onClick={() => finishLogin(address)}>
            {s.busy === 'login' ? 'Скачиваю историю…' : 'Готово'}
          </button>
        </div>
      </>
    )
  }

  if (s.session && !sessionExpired(s.session)) {
    return (
      <>
        <p className="small">
          {s.session.bank}: доступ до {fullDate(s.session.validUntil)}, счетов {s.session.accounts.length}. Остатки и операции —
          на вкладке «Счета».
        </p>
        <ConfirmButton label="Отключить Erste на этом устройстве" confirmLabel="Отключить? Операции удалятся с устройства. Нажми ещё раз" onConfirm={disconnectErste} />
      </>
    )
  }

  return (
    <>
      {s.session && <p className="bad small">Доступ к банку закончился {fullDate(s.session.validUntil)}: войди в банк заново.</p>}
      <button type="button" className="btn primary" disabled={busy} onClick={login}>
        {s.busy === 'login' ? 'Готовлю вход…' : s.session ? 'Войти в банк заново' : 'Подключить Erste'}
      </button>
      <ConfirmButton label="Забыть адрес и секрет Worker" confirmLabel="Забыть? Операции Mono удалятся. Нажми ещё раз" onConfirm={() => { forgetSettings(); disconnectMono() }} />
    </>
  )
}

export function BankSettings() {
  const s = useBanks()
  return (
    <section className="group">
      <h4>Банки</h4>
      {s.settings ? <ErsteConnect /> : <WorkerForm />}
      {s.error && <p className="bad small">{s.error}</p>}
      {s.warning && <p className="muted small">{s.warning}</p>}
      {s.settings && <MonoConnect />}
    </section>
  )
}

/* ---------- accounts tab ---------- */

/** Ties the bank account to an account of the app, so its money is in the totals once. */
export function LinkSection({ account }: { account: { hash: string; currency: string; label: string; balance: number | null } }) {
  const { accounts } = useData()
  const links = useLinks()
  const current = accounts.find((a) => a.id === links.find((l) => l.hash === account.hash)?.accountId)

  if (current) {
    return (
      <>
        <p className="muted small">В итоге учтён как «{current.name}», остаток обновляется из банка.</p>
        <ConfirmButton label={`Отвязать от «${current.name}»`} confirmLabel="Отвязать? Последний остаток сохранится. Нажми ещё раз" onConfirm={() => unlink(account.hash)} />
      </>
    )
  }
  if (!(account.currency in CURRENCY_SIGN)) return <p className="muted small">Валюту {account.currency} приложение пока не умеет считать в итоге.</p>

  const candidates = accounts.filter((a) => a.currency === account.currency && !links.some((l) => l.accountId === a.id))
  const addNew = () => {
    const created: Account = { id: uid(), name: account.label, currency: account.currency as Currency, balance: account.balance ?? 0 }
    update((d) => {
      d.accounts.push(created)
    })
    link(account, created)
  }
  return (
    <>
      <p className="label">Не учтён в итоге</p>
      <p className="small">
        Если этот счёт уже есть в списке, выбери его: остаток заменится банковским и деньги не посчитаются дважды.
      </p>
      {candidates.map((a) => (
        <ConfirmButton
          key={a.id}
          label={`Это «${a.name}» · ${withCur(a.balance, a.currency)}`}
          confirmLabel={`Заменить остаток «${a.name}» банковским? Нажми ещё раз`}
          onConfirm={() => link(account, a)}
        />
      ))}
      <button type="button" className="btn" onClick={addNew}>Добавить как новый счёт</button>
    </>
  )
}

function AccountSheet({ session, account, onClose }: { session: ErsteSession; account: ErsteAccount; onClose: () => void }) {
  const s = useBanks()
  const data = s.data[account.hash]
  const months = useMemo(() => accountMonths(data), [data])
  const [month, setMonth] = useState(() => months[0] ?? new Date().toISOString().slice(0, 7))
  const i = months.indexOf(month)
  const sum = useMemo(() => monthSummary(session, account, data, month), [session, account, data, month])
  const cur = account.currency

  return (
    <Sheet title={accountLabel(account)} onClose={onClose}>
      <LinkSection account={{ hash: account.hash, currency: account.currency, label: accountLabel(account), balance: data?.balance?.amount ?? null }} />
      <div className="btn-row">
        <button type="button" className="btn ghost" aria-label="Предыдущий месяц" disabled={i < 0 || i >= months.length - 1} onClick={() => setMonth(months[i + 1])}>‹</button>
        <p className="label center">{monthTitle(month)}</p>
        <button type="button" className="btn ghost" aria-label="Следующий месяц" disabled={i <= 0} onClick={() => setMonth(months[i - 1])}>›</button>
      </div>
      <p className="small">
        Траты: <b>{amount(sum.spent, cur)}</b> · Поступления: <b>{amount(sum.income, cur)}</b>
      </p>
      {(sum.ownOut > 0 || sum.ownIn > 0) && (
        <p className="muted small">Между своими счетами: ушло {amount(sum.ownOut, cur)}, пришло {amount(sum.ownIn, cur)}</p>
      )}
      {sum.pending !== 0 && <p className="muted small">Ещё не проведено: {amount(sum.pending, cur)}</p>}
      {sum.ops.length === 0 && <p className="muted small">За этот месяц операций нет.</p>}
      {sum.ops.map((t) => (
        <div className="row" key={`${t.key}${t.booked ? '' : ':pending'}`}>
          <div className="row-main">
            <div className="row-title">{t.text}</div>
            <div className="row-sub">
              {dayMonth(t.date)}
              {t.own ? ' · свой счёт' : ''}
              {t.booked ? '' : ' · не проведена'}
            </div>
          </div>
          <div className="row-value">{amount(t.amount, t.currency, true)}</div>
        </div>
      ))}
    </Sheet>
  )
}

export function BankCard() {
  const s = useBanks()
  const { accounts } = useData()
  const links = useLinks()
  const [open, setOpen] = useState<ErsteAccount | null>(null)
  if (!s.settings || !s.session) return null
  const expired = sessionExpired(s.session)

  return (
    <>
      <Card
        title={s.session.bank}
        aside={
          <IconButton label="Обновить из банка" onClick={() => !expired && refreshNow()}>
            <span className={s.busy ? 'spin' : ''}>{Icons.refresh}</span>
          </IconButton>
        }
      >
        {s.session.accounts.map((a) => {
          const d = s.data[a.hash]
          const linked = accounts.find((x) => x.id === links.find((l) => l.hash === a.hash)?.accountId)
          return (
            <button type="button" key={a.hash} className="row tappable" onClick={() => setOpen(a)}>
              <div className="row-main">
                <div className="row-title">{linked?.name ?? accountLabel(a)}</div>
                <div className="row-sub">
                  {d?.fetchedAt ? `обновлено ${dateTime(d.fetchedAt)}` : 'ещё не скачано'}
                  {linked ? '' : ' · не учтён в итоге'}
                </div>
              </div>
              <div className={`row-value ${d?.balance && d.balance.amount < 0 ? 'neg' : ''}`}>
                {d?.balance ? amount(d.balance.amount, d.balance.currency || a.currency) : '—'}
              </div>
              {Icons.chevron}
            </button>
          )
        })}
        {expired && <p className="bad small">Доступ к банку закончился: войди заново в настройках, раздел «Банки».</p>}
        {s.error && <p className="bad small">{s.error}</p>}
      </Card>
      {open && <AccountSheet session={s.session} account={open} onClose={() => setOpen(null)} />}
    </>
  )
}
