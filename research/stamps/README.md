# 圈印模型第二版

網頁亮票模式選好候選人數後會自動定位及判讀圈印。推論在本機 Web Worker 進行，選票放下後才結算。

## 資料和評估

- `labels-v2.csv` 保存影片、起訖秒數和目視號次。整支影片只分到一組，訓練程式拒絕混用。空白標註代表無可靠號次，訓練與一致率都略過。不能把這些空格當作無圈印或無效票。
- 訓練採用 IMG_0011 的 128 次與 IMG_1685 的 53 次。每張票只標一個號次，再將中間 76% 時段的對應欄視為正例。最終共 17,932 格、3,174 個弱標註正例。訓練只見過黃票 3、5 號。模型不接收欄號，其他號次與白票用相同權重。程式另需指定本場候選人數。
- IMG_0010、IMG_1684 作開發驗證。IMG_0008、IMG_0009、IMG_1688、IMG_1689 作回歸測試。這六支影片均未更新圈印模型權重，部分曾用於票面定位模型、選模或調整規則。IMG_0009 有 17 次由使用者提供，另外每隔六段從第 2 段開始抽查，排除重複後增加 30 次。其餘標註由 Codex 目視，包含放大和增強對比，未經獨立複核。
- 觀看原片後合併兩組連續亮票。IMG_1688 原編號 36、37 共用 37，IMG_1689 原編號 7、8 共用 7。IMG_1684 採用早期覆核報告編號，片頭不完整片段編為 0。標註以時間配對，不依賴新版輸出的段次。對齊失敗保留在分母。
- 初版報告的六支影片 449 段中可核對 277 段。使用相同定位與可比片段，舊版對上 246，錯 2，待確認 29。新版圈印與跨幀對上 276，IMG_0009 第 157 段由原有規則補出 5 號。完整流程對上 277。另 172 段沒有可靠參照。IMG_1696 遠景有至少 11 段白票未定位。這組測試無法估算全片漏票率、票效判定或新場地準確率。
- 歷史報告已清除。舊版比較沿用原判號及白票影像規則，IMG_1688 先排除片頭鎖錯票色的影響。第一版權重另存 `stamp-v1.json`，當時的三支影片標註與對齊比較工具為 `labels.csv` 和 `evaluate.py`。

## 即時亮票回歸

重新逐幀覆核 IMG_1688，初版 #29 的時間窗內實際有兩次亮票。標註拆為 29a（149.85～152.35 秒，5 號）及 29b（153.40～156.95 秒，3 號）。初版報告仍保留原始 277 段的結果。新流程在舊時間窗為 276 段一致、1 段對到兩張，新時間窗為 278 段一致。這次未改動模型權重。

開啟定位時，單獨的背景色塊無法延續上一張票。暫判會額外檢查其他欄的圈印命中次數，放下後仍依整次亮票的證據結算。重播加上 `--preview` 會輸出 `previews`，記錄暫判號碼每次改變的影片秒數，空值表示數字消失。可比較首次出現的號碼與最後結算，檢查是否跳號。

網頁優先將原生尺寸、方向相符的 VideoFrame 傳往 Worker。HLG、PQ 支援的 YUV 格式會保留解碼後的訊號值，僅在分析副本套用 BT.709 轉換。無法直接讀取、需要縮放或旋轉時改走 Canvas。歷史效能報告已清除。

## 模型與決策

單格輸入為 20 × 20 的綠色通道，先按格子平均亮度正規化。全零代表不可見。PyTorch 離線訓練使用翻轉、亮度對比變化、失焦和雜訊，第 11 個 epoch 開始降低強烈矛盾樣本的損失權重。單格分類器為兩層卷積、1 × 1 輸出層和最大池化。輸出未校準為機率。實際網頁由 `src/stamp-model.ts` 讀取 `src/stamp-model.json`，票面定位另用 ONNX。可選匯出的圈印 ONNX 接受 uint8 [N,1,20,20]，包含正規化和遮罩處理，回傳 N 個分數。

黃票使用印刷格線或票面四角，並以紅章和照片位置校正欄位。白色長票依照片位置與局部斜率切格，只讓穩定的影格進入判號。黃票單格門檻 0.8，白色長票 0.96。通常需至少兩幀且達三分之一。黃票若僅短暫清楚，另考慮領先幅度與較弱的連續支持。多欄競爭時保留待確認。跨幀規則見 `src/ballot-session.ts`。判號無法代替人工認定票效。

## 重跑

從專案根目錄使用已安裝相依套件的 Node 26、FFmpeg、FFprobe 和 Python 3.13。輸出採新建模式，每次使用新目錄。下列為 Bash 命令。

