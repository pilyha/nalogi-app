import { useMemo, useRef, useState } from 'react'
import { appAddress, useBanks } from '../banks/erste'
import { useLinks } from '../banks/links'
import { addStatements, newMailKey, refreshPrivat, removePrivat, usePrivat } from '../banks/privat'
import { kyivToday, type PrivatCard as CardData, type PrivatLetter } from '../banks/privat-data'
import { LABEL, MANIFEST, mailScript } from '../banks/privat-script'
import { dateTime } from '../format'
import { useData } from '../store'
import { AccountRows, HideButton, LinkSection, amount, dayMonth, monthTitle } from './BankPanel'
import { Card, ConfirmButton, IconButton, Icons, Sheet, toast } from './common'

const problemOf = (e: unknown) => (e instanceof Error ? e.message : String(e))
/** the script comes every five minutes; Google may be late */
const SILENT_MS = 3 * 3600_000

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast(`${what}: скопировано`)
  } catch {
    toast('Браузер не дал скопировать')
  }
}

/** Setting up the mail script; its key is made here and is never shown again. */
function MailSetup() {
  const { saved } = usePrivat()
  const [script, setScript] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const mail = saved?.mail
  const make = async () => {
    setProblem(null)
    try {
      setScript(mailScript(new URL('api/privat/mail', appAddress()).href, await newMailKey()))
    } catch (e) {
      setProblem(problemOf(e))
    }
  }
  return (
    <>
      {mail && (
        <p className={mail.at && Date.now() - mail.at > SILENT_MS ? 'bad small' : 'muted small'}>
          {!mail.at ? 'Скрипт для писем создан, но ещё ни разу не приходил.'
            : Date.now() - mail.at > SILENT_MS ? `Письма не приходят с ${dateTime(mail.at)}: проверь скрипт на script.google.com.`
            : `Письма проверены ${dateTime(mail.at)}.`}
        </p>
      )}
      <details className="howto">
        <summary>{mail ? 'Настроить письма заново' : 'Получать операции из писем банка'}</summary>
        <p className="small">
          Банк присылает письмо о каждой операции, а твой скрипт в Google передаёт его сюда. В почте скрипт может только читать и
          берёт лишь письма с ярлыком «{LABEL}». Настроить нужно один раз, с компьютера.
        </p>
        <ol className="small">
          <li>В Приват24 включи уведомления на почту: «Профіль – Комунікації – Канал інформування».</li>
          <li>В Gmail создай фильтр: от <b>info@pb.ua</b>, тема <b>Операція за карткою</b>, действие «Применить ярлык» <b>{LABEL}</b>.</li>
          <li>Нажми «Создать скрипт» ниже.</li>
          <li>Открой <a href="https://script.google.com/home/projects/create" target="_blank" rel="noreferrer">новый проект Google</a> в том же аккаунте, куда приходят письма.</li>
          <li>Слева открой настройки проекта (шестерёнка) и отметь <b>Show "appsscript.json" manifest file in editor</b>.</li>
          <li>Вернись в редактор. Замени всё в файле <b>Code.gs</b> скриптом, а в <b>appsscript.json</b> — вторым текстом. Сохрани оба.</li>
          <li>Вверху выбери функцию <b>start</b> и нажми <b>Run</b>. Google спросит разрешение и предупредит, что приложение не проверено: это твой собственный скрипт, поэтому нажми <b>Advanced</b> и продолжи.</li>
        </ol>
        {mail && !script ? (
          <ConfirmButton label="Создать новый скрипт" confirmLabel="Прежний скрипт перестанет работать. Нажми ещё раз" onConfirm={make} />
        ) : !script && (
          <button type="button" className="btn primary" onClick={make}>Создать скрипт</button>
        )}
        {script && (
          <>
            <button type="button" className="btn primary" onClick={() => copy(script, 'Code.gs')}>Скопировать текст для Code.gs</button>
            <button type="button" className="btn" onClick={() => copy(MANIFEST, 'appsscript.json')}>Скопировать текст для appsscript.json</button>
            <p className="muted small">Внутри твой ключ: им можно только добавлять письма сюда. Скопируй сейчас, потом его не посмотреть.</p>
          </>
        )}
        {problem && <p className="bad small">{problem}</p>}
      </details>
    </>
  )
}

/** The PrivatBank part of «Банки» in settings. */
export function PrivatConnect() {
  const { saved, error } = usePrivat()
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const run = async (task: () => Promise<string>) => {
    setBusy(true)
    setDone(null)
    setProblem(null)
    try {
      setDone(await task())
    } catch (e) {
      setProblem(problemOf(e))
    }
    setBusy(false)
  }
  const load = (files: File[]) => files.length && run(async () => {
    const { rows, cards } = await addStatements(files)
    return `Операций в файлах: ${rows}, карты: ${cards.map((c) => `·${c}`).join(', ')}.`
  })
  const any = !!saved && (saved.rows.length > 0 || saved.letters.length > 0 || !!saved.mail)

  return (
    <>
      <p className="label">Приват</p>
      <p className="small">
        Для обычных карт у Привата нет доступа по ключу, поэтому операции берутся из выписок и из писем банка. Одна и та же
        операция не посчитается дважды.
      </p>
      <input
        ref={input} type="file" hidden multiple accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])]
          e.target.value = '' // the same file can be chosen again
          void load(files)
        }}
      />
      <button type="button" className={any ? 'btn' : 'btn primary'} disabled={busy} onClick={() => input.current?.click()}>
        {busy ? 'Загружаю…' : 'Загрузить выписку (Excel)'}
      </button>
      <p className="muted small">В Приват24 открой историю операций карты, выбери период и скачай Excel. Можно выбрать сразу несколько файлов.</p>
      {done && <p className="small">{done}</p>}
      {(problem ?? error) && <p className="bad small">{problem ?? error}</p>}
      <MailSetup />
      {any && (
        <ConfirmButton
          label="Удалить данные Привата"
          confirmLabel="Удалить операции на всех устройствах и ключ скрипта? Нажми ещё раз"
          onConfirm={() => run(async () => {
            await removePrivat()
            return 'Удалено. Если работал скрипт, удали его и на script.google.com.'
          })}
        />
      )}
    </>
  )
}

