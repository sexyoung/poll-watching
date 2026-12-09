// 線條圖示（24×24），顏色跟著文字顏色
import type { ReactNode } from 'react'

const Svg = ({ children, className }: { children: ReactNode; className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" aria-hidden="true">{children}</svg>
)

export const CameraIcon = ({ className }: { className?: string }) => (
  <Svg className={className}><path d="M3 8h4l2-3h6l2 3h4v12H3z" /><circle cx="12" cy="13" r="3.5" /></Svg>
)
export const CameraOffIcon = ({ className }: { className?: string }) => (
  <Svg className={className}><path d="M3 8h4l2-3h6l2 3h4v12H3z" /><path d="M4 4l16 16" /></Svg>
)
export const SwapIcon = () => (
  <Svg><rect x="2.5" y="5" width="8" height="14" rx="1.5" /><rect x="13.5" y="5" width="8" height="14" rx="1.5" /><path d="M6.5 16h0M17.5 16h0" /></Svg>
)
export const PhoneIcon = () => (
  <Svg><rect x="6.5" y="2.5" width="11" height="19" rx="2" /><path d="M11 18.5h2" /></Svg>
)
/** 選票：直式紙張，上方圈選欄有一個圈選印記 */
export const BallotIcon = () => (
  <Svg><rect x="4.5" y="2.5" width="15" height="19" rx="1.5" /><path d="M12 2.5v19M4.5 9h15" /><circle cx="8.25" cy="5.75" r="2" /></Svg>
)
/** 正字 */
export const TallyIcon = () => (
  <Svg><path d="M4.5 4.5h15M12 4.5v15M12 11.5h5M7 10v9.5M3.5 19.5h17" /></Svg>
)
export const GridIcon = () => (
  <Svg><rect x="3.5" y="3.5" width="17" height="17" rx="1.5" /><path d="M3.5 9h17M3.5 14.5h17M9.2 3.5v17M14.8 3.5v17" /></Svg>
)
export const FrameIcon = () => <Svg><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5M9.5 9.5l5 5M14.5 9.5l-5 5" /></Svg>
export const HelpIcon = () => (
  <Svg><circle cx="12" cy="12" r="9" /><path d="M9.6 9.3a2.5 2.5 0 1 1 3.4 2.3c-.6.3-1 .8-1 1.5v.6" /><circle cx="12" cy="17" r=".6" fill="currentColor" /></Svg>
)
export const MenuIcon = ({ className }: { className?: string }) => <Svg className={className}><path d="M4 7h16M4 12h16M4 17h16" /></Svg>
export const CloseIcon = ({ className }: { className?: string }) => <Svg className={className}><path d="M6 6l12 12M18 6L6 18" /></Svg>
