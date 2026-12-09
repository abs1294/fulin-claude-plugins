// 語音合成（Azure）。聲音設定由專案的 voice.json 提供（engine、voice、pitch、rate）；
// 金鑰檔第一行金鑰、第二行區域，位置寫在 tutorial.config.mjs 的 keyFile，或用環境變數 AZURE_SPEECH_KEYFILE 指定。
// 金鑰不寫進任何腳本，也不印出來
import path from 'path'
import https from 'https'
import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import { readFile } from 'fs/promises'
import { P } from './project.mjs'

const voiceFile = P.voice ? path.resolve(P.root, P.voice) : path.join(P.root, 'voice.json')
export const VOICE = JSON.parse(readFileSync(voiceFile, 'utf-8'))
// 聲音設定的簡短代號：設定一改，代號就變，舊的配音快取就不會被誤用
export const VOICE_SIG = createHash('md5').update(JSON.stringify([VOICE.engine, VOICE.voice, VOICE.pitch, VOICE.rate])).digest('hex').slice(0, 8)
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

let cred
async function credential() {
  if (cred) return cred
  const keyFile = process.env.AZURE_SPEECH_KEYFILE || (P.keyFile && path.resolve(P.root, P.keyFile))
  if (!keyFile) throw new Error('沒有設定語音金鑰檔：在 tutorial.config.mjs 寫 keyFile，或設環境變數 AZURE_SPEECH_KEYFILE')
  const [key, region] = (await readFile(keyFile, 'utf-8')).replace(/^﻿/, '').split(/\r?\n/).map((s) => s.trim())
  cred = { key, region }
  return cred
}

// lang 是語音的語言代碼，例如 zh-TW、en-US、ja-JP。回傳 mp3 的內容
export async function synth(text, lang = 'zh-TW', voice = VOICE.voice, prosody = { pitch: VOICE.pitch, rate: VOICE.rate }) {
  if (VOICE.engine !== 'azure') throw new Error(`voice.json 的 engine 是 ${VOICE.engine}，不做語音合成。請把錄好的音檔放到對應位置：${text.slice(0, 20)}`)
  const { key, region } = await credential()
  const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${lang}"><voice name="${voice}"><lang xml:lang="${lang}"><prosody pitch="${prosody.pitch}" rate="${prosody.rate}">${esc(text)}</prosody></lang></voice></speak>`
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: `${region}.tts.speech.microsoft.com`, path: '/cognitiveservices/v1', method: 'POST',
      headers: { 'Ocp-Apim-Subscription-Key': key, 'Content-Type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': 'audio-24khz-96kbitrate-mono-mp3', 'User-Agent': 'tutorial-tts' },
    }, (res) => {
      const chunks = []
      res.on('data', (d) => chunks.push(d))
      res.on('end', () => (res.statusCode === 200 ? resolve(Buffer.concat(chunks)) : reject(new Error(`HTTP ${res.statusCode} ${Buffer.concat(chunks).toString().slice(0, 200)}`))))
    })
    req.on('error', reject); req.write(ssml); req.end()
  })
}
