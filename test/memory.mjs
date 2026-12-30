// Сколько памяти занимает вкладка: npm run build && npm run test:memory
// Считается вся память процессов Chrome, а не только куча JavaScript: звук и видео лежат вне её.
import {execFileSync} from 'node:child_process'
import {chromium} from 'playwright-core'
import {preview} from 'vite'

const port = Number(process.env.PORT ?? 4195)
const server = process.env.SITE ? null : await preview({preview: {port, strictPort: true}})
const base = `${process.env.SITE ?? `http://localhost:${port}/`}?debug`
const launch = () => chromium.launch({channel: 'chrome', args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--auto-select-desktop-capture-source=Entire screen', '--mute-audio']})
const browsers = [await launch(), await launch()]
const cdp = await browsers[0].newBrowserCDPSession()
const mb = v => String(Math.round(v / 2 ** 20)).padStart(5)

async function look(page, title) {
  await page.waitForTimeout(2500)
  const own = await page.context().newCDPSession(page)
  await own.send('HeapProfiler.collectGarbage')
  const alive = await page.evaluate(() => window.made?.filter(c => c.deref() && c.deref().connectionState !== 'closed').length ?? 0)
  const {processInfo} = await cdp.send('SystemInfo.getProcessInfo')
  const sizes = JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command', `ConvertTo-Json -Compress @(Get-Process -Id ${processInfo.map(p => p.id).join()} -ErrorAction SilentlyContinue | Select-Object Id,PrivateMemorySize64)`], {encoding: 'utf8'}))
  const of = type => processInfo.filter(p => p.type === type).reduce((s, p) => s + (sizes.find(x => x.Id === p.id)?.PrivateMemorySize64 ?? 0), 0)
  console.log(`${title.padEnd(34)} вкладка ${mb(of('renderer'))}  видеокарта ${mb(of('GPU'))}  соединений ${alive}`)
  await own.detach()
}

try {
  const open = async (browser, name, url) => {
    const page = await (await browser.newContext({viewport: {width: 1440, height: 860}, permissions: ['microphone', 'camera']})).newPage()
    // Считаем живые соединения: каждое стоит памяти, даже когда ждёт.
    await page.addInitScript(() => { window.made = []; const Real = RTCPeerConnection; window.RTCPeerConnection = class extends Real { constructor(...a) { super(...a); window.made.push(new WeakRef(this)) } } })
    await page.goto(url)
    await page.fill('#name', name)
    return page
  }
  const a = await open(browsers[0], 'Аня', base)
  await look(a, 'Экран входа')
  await a.click('#enter')
  await a.waitForSelector('#call:not([hidden])')
  await look(a, 'В звонке один')
  const hash = await a.evaluate(() => location.hash)
  for (const name of ['Боря', 'Вася', 'Галя']) {
    const b = await open(browsers[1], name, base + hash)
    await b.click('#enter')
  }
  await a.waitForFunction(() => document.querySelectorAll('#stage .tile').length === 4, null, {timeout: 45_000})
  await look(a, 'Вчетвером, голос')
  await a.locator('.pad button').nth(0).click()
  await a.locator('.pad button').nth(1).click()
  await look(a, 'Звуки саундпада')
  await a.click('#b-cam'); await look(a, 'Своя камера')
  await a.click('#b-cam')
  await a.click('#b-leave'); await look(a, 'После выхода')
  for (let i = 0; i < 3; i++) { await a.click('#enter'); await a.waitForSelector('#call:not([hidden])'); await a.waitForTimeout(1500); await a.click('#b-leave'); await a.waitForSelector('#lobby:not([hidden])') }
  await look(a, 'После ещё трёх входов и выходов')
} catch (error) { console.log('FAIL', error.message) }
await Promise.all(browsers.map(b => b.close()))
server?.httpServer.close()
process.exit(0)
