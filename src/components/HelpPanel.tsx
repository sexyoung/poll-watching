// 說明面板
export function HelpPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <aside id="helpPanel" hidden={!open}>
      <h2>使用方式</h2>
      <ul>
        <li>每一畫算一票，正字數量不限。</li>
        <li>在畫面上<b>拖曳</b>可框出要計數的範圍，只框手寫的部分；候選人姓名、號次等印刷字也會被當成筆畫。</li>
        <li>記票紙的表格線、筆記本橫線、方格紙格線會自動略過（灰色框）。</li>
        <li>即時辨識時，顯示的是最近 1.5 秒內出現最多次的讀數，偶爾讀錯的畫面不會讓數字亂跳。左下角圓點：綠色＝讀數穩定，灰色＝讀數不穩定（請拿穩手機）。</li>
      </ul>
      <h2>記票紙模式（格子圖示）</h2>
      <ul>
        <li>依序點<b>記票格區域</b>（第一格「5」到最後一格「100」，不含姓名與「第　張」那列）的四個角；點錯可以拖曳圓點調整，或按重設重點。</li>
        <li>欄數要包含最右邊的<b>無效票</b>。手機請固定不動（用架子或靠著東西），四個角才不會跑掉。</li>
        <li>每張卡片用 − ＋ 設定這位候選人寫到<b>第幾張</b>，總計 =（張數 − 1）× 100 ＋ 本張票數。</li>
        <li>格子顏色：綠＝5 畫、黃＝1～4 畫、灰＝看不清楚、橘＝超過 5 畫。卡片出現 ! 表示要人工確認，點卡片看原因。</li>
      </ul>
      <h2>圖例</h2>
      <div className="legend">
        <span><i className="h" />橫畫</span>
        <span><i className="v" />豎畫</span>
        <span><i className="ok" />符合正字筆順</span>
        <span><i className="warn" />不符筆順，請人工確認</span>
        <span><i className="ruled" />格線（不計）</span>
      </div>
      <button id="helpClose" className="primary small" type="button" onClick={onClose}>知道了</button>
    </aside>
  )
}
