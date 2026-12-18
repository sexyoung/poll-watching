# 手舉六欄黃票的圈印模型

多尺度版的訓練方式和驗證結果見下方「多尺度補讀」。

## 原遠景模型

這個實驗只用 videos/new/anthwawuwu.mp4 的影像，保留原掃描的 411 段起迄與編號。只覆核既有事件，沒量測從未觸發的漏票或實際總票數。同一張票可能跨段，多人舉票也可能併在一段。

## 資料與覆核

labels.csv 記錄原時間、原判號、目視參考和依據。原判號空白代表當時程式沒有報號。使用者提供第 002 段，其他參考由 Codex 檢視票面、圈選列和相鄰影格。一些低對比影像也回看 30 fps 原片。沒有獨立複驗。問號表示看不清，訓練時用來學習保留未判號，不等於空白或無效票。x 排除未單張舉起的票疊、桌面和整理畫面。畫面上方若同時有人展示，仍查手上的票。

本片依拍攝構圖，對原事件中的票面中心採上方 44% 的限制。原偵測範圍維持 85% 以配對舊事件。這項限制和印章、肖像檢查可減少誤抓桌面，沒有訓練人體或手部偵測器。報告另外按目視覆核的 x 排除整段。需重新設定拍攝範圍才能用於不同架設方式。

## 模型

1. 以既有 ONNX 定位票面。若找不到可用的印章和肖像列，從黃色連通區估旋轉矩形，再驗證紅章和六個肖像的位置。每幀只留一張。
2. 順著紙張上緣、傾斜和各欄位置，雙線性取樣號碼上方的 12 × 12 影像。扣掉直向格線與各欄共同的印刷紋理，按局部對比正規化。
3. PyTorch 訓練 144 → 48 → 1 的共享網路。每格共用同一組權重。模型輸入不含候選人序號、時間、事件 ID、檔名、上一版答案或聲音。以整段監督，沒有把同一號碼硬套到段內每幀。
4. 以第二大欄距為基準，略過明顯較小的遠處票，依定位品質最多取十幀。每欄合併前三高分，最高分不足、與第二名太接近或另一欄也有強訊號時不報號。重複的亮票和多張交接仍可能出錯。
5. 權重存在 src/distant-model.json，由 TypeScript 在 Web Worker 執行每格推論，BallotSession 合併同次亮票。原 ONNX 與原圈印模型均沿用。這個實驗沒有重新判定票效。

## 重現

在專案根目錄使用支援 TypeScript 的 Node、FFmpeg、已安裝依賴的專案與含 PyTorch、NumPy、Pillow 的 Python。先跑出完整影格取樣，再訓練。若要改用新權重，複製後重跑以驗證實際推論。驗證通過後才產生報告所用的 validation.csv。

```sh
work=$(mktemp -d)
node research/timeline/scan.mjs n05 videos/new/anthwawuwu.mp4 "$work"
python research/distant/train.py "$work/n05/rows.json" research/distant/labels.csv "$work/model.json"
cp "$work/model.json" src/distant-model.json
node research/timeline/scan.mjs n05 videos/new/anthwawuwu.mp4 "$work"
node research/distant/verify.mjs "$work/n05" "$work/model.scores.json" research/distant/validation.csv
python research/timeline/report.py "$work" --output "$work/ballot-report.html"
```

只處理單片時請在獨立輸出目錄測試。產生整合報告時沿用含其他影片已完成結果的工作目錄。五段驗證按時間分組，每段內所有幀一起保留，輪流用其他四段重新訓練。分段結果曾用於選模，不能當成外部測試。目視有號碼的事件高度集中在 5 號與 3 號，沒有證據保證其他號碼或其他影片也能達到相同表現。網頁版設定 6 人後，會依票色和構圖套用合適模型。選擇「上方 44% 讀票，85% 追蹤移動」可使用此片設定。整段沒有合格票面的事件不在即時介面計票。回放測試依原始時間窗核對，不保證連續直播切段或手機取樣速度相同。

## 多尺度補讀

網頁自動為六欄黃票提供多尺度補讀。未判號不能視為無效票。

