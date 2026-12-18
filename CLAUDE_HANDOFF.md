# 亮票辨識交接給 Claude Code

2026-12-18，專案 `poll-watching`，分支 `main`。**第一階段還在驗證。** 本文件與亮票程式、模型和測試一同提交。執行 `git diff --stat 22ac583..HEAD` 可查看自上一版以來的改動。先看 `git status --short`，工作樹另有本機報告、媒體和先前的刪檔變更，請保留。

## 先做哪件事

1. 先排除 `IMG_0079.mov` 中央桌面在 **17.93–18.19 秒、37.83–38.11 秒** 的兩次短暫灰框。前者是畫面上緣的半張傳遞票，後者是翻票堆。新版全長 43.57 秒已零計票、零待確認，仍有這兩次誤框。先看這兩處，再改通用條件。禁止依檔名、秒數、座標或期望號次寫辨識特例。
2. 保住真票，尤其遠景短暫亮票、長白票和被手遮住關防的票。新物件剛出現和正在追蹤的同一張票應分開處理。可查新框是否貼上邊、只見局部、下方緊鄰大片同色紙，以及是否有向上移動。避免無條件增加等待幀數。另查 `IMG_0075.mov` 最後一張偶爾只有暫判、片尾未結算的問題。
3. 正式網頁重播、逐張核對並回報。第 4 項拍攝品質提示已完成。目前是第 1 項亮票真偽過濾。之後依序做第 3 項同張票多幀對齊融合、第 2 項遠距圈印模型強化。已有遠距模型，本輪沒有重訓或更換 ONNX 權重。根目錄 `ballot-report.html` 仍為舊版全片結果，這輪只跑代表片段。

## 使用者的測試規則

- 一個鏡頭一次只辨識一個開票區、一張人舉起展示的票。雙區影片先拆左右，排除桌面。遠景先裁近，再比較是否需要數位放大。保留拿起、展示和放下過程。裁切全段一致，不能逐張依答案選畫面。放大無法補回原始細節。桌面負例單獨統計。
- 所有實測都跑正式網頁。用 Chromium 將無聲影片送入相機輸入，讀網頁的框與計票欄。人工核對和參考標註只供評估。語音不參與模型。保留 `videos/` 原檔，不複製整部影片當預覽。
- 候選人數必填，亮票區域選填。灰框辨識中，綠框下方寫號碼，黃框下方寫初判無效原因，拍攝提示另列於框下。同一張票短暫失配時維持框直到放下或換票，不能把上一張號碼帶到下一張。無法看清與確認無效要分開。
- 建議用繁體中文回報，清楚區分「畫面曾暫判」、「放下後計入」、「有參考號次核對」和「未核對」。

## 程式位置

- `src/ballot-presentation.ts` 是本輪新增的規則。依候選人數估欄距，取樣票色、左側紅印、分散的印刷特徵及周邊黃紙，追蹤低位票上移。尚無獨立手部或人體模型。短票依賴既有 compact CNN，長白票另有欄位校準。畫面高度和顏色門檻是經驗值，需跨場景驗證。
- `src/ballot-columns.ts` 在選出黃色區塊前過濾，`src/ballot-detector.ts` 在一般及小票 ONNX 推論前過濾並支援預載。`src/ballot-worker.ts` 串接這些檢查及追蹤。檢查其他入口時留意 `readPrintedRow`、`longPaper` 和多尺度讀取器另選的 `raisedBox`。
- `src/ballot-overlay.ts` 避免只有小物件提案就閃框。`src/ballot-outline-track.ts` 和 `src/components/BallotHud.tsx` 保留同票畫面。`src/ballot-session.ts` 管計票。保留的框不能當作額外票數證據。
- `tools/test-ballot-camera.mjs` 已加入 `--crop` 後接 `--zoom`，長邊以 1920 為上限。這輪的量測用 FFmpeg 先裁切及放大，再以 `--prepared` 送入網頁。新加的直接 `--zoom` 選項尚待單獨煙霧測試。`research/timeline/web_sources.py`、`web_run.py`、`web_report.py` 改為預設跳過雙區全畫面對照，保留歷史結果讀取。沒有自動切分任意新影片的功能。

## 本輪最後一次網頁驗證

