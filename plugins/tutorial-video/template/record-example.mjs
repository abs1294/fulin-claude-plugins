// 錄影劇本（範本）：一幕一段旁白加一組操作。工具會照每一幕的配音長度控制停留時間，並記下每一幕的時間給包裝用。
// 用法（在專案的工具資料夾）: node record-example.mjs [語言]
// 第一次跑時還沒有配音，會用字數估計長度，目的是產生 out\video\<名稱>_<語言>\narration.txt；
// 接著 node tts.mjs apply1_zh 產生配音，再跑一次本檔，畫面就會照配音的實際長度
import { studio } from './video-lib.mjs'

const lang = process.argv[2] || 'zh'
const TEXT = [
  '登入之後，從左邊選單的我的申請，按新增申請。',
  '照欄位填入申請內容，日期可以直接點日曆選。',
  '填好之後按送出，申請就會送到主管那裡。',
]

// 第一個參數是登入帳號（交給設定檔的 open），第二個是錄影名稱（要和 packaging 的 clips 名稱一樣）
const st = await studio('applicant01', 'apply1', lang)
const { page, scene, click, type, moveTo, goto, zoom, unzoom, wait } = st
await goto('/my-applications')
// click／moveTo 的 mark 會在目標外面畫一個重點框；zoom 是後製局部放大（一幕最多一次，幕結束自動拉回）
await scene(TEXT[0], async () => { await click('button:has-text("新增申請")', { mark: 1500 }) })
await scene(TEXT[1], async () => {
  await type('input[placeholder*="申請事由"]', '參加教育訓練')
  await zoom('text=申請日期'); await click('text=申請日期'); await wait(800); await unzoom()
})
await scene(TEXT[2], async () => { await click('button:has-text("送出")', { mark: 1500, after: 2500 }) })
const rec = await st.finish()
console.log('完成', rec.total.toFixed(1) + 's，有配音的幕數', rec.cues.filter((c) => c.audio).length)
