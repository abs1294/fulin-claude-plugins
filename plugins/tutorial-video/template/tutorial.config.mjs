// 教學影片通用工具的專案設定（範本）。複製到專案的工具資料夾，照註解改。
// 通用工具負責錄影輔助、配音、包裝、片頭片尾、章節；這裡只放這個專案自己的東西
import os from 'os'
import path from 'path'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
// 哪個資料夾裝了 Playwright（有 node_modules\playwright 的那一層）。專案前端已經裝了就指過去，不用另外裝
const PLAYWRIGHT = '../frontend'
const { chromium } = createRequire(path.resolve(HERE, PLAYWRIGHT, 'package.json'))('playwright')

export default {
  // 工具資料夾：錄影原檔、配音、包裝中間檔都放在這裡的 out\ 底下
  root: HERE,
  playwright: PLAYWRIGHT,
  // 系統網址，劇本裡 goto('/路徑') 會接在後面
  base: 'https://localhost:5173',

  // 開瀏覽器並登入，回傳 { browser, context, page }。alias 是劇本指定的帳號，opts 由工具傳入（畫面大小、錄影設定），一定要照用。
  // 常見做法：用測試帳號登入一次後存登入狀態（storageState），之後直接帶；或攔截取測試憑證的請求換帳號
  open: async (alias, opts) => {
    const browser = await chromium.launch({ headless: true })
    const context = await browser.newContext({
      ignoreHTTPSErrors: true, viewport: opts.viewport, deviceScaleFactor: opts.scale || 1,
      locale: 'zh-TW', ...(opts.recordVideo ? { recordVideo: opts.recordVideo } : {}),
      storageState: path.join(HERE, 'auth', `${alias}.json`),
    })
    const page = await context.newPage()
    return { browser, context, page }
  },
  // 每次換頁後整理畫面（例如藏起只在測試區出現的標記），沒有就不用寫
  tidy: async (page) => {},
  // 網頁字太小時，把根字級改成這個大小（用 rem 排版的系統才有效）；不需要就拿掉
  fontPx: null,

  // 多語版本（沒有就拿掉）：劇本用中文介面上的字找按鈕，錄其他語言時換成那個語言的字
  // storageKey：系統把語言存在 localStorage 的鍵名；tables：每種語言一張對照表（ui 必填，swap、typed 選填，warn 印出沒對到的字）
  // i18n: { storageKey: 'app_language', tables: { en: { ui: { '送出': 'Submit' }, warn: true } } },

  // 配音聲音設定與 Azure 語音金鑰檔（第一行金鑰、第二行區域）。金鑰不寫進任何腳本
  voice: 'voice.json',
  // 放在專案資料夾以外、不會被提交的地方
  keyFile: path.join(os.homedir(), '.keystores', '<專案>', 'azure-speech.txt'),

  // 成品放哪裡。videoDir 可以是資料夾（底下會分語言），也可以是 (語言) => 資料夾
  videoDir: (lang) => path.join(HERE, '..', '..', '教學影片', lang),
  bumperDir: path.join(HERE, '..', '..', '教學影片', '片頭片尾'),
  mascotDir: path.join(HERE, '..', '..', '教學影片', '大橘素材包'),

  brand: {
    hat: 'A', // 大橘帽子上的字母
    hatStyle: 'cap', // 帽子款式：cap 紅色棒球帽、conductor 列車長／機長帽、beanie 毛帽、bucket 漁夫帽、flatcap 鴨舌帽、beret 貝雷帽、straw 草帽
    // hatColor: '#E6290F', // 列車長帽的顏色，用專案的品牌色；不寫是深藍色
    // outfit: 'shirt', // 衣服：none 不穿（預設）、shirt 襯衫、tux 燕尾服、coat 外套、vest 背心、tee T 恤、scarf 圍巾、bowtie 領結
    // outfitColor: '#2F5C9E', // 衣服的顏色，不寫用各款預設的顏色
    // 品牌圖（選填）：設定 window.Frame（相框照片與集數標題背景，介面見工具的 kit\web\frame-default.js）與 window.Brand.badges()（琴身正面的徽章）
    // 也可以在品牌檔裡加自己的帽子款式、換盆栽與擺飾，範例見 brand-example.js，規格見工具的「客製指南.md」
    scripts: [],
    // 片頭的風景循環影片（選填）：有的話片頭先播一輪風景加標題，沒有就是紅色布幕拉開
    // loop: 'assets/scenery_loop.mp4',
    texts: {
      zh: { loopTitle: ['系統名稱', '操作教學'], curtain: ['系統名稱', '操作教學'], kicker: '系統名稱', title: '謝謝收看', bye: '謝謝收看，我們下次見！' },
    },
  },
  // 場景（選填）：各個位置用哪一種畫面，沒寫的用預設。
  // intro 片頭（concert 演奏）、cover 集數標題（office 辦公室修盆栽、wave 原地揮手）、flow 流程圖卡（cards）、
  // transition 幕與幕之間的轉場（none 不加、wipe 色塊掃過）、recap 本集重點（checklist）、night 結尾（moonrise）、outro 片尾（concert）
  // 自己寫的場景檔列在 scenes，範例見 scene-example.js，規格見工具的「客製指南.md」
  // 轉場是選用的，一般的短影片不建議加；長影片要分段落時才用，樣子可以自己寫（見 scene-example.js）
  // style: { cover: 'wave' },
  // scenes: ['scene-example.js'],
  // 版面（選填）：side 是右邊那一欄（集數資訊、大橘、泡泡）的寬度，預設 312。加寬的話系統視窗等比例縮小、大橘放大
  // layout: { side: 420 },
  // 段落開關（選填）：opening 片頭、cover 集數標題、flow 流程圖卡、recap 本集重點、ending 片尾，寫 false 就不放；沒寫的都是開。
  // 這裡是整個專案的預設，某一集想不一樣時，在 packaging 那一集寫 segments 蓋掉
  // segments: { flow: false },
  // 主題配色與字型（選填，只寫要換的）。全部的項目見工具的「客製指南.md」
  // theme: { primary: '#12355B', accent: '#D7263D', ok: '#2E9E6A' },
  // 配樂：工具不附音樂，自己準備（例如 YouTube 音樂庫的免費音樂），路徑相對於這個資料夾。
  // bed 是片頭與內容段的鋪底（輕快、沒有人聲、兩分鐘以上的鋼琴曲最好），outro 是片尾（慢、安靜）。
  // 沒寫的那一段改用程式合成的鋼琴；音量會自動調到和原本調好的大小一樣，大橘的手會自動跟著每個音彈。
  // 選填：introPlay 片頭彈幾秒才推近相框（預設 7.7）、outroParams.play 片尾彈幾秒停手（預設 15.3）、bedGain／outroParams.gain 手動指定音量倍數
  // instrument：大橘演奏的樂器，要和錄音裡的主奏樂器一樣。piano 鋼琴（預設）、violin 小提琴、cello 大提琴、guitar 吉他、
  //   clarinet 單簧管、saxophone 薩克斯風、horn 法國號。片頭片尾不同時寫 { intro: 'guitar', outro: 'cello' }
  music: {
    bed: 'assets/music/bed.mp3',
    outro: 'assets/music/outro.mp3',
    instrument: 'piano',
  },
}
