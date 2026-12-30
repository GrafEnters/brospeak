import '@fontsource/dela-gothic-one/cyrillic-400.css'
import '@fontsource/dela-gothic-one/latin-400.css'
import '@fontsource-variable/golos-text'
import {AudioEngine} from './audio.js'
import {SCREEN_PRESETS} from './config.js'
import {checkNetwork, linkStats} from './diag.js'
import {colorOf, drawFace, openMouth} from './face.js'
import {burst, icon} from './icons.js'
import {Ink, MarkerApp} from './marker.js'
import {codecOrder} from './codecs.js'
import {forget, pastChat, pastChats, remember, when} from './past.js'
import {setTrackProfile} from './rtc.js'
import {addSound, builtinSounds, removeSound, savedSounds} from './sounds.js'

// Сетевая часть тяжёлая: грузится параллельно и не задерживает показ страницы.
const network$ = import('./mesh.js')
network$.catch(() => {})

const $ = id => document.getElementById(id)
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}

// ---------- Настройки ----------

const DEFAULTS = {
  name: '', mic: '', cam: '', out: '', noise: true, echo: true, gain: true,
  pad: 0.6, preset: 'normal', turn: null, relayOnly: false, volumes: {}
}
const settings = (() => {
  try {
    return {...DEFAULTS, ...JSON.parse(localStorage.getItem('brospeak'))}
  } catch {
    return {...DEFAULTS}
  }
})()
const save = patch => {
  Object.assign(settings, patch)
  try { localStorage.setItem('brospeak', JSON.stringify(settings)) } catch {}
}

const parseTurn = (urls, username, credential) => {
  const list = urls.split(',').map(u => u.trim()).filter(Boolean)
  if (!list.length) return null
  if (list.some(u => !/^turns?:[^\s]+$/i.test(u))) throw new Error('Адрес TURN должен начинаться с turn: или turns:')
  if (!username || !credential) throw new Error('Для TURN нужны логин и пароль')
  return {urls: list, username, credential}
}

// ---------- Комната и ссылка ----------
// Всё после # браузер не отправляет на сервер: ключ комнаты знают только те, у кого есть ссылка.

const random = length => Array.from(crypto.getRandomValues(new Uint8Array(length)), n => (n % 32).toString(32)).join('')
const newRoom = () => `${random(8)}.${random(24)}`

