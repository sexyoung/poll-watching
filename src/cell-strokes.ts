// 在已校正的單格內找「正」的五個筆段。每段取兩側紙色作局部參照，
// 讓鉛筆淡、曝光不均的格子也能比對；只沿合法筆順累加。
export function matchCellStrokes(patch: Uint8ClampedArray, size: number): number {
  const n = 32
  const light = new Float32Array(n * n)
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = 4 * (Math.floor((y + 0.5) * size / n) * size + Math.floor((x + 0.5) * size / n))
    // 紅色通道可淡化紅格線與印刷數字。
    light[y * n + x] = patch[i]
  }
  const horizontal = new Float32Array(n * (n + 1))
  const vertical = new Float32Array(n * (n + 1))
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const at = (dx: number, dy: number) => light[Math.min(n-1, Math.max(0, y+dy))*n + Math.min(n-1, Math.max(0, x+dx))]
    const contrast = (dx: number, dy: number) => {
      const center = Math.min(at(0,0), at(dx,dy), at(-dx,-dy))
      return Math.min(30, Math.max(0, Math.min(at(3*dx,3*dy), at(-3*dx,-3*dy)) - center))
    }
    const h = y*(n+1)+x, v = x*(n+1)+y
    horizontal[h+1] = horizontal[h] + contrast(0,1)
    vertical[v+1] = vertical[v] + contrast(1,0)
  }
  const line = (sums: Float32Array, row: number, a: number, b: number) =>
    (sums[row*(n+1)+b+1] - sums[row*(n+1)+a]) / (b-a+1)
  let best = 0
  // 上橫可能偏左、偏右或上揚；中豎、左短豎與下橫必須落在同一字框。
  for (let x = 8; x <= 24; x+=2) for (let y=3; y<=15; y++) for (const half of [5,7,9]) {
    if (x-half<1 || x+half>=n-1 || line(horizontal,y,x-half,x+half)<11) continue
    // 紙邊或摺痕可能橫穿整格；孤立的第一畫需要看得到收筆。
    const extension = Math.min(line(horizontal, y, 0, 3), line(horizontal, y, n-4, n-1))
    if (extension < 8 && y >= 4) best = Math.max(best,1)
    for (const height of [8,12,16,20,24]) {
      const bottom = y+height
      if (bottom>=n-1 || line(vertical,x,y+1,bottom-1)<10) continue
      best = Math.max(best,2)
      for (const ratio of [0.4,0.55,0.7]) {
        const mid = y+Math.round(height*ratio)
        if (line(horizontal,mid,x+3,x+half)<12) continue
        best = Math.max(best,3)
        for (const left of [x-half,x-half+1,x-half-1]) {
          if (bottom-mid < 4 || line(vertical,left,mid+1,bottom-1)<13) continue
          best = Math.max(best,4)
          if (line(horizontal,bottom,left,x+half)>=13 && line(horizontal,bottom,x+2,x+half)>=11) return 5
        }
      }
    }
  }
  return best
}
