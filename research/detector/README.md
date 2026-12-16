# 亮票定位模型

在亮票頁面先勾選「AI 票面定位」，再設定候選人數。預設關閉。首次使用會從本站載入模型及 ONNX Runtime Web 的 WASM。Web Worker 採單執行緒，若載入或推論失敗，畫面會提示並改用原有定位。測試 IMG_1684 時選 6 人、全畫面。

## 訓練與重現

專案根目錄執行下列指令。使用支援直接執行 TypeScript 的 Node.js、pnpm、FFmpeg 和 Python。資料擷取將輸出低解析度影像與索引，請指定新的資料夾。若使用隨附訓練包，可直接使用解壓後的 train 目錄並略過 collect。重訓會寫入該目錄的 detector.pt，包含模型、最佳輪次和 AdamW 狀態。

```sh
pnpm install
python3 -m venv /tmp/detector-env
. /tmp/detector-env/bin/activate
python -m pip install -r research/detector/requirements.txt
node research/detector/collect.mjs /tmp/ballot-patches videos
python research/detector/train.py /tmp/ballot-patches --output /tmp/ballot-white-v2.onnx
node research/detector/validate.mjs /tmp/ballot-patches /tmp/ballot-white-v2.onnx
```

網頁與命令列按候選區載入模型。10 人以上的白票使用 public/models/ballot-white-v2.onnx，其他情況保留 public/models/ballot-detector.onnx。切勿用白票版覆蓋原版。票色鎖定前，混合候選區可同時用到兩個模型。

train.py 訓練第二版。白票正樣本在每輪各做三次隨機擴增，並分別調整紙面和背景的曝光。訓練共 38 輪，固定隨機種子，每 5 輪評估原始驗證圖及亮度降低 45 階的副本，以合併的 F1 選出第 38 輪。原始驗證樣本數仍為 364。

| 模型 | SHA-256 |
| --- | --- |
| 第一版 | `42ce97e5a02e7301fe6724dbe09f26915e314c875a06e4f7be2483c1b673499d` |
| 長白票第二版 | `a5f1e85ca412b9c96361bb91a34dd749de64c17dfcfaa6fd1978cf2e0fcb2a44` |

| 分組 | 影片 | 候選區 | 正樣本 |
| --- | --- | ---: | ---: |
| 訓練 | IMG_0011、1685、1688、1696、1697 | 2,889 | 黃 504、白 199 |
| 驗證 | IMG_1686、1689 | 364 | 黃 55、白 10 |

每秒取 3 幀。0011 從第 300 秒取 155 秒，1697 從第 120 秒取 160 秒，其他從片頭取至多 300 秒。labels.csv 的 frame 是各片段內從 0 起算的取樣序號。先用票色區塊提出候選區，再透過縮圖檢視、篩選正樣本及抽樣背景建立標籤。四角由票色遮罩估算，依左上、右上、右下、左下順序記錄在候選框中的相對座標。正負標籤與估算四角都可能有誤。不同影片可能在同一場地拍攝。

網路輸入為 RGB 三通道的 64 × 40 像素小圖，包含周圍背景，輸出一個分類 logit 加八個角點座標。訓練會一起變換影像與角點，隨機調整亮度、色彩、背景及雜訊。推論時以 0.9 為分類門檻，再檢查四角形狀。原始驗證集上，第一版找回黃票 47/55、白票 6/10，第二版為黃票 51/55、白票 7/10。兩者在 299 個負樣本均無誤報。這只涵蓋已提取的候選區，無法量出前處理漏掉的票。紅票沒有正樣本。模型不輸出候選人或票效。

## 全片比對

```sh
node tools/count-ballots.mjs videos/IMG_1684.MOV 6 1 --ai --trace /tmp/original.trace > /tmp/original.json
node tools/count-ballots.mjs videos/IMG_1684.MOV 6 1 --detector --trace /tmp/located.trace > /tmp/located.json
python research/detector/evaluate.py /tmp/original.json /tmp/original.trace
python research/detector/evaluate.py /tmp/located.json /tmp/located.trace
```

