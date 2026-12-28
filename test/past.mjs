// Последние чаты на главной: npm run build && npm run test:past
import {mkdir} from 'node:fs/promises'
import {chromium} from 'playwright-core'
import {preview} from 'vite'

const port = Number(process.env.PORT ?? 4189)
await mkdir('test/out/past', {recursive: true})
const server = process.env.SITE ? null : await preview({preview: {port, strictPort: true}})
const base = `${process.env.SITE ?? `http://localhost:${port}/`}?debug`
const browser = await chromium.launch({channel: process.env.CHANNEL ?? 'chrome', args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio']})
let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${extra}`); if (!ok) failed++ }
const person = async (name, url) => {
  const context = await browser.newContext({viewport: {width: 1280, height: 760}, permissions: ['microphone', 'camera']})
  const page = await context.newPage()
  page.on('pageerror', e => { console.log('ошибка страницы:', e.stack); failed++ })
  page.on('dialog', d => d.accept())
  await page.goto(url)
  await page.fill('#name', name)
  return page
}
const inside = page => page.waitForFunction(() => !document.querySelector('#call').hidden && document.querySelector('#stage .tile'))
const outside = page => page.waitForSelector('#lobby:not([hidden])')
const met = page => page.waitForFunction(() => brospeak.mesh.peers.size === 1, null, {timeout: 45_000})
const titles = page => page.locator('#past-list .open b').allTextContents()
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

try {
  const a = await person('Аня', base)
  check('у новичка списка нет', await a.locator('#past').isHidden())
  await a.click('#enter'); await inside(a)
  await a.click('#home'); await outside(a)
  check('пустой звонок не запоминается', await a.locator('#past').isHidden())

  await a.click('#enter'); await inside(a)
  const room = await a.evaluate(() => location.hash)
  const b = await person('<b>Боря</b>', base + room)
  check('гость по ссылке списка не видит', await b.locator('#past').isHidden() && await b.locator('#all-chats').isHidden())
  await b.click('#enter')
  await met(a)
  await a.waitForTimeout(300)
  await a.click('#b-leave'); await outside(a)
  check('после выхода чат назван в приглашении', (await a.textContent('#lobby-text')).startsWith('<b>Боря</b>.'))
  await a.click('#all-chats')
  check('чат в списке, назван по другу', same(await titles(a), ['<b>Боря</b>']))
  check('видно, когда он был', /^(сегодня|вчера), \d\d:\d\d$/.test(await a.textContent('#past-list small')))

  await a.click('#past-list .rename'); await a.keyboard.type('Катка'); await a.keyboard.press('Enter')
  check('подписан, а звонок не начался', same(await titles(a), ['Катка']) && await a.locator('#call').isHidden())
  await a.click('#past-list .rename'); await a.keyboard.type('!!!'); await a.keyboard.press('Escape')
  check('Esc не меняет название', same(await titles(a), ['Катка']))
  await a.reload()
  check('название пережило перезагрузку', same(await titles(a), ['Катка']))
  await a.screenshot({path: 'test/out/past/list.png'})

  await a.click('#past-list .open'); await inside(a)
  check('вход одним нажатием в ту же комнату', await a.evaluate(() => location.hash) === room)
  await met(a)
  check('друг там же', true)
  await a.goBack(); await outside(a)
  check('«Назад» возвращает к списку', same(await titles(a), ['Катка']))

  // Позвали, но никто не успел прийти: ссылка у друзей, комната нужна.
  await a.click('#enter'); await inside(a)
  await a.click('#invite'); await a.click('#home'); await outside(a)
  check('новый чат с приглашением сверху', same(await titles(a), ['Чат без названия', 'Катка']))
  await a.click('#past-list .rename'); await a.click('#past-list .naming .plain')
  check('чат убирается из списка', same(await titles(a), ['Катка']))
  await a.fill('#name', ''); await a.click('#past-list .open')
  check('без имени не пускает и адрес не меняет', await a.evaluate(() => location.hash) === '' && await a.locator('#call').isHidden())
} catch (error) {
  console.log('FAIL', error.stack); failed++
}
await browser.close()
await server?.close()
console.log(failed ? `Провалено: ${failed}` : 'Всё прошло')
process.exit(failed ? 1 : 0)
