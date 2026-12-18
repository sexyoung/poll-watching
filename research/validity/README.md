# 圈選列印記覆核

設定候選人數後，網頁會自動覆核可讀的圈選列。已使用遠距圈印模型的影格會略過這一步。放下後如有疑點，介面顯示上一張的提示，保留到下一張結算。提示不會加減票數。若原判號已計票，仍須人工比對。

## 訓練範圍

- [中選會圖例](https://info.cec.gov.tw/vote2026/static/file/fb2c5ff658f6446b84b6b9479dd69da3.pdf) 的 28 個有效、25 個無效圖例在 `examples.csv` 逐項對照。V 和 I 對應兩欄的圖例編號。36 項提供局部印痕遮罩，I2 的背景類使用影片中推定未圈選的欄位，10 項保留供開發測試，6 項保留人工覆核。取局部圖形時捨棄原圖位置，不能據此判斷壓線、反印、破損、選票來源或其他票面區域。
- `roi` 是在 1750 × 1212 版面上，相對各圖例起點的左上及右下座標。程式以雙倍解析度載入 PDF，依紅綠色差擷取圖案。多欄圈選中的單一圈印也是一般印痕，必須在同一影格多欄出現並在多幀重現，才會觸發提示。
- IMG_0011、IMG_1685 的目視號次來自 `research/stamps/labels-v2.csv`。僅取標註時段中間 60%，分別以該號和其他欄作為有印與無印的弱標註，略過不可見及變異過高的格子。原始 16,096 格，增加 10,242 格對比與雜訊變化及 19,500 格合成印痕，共 45,838 格。訓練素材沒有經獨立確認的整張無效票。白票未用於訓練。
- PyTorch 四層卷積，輸入為批次 uint8 [N,1,20,20] 綠色通道，輸出為未見印、圈印、異常筆畫、大片印痕四類分數。全零遮罩另作未知處理。四次訓練選用第二次的權重。IMG_0010 和 IMG_1684 共 8,662 個弱標註實拍格中，將普通欄位或圈印分為後兩類的次數依序為 706、204、514、367。此比較為單格最高分，不含網頁的門檻與跨幀保護。第一輪與後續輪次使用相同原始實拍格。保留的訓練程式用來重現選中的第二輪。
- `metrics.json` 中 realConfusion 為實拍格混淆矩陣，test 另含 3,600 格合成圖。列為目標，欄為預測。開發集參與選模，不能當獨立準確率。模擬挑戰用於調整提示門檻，詳見 `challenge.json`。原有號次核對不含票效驗證。
- 介面只會對已切出圈選格的畫面跑模型。不支援的票型或未能定位的畫面可能沒有提示。沒有提示不代表有效。大片印痕可能來自多次蓋印，異常筆畫不一定是簽名，跨欄印痕也可能是反印。就算整列連續多幀都沒有印痕，仍需查驗整張票。

## 重跑

使用 Python 3.13、Node 26 和 FFmpeg。先依 `research/stamps/README.md` 產生 `.cells` 和 `.trace`。以下指令從專案根目錄執行，d 指向擷取目錄。訓練程式會核對 PDF 雜湊與影片名稱。權重輸出到新的目錄，網頁和重播預設使用 `public/models/ballot-ink.onnx`。

```sh
python3 -m venv "$d/ink-env"
py="$d/ink-env/bin/python"
"$py" -m pip install -r research/validity/requirements.txt
curl -fL 'https://info.cec.gov.tw/vote2026/static/file/fb2c5ff658f6446b84b6b9479dd69da3.pdf' -o "$d/cec.pdf"
"$py" research/validity/train.py "$d/cec.pdf" "$d" "$d/ink"
"$py" research/validity/challenge.py "$d/cec.pdf" "$d" | node research/validity/challenge.mjs
for i in 0008 0009 0010 1684 1688 1689; do
  flag=--detector
  if [ "$i" = 0009 ] || [ "$i" = 0010 ]; then flag=; fi
  node research/stamps/replay.mjs "$d/$i.trace" "$d/$i.cells" $flag --review > "$d/$i.review.json"
done
"$py" research/stamps/score.py "$d"/[01]*.review.json
node --test tests/ballot-ink.test.mjs
```

重新擷取或不同平台可能產生差異。測試保留兩個原始影片來源，各製作 240 組、每組 12 幀。模擬先用其他欄替換原標註號次，背景仍可能包含雜訊。I4、I5 各取單個印痕填入兩個不同欄，模擬同時多欄有印。V18、V27 測試同欄多印的誤報。這些測試不涵蓋整張圖例的位置關係。最新全片覆核結果見專案根目錄 `ballot-report.html`。
