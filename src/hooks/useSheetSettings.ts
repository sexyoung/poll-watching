// 記票紙模式的設定：欄數、每位候選人寫到第幾張。存在手機裡，重新整理也不會不見。
import { useCallback, useEffect, useState } from 'react'

const KEY = 'tally-lens/sheet'
export const MIN_COLUMNS = 2, MAX_COLUMNS = 16

export interface SheetSettings { columns: number; sheetNo: number[] }

function load(): SheetSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '')
    if (Number.isInteger(saved.columns) && Array.isArray(saved.sheetNo)) return saved
  } catch { /* 沒有存過 */ }
  return { columns: 7, sheetNo: [] }
}

export function useSheetSettings() {
  const [settings, setSettings] = useState(load)
  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(settings)) } catch { /* Allow counting when storage is unavailable. */ }
  }, [settings])

  const setColumns = useCallback((n: number) => {
    setSettings(s => ({ ...s, columns: Math.max(MIN_COLUMNS, Math.min(MAX_COLUMNS, n)) }))
  }, [])
  const stepSheetNo = useCallback((column: number, step: number) => {
    setSettings(s => {
      const sheetNo = [...s.sheetNo]
      sheetNo[column] = Math.max(1, Math.min(99, (s.sheetNo[column] ?? 1) + step))
      return { ...s, sheetNo }
    })
  }, [])
  const sheetNoOf = useCallback((column: number) => settings.sheetNo[column] ?? 1, [settings])
  const columnName = useCallback((column: number) => column === settings.columns - 1 ? '無效票' : `${column + 1} 號`, [settings.columns])

  return { settings, setColumns, stepSheetNo, sheetNoOf, columnName }
}
