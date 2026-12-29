import { useMemo, useState, type ReactNode } from 'react'
import {
  accountLabel, accountMonths, appAddress, cancelLogin, disconnectErste, finishLogin, monthSummary, refreshNow, signIn, signOut,
  sessionExpired, startLogin, useBanks, type ErsteAccount, type ErsteSession,
} from '../banks/erste'
import { link, setHidden, unlink, useLinks } from '../banks/links'
import { uid } from '../calc'
import { dateTime, money, withCur } from '../format'
import { update, useData } from '../store'
import type { Account, Currency } from '../types'
import { disconnectMono, useMono } from '../banks/mono'
import { forgetPrivat, usePrivat } from '../banks/privat'
import { ErsteKeyForm, ErsteKeySteps, KeyChange, MonoTokenSteps, useBankKeys } from './BankKeys'
import { MonoConnect } from './MonoPanel'
import { PrivatConnect } from './PrivatPanel'
import { Card, ConfirmButton, IconButton, Icons, Sheet } from './common'

const CURRENCY_SIGN: Record<string, string> = { PLN: 'zł', EUR: '€', USD: '$', UAH: '₴' }

export const amount = (n: number, currency: string, plus = false) =>
  `${n < 0 ? '−' : plus && n > 0 ? '+' : ''}${money(Math.abs(n))} ${CURRENCY_SIGN[currency] ?? currency}`

/** "2026-12-24" -> "24.12" */
export const dayMonth = (date: string) => `${date.slice(8, 10)}.${date.slice(5, 7)}`
const fullDate = (iso: string) => (iso ? new Date(iso).toLocaleDateString('ru-RU') : '?')
export const monthTitle = (month: string) => new Date(`${month}-01T12:00:00`).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' })

/* ---------- settings sheet ---------- */

/** The app for everyone, without banks. */
const PUBLIC = 'https://pilyha.github.io/nalogi-app/'

/** The app's password, asked once per device. */
export function SignInForm() {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const submit = async () => {
    setBusy(true)
    setProblem(await signIn(password))
    setBusy(false)
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); void submit() }}>
      <p className="small">Введи пароль приложения, чтобы подключить банки. На этом устройстве он нужен один раз.</p>
      {/* lets the phone and the browser save the password */}
      <input type="text" name="username" autoComplete="username" value="nalogi" readOnly hidden />
      <label className="field">
        Пароль
        <input type="password" name="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <button type="submit" className="btn primary" disabled={busy || !password}>{busy ? 'Вхожу…' : 'Войти'}</button>
      {problem && <p className="bad small">{problem}</p>}
      <p className="muted small">
        Это личная копия, её пароль знает только владелец. Если она не твоя, открой <a href={PUBLIC}>общее приложение</a>:
        налоги, доходы и счета работают там без пароля, и там же написано, как подключить свои банки.
      </p>
    </form>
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
        {s.pending.redirect !== appAddress() && (
          <p className="muted small">
            Сейчас банк вернёт тебя не сюда, а на {s.pending.redirect}, и адрес придётся вставить вручную. Чтобы он возвращал
            сюда, добавь {appAddress()} в Redirect URLs своего приложения в Enable Banking.
          </p>
        )}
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
    </>
  )
}

const DEPLOY = 'https://deploy.workers.cloudflare.com/?url=https://github.com/pilyha/nalogi-app'

/** On the public page: how to get a copy of the app that can reach the banks. */
function OwnCopy() {
  return (
    <section className="group">
      <h4>Банки</h4>
      <p className="small">
        Erste, Mono и Приват подключаются только в своей копии приложения. Токен Mono и ключ Erste хранятся в твоём Cloudflare, и доступа
        к ним нет ни у кого другого. Это бесплатно. Удобнее делать с компьютера, по порядку.
      </p>
      <details className="howto">
        <summary>Шаг 1. Создать свою копию</summary>
        <ol className="small">
          <li>Заведи аккаунты на <a href="https://github.com/signup" target="_blank" rel="noreferrer">GitHub</a> и <a href="https://dash.cloudflare.com/sign-up" target="_blank" rel="noreferrer">Cloudflare</a>.</li>
          <li>Нажми кнопку ниже, войди в Cloudflare и разреши ему доступ к GitHub. Если GitHub спросит куда, выбери свой личный аккаунт, а не организацию, и <b>Only select repositories</b>.</li>
          <li>Если после этого открылся список репозиториев, а не форма, вернись сюда и нажми кнопку ещё раз. В поле <b>Git account</b> выбери тот же аккаунт.</li>
          <li>В поле <b>APP_PASSWORD</b> придумай пароль приложения: не короче 12 символов. Остальное не меняй и запусти создание.</li>
          <li>Когда всё закончится, открой адрес вида <b>nalogi-banks.имя.workers.dev</b> и поставь его на экран «Домой».</li>
          <li>Там открой «Настройки → Банки» и введи этот пароль. Данные отсюда перенеси через «Резервная копия (JSON)» и импорт.</li>
        </ol>
        <a className="btn primary" href={DEPLOY} target="_blank" rel="noreferrer">Создать свою копию</a>
      </details>
      <details className="howto">
        <summary>Шаг 2. Подключить Mono</summary>
        <ol className="small">
          <MonoTokenSteps />
          <li>В своей копии открой «Настройки → Банки → Mono», вставь токен и нажми «Сохранить и подключить».</li>
        </ol>
      </details>
      <details className="howto">
        <summary>Шаг 3. Подключить Erste</summary>
        <ol className="small">
          <ErsteKeySteps address="https://nalogi-banks.имя.workers.dev/ (адрес своей копии)" />
          <li>В своей копии открой «Настройки → Банки → Erste», выбери файл .pem и нажми «Сохранить ключ».</li>
          <li>Нажми «Подключить Erste» и войди в банк ещё раз. Доступ действует до 180 дней, потом вход нужно повторить.</li>
        </ol>
      </details>
      <p className="muted small">
        На втором устройстве открой ту же копию и введи пароль. Токен и ключ там уже не нужны: нажми «Подключить Mono», а в Erste
        войди ещё раз.
      </p>
    </section>
  )
}

