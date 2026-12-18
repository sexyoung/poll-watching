# 亮票定位模型

在亮票頁面設定候選人數後就會自動定位。首次使用會從本站載入模型及 ONNX Runtime Web 的 WASM。Web Worker 採單執行緒，若載入或推論失敗，畫面會提示並改用原有定位。測試 IMG_1684 時選 6 人、全畫面。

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

網頁與命令列按候選區載入模型。2、3 欄票和 4 至 9 欄白票使用 public/models/ballot-compact.onnx。10 人以上的白票使用 public/models/ballot-white-v2.onnx，其他情況保留 public/models/ballot-detector.onnx。切勿用白票版覆蓋原版。票色鎖定前，混合候選區可同時用到兩個模型。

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

### 遠景黃票

啟用 AI 票面定位後，4 至 9 欄黃票若由四角估出的每欄寬度落在 8 至未滿 13 像素，會先找關防右緣，再比對照片列。最多允許一欄照片不清楚，實測欄距須至少 8 像素，且對齊分數須超過 12。任一條件不符就略過該幀的補讀，以免用不準確的四角猜測圈印位置。通過後沿用原本的 StampNet 與跨幀判號。較大票面及其他票型沿用原有取樣方式。

以下指令可單獨重播 anthwawuwu.mp4 第 2 筆事件。時間從片段起點算起，推論不讀取報告的參考答案。

```sh
node tools/count-ballots.mjs videos/new/anthwawuwu.mp4 6 .85 --start 839 --duration 4 --detector
```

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

## 短票與中等長度白票

網頁依候選人數與票色自動載入此模型。新模型沿用第一版架構及輸出格式。短票依兩側紙邊和紅色印信估計欄距，圈印沿用現有分類器。粉紅票由原印刷欄位流程報號。七欄白票有實片回放資料，其他中等長度白票仍需驗證。

重訓前依上節產生舊資料 /tmp/ballot-patches，並保留原始 ballot-detector.onnx 權重。下列命令將新資料和模型寫入暫存目錄。

```sh
node research/detector/compact-collect.mjs /tmp/compact-patches videos/new
python research/detector/train-compact.py /tmp/compact-patches /tmp/ballot-patches --output /tmp/compact-patches/ballot-compact.onnx
sha256sum /tmp/compact-patches/ballot-compact.onnx
```

compact-labels.csv 記錄 5 支影片的 542 個目視標記候選區。時間軸是 compact-collect.mjs 各片段起點後的 4 fps 影格序號，左上角及寬高以縮放後像素為單位。僅讀取影像串流。168 個亮票區塊及 374 個干擾區塊只監督分類，四角由原資料集監督。每輪隨機旋轉、改變曝光並混合原定位樣本，共 36 輪，沒有使用語音、轉錄或號碼預測。相同環境重新擷取與訓練得到的模型 SHA-256 為 `4c69aa0a5bb9702a72b589cd2794de2fe53b9599ad542175aff30c9114869dc1`。

在原定位驗證資料上，原版與此模型均為 TP 53、FP 0、FN 12、TN 299。平均角點絕對誤差從 0.0461 變為 0.0475，以候選框寬高為單位。試跑完整辨識流程時，以每秒 20 幀、長邊上限 1920 處理。短票的三個跨場來源 hi41032、magkang、z8830600 未參與權重更新，部分片段用於檢查及調整程式。其餘新來源使用與訓練不重疊的時段。請保留整場未用於調整的影片做未來獨立評估。

### 擴訓至 24 支影片

接續上節的 5 支影片版本。請保留上節產出的 /tmp/compact-patches/ballot-compact.onnx 作為起點。專案 public/models/ballot-compact.onnx 已是擴訓結果，拿它繼續訓練會多做一輪微調。

```sh
python -m zipfile -e videos/new/hongleffer.zip /tmp/compact-patches
node research/detector/compact-collect.mjs /tmp/compact-patches videos/new --expanded
python research/detector/train-compact.py /tmp/compact-patches /tmp/ballot-patches \
  --extend /tmp/compact-patches/ballot-compact.onnx --output /tmp/compact-patches/expanded.onnx
sha256sum /tmp/compact-patches/expanded.onnx
for model in ballot-compact expanded; do
  node research/detector/validate.mjs /tmp/ballot-patches /tmp/compact-patches/$model.onnx
  node research/detector/validate.mjs /tmp/compact-patches /tmp/compact-patches/$model.onnx ./compact-validation.csv
done
```