```sh
d=$(mktemp -d)
python3 -m venv "$d/venv"
py="$d/venv/bin/python"
"$py" -m pip install -r research/stamps/requirements.txt --index-url https://download.pytorch.org/whl/cpu
for i in 0011 0010 0009 1685 1684 1688 1689; do
  zone=.5
  flag=--ai
  if [[ $i == 16* ]]; then zone=1; flag=--detector; fi
  node tools/count-ballots.mjs "videos/IMG_$i.MOV" 6 "$zone" "$flag" \
    --samples "$d/$i.cells" --trace "$d/$i.trace" > "$d/$i.json"
done
node research/stamps/white-scan.mjs "$d"
"$py" research/stamps/train.py --train "$d/0011.cells" "$d/1685.cells" \
  --validation "$d/0010.cells" "$d/1684.cells" --output "$d/model.json"
# 若要重現原始權重，請改用 stamp-v2-training.zip 內 samples/ 的四份 .cells。
# 現行版調整了鮮黃票的對比增幅，重新擷取的訓練格可能不同。
```

白票取 IMG_0008 前 560 秒右側，使用固定白色和 14 人設定。訓練程式列出固定標註時段、固定三分之一門檻的診斷值，初版訓練的最終一輪為 87/91。不同平台浮點值可能不同。研究用重播會沿用網頁當前的 JSON 權重，分開測量有無原有影像規則補判。

```sh
for i in 0008 0009 0010 1684 1688 1689; do
  flag=--detector
  if [[ $i == 0009 || $i == 0010 ]]; then flag=; fi
  node research/stamps/replay.mjs "$d/$i.trace" "$d/$i.cells" $flag --preview > "$d/$i.hybrid.json"
  node research/stamps/replay.mjs "$d/$i.trace" "$d/$i.cells" $flag --cnn-only > "$d/$i.cnn.json"
done
"$py" research/stamps/score.py "$d"/*.hybrid.json
"$py" research/stamps/score.py "$d"/*.cnn.json
node tools/count-ballots.mjs videos/IMG_1696.MOV 14 1 --detector
```

如需單獨匯出 ONNX，可安裝 onnx 再執行下列命令。

```sh
"$py" -m pip install onnx==1.23.2
"$py" research/stamps/export.py src/stamp-model.json "$d/stamp-v2.onnx"
```

## 第三版圈印微調

網頁目前使用 src/stamp-model.json 的第三版。第二版權重存於 stamp-v2.json。網頁以 TypeScript 的 StampNet 執行圈印推論，訓練由 PyTorch 完成。另存的 ONNX 匯出檔只供其他推論環境使用。

加入 joker_1915、liaomencius711、peggyyou0509___ 和 weiru_z 共 23 次有目視號碼及對齊影格的亮票。compact-stamps.csv 的時間以各片段第一幀為零點。新增 1,199 個可見圈選格，其中 331 格以票的號碼弱標註為正例。既有 181 次亮票保留在每一輪，另外 4 支新來源僅供補樣。訓練不使用語音、字幕、程式推定號碼或未辨識的空格作為標籤。

重現時，old 目錄需要上節的 0011、1685、0010、1684 四份 cells。歷史擷取與現行版本可能略有差異。下列命令只產出候選權重。

```sh
out=$(mktemp -d)
while read -r key file count bottom start duration; do
  node tools/count-ballots.mjs "videos/new/$file" "$count" "$bottom" --detector \
    --start "$start" --duration "$duration" --samples "$out/$key.cells" > "$out/$key.json"
done <<'WINDOWS'
run16_345 joker_1915.mov 7 .7 345 25
run16_415 joker_1915.mov 7 .7 415 24
run18_620 liaomencius711.mp4 2 .7 620 30
run23_350 peggyyou0509___.mov 3 .6 350 30
run27_650 weiru_z.mov 3 .66 650 30
WINDOWS
python research/stamps/finetune.py "$d" "$out" "$out"
sha256sum "$out/stamp-3.json"
```

對照第 3、6、12 輪，採用第 3 輪。兩支開發影片在同一批裁圖上以單欄支持最多、至少兩幀且無並列為檢查條件，第 3 輪與原版都對上 91/91，第 6 輪和第 12 輪為 90/91。另試較低正類權重，完整回放有 1 至 2 張先前能判號的票改為待確認，未採用。選用權重 SHA-256 為 `53ac576c09544ceeb4a70f3d26ed1dd58a7cc0afb7878712e0d2dfe61f00ec45`。