下表裁切的順序為寬、高、左、上，數值是原片像素。最後一版前端檔名 `index-BfaO4ebO.js`。每列為單次實跑，取樣時序可能影響結果，不能把這些片段外推為整體準確率。

| 代號 | 原片與區間 | 人數與取景 | 實際結果 |
|---|---|---|---|
| allpile | IMG_0079 全長，桌面負例 | 6，700:360:620:720 | 2 次灰框共 552 ms，0 計票，0 待確認。前 12 秒舊版曾出框 15 次、3 張待確認，新版前 12 秒均為 0 |
| right | IMG_0079 全長，右側 | 6，544:408:1104:180，保留原像素 | 5、3、3、5、5、3、5、5、5、3、5。前 10 張與參考一致，末張未核對 |
| fl | IMG_0079 全長，左側 | 18，640:480:144:166，再放大 1.5 倍 | 7 個目視時間點中計入 5 張。約 4.70、10.50、27.66、33.43 秒分別對上 17、9、2、15。39.96 秒附近計 17，未核對。16.75 和 22.70 秒未計入 |
| short | IMG_0075 全長 | 6，全畫面，768x1024 | 暫判 3、3、5。本次片尾只有前兩張入帳，另一次重播有計入第三張。確認相機結束後 HUD 最後更新是否晚於取樣 |
| cd | anthwawuwu.mp4 第 828–849 秒 | 6，408:464:312:100，768x1024 | 4 次舉票，本次計 4 張 5 號。先前一次 3 張 5 號、1 張待確認 |
| white | IMG_0008.MOV 第 86–103 秒 | 14，1320:650:600:0，亮票端 | 1、1、2、13 |
| near | IMG_0011.MOV 第 0–17 秒 | 6，亮票區 0.5，844x390 | 3、5、5 |
| ft | magkang.MOV 第 3417–3431 秒 | 3，480:440:460:80，放大 2 倍 | 1、3、3 |
| sr | shuang.ma.52-2.mp4 第 4–18 秒右側 | 6，640:480:960:198，放大 1.5 倍 | 5、3、1。另測左側第 36–56 秒，18 人，512:480:0:158 放大 2 倍，仍未結算 |

右側黃票曾另試 1.5 倍與更緊的裁切，結果較差。優先採用上表右側範圍。核對資料在 `research/timeline/references.csv`，`n04r` 沿用 `n04` 的 6 個右區標註再加 4 個，左區只看 `n04l`。不能把沒有號次的參考當作答錯或答對。

## 從根目錄重現

需要 Node.js、pnpm、Playwright Chromium、FFmpeg、Python 3。若中文顯示方框，設定環境變數 `TC_FONT` 指向本機繁中 OTF。以下指令不寫入舊報告。

```bash
pnpm build
node --test tests/ballot*.test.mjs
(cd research/timeline && python3 -m unittest test_web_report)
work=$(mktemp -d)
src='videos/new/Fichiers multiples/IMG_0079.mov'
replay_station() {
  ffmpeg -nostdin -v error -i "$src" -an -vf "$2" -c:v libx264 -threads 4 \
    -preset veryfast -crf 11 -pix_fmt yuv420p -movflags +faststart "$work/$1.mp4" &&
  node tools/test-ballot-camera.mjs --input "$work/$1.mp4" --prepared \
    --count "$3" --size 1024x768 --out "$work/$1-web"
}
replay_station allpile 'crop=700:360:620:720' 6
replay_station right 'crop=544:408:1104:180' 6
replay_station fl 'crop=640:480:144:166,scale=960:720:flags=lanczos' 18
echo "$work"
```

`.webm` 是正式網頁錄影，`.outlines` 存實際畫框的變化，時間為輸入片段毫秒，單元素陣列代表清框。`.pending` 是 JSON 格式的 HUD 紀錄，使用 `research/timeline/web_events.py` 的 `presentations(log)` 檢查 `settled`、`candidate`、`provisional`，勿把暫判當結算。錄影開頭包含網頁啟動時間。不要從開發用偵錯版本產生正式數字。

本次 `pnpm build` 成功，亮票測試 152 項、報告測試 16 項通過。全專案測試本輪未重跑。舊紀錄另有 `tests/sheet.test.mjs` 的非亮票基線失敗。驗證檔暫存於 `/tmp/raise-check/verify/`，舊版在 `/tmp/raise-check/base/`，換環境可能不存在。交接時無背景辨識工作在執行。
