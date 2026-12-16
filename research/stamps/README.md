# 圈印模型第二版

網頁亮票模式中，先啟用「AI 輔助圈印」或「AI 票面定位」，再選候選人數。兩項預設關閉。定位選項也會啟用圈印判讀。推論在本機 Web Worker 進行，選票放下後才結算。

## 資料和評估

- `labels-v2.csv` 保存影片、起訖秒數和目視號次。整支影片只分到一組，訓練程式拒絕混用。空白標註代表無可靠號次，訓練與一致率都略過。不能把這些空格當作無圈印或無效票。
- 訓練採用 IMG_0011 的 128 次與 IMG_1685 的 53 次。每張票只標一個號次，再將中間 76% 時段的對應欄視為正例。最終共 17,932 格、3,174 個弱標註正例。訓練只見過黃票 3、5 號。模型不接收欄號，其他號次與白票用相同權重。程式另需指定本場候選人數。
- IMG_0010、IMG_1684 作開發驗證。IMG_0008、IMG_0009、IMG_1688、IMG_1689 作回歸測試。這六支影片均未更新圈印模型權重，部分曾用於票面定位模型、選模或調整規則。IMG_0009 有 17 次由使用者提供，另外每隔六段從第 2 段開始抽查，排除重複後增加 30 次。其餘標註由 Codex 目視，包含放大和增強對比，未經獨立複核。
- 觀看原片後合併兩組連續亮票。IMG_1688 原編號 36、37 共用 37，IMG_1689 原編號 7、8 共用 7。IMG_1684 採用早期覆核報告編號，片頭不完整片段編為 0。標註以時間配對，不依賴新版輸出的段次。對齊失敗保留在分母。
- 初版報告的六支影片 449 段中可核對 277 段。使用相同定位與可比片段，舊版對上 246，錯 2，待確認 29。新版圈印與跨幀對上 276，IMG_0009 第 157 段由原有規則補出 5 號。完整流程對上 277。另 172 段沒有可靠參照。IMG_1696 遠景有至少 11 段白票未定位。這組測試無法估算全片漏票率、票效判定或新場地準確率。
- 報告在專案根目錄的 `stamp-v2-report.html` 與 `stamp-v2-report.csv`。舊版比較沿用原判號及白票影像規則，IMG_1688 先排除片頭鎖錯票色的影響。第一版權重另存 `stamp-v1.json`，當時的三支影片標註與對齊比較工具為 `labels.csv` 和 `evaluate.py`。

## 即時亮票回歸

重新逐幀覆核 IMG_1688，初版 #29 的時間窗內實際有兩次亮票。標註拆為 29a（149.85～152.35 秒，5 號）及 29b（153.40～156.95 秒，3 號）。初版報告仍保留原始 277 段的結果。新流程在舊時間窗為 276 段一致、1 段對到兩張，新時間窗為 278 段一致。這次未改動模型權重。

開啟定位時，單獨的背景色塊無法延續上一張票。暫判會額外檢查其他欄的圈印命中次數，放下後仍依整次亮票的證據結算。重播加上 `--preview` 會輸出 `previews`，記錄暫判號碼每次改變的影片秒數，空值表示數字消失。可比較首次出現的號碼與最後結算，檢查是否跳號。

網頁優先將原生尺寸、方向相符的 VideoFrame 傳往 Worker。HLG、PQ 支援的 YUV 格式會保留解碼後的訊號值，僅在分析副本套用 BT.709 轉換。無法直接讀取、需要縮放或旋轉時改走 Canvas。效能量測及限制見專案根目錄的 `ballot-speed-report.html`。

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
