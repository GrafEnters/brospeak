// Рисование поверх стрима и программа-маркер (только Windows): npm run build && npm run test:marker
// SITE=https://адрес/ проверяет опубликованную страницу. Скриншотов рабочего стола тест не делает.
import {spawn} from 'node:child_process'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright-core'
import {preview} from 'vite'

const OUT = 'test/out/marker'
await mkdir(OUT, {recursive: true})
const port = Number(process.env.PORT ?? 4181)
const server = process.env.SITE ? null : await preview({preview: {port, strictPort: true}})
const base = `${process.env.SITE ?? `http://localhost:${port}/`}?debug`
const exe = resolve('public/BroSpeakMarker.exe')
let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${extra}`); if (!ok) failed++ }
const until = async (page, fn, arg, timeout = 15_000) => { try { await page.waitForFunction(fn, arg, {timeout, polling: 100}); return true } catch { return false } }
const launch = () => chromium.launch({channel: process.env.CHANNEL ?? 'chrome', args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--auto-select-desktop-capture-source=Entire screen', '--mute-audio']})
const browsers = [await launch(), await launch()]
let app = null

// Видимое окно программы: [x, y, ширина, высота, стиль] или ничего
await writeFile(`${OUT}/window.ps1`, `param($Id)
Add-Type 'using System;using System.Runtime.InteropServices;public class M{public delegate bool F(IntPtr w,IntPtr l);[DllImport("user32")]static extern bool EnumWindows(F f,IntPtr l);[DllImport("user32")]static extern int GetWindowThreadProcessId(IntPtr w,out int p);[DllImport("user32")]static extern bool IsWindowVisible(IntPtr w);[DllImport("user32")]static extern bool GetWindowRect(IntPtr w,int[] r);[DllImport("user32")]static extern int GetWindowLong(IntPtr w,int i);[DllImport("user32")]static extern bool SetProcessDpiAwarenessContext(IntPtr v);[DllImport("user32")]static extern int GetSystemMetrics(int i);
public static string Find(int id){SetProcessDpiAwarenessContext(new IntPtr(-4));string s="";EnumWindows(delegate(IntPtr w,IntPtr l){int p;GetWindowThreadProcessId(w,out p);if(p==id&&IsWindowVisible(w)){int[] r=new int[4];GetWindowRect(w,r);s=r[0]+","+r[1]+","+(r[2]-r[0])+","+(r[3]-r[1])+","+GetWindowLong(w,-20)+","+GetSystemMetrics(0)+","+GetSystemMetrics(1);}return true;},IntPtr.Zero);return s;}}'
while ($true) { $n = [Console]::ReadLine(); if (!$n) { exit }; [Console]::WriteLine('=' + [M]::Find($Id)) }`)

const open = async (browser, name, url) => {
  const context = await browser.newContext({viewport: {width: 1280, height: 800}, permissions: ['microphone']})
  for (const permission of ['local-network-access', 'loopback-network']) await context.grantPermissions(['microphone', permission]).catch(() => {})
  const page = await context.newPage()
  page.on('pageerror', e => { console.log(`[${name}]`, e.message); failed++ })
  // Если программа установлена, Chrome спросит, открыть ли её, и до ответа не пустит клики на страницу. Ссылку только запоминаем.
  await page.addInitScript(() => { const d = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'src'); Object.defineProperty(HTMLIFrameElement.prototype, 'src', {...d, set(v) { if (v.startsWith('brospeak-marker:')) this.dataset.link = v; else d.set.call(this, v) }}) })
  await page.goto(url)
  await page.fill('#name', name)
  await page.click('#enter')
  await page.waitForSelector('#call:not([hidden])')
  return page
}

try {
  const a = await open(browsers[0], 'Аня', base)
  await a.evaluate(() => { navigator.clipboard.writeText = async text => { window.copied = text } })
  await a.click('#invite')
  const hash = new URL(await a.evaluate(() => window.copied)).hash
  const b = await open(browsers[1], 'Боря', base + hash)
  check('нашли друг друга', (await Promise.all([a, b].map(p => until(p, () => globalThis.brospeak?.mesh.peers.size === 1, null, 45_000)))).every(Boolean))
  await a.click('button[data-open="settings"]:visible')
  const [file] = await Promise.all([a.waitForEvent('download'), a.click('#s-marker a')])
  check('программа скачивается из настроек', (await readFile(await file.path())).equals(await readFile(exe)), file.suggestedFilename())
  await a.screenshot({path: `${OUT}/settings.png`})
  await a.setViewportSize({width: 375, height: 740})
  await a.screenshot({path: `${OUT}/settings-phone.png`})
  await a.setViewportSize({width: 1280, height: 800})
  await a.click('#settings button[value=""]')
  await a.click('#b-screen')
  await a.click('#screen .primary')
  check('стрим виден', await until(b, () => document.querySelector('.tile.screen video')?.videoWidth > 0, null, 20_000))
  console.log('     источник:', await a.evaluate(() => { const [t] = brospeak.mesh.streams.get('screen').getVideoTracks(); return `${t.label} ${t.getSettings().displaySurface}` }))

  const stage = async () => b.evaluate(() => { const v = document.querySelector('.tile.screen video'); const r = v.getBoundingClientRect(); const k = Math.min(r.width / v.videoWidth, r.height / v.videoHeight); return {x: r.x + (r.width - v.videoWidth * k) / 2, y: r.y + (r.height - v.videoHeight * k) / 2, w: v.videoWidth * k, h: v.videoHeight * k} })
  const draw = async () => {
    const f = await stage()
    const at = (x, y) => [f.x + f.w * x, f.y + f.h * y]
    await b.mouse.move(...at(0.4, 0.1)); await b.mouse.down()
    await b.mouse.move(...at(0.6, 0.1), {steps: 8}); await b.mouse.move(...at(0.6, 0.3), {steps: 8}); await b.mouse.up()
  }
  await b.hover('.tile.screen')
  await b.click('.tile.screen .pen')
  check('подсказывает, что нужна программа', /когда Аня запустит/.test(await b.textContent('#toast')))
  const pixels = () => { const c = document.querySelector('canvas.strokes'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n }
  await draw()
  check('линия видна на стриме', await b.evaluate(pixels) > 1000)
  await b.screenshot({path: `${OUT}/viewer.png`})
  check('и плитка от рисования не сворачивается', await b.locator('.tile.screen.focus').count() === 1)
  check('владельцу экрана подсказали про программу', await until(a, () => /рисует по твоему экрану/.test(document.querySelector('#toast').textContent)))
  check('линия растаяла', await until(b, `!(${pixels})()`, null, 5000))

  // Браузер в тесте чужие программы не открывает: ссылку передаём программе сами.
  await a.click('.tile.screen.self .pen')
  await a.screenshot({path: `${OUT}/dialog.png`})
  await a.click('#m-start')
  const url = await a.evaluate(() => { const f = document.querySelector('iframe[data-link]'); return f.dataset.link })
  app = spawn(exe, [url], {stdio: 'ignore'})
  let exited = false
  app.on('exit', () => { exited = true })
  check('сайт подключился к программе', await until(a, () => document.querySelector('#m-status').dataset.status === 'on'), await a.textContent('#m-status'))
  check('другу видно, что программа работает', await until(b, () => ['on', 'full'].includes([...brospeak.mesh.peers.values()][0].state.marker)))
  await a.screenshot({path: `${OUT}/dialog-on.png`})
  const probe = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', `${OUT}/window.ps1`, String(app.pid)])
  const find = () => new Promise(done => { probe.stdout.once('data', d => done(String(d).trim().slice(1).split(',').filter(Boolean).map(Number))); probe.stdin.write('x\n') })
  check('без линий окна нет', (await find()).length === 0)
  await draw()
  await b.waitForTimeout(250)
  const [x, y, w, h, style, sw, sh] = await find()
  const near = (v, want) => Math.abs(v - want) < 25
  check('линия поверх экрана в том же месте', near(x, sw * 0.4) && near(y, sh * 0.1) && near(w - 34, sw * 0.2) && near(h - 34, sh * 0.2), `${x},${y} ${w}×${h} из ${sw}×${sh}`)
  const need = 0x80000 | 0x20 | 0x8 | 0x8000000
  check('поверх всех, клики насквозь, фокус не берёт', (style & need) === need)
  await b.waitForTimeout(3400)
  check('растаяла, окно исчезло', (await find()).length === 0)
  await a.click('#m-stop')
  await a.waitForTimeout(1200)
  const status = await a.evaluate(() => document.querySelector('#m-status').dataset.status)
  check('«Остановить» закрывает программу', exited && status === 'off', `программа ${exited ? 'закрыта' : 'работает'}, на сайте ${status}`)
  probe.kill()
  check('другу видно, что выключена', await until(b, () => [...brospeak.mesh.peers.values()][0].state.marker === ''))
} catch (error) {
  console.log('FAIL', error.message)
  failed++
} finally {
  if (app && app.exitCode === null) app.kill()
  await Promise.all(browsers.map(b => b.close()))
  server?.httpServer.close()
}
console.log(failed ? `Провалено: ${failed}` : 'Всё прошло')
process.exit(failed ? 1 : 0)