function PrivatSheet({ card, onClose }: { card: CardData; onClose: () => void }) {
  const months = useMemo(() => [...new Set(card.ops.map((o) => o.at.slice(0, 7)))], [card])
  const [chosen, setMonth] = useState<string | null>(null)
  const month = chosen ?? months[0] ?? kyivToday().slice(0, 7)
  const i = months.indexOf(month)
  const shown = card.ops.filter((o) => o.at.startsWith(month))
  const total = (sign: 1 | -1) => shown.reduce((s, o) => s + (o.amount * sign > 0 ? Math.abs(o.amount) : 0), 0)
  const gaps = card.gaps.filter((g) => g.from.slice(0, 7) <= month && g.to.slice(0, 7) >= month)

  return (
    <Sheet title={card.label} onClose={onClose}>
      {card.others.length > 0 && <p className="muted small">На этом же счёте карты: {card.others.join(', ')}.</p>}
      <LinkSection account={card} />
      <HideButton hash={card.hash} onDone={onClose} />
      <div className="btn-row">
        <button type="button" className="btn ghost" aria-label="Предыдущий месяц" disabled={i < 0 || i >= months.length - 1} onClick={() => setMonth(months[i + 1])}>‹</button>
        <p className="label center">{monthTitle(month)}</p>
        <button type="button" className="btn ghost" aria-label="Следующий месяц" disabled={i <= 0} onClick={() => setMonth(months[i - 1])}>›</button>
      </div>
      <p className="small">Списано: <b>{amount(total(-1), card.currency)}</b> · Пришло: <b>{amount(total(1), card.currency)}</b></p>
      <p className="muted small">Вместе с переводами между своими счетами.</p>
      {card.since > `${month}-01` && <p className="muted small">Операции известны с {dayMonth(card.since)}. Более ранние добавит выписка.</p>}
      {card.until < kyivToday() && card.until.slice(0, 7) <= month && <p className="muted small">Операции известны по {dayMonth(card.until)}. Более поздние добавят письма или новая выписка.</p>}
      {gaps.map((g) => (
        <p className="bad small" key={`${g.from} ${g.to}`}>
          {g.from === g.to ? `${dayMonth(g.from)}` : `Между ${dayMonth(g.from)} и ${dayMonth(g.to)}`} не хватает операций: остаток не сходится. Загрузи выписку за эти дни.
        </p>
      ))}
      {!shown.length && <p className="muted small">За этот месяц операций нет.</p>}
      {shown.map((o) => (
        <div className="row" key={o.id}>
          <div className="row-main">
            <div className="row-title">{o.text || o.category || '—'}</div>
            <div className="row-sub">{dayMonth(o.at)}{o.text && o.category ? ` · ${o.category}` : ''}{card.others.length ? ` · карта ${o.card}` : ''}</div>
          </div>
          <div className="row-value">{amount(o.amount, o.currency, true)}</div>
        </div>
      ))}
    </Sheet>
  )
}

/** Letters the app could not read: nothing the bank says is lost in silence. */
function Unread({ letters }: { letters: PrivatLetter[] }) {
  if (!letters.length) return null
  return (
    <details className="howto">
      <summary>Непонятные письма: {letters.length}</summary>
      <p className="small">Приложение не разобрало их, и в суммах этих операций нет. Их добавит выписка.</p>
      {letters.slice(0, 20).map((l) => <p className="muted small" key={l.id}>{dateTime(l.at)}: {l.text}</p>)}
    </details>
  )
}

export function PrivatCard() {
  const { saved, view, busy, error } = usePrivat()
  const { settings } = useBanks()
  const { accounts } = useData()
  const links = useLinks()
  const [open, setOpen] = useState<string | null>(null)
  if (!settings || !saved || !(view.cards.length || view.unread.length)) return null
  const opened = view.cards.find((c) => c.hash === open)

  return (
    <>
      <Card
        title="Приват"
        aside={<IconButton label="Обновить Приват" onClick={refreshPrivat}><span className={busy ? 'spin' : ''}>{Icons.refresh}</span></IconButton>}
      >
        <AccountRows items={view.cards} row={(card) => {
          const linked = accounts.find((a) => a.id === links.find((l) => l.hash === card.hash)?.accountId)
          const last = card.ops[0]
          return (
            <button type="button" key={card.hash} className="row tappable" onClick={() => setOpen(card.hash)}>
              <div className="row-main">
                <div className="row-title">{linked?.name ?? card.label}</div>
                <div className="row-sub">
                  {last ? `последняя операция ${dayMonth(last.at)}` : 'новых операций нет'}{linked ? '' : ' · не учтён в итоге'}
                </div>
              </div>
              <div className={`row-value ${card.balance != null && card.balance < 0 ? 'neg' : ''}`}>
                {card.balance == null ? '—' : amount(card.balance, card.currency)}
              </div>
              {Icons.chevron}
            </button>
          )
        }} />
        <Unread letters={view.unread} />
        {error && <p className="bad small">{error}</p>}
      </Card>
      {opened && <PrivatSheet card={opened} onClose={() => setOpen(null)} />}
    </>
  )
}