function readLink() {
  const [room, ...rest] = location.hash.slice(1).split('&')
  if (!/^\w{8}\.\w{24}$/.test(room)) return {}
  try {
    const packed = rest.find(p => p.startsWith('t='))?.slice(2)
    if (!packed) return {room}
    const bytes = Uint8Array.from(atob(packed.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
    const [urls, user, pass] = JSON.parse(new TextDecoder().decode(bytes))
    return {room, turn: parseTurn(String(urls), String(user), String(pass))}
  } catch {
    return {room}
  }
}

let link = readLink()
let fresh = false // комнату создали только что, а не пришли по ссылке
const turnServer = () => settings.turn ?? link.turn ?? null

function inviteUrl() {
  const turn = turnServer()
  const url = `${location.origin}${location.pathname}#${link.room}`
  if (!turn) return url
  const bytes = new TextEncoder().encode(JSON.stringify([turn.urls.join(','), turn.username, turn.credential]))
  return `${url}&t=${btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`
}

// ---------- Мелочи интерфейса ----------

let toastTimer
function toast(message, ms = 5000) {
  $('toast').textContent = message
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { $('toast').textContent = '' }, ms)
}

async function copy(value, message) {
  try {
    await navigator.clipboard.writeText(value)
    toast(message)
  } catch {
    prompt('Скопируй отсюда:', value)
  }
}

const mediaError = (error, what) => ({
  NotAllowedError: `${what}: доступ запрещён. Разреши его в значке слева от адреса страницы.`,
  NotFoundError: `${what}: устройство не найдено.`,
  NotReadableError: `${what}: устройство занято другой программой.`
})[error?.name] ?? `${what}: не получилось включить (${error?.message ?? error}).`

// ---------- Плитки ----------

const tiles = new Map() // ключ -> {root, video, ...}
let pinned = null

function makeTile(key, {kind, self}) {
  const root = el('article', {className: `tile ${kind} ${self ? 'self' : ''}`})
  const video = el('video', {autoplay: true, playsInline: true, muted: true, hidden: true})
  const avatar = el('div', {className: 'avatar'})
  const title = el('b')
  const note = el('small')
  const controls = el('div', {className: 'controls'})
  const tile = {root, video, avatar, title, note, kind, self}
  if (!self) {
    const range = el('input', {type: 'range', min: 0, max: 2, step: 0.05, title: 'Громкость. Двойной щелчок вернёт 100%'})
    const output = el('output')
    const box = el('label', {}, range, output)
    const show = () => { output.textContent = `${Math.round(range.value * 100)}%` }
    tile.setVolume = value => { range.value = value; show() }
    tile.onVolume = () => {}
    range.oninput = () => { show(); tile.onVolume(Number(range.value)) }
    range.ondblclick = () => { range.value = 1; range.oninput() }
    tile.volumeBox = box
    tile.range = range
    controls.append(box)
  }
  const full = el('button', {title: 'На весь экран', ariaLabel: 'На весь экран'})
  full.innerHTML = '<svg><use href="#i-full"/></svg>'
  full.onclick = event => {
    event.stopPropagation()
    if (document.fullscreenElement) document.exitFullscreen()
    else if (root.requestFullscreen) root.requestFullscreen().catch(() => {})
    else video.webkitEnterFullscreen?.() // iPhone разворачивает только само видео
  }
  tile.full = full
  full.hidden = true
  controls.append(full)
  controls.onclick = event => event.stopPropagation()
  if (kind === 'screen') {
    const pen = el('button', {className: 'pen', ariaLabel: self ? 'Рисунки друзей поверх игры' : 'Рисовать поверх стрима'})
    pen.innerHTML = `<svg><use href="#i-pen"/></svg><span>${self ? 'Рисунки поверх игры' : 'Рисовать'}</span>`
    tile.pen = pen
    controls.prepend(pen)
  }
  root.append(video, avatar)
  if (!self) {
    sizes.observe(video)
    video.onresize = shareViews
  }
  if (kind === 'screen' && !self) tile.ink = new Ink(root, video)
  root.append(el('div', {className: 'who'}, title, note), controls)
  root.onclick = () => {
    pinned = pinned === key ? null : key
    layout()
  }
  tiles.set(key, tile)
  $('stage').append(root)
  layout()
  return tile
}

function dropTile(key) {
  const tile = tiles.get(key)
  if (!tile) return
  sizes.unobserve(tile.video)
  tile.video.srcObject = null
  tile.root.remove()
  tiles.delete(key)
  if (pinned === key) pinned = null
  layout()
}

function showVideo(tile, stream) {
  if (tile.video.srcObject !== stream) tile.video.srcObject = stream
  tile.video.hidden = tile.full.hidden = !stream
  tile.root.classList.toggle('has-video', Boolean(stream))
  if (stream) tile.video.play().catch(() => {})
}

function nameTile(tile, name) {
  tile.title.textContent = tile.kind === 'screen' ? `Экран: ${name}` : name
  if (tile.range) tile.range.ariaLabel = `Громкость: ${tile.title.textContent}`
  if (tile.kind === 'screen') return
  drawFace(tile.avatar, name)
  tile.root.style.setProperty('--person', colorOf(name))
}

function mood(tile, {muted, deaf}) {
  tile.root.classList.toggle('muted', Boolean(muted))
  tile.root.classList.toggle('deaf', Boolean(deaf))
}


function layout() {
  const screen = [...tiles].findLast(([, t]) => t.kind === 'screen' && !t.self)?.[0]
  const focus = tiles.has(pinned) ? pinned : screen
  $('stage').classList.toggle('focused', Boolean(focus) && tiles.size > 1)
  for (const [key, tile] of tiles) tile.root.classList.toggle('focus', key === focus)
  fit()
}

/** Подбираем сетку, в которой лица крупнее всего и видны все сразу. */
function fit() {
  const stage = $('stage')
  const {clientWidth: w, clientHeight: h} = stage
  const count = tiles.size
  if (!count || !w || !h) return
  const size = cols => Math.min(w / cols, h / Math.ceil(count / cols) * 4 / 3)
  let cols = 1
  for (let c = 2; c <= count; c++) if (size(c) > size(cols)) cols = c
  stage.style.setProperty('--cols', cols)
  stage.style.setProperty('--rows', Math.ceil(count / cols))
  stage.style.setProperty('--others', Math.max(1, count - 1))
}
new ResizeObserver(fit).observe($('stage'))

/** Рассказываем друзьям, какого размера их картинки у нас, чтобы они не слали лишнего. */
let viewTimer
const sizes = new ResizeObserver(() => {
  clearTimeout(viewTimer)
  viewTimer = setTimeout(shareViews, 400)
})

function shareViews() {
  if (!mesh || document.hidden) return
  const views = {}
  for (const [key, {kind, self, video}] of tiles) {
    if (self || video.hidden) continue
    const {clientWidth: w, clientHeight: h, videoWidth, videoHeight} = video
    const ratio = videoWidth ? videoHeight / videoWidth : 9 / 16
    const fit = getComputedStyle(video).objectFit === 'cover' ? Math.max : Math.min
    const [id] = key.split(':')
    views[id] = {...views[id], [kind]: Math.ceil(fit(h, w * ratio) * devicePixelRatio)}
  }
  if (JSON.stringify(views) !== JSON.stringify(me.views ?? {})) update({views})
}

// ---------- Звонок ----------

let engine = null
let mesh = null
let me = {}
let timers = []
let wakeLock = null
let sounds = []

const processing = () => ({echo: settings.echo, noise: settings.noise, gain: settings.gain})

async function startMic() {
  try {
    const stream = await engine.setMic(settings.mic, processing())
    stream.getAudioTracks()[0].onended = () => {
      engine?.dropMic()
      setMuted(true)
      toast('Микрофон отключился. Выбери другой в настройках.')
    }
    return true
  } catch (error) {
    toast(mediaError(error, 'Микрофон'), 9000)
    return false
  }
}

function update(patch) {
  Object.assign(me, patch)
  mesh?.setState(me)
  renderMe()
}

function renderMe() {
  const button = (id, className, active, label) => {
    $(id).classList.toggle(className, active)
    $(id).ariaPressed = String(active)
    $(id).querySelector('span').textContent = label
  }
  button('b-mic', 'off', me.muted, me.muted ? 'Микрофон выкл.' : 'Микрофон')
  button('b-deaf', 'off', me.deaf, me.deaf ? 'Звук выкл.' : 'Звук')
  button('b-cam', 'on', me.cam, me.cam ? 'Камера вкл.' : 'Камера')
  button('b-screen', 'on', me.screen, me.screen ? 'Остановить' : 'Экран')
  const tile = tiles.get('me')
  if (tile) {
    nameTile(tile, me.name)
    tile.title.textContent = `${me.name} (ты)`
    mood(tile, me)
    tile.note.textContent = [me.muted && 'микрофон выключен', me.deaf && 'звук выключен'].filter(Boolean).join(', ')
  }
}

async function setMuted(muted) {
  if (!muted && !engine.micStream && !await startMic()) return
  engine.setMuted(muted)
  update({muted})
}

function setDeaf(deaf) {
  engine.setDeaf(deaf)
  update({deaf})
}

async function toggleCam() {
  const current = mesh.streams.get('cam')
  if (current) {
    mesh.unpublish('cam')
    current.getTracks().forEach(t => t.stop())
    showVideo(tiles.get('me'), null)
    return update({cam: false})
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {...(settings.cam ? {deviceId: {ideal: settings.cam}} : {}), width: {ideal: 1280}, height: {ideal: 720}, frameRate: {ideal: 30}}
    })
    const [track] = stream.getVideoTracks()
    const codecs = await codecOrder('motion')
    if (!mesh) return stream.getTracks().forEach(t => t.stop())
    setTrackProfile(track, {maxBitrate: 1_000_000, priority: 'low', codecs})
    track.onended = () => mesh?.streams.get('cam') === stream && toggleCam()
    mesh.publish('cam', stream)
    showVideo(tiles.get('me'), stream)
    update({cam: true})
  } catch (error) {
    toast(mediaError(error, 'Камера'), 9000)
  }
}