trace 檔名需尚未存在。兩種模式都依手機方向校正，包含既有圈印模型。加入定位後，黃票可從預測四角取樣圈印格。長白票沿用既有欄距校準與判號。AI 模式還會先確認短暫停穩或上舉才記錄事件。若舉票極短或鏡頭晃動，可能漏計。自動判號可能出錯，待確認也不表示無效。

IMG_1684-reference.csv 只供 evaluate.py 離線核對。來源為先前報告的 58 次完整亮票、色塊追蹤框及先前覆核號次。每段至少兩幀預測外接框與參考框的交並比達 0.5，依重疊幀數優先作一對一配對。片頭放下中和片尾未完成不列入分母。舊定位有 1 段配對成功，新版有 58 段，另 1 段為片頭。53 張有覆核號次的票中，46 張相符、7 張未判號。另 5 張無可靠答案，其中 4 張判為 5 號。覆核答案只涵蓋 3 號和 5 號，並非官方紀錄。影片未訓練模型權重，但曾用於調整動作檢查，尚待獨立影片測試。

強制使用第二版重播 IMG_1684 時只對上 49 段，參考號次相符 36 張、1 張不符。保留第一版處理黃票後，輸出與先前第一版逐幀相同。兩支重播片用於開發、檢查與選擇部署方式，不能視為盲測。

## IMG_0008 右側長白票重播

IMG_0008 沒有參與訓練、選擇權重或原本的 364 筆驗證。以下指令從專案根目錄執行，前兩個指令的輸出目錄須尚未存在。若已有驗證包，可直接用其中的 patches 和 final 目錄執行最後兩個指令。

```sh
node research/detector/white-video.mjs /tmp/white-scan
node research/detector/white-samples.mjs /tmp/white-samples
node research/detector/white-patches.mjs /tmp/white-samples
python3 research/detector/white-evaluate.py /tmp/white-scan /tmp/white-samples
```

- 全片依舊報告設定每秒 20 幀、白票、14 人、右側區域（左上角 600,0，尺寸 1320 × 650）。原片解碼後才裁切，保留原尺寸。white-video 不讀參考時間或框。一次跑出獨立的 ONNX 預測和專案整合流程，後者優先採用原有長票定位與判號。
- IMG_0008-reference.csv 的 4,246 幀參考框取自先前長票流程採用的 84 段。座標以裁切後畫面為準，frame 從 0 起算。每段取一張代表圖經目視確認有白票。這些框不是人工逐幀標註。至少 2 幀外接框交並比達 0.5 才配對，依命中幀數優先一對一分配。整合程式對上全部 84 段，77 段判出號次，7 段待確認。這只驗證舊報告的重現性，無法衡量舊流程漏掉的票或號次正確率。

### 長白票實測結果

新增關防找框，從紅色方框估算欄距及位置，寬度隨候選人數改變。取樣檢查局部紙色，不依賴整張紙都符合高亮度門檻。兩套模型在同一幀共用同一批候選框，沒有讀取先前的票框或號次。僅有 AI 定位時顯示預覽，不會開啟新的計票事件。待原有長票程式找到照片列後，改用其完整票框，避免預測四角切掉最外側的欄位。

| 方式 | 命中參考段數 | 重疊幀數 |
| --- | ---: | ---: |
| 舊白色篩選與第一版（先前紀錄） | 0/84 | 0/4,246 |
| 新候選框（分類前） | 84/84 | 4,239/4,246 |
| 新候選框與第一版 | 65/84 | 1,003/4,246 |
| 新候選框與第二版 | 83/84 | 3,071/4,246 |

第 84 段只有 1 幀命中。參考幀以外，第二版另有 863 幀提出預測，可能包括交接、移動及背景。無逐幀真值，不把它們當成已確認亮票或全部當成誤報。

給框分類另測每段一張代表圖，搭配片頭 0 至 83 秒每秒一張、位置與尺寸配對的無票背景。原圖第一版命中 30/84，背景誤報 1/84。第二版命中 58/84，背景誤報 2/84。將區域亮度第 75 百分位提高至 225、最多補 64 階，第二版命中 57/84，背景誤報 2/84。網頁未使用此補亮步驟。