六支舊驗證片藉由保留的 trace 與 cells 重新計分，兩版都對上 278/278。短票跨場片段中，z8830600.mp4 約 02:19 的錯號兩版都未修正。這些測試衡量固定裁圖上的號碼，不反映全片新偵測的漏票和誤報。參閱 research/timeline/README.md 重跑全片。

## 三欄黃票的圈印微調

紙張彎起或手指擋住紙邊時，原本估出的欄距會偏移。三欄黃票先沿用印信和紙邊估計值，再檢查照片上方的印刷號碼與人像是否排成三欄。三欄都有支持才更新取樣位置。網頁在鎖定黃票後，三欄定位器取得的格子使用 `src/stamp-compact.json`。近拍兩欄黃票另用下述權重。其餘格子沿用共用網路。每格只跑一次分類器。

`three-yellow.csv` 標記 magkang.MOV 的人工複核區間。只有 train 的六段進入訓練，alignment 兩段只用於檢查裁切，validation 九段是同一影片不同時間的比較。此片全程重測列為訓練來源。資料只有影像，號次來自逐張檢查，沒有使用語音。以第三版權重為起點，另取舊的 run23_350 和 run27_650 共 855 格學習原有分數。加入 240 格，訓練 160 步。下列指令中的 `$out` 是上一節保存的第三版訓練格目錄。新取樣程式改過欄距校正，以新版重做舊格會得到不同權重。

```sh
node research/stamps/three-yellow.mjs videos/new/magkang.MOV "$out/three-yellow.json"
python research/stamps/train-three.py "$out" "$out/three-yellow.json" "$out/stamp-compact.json"
sha256sum "$out/stamp-compact.json" src/stamp-compact.json
```

評估用正式網頁與模擬相機。短段對照在每段後插入兩秒黑畫面，避免把不同時段剪在一起造成連續計票。完整報告只採用從頭連續播放的結果。

### 兩欄粉紅票的淡印

`pink-cells.csv` 收錄 `videos/new/mikeboy125.MOV` 從 830 秒起 113 秒片段中的 9 次亮票。將同一張票的相鄰畫面依號次對齊，肉眼檢查原色和紅色相對於綠、藍色的差異。只選圈印位置清楚的 9 組，每幀同時取兩欄，共 186 對。每一對依欄位先後記錄。事件編號為該訓練片段內的順序，秒數以原片起點計。訓練只使用 `target` 後的五項特徵，依事件等權重擬合邏輯迴歸。未使用音訊、絕對位置、時間或候選人號次作為預測特徵。

以 NumPy 重建係數並與網頁打包的檔案比對。

```sh
python3 research/stamps/train-pink.py /tmp/pink-stamp.json
cmp /tmp/pink-stamp.json src/pink-stamp.json
node --test tests/ballot-pink.test.mjs
```

`src/ballot-pink.ts` 只在鎖定粉紅色、兩個號次已定位且原有讀法無結果時補判。訓練影格先依號次間距等比對齊，網頁則依當幀的實際間距直接取樣。各欄比較圈選區與周圍八方向的色差，記錄平均、最小、最大、紅色通道的平均變化及支持方向數。候選點得分再交給既有的多幀確認機制。亮度劇變、紙色不合及出框時放棄補判。無法看清圈印仍須複核。

這份資料來自同一部影片，報告將整部排除於跨影片成績之外。未另外訓練無效票類型，兩欄得分都低並不足以判定空白票。


### 近拍兩欄黃票

`two-yellow.csv` 記錄 `liaomencius711.mp4` 的人工複核區間。七段 train 產生 52 格新樣本，六段 check 不進入這次微調。兩個專用分類器都使用原有的三欄資料保留共用模型的辨識能力。同一支影片曾參與訓練，報告不將其列入未訓練來源的判對率。

沿用上面的 `$out` 與原始三欄訓練用的 `.cells`。先準備直向且靜音的相機輸入，再擷取格子並用 PyTorch 訓練。

```sh
python3 research/timeline/web_sources.py "$out" n18
node research/stamps/three-yellow.mjs "$out/input/n18.mp4" "$out/two-yellow.json" two
python research/stamps/train-three.py "$out" "$out/two-yellow.json" "$out/stamp-two.json" --count 2
sha256sum "$out/stamp-two.json" src/stamp-two.json
```

網頁只在鎖定黃票、候選人數為二、定位器擷取的票寬至少 235 像素時使用 `src/stamp-two.json`。快速橫移時，必須在不同位置看到兩次相同欄位的圈印，且圈印分類器與油墨模型都支持同一欄，才可略過停頓檢查。放下後仍由原本的計票流程結算。