function stopScreen() {
  const stream = mesh?.streams.get('screen')
  if (!stream) return
  mesh.unpublish('screen')
  stream.getTracks().forEach(t => t.stop())
  dropTile('me:screen')
  update({screen: false})
  warned = false
}

async function startScreen(presetName) {
  const preset = SCREEN_PRESETS[presetName] ?? SCREEN_PRESETS.normal
  let stream
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: {height: {ideal: preset.height}, frameRate: {ideal: preset.fps}},
      audio: {echoCancellation: false, noiseSuppression: false, autoGainControl: false, restrictOwnAudio: true},
      systemAudio: 'include',
      windowAudio: 'window',
      surfaceSwitching: 'include',
      selfBrowserSurface: 'exclude'
    })
  } catch (error) {
    if (error.name !== 'NotAllowedError') toast(mediaError(error, 'Экран'))
    return
  }
  const codecs = await codecOrder(preset.hint)
  if (!mesh) return stream.getTracks().forEach(t => t.stop())
  stopScreen()
  const [video] = stream.getVideoTracks()
  const [audio] = stream.getAudioTracks()
  video.contentHint = preset.hint
  setTrackProfile(video, {
    maxBitrate: preset.bitrate,
    priority: 'low', // при нехватке канала первым уступает стрим, а не голос
    codecs,
    degradation: preset.hint === 'motion' ? 'maintain-framerate' : 'maintain-resolution'
  })
  if (audio) setTrackProfile(audio, {maxBitrate: 192_000, priority: 'medium'})
  video.onended = stopScreen
  mesh.publish('screen', stream)
  const tile = makeTile('me:screen', {kind: 'screen', self: true})
  nameTile(tile, me.name)
  tile.avatar.textContent = 'Друзья видят твой экран'
  tile.note.textContent = audio ? 'со звуком' : 'без звука'
  tile.pen.onclick = () => openMarker()
  update({screen: true})
  marker.target(video)
}

// ---------- Маркер ----------

const marker = new MarkerApp()
let warned = false // уже сказали, что друг рисует, а программа не запущена

const MARKER_TEXT = {
  off: 'Сейчас не запущена.',
  starting: 'Запускаем… Если браузер спросит, разреши открыть BroSpeak Marker.',
  on: 'Работает. Друзья могут рисовать поверх твоего экрана.',
  missing: 'Не отвечает. Если программы ещё нет, скачай её и открой, потом нажми «Запустить» снова.'
}

function renderMarker() {
  const on = marker.status === 'on'
  $('m-status').textContent = on && marker.full
    ? 'Работает, но игра идёт в полном экране, и линии могут быть не видны. Помогает режим «окно без рамки».'
    : MARKER_TEXT[marker.status]
  $('m-status').dataset.status = marker.status
  $('m-start').hidden = on
  $('m-start').disabled = marker.status === 'starting'
  $('m-stop').hidden = $('m-try').hidden = !on
  $('m-get').hidden = on
  $('m-screen-box').hidden = !on || marker.screens.length < 2
  $('m-screen').replaceChildren(...marker.screens.map((s, i) => el('option', {value: i, textContent: `Монитор ${i + 1}, ${s.replace('*', '').replace('x', '×')}`, selected: s.endsWith('*')})))
}

const WINDOWS = /Windows/.test(navigator.userAgent)
$('s-marker').hidden = !WINDOWS

function openMarker() {
  if (!WINDOWS) return toast('Рисунки поверх игры работают только на компьютере с Windows.')
  renderMarker()
  if (!$('marker').open) $('marker').showModal()
}

function tryMarker() {
  const spiral = Array.from({length: 70}, (_, i) => [0.5 + 0.0012 * i * Math.cos(i / 5), 0.5 + 0.002 * i * Math.sin(i / 5)]).flat()
  marker.line(`try-${Date.now()}`, '#ffd83d', spiral.map(v => v.toFixed(4)))
}

marker.addEventListener('change', () => {
  renderMarker()
  const state = marker.status !== 'on' ? '' : marker.full ? 'full' : 'on'
  if (mesh && me.marker !== state) {
    // Программа только что подключилась: ей надо знать, что именно мы показываем.
    if (!me.marker) marker.target(mesh.streams.get('screen')?.getVideoTracks()[0])
    update({marker: state})
  }
})
$('m-start').onclick = () => marker.start()
$('m-stop').onclick = () => marker.stop()
$('m-try').onclick = tryMarker
$('m-screen').onchange = event => { marker.screen(Number(event.target.value)); setTimeout(tryMarker, 100) }
$('m-close').onclick = () => $('marker').close()

