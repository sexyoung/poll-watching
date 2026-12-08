// 記票紙模式：下方每位候選人一張卡片
import type { Ref } from 'react'
import { totalVotes } from '../sheet'
import { CORNER_NAMES } from '../geometry'
import type { SheetView } from '../recognizer'
import { MAX_COLUMNS, MIN_COLUMNS } from '../hooks/useSheetSettings'

export interface SheetPanelProps {
  ref?: Ref<HTMLElement>
  hidden: boolean
  folded: boolean
  onFold: () => void
  columns: number
  onColumns: (n: number) => void
  sheetNoOf: (column: number) => number
  onStepSheetNo: (column: number, step: number) => void
  columnName: (column: number) => string
  cornerCount: number
  view: SheetView | null
  onCardInfo: (column: number) => void
}

export function SheetPanel(p: SheetPanelProps) {
  const { view } = p
  const flagged = view ? view.sheet.columns.filter(c => c.warnings.length > 0).length : 0
  // 提示放在卡片列上，不用浮動訊息，以免蓋住要點的角
  const state = !view
    ? (p.cornerCount < 4 ? `點${CORNER_NAMES[p.cornerCount]}角 ${p.cornerCount + 1}／4` : '辨識中…')
    : view.steady ? (flagged ? `${flagged} 欄待確認` : '穩定') : '不穩定，請拿穩'
  const tone = !view ? 'busy' : view.steady ? (flagged ? 'warn' : 'ok') : 'busy'

  return (
    <section ref={p.ref} className={`sheet${p.folded ? ' folded' : ''}`} aria-live="polite" hidden={p.hidden}>
      <div className="sheet-bar">
        <span id="sheetState" className="pill" data-tone={tone}>{state}</span>
        <span className="cols">欄數
          <button id="colsMinus" className="step" type="button" aria-label="減少一欄"
            disabled={p.columns <= MIN_COLUMNS} onClick={() => p.onColumns(p.columns - 1)}>−</button>
          <b id="colsValue">{p.columns}</b>
          <button id="colsPlus" className="step" type="button" aria-label="增加一欄"
            disabled={p.columns >= MAX_COLUMNS} onClick={() => p.onColumns(p.columns + 1)}>＋</button>
        </span>
        <button id="sheetFold" className="step fold" type="button" aria-label={p.folded ? '展開卡片' : '收合卡片'}
          aria-expanded={!p.folded} onClick={p.onFold}>▾</button>
      </div>
      <div id="cards" className="cards">
        {Array.from({ length: p.columns }, (_, column) => {
          const c = view?.sheet.columns[column]
          const warn = !!c && c.warnings.length > 0
          const name = p.columnName(column)
          return (
            <article key={column} className="card" data-column={column} data-tone={c ? (warn ? 'warn' : 'ok') : undefined}
              onClick={() => p.onCardInfo(column)}>
              <header><b>{name}</b><span className="flag" hidden={!warn}>!</span></header>
              <div className="now">
                <strong className={view && !view.steady ? 'unsteady' : undefined}>{c ? c.votes : '—'}</strong><small>本張</small>
              </div>
              <div className="no">
                <button className="step" type="button" data-step="-1" aria-label={`${name} 張數減一`}
                  onClick={event => { event.stopPropagation(); p.onStepSheetNo(column, -1) }}>−</button>
                <span>第 <b>{p.sheetNoOf(column)}</b> 張</span>
                <button className="step" type="button" data-step="1" aria-label={`${name} 張數加一`}
                  onClick={event => { event.stopPropagation(); p.onStepSheetNo(column, 1) }}>＋</button>
              </div>
              <div className="sum">總計 <b>{c ? totalVotes(p.sheetNoOf(column), c.votes) : '—'}</b></div>
            </article>
          )
        })}
      </div>
    </section>
  )
}
