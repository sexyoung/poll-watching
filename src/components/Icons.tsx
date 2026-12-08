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
export const GridIcon = () => (
  <Svg><rect x="3.5" y="3.5" width="17" height="17" rx="1.5" /><path d="M3.5 9h17M3.5 14.5h17M9.2 3.5v17M14.8 3.5v17" /></Svg>
)
export const PhotoIcon = () => (
  <Svg><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="1.8" /><path d="M21 16l-5-5-9 9" /></Svg>
)
export const PauseIcon = ({ className }: { className?: string }) => <Svg className={className}><path d="M9 5v14M15 5v14" /></Svg>
export const PlayIcon = ({ className }: { className?: string }) => <Svg className={className}><path d="M7 5l12 7-12 7z" /></Svg>
export const FrameIcon = () => <Svg><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" /></Svg>
export const EyeIcon = ({ className }: { className?: string }) => (
  <Svg className={className}><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></Svg>
)
export const EyeOffIcon = ({ className }: { className?: string }) => (
  <Svg className={className}><path d="M2 12s3.6-7 10-7c2 0 3.7.7 5.1 1.6M22 12s-3.6 7-10 7c-2 0-3.7-.7-5.1-1.6" /><path d="M4 4l16 16" /></Svg>
)
export const HelpIcon = () => (
  <Svg><circle cx="12" cy="12" r="9" /><path d="M9.6 9.3a2.5 2.5 0 1 1 3.4 2.3c-.6.3-1 .8-1 1.5v.6" /><circle cx="12" cy="17" r=".6" fill="currentColor" /></Svg>
)
export const MenuIcon = ({ className }: { className?: string }) => <Svg className={className}><path d="M4 7h16M4 12h16M4 17h16" /></Svg>
export const CloseIcon = ({ className }: { className?: string }) => <Svg className={className}><path d="M6 6l12 12M18 6L6 18" /></Svg>