function togglePen(tile, peer) {
  const on = tile.pen.ariaPressed !== 'true'
  tile.pen.ariaPressed = String(on)
  const color = colorOf(me.name)
  tile.ink.enable(on, (id, points) => {
    tile.ink.add(`me:${id}`, color, points)
    mesh?.draw(peer.id, id, points)
  })
  if (!on) return
  const {name, marker: state} = peer.state
  toast(state === 'full' ? `Рисуй мышкой. ${name} играет в полном экране и может не видеть линии.`
    : state ? `Рисуй мышкой: ${name} увидит линии поверх своего экрана.`
      : `Рисуй мышкой. Поверх игры линии появятся, когда ${name} запустит программу: кнопка «Рисунки поверх игры» на своей плитке.`, 7000)
}

function onDraw({peer, to, id, p}) {
  const color = colorOf(peer.state.name)
  if (to !== mesh.id) return tiles.get(`${to}:screen`)?.ink.add(`${peer.id}:${id}`, color, p)
  // Вкладку браузера на экране не найти: рисуем только поверх монитора или окна.
  if (!me.screen || mesh.streams.get('screen')?.getVideoTracks()[0]?.getSettings().displaySurface === 'browser') return
  if (marker.status === 'on') marker.line(`${peer.id}:${id}`, color, p)
  else if (!warned) {
    warned = true
    toast(`${peer.state.name} рисует по твоему экрану. Чтобы видеть линии, нажми «Рисунки поверх игры» на своей плитке.`, 10_000)
  }
}

// Громкость запоминается по имени друга: идентификаторы каждый раз новые.
function bindVolume(tile, peer, kind) {
  const audioKey = `${peer.id}:${kind}`
  const saveKey = `${kind}:${peer.state.name}`
  const value = settings.volumes[saveKey] ?? 1
  tile.setVolume(value)
  tile.onVolume = next => {
    engine.setVolume(audioKey, next)
    save({volumes: {...settings.volumes, [saveKey]: next}})
  }
  return value
}

function renderPeer(peer) {
  const {state} = peer
  const tile = tiles.get(peer.id)
  if (!tile) return
  nameTile(tile, state.name)
  mood(tile, state)
  showVideo(tile, state.cam ? peer.cam ?? null : null)
  const flags = [state.muted && 'микрофон выключен', state.deaf && 'не слышит звонок'].filter(Boolean).join(', ')
  tile.note.textContent = flags || (peer.info ? `${peer.info.relay ? 'через TURN, ' : ''}${peer.info.ping ?? '…'} мс` : 'соединяемся')

  const key = `${peer.id}:screen`
  if (state.screen && peer.screen) {
    let screen = tiles.get(key)
    if (!screen) {
      screen = makeTile(key, {kind: 'screen'})
      const tile = screen
      tile.pen.onclick = () => togglePen(tile, peer)
      engine.attach(key, peer.screen, bindVolume(screen, peer, 'screen'))
      screen.volumeBox.hidden = !peer.screen.getAudioTracks().length
      nameTile(screen, state.name)
    } else if (screen.video.srcObject !== peer.screen) {
      engine.attach(key, peer.screen, Number(screen.range.value))
      screen.volumeBox.hidden = !peer.screen.getAudioTracks().length
    }
    showVideo(screen, peer.screen)
    screen.note.textContent = peer.info?.video ?? ''
  } else {
    if (!state.screen) peer.screen = null
    engine.detach(key)
    dropTile(key)
  }
}

function renderStatus() {
  const count = mesh?.peers.size ?? 0
  $('status').textContent = count ? `В звонке: ${count + 1}` : 'Ищем друзей'
  $('status').classList.toggle('ok', count > 0)
}

function listen() {
  const on = (type, handler) => mesh.addEventListener(type, event => handler(event.detail))
  on('join', ({peer}) => {
    const tile = makeTile(peer.id, {kind: 'cam'})
    bindVolume(tile, peer, 'mic')
    renderPeer(peer)
    renderStatus()
    $('invite').classList.add('calm')
    engine.chime(true)
    setTimeout(measure, 1000)
    note(`${peer.state.name} в звонке`)
    // Список помнит, с кем был чат: по именам его проще узнать, чем по дате.
    const people = pastChat(link.room)?.people ?? []
    remember(link.room, {people: [peer.state.name, ...people.filter(n => n !== peer.state.name)].slice(0, 8)})
  })
  on('state', ({peer}) => renderPeer(peer))
  on('stream', ({peer, kind, stream}) => {
    if (kind === 'mic') engine.attach(`${peer.id}:mic`, stream, Number(tiles.get(peer.id)?.range.value ?? 1))
    else peer[kind] = stream
    renderPeer(peer)
  })
  on('leave', ({peer}) => {
    for (const kind of ['mic', 'screen']) engine.detach(`${peer.id}:${kind}`)
    dropTile(`${peer.id}:screen`)
    dropTile(peer.id)
    renderStatus()
    engine.chime(false)
    note(`${peer.state.name} больше не в звонке`)
  })
  on('chat', ({peer, text}) => {
    message(peer.state.name, text)
    if ($('call').classList.contains('no-side')) {
      const button = $('b-side')
      button.dataset.unread = Number(button.dataset.unread ?? 0) + 1
    }
  })
  on('sound', ({peer, name}) => {
    const tile = tiles.get(peer.id)
    if (tile) burst(tile.root, name)
  })
  on('draw', onDraw)
  on('fail', ({turn}) => {
    if (mesh.peers.size) return
    toast(turn
      ? 'Друг найден, но соединение не проходит даже через TURN. Проверь его адрес, логин и пароль.'
      : 'Друг найден, но прямое соединение не проходит. Попробуйте оба выключить VPN. Если не поможет, нужен TURN: он в экспериментальных функциях.', 20_000)
  })
}

