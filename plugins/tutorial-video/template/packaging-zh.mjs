// 每集的包裝內容（範本）：集數標題、流程圖卡停在哪一階段、每一幕的字幕標籤與大橘台詞、本集重點、YouTube 章節。
// 檔名照語言：packaging-zh.mjs、packaging-en.mjs…。scenes 的數量與順序要和錄影時的幕數一樣

export const common = {
  flow: {
    heading: '一筆申請，<span>三個步驟</span>', // 流程圖卡的標題，<span> 內的字會上色
    // 卡片 2～4 張。icon 用內建的 assign、fill、send、approve，或用 svg 給 80×80 的圖（顏色寫 C）
    cards: [
      { icon: 'fill', label: '填寫', sub: '申請人填寫表單' },
      { icon: 'send', label: '送出', sub: '送給主管' },
      { icon: 'approve', label: '核准', sub: '主管審核' },
    ],
    here: '這一集',
  },
  // YouTube 章節：開場、流程圖卡、本集重點三個章節的名稱
  chapterLabels: { intro: '開場', flow: '三個步驟簡介', recap: '本集重點' },
}

export const clips = {
  apply1: {
    file: '申請人_01_填寫申請單', // 成品檔名（不含 .mp4）
    kicker: '申請人', title: '填寫申請單', tag: '操作教學 #1',
    url: '系統名稱 ／ 我的申請', // 實拍畫面上方網址列的字
    stage: 0, // 流程圖卡亮哪一張（從 0 算；跨兩個階段時寫 [0, 1]）
    intro: { bubble: '嗨！我是大橘！', say: '嗨，我是大橘。系統操作教學第一集，填寫申請單。' },
    flowScene: { bubble: '這一集，講填寫！', say: '一筆申請從填寫、送出到核准，一共三個步驟。這一集說明第一步，填寫。' },
    // 本集重點：cue 是旁白裡講到這一步的字，用來決定打勾的時間
    recap: {
      heading: '本集<span>重點</span>', bubble: '記起來了嗎？',
      say: '複習一下：先開新申請，再填欄位，最後送出。',
      items: [{ text: '開新申請', cue: '先開' }, { text: '填欄位', cue: '再填' }, { text: '送出', cue: '最後' }],
    },
    // 下集預告（選填）：寫了就在這一集最後天黑時，夜空上放「下一集」和這個標題。「下一集」三個字可以用 common.nextLabel 改
    // next: '送出申請',
    // 這一集的段落開關（選填）：蓋掉設定檔的 segments，例如這一集不要流程圖卡。關掉流程圖卡就不用寫 flowScene，關掉本集重點就不用寫 recap
    // segments: { flow: false },
    // 加新段落（選填）：在固定的段落之間插一段。after 是接在哪一段後面（cover、flow、main、recap），scene 內建 note（說明卡）
    // extras: [{ after: 'main', scene: 'note', say: '送出之前，記得先確認這三件事。', heading: '送出前先確認', items: ['金額', '日期', '附件'], bubble: '先確認喔！' }],
    // YouTube 章節：[從第幾幕開始, 標題]（選填，沒寫就一幕一個章節）
    chapters: [[0, '開新申請'], [1, '填寫欄位'], [2, '送出']],
    // 每一幕：tag 是字幕條上的紅色標籤、bubble 是大橘的泡泡（16 字內）、pose 是動作（名稱見 kit\web\mascot2.js 的 POSES）
    scenes: [
      { tag: '開新申請', bubble: '從這裡開始。', pose: 'point' },
      { tag: '填寫', bubble: '一格一格填。', pose: 'talk' },
      { tag: '送出', bubble: '完成！', pose: 'cheer' },
    ],
  },
}