expanded-labels.csv 有 925 個新增影像區塊，亮票 401 個，干擾 524 個。其中 716 個來自 19 支新來源，209 個來自原先 3 支影片的其他時段。前一輪 542 個樣本每輪重複兩次以維持短票和白票的表現。每批至多 48 個新資料集區塊搭配 64 個原始定位樣本，AdamW 學習率 0.000085，訓練 12 輪。訓練輸出的 TP、FP、FN 包含重複樣本。只讀影像，沒有使用聲音或轉錄。重新擷取並重訓所得 SHA-256 為 `01b6c879f1d68c18ce04820c588f9740c4c2abebe333bd918935c5c3f777858b`。

compact-validation.csv 記錄同片分時驗證資料。6 支影片各取 16 秒，每秒 1 幀。目視篩去難以判斷的 43 個區塊，留下 756 個。probe 開頭的樣本僅供驗證。每個影格序號均相對於 compact-collect.mjs 內對應時段，抽樣率因時段而異。來源編號及時段見 compact-collect.mjs。

| 驗證集 | 5 支影片版 TP / FP / FN / TN | 24 支影片版 TP / FP / FN / TN |
| --- | --- | --- |
| 原定位資料 | 53 / 0 / 12 / 299 | 59 / 0 / 6 / 299 |
| 新來源同片分時 | 25 / 1 / 22 / 708 | 33 / 0 / 14 / 709 |

兩組都直接以候選區測試分數門檻 0.90。網頁依票色及欄數選模型，報號另有圈印判讀及跨幀處理。以下數據來自擴訓當時的回放。短票和中等長度白票共 60 次亮票，兩版都抓到 54 次，41 次可核號中各判對 33 次，判錯 1 次，未判 4 次，漏掉 3 次。這些是開發用片段，不能視為獨立場次盲測。

## 遠距小票與快速追蹤

網頁在選擇 6 人且偵測到符合條件的黃票時，會自動使用遠距小票定位與快速追蹤。只框一區，請讓畫面對準單一舉票人。fucose0725.mp4 採右側 960 × 720，區域內票面中心在上方 55%。其他模式維持原設定。

```text
彩色單幀 → 票色區塊 → 原 ONNX 四角定位
                            ├─ 已有位置或判號證據 → 保留
                            └─ 未找到 → 小票候選區 → 小票 ONNX 四角定位
                                          ↓
同張票的位移與停頓 ← 依票面估計欄距與圈選格 → 圈印分數
           └────────── 同次亮票內彙整 ──────────┘
                             ↓
              顯示整張票框與暫判號碼，放下後結算
```

- 第一版小票模型是 ballot-small.onnx（218,846 bytes，SHA-256 `6f021634878e0df7198fa7b76e6682da28b5c5ea66e886f11c498d1f0bac7e48`）。PyTorch 從原定位模型微調，沿用 RGB 64 × 40 輸入、分類與四角輸出。瀏覽器在 Worker 以 ONNX Runtime Web 執行。對寬 56～224 像素且位於選定區域的小票候選區，每幀最多補試 4 個，保留 1 個。原定位和規則讀取仍可處理更大票面。
- 從 fucose0725.mp4 的前 1,000 秒取出對應目視票面位置和時間的 938 張小圖，涵蓋 160 段中的 152 段，另取前 480 秒的 90 張背景圖。目視裁切範圍僅供比對位置。原定位資料提供四角監督。訓練加入幾何變形、曝光、背景、雜訊及模糊擴增。只用畫面，沒有把號碼、時間、聲音或檔名當成網路輸入。
- 16 輪中每兩輪結合原驗證集與 1,000～1,300 秒的 533 張正樣本評估，以兩組 F1 加總選第 10 輪。這批新增小圖由 171 張通過提高至 527 張。原驗證集 65 張正樣本由 53 張提高至 57 張，299 張負樣本仍無誤報。這些結果只衡量已擷取的小圖。
- 快速追蹤由 BallotSession 處理。兩個高信心且對齊的票面在相近位置停留至少 90 毫秒，或三個高信心外框持續至少 150 毫秒，可提前確認。只靠補定位外框沒有欄位證據不會結算。短暫遮擋容許續追，消失後明顯換位置或大小時另起事件。同號可以連續出現。
- 原有圈印與多尺度權重未變。補定位影格獨立累積，原有證據未報號才比較新影格在兩個判號模型的支持程度。未判號表示需人工覆核。此流程未訓練人體辨識，也不裁定票效。

### 亮票與黑板背景的區分

網頁使用的第二版小票定位模型仍為 218,846 bytes。第一版在 IMG_0077.mov 把黑板上的「年、月、日」與黃色裝飾當成票，放下後仍持續追蹤。第二版額外採用 `small-background.csv` 逐張複核過的 117 個背景框。只讀原片的彩色畫面，不使用音訊、候選人號次或參考答案。正樣本來自原始標註和 fucose0725 的定位資料。