function meters() {
  if (document.hidden) return
  const speaking = (key, tile, active) => {
    const level = active ? engine.level(key) : 0
    openMouth(tile.avatar, level)
    if (level > 0.012) tile.loudAt = performance.now()
    tile.root.classList.toggle('speaking', performance.now() - (tile.loudAt ?? -1e4) < 350)
  }
  if (tiles.has('me')) speaking('me', tiles.get('me'), !me.muted)
  for (const peer of mesh.peers.values()) {
    const tile = tiles.get(peer.id)
    if (tile) speaking(`${peer.id}:mic`, tile, !peer.state.muted)
  }
}

async function measure() {
  if (document.hidden) return
  for (const peer of [...mesh?.peers.values() ?? []]) {
    const pc = mesh?.connection(peer)
    if (!pc || pc.connectionState === 'closed') continue
    try {
      // При переходе на запасное соединение счётчики начинаются заново.
      const {next, ...info} = await linkStats(pc, peer.measured === pc ? peer.counters : {})
      if (!mesh?.peers.has(peer.id)) continue
      Object.assign(peer, {counters: next, measured: pc, info})
      renderPeer(peer)
    } catch {
      // Соединение закрылось во время замера.
    }
  }
  if ($('link').open) renderLinks()
}

async function enter(event) {
  event.preventDefault()
  if (mesh || engine) return
  const name = $('name').value.trim()
  if (!name) return
  const fail = message => { $('lobby-error').textContent = message }
  fail('')
  if (!globalThis.RTCPeerConnection || !navigator.mediaDevices) {
    return fail('Браузер не даёт доступ к звонкам. Открой страницу по https в свежем Chrome, Edge, Firefox или Safari.')
  }
  $('enter').disabled = true
  try {
    save({name})
    link = readLink()
    fresh = !link.room
    if (fresh) {
      link.room = newRoom()
      history.replaceState(null, '', `#${link.room}`)
    }
    engine = new AudioEngine()
    engine.onquality = () => mesh?.retune()
    await engine.load()
    await engine.ctx.resume()
    if (settings.out) await engine.setOutput(settings.out).catch(() => {})
    engine.setPadVolume(settings.pad)
    const hasMic = await startMic()
    engine.setMuted(!hasMic)
    me = {name, muted: !hasMic, deaf: false, cam: false, screen: false, watching: true}

    const {Mesh} = await network$
    const debug = new URLSearchParams(location.search)
    mesh = new Mesh({room: link.room, state: me, turn: turnServer(), relayOnly: settings.relayOnly, only: debug.get('net')})
    if (debug.has('debug')) Object.assign(window, {brospeak: {mesh, engine, marker}})
    remember(link.room, {at: Date.now(), hash: location.hash.slice(1)})
    listen()
    mesh.publish('mic', engine.out.stream)

    $('lobby').hidden = true
    $('call').hidden = false
    $('call').classList.toggle('no-side', matchMedia('(max-width: 860px), (max-height: 500px)').matches)
    $('invite').classList.remove('calm')
    makeTile('me', {kind: 'cam', self: true})
    renderMe()
    renderStatus()
    note('Отправь друзьям приглашение. Кто откроет ссылку, сразу попадёт сюда.')
    renderPads()
    loadSounds()
    timers = [setInterval(meters, 60), setInterval(measure, 3000), setInterval(() => mesh?.adapt(), 1000)]
    keepAwake()
  } catch (error) {
    console.error(error)
    await leave()
    fail(`Не получилось войти: ${error.message}`)
  } finally {
    $('enter').disabled = false
  }
}

async function loadSounds() {
  const current = engine
  const builtin = await builtinSounds(current.ctx)
  if (engine !== current) return
  sounds = [...builtin, ...sounds.filter(s => s.custom)]
  renderPads()
  try {
    const saved = await savedSounds(current.ctx)
    if (engine !== current) return
    sounds.push(...saved.filter(s => !sounds.some(known => known.id === s.id)))
    renderPads()
  } catch {
    toast('Свои звуки не загрузились: браузер не дал доступ к хранилищу.')
  }
}

async function keepAwake() {
  if (mesh && document.visibilityState === 'visible') {
    wakeLock = await navigator.wakeLock?.request('screen').catch(() => null)
  }
}

/** Чат создали, но никого не звали и никто не пришёл: в списке он только мешал бы */
function dropEmpty() {
  if (fresh && mesh && !$('invite').classList.contains('calm')) forget(link.room)
}

async function leave() {
  dropEmpty()
  timers.forEach(clearInterval)
  timers = []
  for (const kind of ['cam', 'screen']) mesh?.streams.get(kind)?.getTracks().forEach(t => t.stop())
  const [oldMesh, oldEngine] = [mesh, engine]
  marker.stop()
  mesh = engine = null
  sounds = []
  wakeLock?.release().catch(() => {})
  wakeLock = null
  for (const key of [...tiles.keys()]) dropTile(key)
  $('messages').replaceChildren()
  delete $('b-side').dataset.unread
  $('call').hidden = true
  $('lobby').hidden = false
  renderLobby()
  await Promise.allSettled([oldMesh?.leave(), oldEngine?.close()])
}

function renderMyFace() {
  const name = $('name').value.trim() || 'бро'
  drawFace($('my-face'), name)
  $('lobby').style.setProperty('--person', colorOf(name))
}

function renderLobby() {
  link = readLink()
  $('name').value ||= settings.name
  renderMyFace()
  $('enter').textContent = link.room ? 'Войти в звонок' : 'Создать звонок'
  const known = link.room && pastChat(link.room)
  $('lobby-text').textContent = known
    ? `${titleOf(known)}. Войди, и окажешься в той же комнате.`
    : link.room
      ? 'Тебя ждут в комнате. Войди, и браузер попросит доступ к микрофону.'
      : 'Звонок для своих. Создай комнату и отправь друзьям ссылку.'
  renderPast()
}