- 遠景 anthwawuwu.mp4 採上方 44% 讀票、85% 追蹤。兩個模型共用通過紅章與肖像檢查的取樣。補讀要與原遠景模型的最高分欄位一致，並通過分差和合併分數檢查。
- 近景 isru______.MOV 採上半部，跨片 IMG_1684.MOV 採全畫面。原模型是一般模式。近景優先把同張票的六格 20 × 20 圈印區轉成 12 × 12，必要時依外框、印章和肖像重建圈選列。
- 兩支訓練片的欄距中位數為 9.2 和 37.2 像素。共使用 512 段有取樣的亮票，其中 489 段有號碼，另 23 段目視不清，訓練模型保留未判。每段隨機使用原尺寸、縮放至 10 或 14 像素後補邊或裁切、上下左右半像素位移，整段共同變換。每次保留兩片各一個連續區段驗證，同次亮票所有尺度和影格一併保留。五次驗證後以全量資料訓練最終模型。每次 220 輪。
- 新權重 src/multiscale-model.json 由 PyTorch 匯出，網頁用 TypeScript 在 Web Worker 推論。沒有改票面定位 ONNX，也沒有加入音訊。選擇補讀模式時沿用原判號，原本未判號才檢查多尺度結果，至少要有兩個合格影格。

| 影片 | 可核號 | 原模式判對 | 新模型單獨判對 | 補讀後判對 | 補讀後判錯 | 未判 | 已知漏偵 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| anthwawuwu.mp4 | 366 | 271 | 271 | 280 | 4 | 82 | 未全面核查 |
| isru______.MOV | 134 | 96 | 90 | 111 | 1 | 11 | 11 |
| IMG_1684.MOV | 53 | 53 | 49 | 53 | 0 | 0 | 未全面核查 |

前兩片的分段結果用於選模和門檻設定。第三片未參加本輪訓練，但原程式已判對全部有號碼的樣本。這三片合計另有 16 次補讀模式報號缺少可供核對的參考，其中 2 次是新報號。參考來自既有目視核對，號碼分布不均。報告保留原時間窗，回放分數含訓練資料，均不能代表手機即時準確率。isru______.MOV 第 002 段在原片有 14 幀可讀，模擬相機播放轉檔片段僅取得 11 幀，追蹤未確認為一次亮票。

### 重現多尺度實驗

在專案根目錄執行。若使用已匯出的取樣資料，直接把 work 指向含有 n05、n14、b15 三個子目錄的資料夾，跳過三條取樣命令。重建含影片的 HTML 需要完整掃描的工作目錄。

```sh
work=$(mktemp -d)
BALLOT_SCALE_ROWS=1 node research/timeline/scan.mjs n05 videos/new/anthwawuwu.mp4 "$work"
BALLOT_SCALE_ROWS=1 node research/timeline/scan.mjs n14 videos/new/isru______.MOV "$work"
BALLOT_SCALE_ROWS=1 node research/timeline/scan.mjs b15 videos/IMG_1684.MOV "$work"
python research/distant/train.py "$work/n05/rows.json" research/distant/labels.csv "$work/previous.json"
node research/distant/verify.mjs "$work/n05" "$work/previous.scores.json" "$work/validation.csv"
cmp "$work/validation.csv" research/distant/validation.csv
python research/distant/multiscale.py "$work" "$work/multiscale.json"
cp "$work/multiscale.json" src/multiscale-model.json
node research/distant/check-scales.mjs "$work" "$work/multiscale.scores.json" "$work/previous.scores.json" research/distant/scale-validation.csv
python research/timeline/report.py "$work" --output "$work/ballot-report.html"
```

check-scales.mjs 對照訓練端與網頁端模型逐段分數，並以兩個模型相同的保留區段計算補讀。輸出的 scale-validation.csv 使用各片原始事件編號。報告產生器另核對模型雜湊、原判號及每段起迄時間，再加入既有的目視參考和漏偵。整合報告旁的 ballot-multiscale.csv 提供逐筆比較。

## fucose0725.mp4 右側跨片驗證

本次只看右側手舉的六欄黃票，左側長條白票沿用原報告。影片前段的相機方向和後段不同。以下指令按實際黃票時段的橫向構圖截取右側，忽略整檔的旋轉標籤。每秒 10 幀，不縮放辨識用畫面。票面中心限裁切區上半部。多尺度模型、原判號模型與六欄定位模型均固定。此片曾有影像用於另一個短票定位實驗，六欄黃票路徑不載入該模型。

