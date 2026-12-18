// 選擇使用模式：單機、雙機亮票端、雙機計數端，一列一個。先選，按下方按鈕才套用。
import { useEffect, useState, type ReactNode } from 'react'
import { ROLE_NAMES, type Role } from '../hooks/useRole'
import { BallotIcon, PhoneIcon, TallyIcon } from './Icons'
import { OfflineSetup } from './OfflineSetup'

export interface RolePanelProps {
  open: boolean
  cameraOn: boolean
  role: Role | null
  onPick: (role: Role) => void
  /** 沒給就不顯示「取消」（剛進畫面時一定要確認模式） */
  onCancel?: () => void
}

const OPTIONS: { role: Role; icon: ReactNode; title: string; tag?: string; text: string }[] = [
  { role: 'solo', icon: <PhoneIcon />, title: '單機模式', text: '只有一支手機：拍唱票員亮出的選票，自己累計各號次票數。' },
  { role: 'ballot', icon: <BallotIcon />, title: '亮票端', tag: '雙機', text: '拍唱票員亮出的選票，辨識蓋給誰、是否有效。' },
  { role: 'tally', icon: <TallyIcon />, title: '計數端', tag: '雙機', text: '拍記票紙上的正字，計算各號次票數。' },
]

export function RolePanel({ open, cameraOn, role, onPick, onCancel }: RolePanelProps) {
  const [draft, setDraft] = useState<Role | null>(role)
  useEffect(() => { if (open) setDraft(role) }, [open, role]) // 每次打開都從目前的模式開始

  return (
    <aside id="rolePanel" hidden={!open} aria-label="選擇使用模式">
      <h2>使用模式</h2>
      <div className="roles" role="radiogroup" aria-label="使用模式">
        {OPTIONS.map(o => (
          <button key={o.role} id={`role-${o.role}`} type="button" role="radio" aria-checked={draft === o.role}
            className={`role${draft === o.role ? ' picked' : ''}`} onClick={() => setDraft(o.role)}>
            <span className="role-icon">{o.icon}</span>
            <span className="role-text">
              <b>{o.title}{o.tag && <em>{o.tag}</em>}</b>
              <span>{o.text}</span>
            </span>
          </button>
        ))}
      </div>
      <p className="note">雙機模式：兩支手機分工，一支當亮票端、一支當計數端，再互相核對。</p>
      {import.meta.env.PROD && open && !cameraOn && <OfflineSetup />}
      <div className="actions">
        {onCancel && <button id="roleCancel" className="text" type="button" onClick={onCancel}>取消</button>}
        <button id="roleApply" className="primary small" type="button" disabled={!draft}
          onClick={() => { if (draft) onPick(draft) }}>
          {draft ? `使用${ROLE_NAMES[draft]}` : '請選擇模式'}
        </button>
      </div>
    </aside>
  )
}
