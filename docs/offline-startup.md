# 離線啟動與行前檢查

2026-12-18 · [雙機對帳設計](./dual-device-sync.md) 第 1a 項

正式版可以預先下載網頁和模型，讓每支手機在沒有網路時各自重新開啟並辨識。**關閉網頁仍會清除本場累計。** 在正式計票前完成重開測試。逐票保存、場次復原、匯出與雙機配對尚待開發。

## 開票前，每支手機各做一次

1. 連網，從可信任的 HTTPS 網址開啟正式版。要從主畫面啟動時，先加入主畫面，再從圖示開啟並完成下列步驟。iPhone 主畫面 Web App 可能沒有沿用原分頁的離線資料。[WebKit 說明](https://webkit.org/blog/14787/webkit-features-in-safari-17-2/)
2. 在「使用模式」按「準備離線使用」，保持畫面開啟直到顯示「可離線使用」。這次建置約 16.5 MB。若已開啟相機，先關閉相機再回到模式選單。一般連線使用可以略過下載。
3. 開啟飛航模式並關閉 Wi-Fi，完全退出後用同一個入口重開。確認檢查通過，按「開啟相機」並允許使用相機。亮票端要選候選人數，試一張已知號次的票。計數端試一張已知畫數的記票紙。檔案檢查不會要求相機權限。[相機安全環境與權限](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)
4. 如顯示「離線尚未就緒」，請連網後按「重新準備」。若連首頁也打不開，先恢復網路，從原網址或圖示開啟後再檢查。換手機、換瀏覽器或清除網站資料後要重新準備。若手機儲存空間不足，瀏覽器也可能回收資料，請在出發前再確認一次。[WebKit 儲存政策](https://webkit.org/blog/14403/updates-to-storage-policy/)

## 建置與更新

- 執行 `pnpm build`，將整個 `dist/` 部署到同一個 HTTPS 網站。若部署於子目錄，可用 `pnpm exec vite build --base=/poll-watching/`。伺服器需正確提供 JS、WASM 與模型，勿將缺檔請求改回首頁。建議讓 `sw.js` 每次重新驗證。
- 在電腦上可用 `pnpm preview` 從 localhost 試用。手機使用 HTTPS 網址。開發版 `pnpm dev` 不註冊 Service Worker，請將開發站和正式站放在不同來源。[Service Worker 的安全環境與更新機制](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers)
- [建置外掛](../tools/offline-build.ts) 產生 `sw.js`。本版的 15 個離線檔案包含首頁、樣式、主程式、兩支 Worker、WASM、6 個 ONNX 模型、網頁應用程式資訊和兩張圖示。瀏覽器另行儲存 Service Worker 程式。清單不包含影片、報告與辨識結果。
- [Service Worker](../tools/offline-worker.js) 逐檔核對 SHA-256。任一檔案下載或驗證失敗，不啟用新版本。模型即使檔名相同，內容變更仍會更新版本。新版本會重用內容相符的檔案，等使用舊版的頁面全部關閉才接手，不強制重新整理。各機可在「可離線使用」下方核對版本。
- [行前檢查](../src/offline.ts) 在準備完成或已安裝的裝置重開時，重新核對本機檔案，再用獨立 Worker 試算計數端及載入通用定位模型，確認 ONNX Runtime 和 WASM 可以啟動。其餘模型在此步驟核對檔案內容，依票種於實際辨識時載入。離開模式選單會終止測試 Worker，逐幀辨識不做檔案校驗。

## 重現驗證

需要專案依賴及 Playwright Chromium。執行 `pnpm test:offline` 會建置正式版，在臨時連接埠和獨立瀏覽器資料夾測試。另可用 FFmpeg 製作不含聲音的代表片段，一併測試亮票。

```bash
work=$(mktemp -d)
ffmpeg -nostdin -v error -i videos/IMG_0011.MOV -t 17 -an -c:v libx264 -threads 4 \
  -preset veryfast -crf 11 -pix_fmt yuv420p -movflags +faststart "$work/near.mp4"
pnpm test:offline "$work/near.mp4"
```

[測試程式](../tools/test-offline.mjs) 使用網頁按鈕及實際辨識流程，只替換相機輸入。伺服器停用一般 HTTP 快取，關閉測試伺服器和瀏覽器後再以同一個資料夾離線重開。

| 桌面 Chromium 測試 | 結果 |
|---|---|
| 模型回傳 HTTP 200 但內容是 HTML | 拒絕啟用，恢復正常檔案後可重新準備 |
| 移除本機 WASM 後離線重開 | 提示缺檔，連網重新準備成功 |
| 更新網頁時舊分頁仍開啟 | 保留舊版，未重下載內容相同的 WASM，關閉後重開切換至新版 |
| 斷網重開計數端 | 自由計數讀出合成紙的 158 票 |
| 斷網重開亮票端，6 人、票面中心在上半部 | IMG_0011 前 17 秒累計 3 號 1 票、5 號 2 票 |
| 子目錄部署 | 另以 Vite preview 驗證 `/poll-watching/` 可離線重載並通過檢查 |

這些結果只驗證上述片段及啟動流程。iPhone 主畫面、Android Chrome、實體鏡頭、手機重新開機與長時間運作仍需實機測試。