transfer.mjs 在讀取任何目視標註之前，依序對同一票面比較一般判號與多尺度補讀。固定的黃色路徑只需短期運動追蹤，切段保留 20 幀預熱。判號和亮票結算在串接全片後執行。單獨多尺度成績採同一次亮票的取樣與 readLift。結果檔包括模型雜湊、逐事件原始輸出和有票面證據的影格序號。報告製作時才用 n07y.csv 配對時間窗。目視欄位不會代填模型答案。

補查依亮票位置、黃色區塊及移動時間篩出候選片段，再對照手舉畫面、相鄰影格、圈印列局部對比和對齊後的影格。排除桌面、整理動作和無法確定是否另一次舉票的片段。M 編號表示額外找到的亮票，未保證涵蓋全片，也不能排除同票重複展示。目視參考未經獨立複驗，集中於 3、5 號。判號實驗不判票效。

從專案根目錄重現時，使用已有原報告資料的 work 目錄，或在新的工作目錄單獨產生報告。需 Node、FFmpeg、Pillow、NumPy 與 OpenCV。未壓縮的暫存影格約 32 GiB。轉出的影片僅供預覽。報告的 n07y 項目與 n07 白票各自顯示，保留原來的整體統計。

```sh
work=$(mktemp -d)
cache=$(mktemp -d)
mkdir -p "$work/n07y"
ffmpeg -v error -noautorotate -i videos/new/fucose0725.mp4 -map 0:v:0 -an -vf 'fps=10,crop=960:720:960:0' -pix_fmt yuv420p -fps_mode passthrough -f rawvideo "$cache/right.yuv"
node research/distant/transfer.mjs "$cache" run
cp "$cache/result.json" "$work/n07y/"
python research/distant/transfer-images.py "$cache" "$work/n07y"
ffmpeg -v error -f rawvideo -pixel_format yuv420p -video_size 960x720 -framerate 10 -i "$cache/right.yuv" -an -vf 'crop=960:540:0:0,scale=640:360:flags=bicubic' -c:v libx264 -preset veryfast -g 12 -crf 25 -movflags +faststart "$work/n07y/preview.mp4"
python research/timeline/report.py "$work" --output "$work/ballot-report.html"
```

報告內開啟 #n07y 可直接檢查此分區。按「補讀新增報號」查看 11 段，另按「漏偵但可核號」查看 76 段。fucose0725-review.csv 收錄原模式、單獨多尺度、補讀後的判號和目視核對，含未判、未核對和漏偵。