// ---------- Последние чаты ----------

const titleOf = past => past.title || past.people.join(', ') || 'Чат без названия'

function renderPast() {
  const list = pastChats()
  $('past').hidden = Boolean(link.room) || !list.length
  $('all-chats').hidden = !link.room || !list.length
  $('past-list').replaceChildren(...list.map(pastRow))
}

function pastRow(past) {
  const row = el('li')
  const show = () => {
    const open = el('button', {type: 'button', className: 'open', title: 'Войти в этот чат'}, el('b', {textContent: titleOf(past)}), el('small', {textContent: when(past.at)}))
    open.onclick = () => {
      if ($('enter').disabled || !$('join').reportValidity()) return
      // «Назад» в браузере вернёт к списку.
      history.pushState(null, '', `#${past.hash}`)
      $('join').requestSubmit()
    }
    const rename = el('button', {type: 'button', className: 'rename', title: 'Подписать', ariaLabel: `Подписать: ${titleOf(past)}`})
    rename.innerHTML = '<svg><use href="#i-pen"/></svg>'
    rename.onclick = edit
    row.replaceChildren(open, rename)
    return rename
  }
  const edit = () => {
    const input = el('input', {value: past.title, maxLength: 60, placeholder: past.people.join(', ') || 'Например, Пятничные катки', ariaLabel: 'Название чата'})
    const store = () => {
      past.title = input.value.trim()
      if (pastChat(past.room)) remember(past.room, {title: past.title})
    }
    const finish = () => { store(); show().focus() }
    input.onkeydown = event => {
      if (event.key === 'Enter') { event.preventDefault(); finish() }
      if (event.key === 'Escape') {
        input.onchange = null // исчезая, поле иначе сохранило бы отменённое
        show().focus()
      }
    }
    // Ткнули мимо — название всё равно сохранится.
    input.onchange = store
    const ready = el('button', {type: 'button', className: 'primary', textContent: 'Готово'})
    ready.onclick = finish
    const remove = el('button', {type: 'button', className: 'plain', textContent: 'Убрать из списка'})
    remove.onclick = () => {
      if (!confirm(`Убрать «${titleOf(past)}» из списка? Вернуться в этот чат можно будет только по ссылке-приглашению.`)) return
      forget(past.room)
      renderPast()
    }
    row.replaceChildren(el('div', {className: 'naming'}, input, ready, remove))
    input.focus()
  }
  show()
  return row
}

// ---------- Чат ----------

function push(node) {
  const box = $('messages')
  const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 60
  box.append(node)
  while (box.children.length > 500) box.firstChild.remove()
  if (atEnd) box.scrollTop = box.scrollHeight
}

const note = text => push(el('p', {className: 'note', textContent: text}))