`--with-background` 先重建第一版，再用 120 個批次修正誤抓。每個批次包含原圖 48 張、小票資料 48 張和背景 16 張。使用原分類結果和角點作為約束，避免模型只學會降低所有小票的分數。以 0.9 為門檻，117 個訓練背景中超過門檻的數量由 92 降到 0。fucose0725 的 533 張保留小圖兩版皆找回 527 張。較早的混合票種驗證集由 57/65 變為 56/65，兩版在 299 張背景上均無誤報。這些是定位模型開發數據，逐票成績一律讀取實際網頁計票。IMG_0077 列為訓練來源回測。

網頁另檢查票面欄位。小型黃色候選框需要有對齊的格線或圈印取樣，缺少欄位資訊的黃框也不能搶先鎖定長票票色。使用者選定候選人數，亮票位置可省略。灰框、綠框與黃框的顯示狀態和放下後的結算分開記錄。

### 重現小票訓練與完整回放

使用本頁開頭的環境，另安裝 Pillow 和 OpenCV。若已有原定位訓練資料，將 original 設為該資料夾並略過 collect.mjs。請預留約 32 GiB 給 YUV 暫存。報告可對已有完整影片資料的 work 執行，也可個別產生。先核對輸出模型，再按需更換專案權重。本次回放採上列雜湊的模型。

```sh
cache=$(mktemp -d)
work=$(mktemp -d)
original=$(mktemp -d)
mkdir -p "$work/n07y"
node research/detector/collect.mjs "$original" videos
ffmpeg -v error -noautorotate -i videos/new/fucose0725.mp4 -map 0:v:0 -an -vf 'fps=10,crop=960:720:960:0' -pix_fmt yuv420p -f rawvideo "$cache/right.yuv"
node research/distant/transfer.mjs "$cache" collect
python research/detector/train-small.py "$cache" "$original" --with-background --output "$cache/ballot-small.onnx"
sha256sum "$cache/ballot-small.onnx" public/models/ballot-small.onnx
node research/distant/transfer.mjs "$cache" run
node research/distant/transfer.mjs "$cache" run --small
node research/distant/transfer.mjs "$cache" run --small --wide
cp "$cache/result.json" "$cache/small-result.json" "$cache/wide-result.json" "$work/n07y/"
python research/distant/transfer-images.py "$cache" "$work/n07y"
ffmpeg -v error -f rawvideo -pixel_format yuv420p -video_size 960x720 -framerate 10 -i "$cache/right.yuv" -an -vf 'crop=960:540:0:0,scale=640:360:flags=bicubic' -c:v libx264 -preset veryfast -g 12 -crf 25 -movflags +faststart "$work/n07y/preview.mp4"
python research/timeline/report.py "$work" --output "$work/ballot-report.html"
```

全片 32,988 幀，先完成連續影格推論再與原時間窗配對。原清單 464 段，含 181 段可目視核號。滿足唯一時間交集才計為找到。判對、錯號、未判及漏偵欄只計可目視核號的樣本。若換成其他影片，必須另做目視參考和區域設定。

| 模式 | 配對成功 | 判對 | 錯號 | 未判 | 漏偵 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 舊版多尺度 50% | 205 | 47 | 15 | 43 | 76 |
| 加小票定位 50% | 399 | 60 | 18 | 94 | 9 |
| 加快速追蹤 50% | 430 | 60 | 18 | 96 | 7 |
| 快速追蹤 55% | 447 | 62 | 19 | 99 | 1 |

55% 版本另觸發 21 段，未計入 464 段比較。原清單內沒有一對多或多對一的重疊。區域改變會影響判號，例如 #080 在 50% 判對，55% 多收一幀後留空。覆核過程中發現 3 段海報誤報，收緊外框確認也使 2 段只有外框的人舉票未通過。最後 201 段未用來訓練定位權重，曾用於檢查及修正分段與誤觸，無法代表獨立場地的準確率。目視資料未經獨立核對，影片有重複展示的可能。

其他片段可用 tools/count-ballots.mjs 的 --multiscale 或 --small 在相同範圍重播，均固定六欄黃票，每秒 20 幀。

```sh
for mode in --multiscale --small; do
  node tools/count-ballots.mjs videos/new/anthwawuwu.mp4 6 .44 --start 825 --duration 120 "$mode" > "$cache/anth-$mode.json"
  node tools/count-ballots.mjs videos/new/isru______.MOV 6 .5 --duration 120 "$mode" > "$cache/isru-$mode.json"
done
```

anthwawuwu 片段的 31 個原時間窗，舊版有 1 次跨兩段，新版有 1 段對到兩次。清單外觸發由 3 增至 7，需要留意同時有人舉票。isru 片段的 36 個原時間窗，兩版都對到 29 段，仍有 7 段漏偵。這兩支影片曾用於多尺度圈印訓練。