若 n07y 資料夾另有 small-result.json 與 wide-result.json，整合報告使用新版小票定位與追蹤比較，時間軸採 55% 結果。完整重現步驟見 [定位模型說明](../detector/README.md#遠距小票與快速追蹤)。

## 遠距圈印模型與整票檢查

選擇 6 位候選人後，網頁會自動為符合條件的黃票啟用遠距小票定位與快速追蹤。鏡頭只對準一個亮票區。這個實驗使用單排六欄黃票的印刷配置，圈選欄寬度跟著票面大小和印章位置變化。其他顏色、候選人數及一般模式仍用原判讀流程。命令列的 `--small` 採用相同的遠距圈印模型。

### 判號

- 從尚未調整對比的原始畫面用紙張上緣、紅色關防與票邊對齊。對寬 96 至 224 像素且能對齊的票，一次送入六塊 16 × 16 RGB 圖。模型同時讀取原始亮度和色差、各欄局部標準化結果，以及扣除水平和垂直平均後的細節。對比增強可能截掉過亮或過暗的訊號，原色分支仍能使用這些差異。
- 六欄共用卷積層。每欄輸出一個分數，輸入不含候選人號碼、檔名、時間或音訊。模型先用其他未圈選欄和中選會圖例的訓練組圈印合成 5,000 格，再以整次亮票的標註微調。沒有號碼的亮票排除於訓練之外。
- 每次亮票每欄取最高三幀的平均分數，不足三幀取全部。領先欄需分數至少 −2、領先至少 2、次高低於 1，且至少兩幀分數高於 −4 並單獨領先。分數沒有校準成機率。清晰近景若已持續半秒以上、有至少六幀支持原判號且至少三幀強支持、票數支持度達次高欄兩倍，保留原判號。框線及舉放時序沿用既有追蹤。
- 推論用 ONNX Runtime Web 的 WASM 後端，在相機 Web Worker 內延遲載入 `public/models/ballot-rings.onnx`，共 27,527 bytes。訓練用 PyTorch。檔案 SHA-256 開頭為 `8a0a7a29a8f0`。

### 票效初判與限制

依[中選會圖例](https://info.cec.gov.tw/vote2026/static/file/fb2c5ff658f6446b84b6b9479dd69da3.pdf)及[公職人員選舉罷免法第 64 條](https://law.cec.gov.tw/LawContent.aspx?id=GL000292)，本次只處理完全空白和圈印在欄間正中、無法辨別歸屬的情形。整票比對由獨立幾何規則處理。模型沒有從實拍畫面學過所有無效類別。程式只供覆核，正式票效由開票所依法認定。

- `sampleFace` 限完整入鏡、正面且四周可見、寬 150 至 224 像素的六欄黃票，檢查關防與十二條直框線。每次至少三幀。從至少六次已判號的清楚亮票建立共同印刷圖，每張排除已判號的欄位，每個位置至少有三張其他樣本。樣本不足就無法初判空白。
- 將整張票和印刷圖逐點比較，抵消小幅均勻曝光差。整票未見圈印且各幀沒有其他印痕證據才初判空白。單一圈印完全落在兩條框線正中間、無法辨別歸屬時才初判位置無效。圈印完全在同一欄內，即使在號碼下方仍可歸屬。壓線、偏側、反印、多印和遮擋均不據此自動判無效。印痕可見度不足、比對有歧義或兩種判讀衝突時留待人工檢查。初判無效、未判和各號票數分開累計。
- 合成測試涵蓋攝影曝光差、完全空白、欄間正中、欄內下方、偏側、壓線、淡印、遮擋和多幀意見相異。fucose0725 右側黃票全片沒有取得合格整票樣本，不能估算實拍無效票判對率。印刷圖比對對遮擋、角度、壓縮和模糊很敏感。

### 重現及核對

沿用[小票定位實驗](../detector/README.md#遠距小票與快速追蹤)的 cache 和 work，需有 55% 逐幀快取、原版及小票定位結果、原生 YUV 和報告素材。另需 PyTorch、OpenCV、NumPy、pypdfium2 和 onnx。從中選會圖例取得 PDF 後將路徑指定為 CEC_PDF。程式驗證 PDF 雜湊。先比對重建的權重，再用網頁實際載入的權重重播。

```sh
node research/distant/transfer.mjs "$cache" ring-data --small --wide
python research/distant/rings.py "$cache" "$CEC_PDF" "$cache/ballot-rings.onnx"
sha256sum "$cache/ballot-rings.onnx" public/models/ballot-rings.onnx
node research/distant/transfer.mjs "$cache" rings --small --wide
cp "$cache/rings-result.json" "$work/n07y/"
python research/timeline/report.py "$work" --output "$work/ballot-report.html"
node --test tests/ballot-rings.test.mjs
```

以 `--view raw` 或 `--view contrast` 和不同輸出檔名重訓可比較分支。前 1,000 秒用 81 次手舉黃票訓練，只有 3、5 號。接著至 1,300 秒的 37 次有號碼亮票中有 36 次可取樣。最後 63 次有號碼亮票未參與圈印訓練或選模。此片曾用於調整定位與追蹤。目視參考來自先前的 Codex 檢查，尚未獨立複驗。

| 右側亮票區上方 55% | 可核號 | 判對 | 判錯 | 未判 | 漏偵 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 原快速追蹤，保留段 | 63 | 25 | 7 | 31 | 0 |
| 加遠距圈印，保留段 | 63 | 44 | 3 | 16 | 0 |
| 原快速追蹤，全片 | 181 | 62 | 19 | 99 | 1 |
| 加遠距圈印，全片 | 181 | 152 | 3 | 25 | 1 |

全片 32,988 幀，共觸發 468 段。與原 464 段清單一對一配對 447 段，新增 21 段待查。277 段有報號，其中 122 段沒有目視號碼。相同時窗原判號未判或判錯而新判對 100 段，反向有 10 段。保留段判錯的編號為 M175、M241 和 192。報告在 `ballot-report.html#n07y`。IMG_1684.MOV 另以 `node tools/count-ballots.mjs videos/IMG_1684.MOV 6 1 --small` 核對原有 53 段具號碼標註，46 段配對成功並判對，7 段配對不明。此片曾用來調整穩定判讀條件。
