// 使用模式：單機（一支手機拍選票、自己累計）、雙機的亮票端或計數端。存在手機裡，重新整理也不會不見。
import { useCallback, useState } from 'react'

export type Role = 'solo' | 'ballot' | 'tally'
const KEY = 'tally-lens/role'
const ROLES: Role[] = ['solo', 'ballot', 'tally']

export const ROLE_NAMES: Record<Role, string> = { solo: '單機模式', ballot: '雙機・亮票端', tally: '雙機・計數端' }

function load(): Role | null {
  try {
    const saved = localStorage.getItem(KEY) as Role | null
    return saved && ROLES.includes(saved) ? saved : null
  } catch { return null }
}

/** role 為 null 表示還沒選過（第一次使用） */
export function useRole() {
  const [role, setRoleState] = useState(load)
  const setRole = useCallback((next: Role) => {
    setRoleState(next)
    try { localStorage.setItem(KEY, next) } catch { /* 私密瀏覽等情況存不了，只影響下次開啟 */ }
  }, [])
  return { role, setRole }
}