/** On the public page, for a device that reached the banks from it before. */
function Moved({ to }: { to: string }) {
  return (
    <>
      <p className="small">Банки теперь работают только в твоей копии приложения, это другой адрес. Здесь они больше не обновляются.</p>
      <a className="btn primary" href={to}>Открыть свою копию</a>
      <p className="muted small">
        Чтобы данные были и там, включи в ней синхронизацию с тем же паролем шифрования или перенеси «Резервная копия (JSON)».
        Потом поставь новый адрес на экран «Домой», а эту иконку удали.
      </p>
    </>
  )
}

export function BankSettings() {
  const s = useBanks()
  const [keys, reload] = useBankKeys(s.hosted && !!s.settings)
  if (!s.hosted && s.moved) return <section className="group"><h4>Банки</h4><Moved to={s.moved} /></section>
  if (!s.hosted && !s.settings) return <OwnCopy />
  return (
    <section className="group">
      <h4>Банки</h4>
      {!s.settings && <SignInForm />}
      {s.settings && <p className="label">Erste</p>}
      {s.settings && (keys && !keys.erste ? <ErsteKeyForm onDone={reload} /> : <ErsteConnect />)}
      {s.error && <p className="bad small">{s.error}</p>}
      {s.warning && <p className="muted small">{s.warning}</p>}
      {keys?.erste && (
        <KeyChange bank="erste" name="ключ Erste" from={keys.erste} reload={reload}>
          <ErsteKeyForm onDone={reload} />
        </KeyChange>
      )}
      {s.settings && <MonoConnect keys={keys} reload={reload} />}
      {s.settings && <PrivatConnect />}
      {s.settings && (
        <ConfirmButton
          label="Выйти на этом устройстве"
          confirmLabel="Операции Mono и Привата удалятся с устройства. Нажми ещё раз"
          onConfirm={() => { void signOut(); disconnectMono(); void forgetPrivat() }}
        />
      )}
    </section>
  )
}

/* ---------- accounts tab ---------- */

/** Where bank accounts were shown before: asks for the password when the sign-in ran out, or tells where they are now. */
export function SignedOutCard() {
  const s = useBanks()
  const mono = useMono()
  const privat = usePrivat()
  if (!s.hosted && s.moved) return <Card title="Банки"><Moved to={s.moved} /></Card>
  if (!s.hosted || s.settings || !(s.session || mono.saved || privat.view.cards.length)) return null
  return <Card title="Банки"><SignInForm /></Card>
}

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

/** Puts the account away from the list, or back. */
export function HideButton({ hash, onDone }: { hash: string; onDone: () => void }) {
  const hidden = !!useData().hiddenAccounts?.includes(hash)
  const toggle = () => {
    setHidden(hash, !hidden)
    onDone()
  }
  return (
    <>
      <button type="button" className="btn" onClick={toggle}>{hidden ? 'Вернуть в список' : 'Скрыть счёт'}</button>
      <p className="muted small">{hidden ? 'Счёт скрыт.' : 'Счёт уйдёт вниз, в «Скрытые счета».'} Итог и «Траты» от этого не меняются.</p>
    </>
  )
}

/** The bank's accounts, with the ones put away one tap below the others. */
export function AccountRows<T extends { hash: string }>({ items, row }: { items: T[]; row: (item: T) => ReactNode }) {
  const { hiddenAccounts = [] } = useData()
  const [open, setOpen] = useState(false)
  const hidden = items.filter((x) => hiddenAccounts.includes(x.hash))
  return (
    <>
      {items.filter((x) => !hidden.includes(x)).map(row)}
      {hidden.length > 0 && (
        <button type="button" className="row tappable" aria-expanded={open} onClick={() => setOpen(!open)}>
          <div className="row-main"><div className="row-sub">Скрытые счета: {hidden.length}</div></div>
          {Icons.chevron}
        </button>
      )}
      {open && hidden.map(row)}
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
      <HideButton hash={account.hash} onDone={onClose} />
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
        <AccountRows items={s.session.accounts} row={(a) => {
          const d = s.data[a.hash]
          const linked = accounts.find((x) => x.id === links.find((l) => l.hash === a.hash)?.accountId)
          return (
            <button type="button" key={a.hash} className="row tappable" onClick={() => setOpen(a)}>
              <div className="row-main">
                <div className="row-title">{linked?.name ?? accountLabel(a)}</div>
                <div className="row-sub">
                  {d?.balanceAt || d?.fetchedAt ? `обновлено ${dateTime(d.balanceAt ?? d.fetchedAt!)}` : 'ещё не обновлялся'}
                  {!d?.fetchedAt ? ' · операции не загружены' : d.recentOnly ? ' · операции за 3 месяца' : ''}
                  {linked ? '' : ' · не учтён в итоге'}
                </div>
              </div>
              <div className={`row-value ${d?.balance && d.balance.amount < 0 ? 'neg' : ''}`}>
                {d?.balance ? amount(d.balance.amount, d.balance.currency || a.currency) : '—'}
              </div>
              {Icons.chevron}
            </button>
          )
        }} />
        {expired && <p className="bad small">Доступ к банку закончился: войди заново в настройках, раздел «Банки».</p>}
        {s.error && <p className="bad small">{s.error}</p>}
      </Card>
      {open && <AccountSheet session={s.session} account={open} onClose={() => setOpen(null)} />}
    </>
  )
}
