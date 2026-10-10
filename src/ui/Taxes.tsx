import { useState } from 'react'
import { TAX_KINDS, TAX_LABEL, quarterCalc, sortedYears, yearCalc } from '../calc'
import { money, parseAmount, toInput } from '../format'
import { update, useData } from '../store'
import type { TaxKind } from '../types'
import { AmountField, Card, Check, ConfirmButton, Page, Sheet, YearPicker, toast } from './common'

const pctText = (r: number) => toInput(Math.round(r * 10000) / 100)

function RatesEditor({ year, onClose, onDeleted }: { year: number; onClose: () => void; onDeleted: () => void }) {
  const data = useData()
  const y = data.years[year]
  const [en, setEn] = useState(pctText(y.enRate))
  const [mil, setMil] = useState(pctText(y.milRate))
  const [esv, setEsv] = useState(y.esv.map(toInput))
  const vals = [en, mil, ...esv].map((s) => (s.trim() ? parseAmount(s) : 0))
  const invalid = vals.some((v) => Number.isNaN(v) || v < 0)

  const save = () => {
    update((d) => {
      const t = d.years[year]
      t.enRate = vals[0] / 100
      t.milRate = vals[1] / 100
      t.esv = vals.slice(2)
    })
    onClose()
  }
  const remove = () => {
    update((d) => {
      delete d.years[year]
    })
    toast(`${year} год удалён`)
    onDeleted()
  }

  return (
    <Sheet title={`Ставки ${year}`} onClose={onClose} onSave={save} saveLabel="Сохранить" saveDisabled={invalid}>
      <div className="form-grid">
        <label>Единый налог<AmountField value={en} onChange={setEn} suffix="%" /></label>
        <label>Военный сбор<AmountField value={mil} onChange={setMil} suffix="%" /></label>
      </div>
      <p className="label">ЕСВ за квартал, ₴</p>
      <div className="form-grid">
        {esv.map((v, q) => (
          <label key={q}>
            {q + 1} квартал
            <AmountField value={v} onChange={(s) => setEsv((xs) => xs.map((x, k) => (k === q ? s : x)))} suffix="₴" />
          </label>
        ))}
      </div>
      <p className="muted small">Ставки и ЕСВ задаются отдельно для каждого года. Новый год берёт их из предыдущего.</p>
      {sortedYears(data).length > 1 && (
        <ConfirmButton label={`Удалить ${year} год`} confirmLabel="Точно удалить? Нажми ещё раз" onConfirm={remove} />
      )}
    </Sheet>
  )
}

export function Taxes({ year, setYear }: { year: number; setYear: (y: number) => void }) {
  const data = useData()
  const [editRates, setEditRates] = useState(false)
  const y = data.years[year]
  const yc = yearCalc(y)
  const now = new Date()
  const nowIdx = now.getFullYear() * 4 + Math.floor(now.getMonth() / 3)

  const toggle = (kind: TaxKind, q: number) =>
    update((d) => {
      d.years[year].paid[kind][q] = !d.years[year].paid[kind][q]
    })

  const rateLabel = (k: TaxKind) =>
    k === 'en' ? `${TAX_LABEL.en} ${pctText(y.enRate)}%` : k === 'mil' ? `${TAX_LABEL.mil} ${pctText(y.milRate)}%` : TAX_LABEL.esv

  return (
    <Page title="Налоги" action={<button type="button" className="link" onClick={() => setEditRates(true)}>Ставки</button>}>
      <YearPicker year={year} onChange={setYear} />
      {[0, 1, 2, 3].map((q) => {
        const c = quarterCalc(y, q)
        const due = TAX_KINDS.filter((k) => c[k] > 0.005)
        const paid = due.filter((k) => y.paid[k][q])
        const idx = year * 4 + q
        const status =
          idx > nowIdx ? <span className="pill">впереди</span>
            : !due.length ? null
            : paid.length === due.length ? <span className="pill good">✓ оплачено</span>
            : idx === nowIdx ? <span className="pill">идёт</span>
            : <span className="pill bad">не оплачено</span>
        return (
          <Card key={q} title={`${q + 1} квартал`} aside={status}>
            <div className="muted small quarter-income">Доход {money(c.income)} ₴</div>
            {TAX_KINDS.filter((k) => k !== 'mil' || y.milRate > 0 || c.mil > 0).map((k) => (
              <div className="row" key={k}>
                <Check checked={y.paid[k][q]} onChange={() => toggle(k, q)} label={`${TAX_LABEL[k]} оплачен`} />
                <div className="row-main"><div className="row-title">{rateLabel(k)}</div></div>
                <div className={`row-value ${y.paid[k][q] ? 'paid' : ''}`}>{money(c[k])} ₴</div>
              </div>
            ))}
            <div className="kv strong total-line"><span>Итого</span><span>{money(c.total)} ₴</span></div>
          </Card>
        )
      })}
      <Card title={`Итого за ${year}`}>
        <div className="kv-list">
          {TAX_KINDS.filter((k) => k !== 'mil' || yc.mil > 0).map((k) => (
            <div className="kv" key={k}><span>{TAX_LABEL[k]}</span><span>{money(yc[k])} ₴</span></div>
          ))}
          <div className="kv strong"><span>Всего налогов</span><span>{money(yc.total)} ₴</span></div>
        </div>
        <p className="muted small">Отметь галочкой, что уже оплачено — неоплаченное видно на главной.</p>
      </Card>
      {editRates && (
        <RatesEditor
          year={year}
          onClose={() => setEditRates(false)}
          onDeleted={() => {
            setEditRates(false)
            const rest = sortedYears(data).filter((x) => x.year !== year)
            setYear(rest[rest.length - 1].year)
          }}
        />
      )}
    </Page>
  )
}