function message(name, text, self = false) {
  const node = el('p', {className: self ? 'said self' : 'said'}, el('b', {textContent: self ? 'Ты' : name}))
  node.style.setProperty('--person', colorOf(name))
  for (const part of text.split(/(https?:\/\/[^\s<>"]+)/)) {
    node.append(/^https?:\/\//.test(part) ? el('a', {href: part, textContent: part, target: '_blank', rel: 'noopener noreferrer'}) : part)
  }
  push(node)
}

// ---------- Саундпад ----------

let hushes = 0 // сколько раз нажали «Стоп»
async function startSound(sound, pad) {
  const [current, before] = [engine, hushes]
  const end = () => { if (--pad.plays === 0) pad.classList.remove('playing') }
  pad.plays = (pad.plays ?? 0) + 1
  pad.classList.add('playing')
  try {
    const buffer = await sound.load()
    // Пока звук распаковывался, могли выйти или нажать «Стоп».
    if (engine === current && hushes === before) current.play(buffer, end)
    else end()
  } catch {
    end()
    toast(`Звук «${sound.name}» не открылся`)
  }
}

function playSound(sound, pad) {
  if (!engine) return
  startSound(sound, pad)
  mesh.sound(sound.name)
  burst(tiles.get('me').root, sound.name)
}

const addPad = el('div', {className: 'pad add'}, el('button', {textContent: '+', title: 'Добавить свой звук', ariaLabel: 'Добавить свой звук'}))
addPad.firstChild.onclick = () => $('sound-file').click()

function renderPads() {
  $('pads').replaceChildren(...sounds.map((sound, index) => {
    const pad = el('div', {className: 'pad'})
    const button = el('button', {title: sound.name, ariaLabel: sound.name}, icon(sound.name))
    if (sound.custom) button.append(el('span', {textContent: sound.name}))
    button.onclick = () => playSound(sound, pad)
    pad.append(button)
    if (index < 9) pad.append(el('kbd', {textContent: index + 1}))
    if (sound.custom) {
      const remove = el('button', {className: 'remove', textContent: '×', title: 'Удалить', ariaLabel: `Удалить «${sound.name}»`})
      remove.onclick = async () => {
        if (!confirm(`Удалить звук «${sound.name}»?`)) return
        await removeSound(sound.id)
        sounds = sounds.filter(s => s !== sound)
        renderPads()
      }
      pad.append(remove)
    }
    return pad
  }), addPad)
}

async function addFiles(files) {
  for (const file of files) {
    if (!engine) return
    try {
      sounds.push(await addSound(engine.ctx, file))
      renderPads()
    } catch (error) {
      toast(`«${file.name}» не добавлен: ${error.message}`)
    }
  }
}

// ---------- Настройки: окно ----------

async function fillDevices() {
  const devices = await navigator.mediaDevices?.enumerateDevices().catch(() => []) ?? []
  const fill = (id, kind, current) => {
    const list = devices.filter(d => d.kind === kind && d.deviceId && d.deviceId !== 'default')
    $(id).replaceChildren(
      el('option', {value: '', textContent: 'По умолчанию'}),
      ...list.map((d, i) => el('option', {value: d.deviceId, textContent: d.label || `Устройство ${i + 1}`}))
    )
    $(id).value = list.some(d => d.deviceId === current) ? current : ''
  }
  fill('s-mic', 'audioinput', settings.mic)
  fill('s-cam', 'videoinput', settings.cam)
  fill('s-out', 'audiooutput', settings.out)
  $('s-out-box').hidden = !('setSinkId' in AudioContext.prototype)
}

async function openSettings() {
  await fillDevices()
  for (const key of ['echo', 'gain']) $(`s-${key}`).checked = settings[key]
  $('s-noise').value = settings.noise === 'ai' ? 'ai' : settings.noise ? 'browser' : 'off'
  $('s-turn').value = settings.turn?.urls.join(', ') ?? ''
  $('s-user').value = settings.turn?.username ?? ''
  $('s-pass').value = settings.turn?.credential ?? ''
  $('s-relay').checked = settings.relayOnly
  $('s-more').open = false
  $('s-error').textContent = ''
}

async function saveSettings(event) {
  let turn
  try {
    turn = parseTurn($('s-turn').value, $('s-user').value.trim(), $('s-pass').value)
    if ($('s-relay').checked && !turn && !link.turn) throw new Error('Чтобы соединяться только через TURN, укажи его адрес')
  } catch (error) {
    event.preventDefault()
    $('s-more').open = true
    $('s-error').textContent = error.message
    return
  }
  const before = {...settings}
  save({
    turn,
    mic: $('s-mic').value, cam: $('s-cam').value, out: $('s-out').value,
    noise: {ai: 'ai', browser: true, off: false}[$('s-noise').value], echo: $('s-echo').checked, gain: $('s-gain').checked,
    relayOnly: $('s-relay').checked
  })
  if (!engine) return
  if (engine.micStream && ['mic', 'noise', 'echo', 'gain'].some(k => before[k] !== settings[k]) && !await startMic()) setMuted(true)
  if (before.out !== settings.out) await engine.setOutput(settings.out).catch(e => toast(mediaError(e, 'Вывод звука')))
  if (before.cam !== settings.cam && me.cam) {
    await toggleCam()
    await toggleCam()
  }
}

// ---------- Проверка связи: окно ----------

let network = null

const peerLines = peer => {
  const {info} = peer
  if (!info) return ['соединяемся']
  return [
    `${info.relay ? 'через TURN' : 'напрямую'} (${info.protocol.toUpperCase()}), пинг ${info.ping ?? '?'} мс, потери ${info.loss.toFixed(1)}%`,
    `приём ${info.down.toFixed(2)} Мбит/с, отправка ${info.up.toFixed(2)} Мбит/с`,
    `${info.audioPackets ? 'звук приходит' : 'звук не приходит'}${info.video ? `, видео ${info.video}` : ''}`,
    `нашлись через: ${[...peer.links.keys()].join(', ')}`
  ]
}

function renderLinks() {
  const peers = [...mesh?.peers.values() ?? []]
  $('peers-report').replaceChildren(...(peers.length
    ? peers.map(peer => el('div', {className: 'peer'}, el('b', {textContent: peer.state.name}), ...peerLines(peer).map(t => el('small', {textContent: t}))))
    : [el('p', {textContent: mesh ? 'Пока никто не подключился.' : 'Соединение с другом покажем во время звонка. Главный ответ даёт только пробный звонок.'})]))
}

const networkRows = n => [
  ['Посредники Nostr', `${n.nostr[0]} из ${n.nostr[1]}`],
  ['Посредники MQTT', `${n.mqtt[0]} из ${n.mqtt[1]}`],
  ['Прямой трафик (UDP)', n.udp ? 'проходит' : 'не проходит'],
  ['NAT', !n.udp ? 'неизвестно' : n.strict ? 'строгий' : 'обычный'],
  ...(n.relay == null ? [] : [['TURN', n.relay ? 'работает' : 'не отвечает']])
]

function verdict(n) {
  if (!n.nostr[0] && !n.mqtt[0]) return 'Посредники недоступны: друзья не найдут друг друга. Попробуй другую сеть.'
  if (n.relay) return 'Всё готово. Если прямое соединение не пройдёт, звонок пойдёт через TURN.'
  if (!n.udp) return 'Прямые соединения здесь заблокированы. Нужен TURN, лучше на порту 443.'
  if (n.strict) return 'Прямое соединение получится не с каждым. С частью друзей понадобится TURN.'
  return 'С этой стороны всё в порядке. Проверку должен пройти и друг.'
}

async function runCheck() {
  $('check').disabled = true
  $('verdict').textContent = 'Проверяем, до 10 секунд…'
  try {
    network = await checkNetwork(turnServer())
    $('net-report').replaceChildren(...networkRows(network).flatMap(([k, v]) => [el('dt', {textContent: k}), el('dd', {textContent: v})]))
    $('verdict').textContent = verdict(network)
  } catch (error) {
    $('verdict').textContent = `Проверка не удалась: ${error.message}`
  } finally {
    $('check').disabled = false
  }
}

const reportText = () => [
  `BroSpeak, проверка связи, ${new Date().toLocaleString('ru')}`,
  navigator.userAgent,
  ...(network ? [...networkRows(network).map(r => r.join(': ')), verdict(network)] : ['Проверка этого компьютера не запускалась']),
  ...[...mesh?.peers.values() ?? []].flatMap(peer => [`${peer.state.name}:`, ...peerLines(peer).map(l => `  ${l}`)])
].join('\n')

// ---------- События ----------

$('join').onsubmit = enter
$('name').oninput = event => {
  renderMyFace()
  // Лицо на входе проговаривает набираемые буквы.
  const face = $('my-face')
  openMouth(face, event.data ? 0.04 + Math.random() * 0.1 : 0)
  clearTimeout(face.timer)
  face.timer = setTimeout(() => openMouth(face, 0), 140)
}
$('lobby').onpointermove = event => {
  const box = $('my-face').getBoundingClientRect()
  const dx = event.clientX - box.x - box.width / 2
  const dy = event.clientY - box.y - box.height / 2
  const far = Math.max(1, Math.hypot(dx, dy) / 7)
  $('my-face').style.setProperty('--look', `${(dx / far).toFixed(1)}px, ${(dy / far).toFixed(1)}px`)
}
$('b-leave').onclick = leave
$('all-chats').onclick = () => { history.pushState(null, '', location.pathname + location.search); renderLobby() }
// Логотип ведёт на чистую страницу. Кнопка «Назад» в браузере вернёт прежнюю комнату.
$('home').onclick = () => {
  history.pushState(null, '', location.pathname + location.search)
  leave()
}
// Телефоны показывать экран не умеют: кнопка только занимала бы место.
$('b-screen').hidden = !navigator.mediaDevices?.getDisplayMedia
$('b-mic').onclick = () => setMuted(!me.muted)
$('b-deaf').onclick = () => setDeaf(!me.deaf)
$('b-cam').onclick = async () => {
  $('b-cam').disabled = true
  await toggleCam()
  $('b-cam').disabled = false
}
$('b-screen').onclick = () => {
  if (me.screen) return stopScreen()
  if (!navigator.mediaDevices.getDisplayMedia) return toast('Этот браузер не умеет показывать экран. Нужен компьютер.')
  $('screen').showModal()
}
$('b-side').onclick = () => {
  $('call').classList.toggle('no-side')
  delete $('b-side').dataset.unread
}
$('invite').onclick = () => {
  $('invite').classList.add('calm')
  copy(inviteUrl(), 'Приглашение скопировано. Отправляй его только своим: по ссылке войдёт любой.')
}

$('presets').replaceChildren(...Object.entries(SCREEN_PRESETS).map(([key, preset]) =>
  el('label', {className: 'check'}, el('input', {type: 'radio', name: 'preset', value: key, checked: key === settings.preset}), preset.label)))
$('screen').querySelector('form').onsubmit = event => {
  if (event.submitter?.value !== 'ok') return
  const preset = $('presets').querySelector(':checked')?.value ?? 'normal'
  save({preset})
  startScreen(preset)
}

$('chat').onsubmit = event => {
  event.preventDefault()
  const text = $('message').value.trim()
  if (!text) return
  mesh.chat(text)
  message(me.name, text, true)
  $('messages').scrollTop = $('messages').scrollHeight
  $('message').value = ''
}

$('stop').onclick = () => { hushes++; engine.stopSounds() }
$('sound-file').onchange = async event => {
  const files = [...event.target.files]
  event.target.value = ''
  await addFiles(files)
}
$('pads-box').ondragover = event => event.preventDefault()
$('pads-box').ondrop = event => {
  event.preventDefault()
  addFiles([...event.dataTransfer.files])
}
$('pad-volume').value = settings.pad
$('pad-volume').oninput = event => {
  save({pad: Number(event.target.value)})
  engine?.setPadVolume(settings.pad)
}

for (const button of document.querySelectorAll('[data-open]')) {
  button.onclick = async () => {
    const dialog = $(button.dataset.open)
    if (dialog.id === 'marker') return openMarker()
    if (dialog.open) return
    if (dialog.id === 'settings') await openSettings()
    if (dialog.id === 'link') renderLinks()
    if (!dialog.open) dialog.showModal()
    if (dialog.id === 'link' && !network) runCheck()
  }
}
document.querySelector('[data-close]').onclick = () => $('link').close()
$('s-save').onclick = saveSettings
$('check').onclick = runCheck
$('copy-report').onclick = () => copy(reportText(), 'Отчёт скопирован. IP-адресов в нём нет.')

addEventListener('keydown', event => {
  if (!mesh || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return
  if (document.querySelector('dialog[open]') || event.target.closest?.('input:not([type=range]), select, textarea')) return
  if (event.code === 'KeyM') setMuted(!me.muted)
  else if (event.code === 'KeyD') setDeaf(!me.deaf)
  else if (/^Digit[1-9]$/.test(event.code)) {
    const index = Number(event.code.at(-1)) - 1
    if (sounds[index]) playSound(sounds[index], $('pads').children[index])
  }
})
addEventListener('hashchange', async () => {
  if (mesh && readLink().room !== link.room) await leave()
  else if (!mesh) renderLobby()
})
let hiddenTimer
document.addEventListener('visibilitychange', () => {
  keepAwake()
  // Вкладку свернули или закрыла игра: просим друзей не слать видео, пока его никто не видит.
  clearTimeout(hiddenTimer)
  if (!mesh) return
  if (document.hidden) hiddenTimer = setTimeout(() => mesh && update({watching: false}), 4000)
  else if (!me.watching) update({watching: true})
})
navigator.mediaDevices?.addEventListener?.('devicechange', () => $('settings').open && fillDevices())
addEventListener('pagehide', () => { dropEmpty(); marker.stop(); mesh?.leave() })
addEventListener('beforeunload', event => { if (mesh?.peers.size) event.preventDefault() })

renderLobby()
