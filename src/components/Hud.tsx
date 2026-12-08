// 左下角的票數小標籤（還沒有辨識結果時隱藏）
import type { FreeView } from '../recognizer'

export function Hud({ view }: { view: FreeView | null }) {
  const r = view?.frame.r
  const steady = view?.steady ?? true
  const dark = !r || r.tooDark
  // 圓點：綠＝穩定、灰＝讀數不穩定、紅＝無法辨識
  const tone = !r ? undefined : r.tooDark ? 'bad' : !steady ? 'busy' : 'ok'
  return (
    <section className="hud" aria-live="polite" hidden={!view}>
      <i id="stability" className="dot" data-tone={tone} aria-hidden="true" />
      <strong id="total" className={steady ? undefined : 'unsteady'}>{dark ? '—' : r.total}</strong>
      <span className="unit">票</span>
      <span className="sub">正 <b id="complete">{dark ? '—' : r.complete}</b></span>
      <span id="unsteady" className="sub muted" hidden={steady || dark}>不穩定，請拿穩</span>
    </section>
  )
}
