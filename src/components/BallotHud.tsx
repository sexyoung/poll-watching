// 亮票端（單機模式與雙機亮票端）：選票辨識還在開發，先顯示狀態
import type { Role } from '../hooks/useRole'

export function BallotHud({ role, hidden }: { role: Role; hidden: boolean }) {
  return (
    <section className="hud ballot-hud" hidden={hidden}>
      <span className="pill">{role === 'solo' ? '單機模式' : '亮票端'}</span>
      <span>選票辨識開發中</span>
    </section>
  )
}
