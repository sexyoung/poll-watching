# 快速亮票速度實驗

正式 Worker 和權重保持原樣。此目錄的兩組測試分別回答「網頁實際能處理多少幀」和「在同樣的圈選格上，各方法的時間和判號如何改變」。用專案根目錄的 ballot-speed-study.html 看結果。影片片段和字型都嵌在檔內，CSV 先列 22 筆原速核對，後列五輪各 63 筆判號。

## 重現

使用 Node、pnpm、FFmpeg 7、Python 3、Playwright 與 Chromium。Playwright 由測試環境提供，可透過 NODE_PATH 指定。先依上層文件準備 fucose0725 右側測試的 cache，含 wide 分段、ring-data.json 和 rings-result.json。原速播放只需要原片及正式程式建置結果。報告另使用專案 ballot-media 的四個繁中字型。

```sh
dir=research/distant/speed
out=$(mktemp -d)
pnpm build
bash "$dir/clips.sh" "$out"
node "$dir/live.mjs" "$out"
node "$dir/replay.mjs" "$cache" "$out"
python "$dir/score.py" "$out"
python "$dir/report.py" "$out" ballot-speed-study.html
python -m unittest discover -s "$dir"
```

## 判讀方式

- 原速測試使用本機 Chromium 及實際建置的 ballot-worker，沿用相機的 VideoFrame、每次只送一幀、收到回覆才取下一幀和 BallotSession。從取樣到取得暫判計時，含傳送和模型處理，未包含實體鏡頭、市售手機的熱降頻、螢幕繪製和視訊解碼前的等待。播放測試使用無損 H.264 靜音轉檔，播放幀率固定為每秒 30 幀。裝置與系統負載可能改變效能和取樣時刻。
- 計時以目視時間窗長度至多 0.5 秒作為快速亮票。穩定預覽需結算正確且此後未再顯示不同號碼。判斷時段內是否及時，用影格時間加上本次處理時間與參考迄秒比較。原目視標註非精確逐幀邊界。最後偵測至結算另計，包含等候票面離開的時間。只核對有目視號碼且完整落在片段中的樣本。
- 同格實驗固定每秒 10 幀的原定位資料，以時間順序先後執行五種方法及其反向排列，每輪重建狀態。延遲只量已裁好的六格資料進入實驗處理與 ONNX 推論的耗時，不含定位、追蹤、結算與顯示。所有方法的事件起迄須與原紀錄一致，基準判號也須逐筆相同。方法不使用參考答案。前段畫面可建立歷史印刷資訊，評分只計第 1,300 秒起的保留段。
- 這三種方案是未重新訓練的實驗。品質加權採固定公式，背景消除以已判號亮票的其他欄位更新印刷圖，融合依格線校正位移並限制在同一張的過去 0.25 秒。速度上限與可用性仍需不同裝置、更多真實亮票及不同選區交叉驗證。

## 提早預覽與範例影片

以下流程另需 Pillow、繁中 OpenType 字型和 DejaVu Sans Bold。從專案根目錄執行，將 TC_FONT 設為本機繁中字型路徑。BALLOT_TRACE=1 會留下 Worker 的完整讀值，可能包含票面取樣，請存放在本機暫存目錄。原始影片和計票音訊不送出。

```sh
dir=research/distant/speed
out=$(mktemp -d)
pnpm build
bash "$dir/clips.sh" "$out" --extra
export BALLOT_TRACE=1
node "$dir/live.mjs" "$out"
node "$dir/live.mjs" "$out" check1
node "$dir/live.mjs" "$out" check2
node "$dir/earlier.mjs" "$out" check1 quick check2 late phone
python "$dir/paired.py" "$out" check1 quick check2 late phone
node "$dir/examples.mjs" "$out"
python "$dir/render.py" "$out" "$out/films" "$TC_FONT"
```

- paired.py 輸出 ballot-early-results.csv。每個版本逐幀使用同一次播放記錄的定位、模型分數與處理時間，以隔離預覽規則的影響。earlier.mjs 會核對事件起迄、最終號次、票效和覆核提示。延遲採首次偵測到穩定號次的時間，空白代表沒有符合定義的結果。提早毫秒為正表示提早，負表示較晚。兩版沿用相同的處理時間，未分別實測硬體耗時。
- 五段原速影片涵蓋 fucose0725.mp4 右側四個時段與 IMG_1684.MOV 一個時段。標註只在離線評分使用。部分片段用來調整門檻，這是開發回測。低取樣率沿用整次亮票的原有判斷。
- render.py 用來源影格的票框，在對應處理時間過後才顯示暫判。原速和慢放都只讀取當時已得到的號次。IMG_0011.MOV 和 IMG_0008.MOV 另由 examples.mjs 以每秒 20 幀執行現有近距讀票與印記檢查，用來示範畫面，不列入遠距六欄黃票的提早預覽統計。
- 白票 #46 的「無效票」沿用專案先前的人工註記。模型只回傳圈選列未見清楚印記，影片在事件結算後定格覆核，未將此提示當成自動判廢理由。
