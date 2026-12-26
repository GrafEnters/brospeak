// Исчезающий маркер: линии поверх стрима и связь с программой, которая повторяет их поверх игры.

const HOLD = 2500 // столько же живёт линия в marker/Marker.cs
const FADE = 700

/** Линии поверх видео. Точки хранятся в долях кадра, поэтому совпадают у всех при любом размере окна. */
export class Ink {
  #lines = new Map()
  #frame = 0

  constructor(root, video) {
    this.video = video
    this.canvas = document.createElement('canvas')
    this.canvas.className = 'strokes'
    root.append(this.canvas)
    this.ctx = this.canvas.getContext('2d')
  }

  /** Где внутри плитки сам кадр, без чёрных полей */
  frame() {
    const {clientWidth: w, clientHeight: h} = this.canvas
    const {videoWidth: vw, videoHeight: vh} = this.video
    if (!vw || !vh) return null
    const k = Math.min(w / vw, h / vh)
    return {x: (w - vw * k) / 2, y: (h - vh * k) / 2, w: vw * k, h: vh * k}
  }

  add(id, color, points) {
    const now = performance.now()
    for (const [key, line] of this.#lines) if (now - line.last > HOLD + FADE) this.#lines.delete(key)
    let line = this.#lines.get(id)
    if (!line) {
      if (this.#lines.size >= 60) return
      this.#lines.set(id, line = {color, points: []})
    }
    if (line.points.length < 6000) line.points.push(...points)
    line.last = now
    this.#frame ||= requestAnimationFrame(() => this.#draw())
  }

  #draw() {
    this.#frame = 0
    const {canvas, ctx} = this
    const dpr = devicePixelRatio || 1
    const [w, h] = [Math.round(canvas.clientWidth * dpr), Math.round(canvas.clientHeight * dpr)]
    if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, {width: w, height: h})
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    const f = this.frame()
    const now = performance.now()
    ctx.lineCap = ctx.lineJoin = 'round'
    for (const [id, line] of this.#lines) {
      const age = now - line.last - HOLD
      if (age > FADE) { this.#lines.delete(id); continue }
      if (!f) continue
      const path = new Path2D()
      const p = line.points
      path.moveTo(f.x + p[0] * f.w, f.y + p[1] * f.h)
      for (let i = p.length > 2 ? 2 : 0; i < p.length; i += 2) path.lineTo(f.x + p[i] * f.w, f.y + p[i + 1] * f.h)
      const thick = Math.max(3, f.h / 220)
      const k = Math.min(1, 1 - age / FADE)
      ctx.globalAlpha = 0.6 * k
      ctx.strokeStyle = '#140a32'
      ctx.lineWidth = thick * 1.7
      ctx.stroke(path)
      ctx.globalAlpha = k
      ctx.strokeStyle = line.color
      ctx.lineWidth = thick
      ctx.stroke(path)
    }
    ctx.globalAlpha = 1
    if (this.#lines.size) this.#frame = requestAnimationFrame(() => this.#draw())
  }

  /** Рисование мышью или пальцем. send получает (id линии, новые точки) примерно 30 раз в секунду. */
  enable(on, send) {
    this.canvas.classList.toggle('drawing', on)
    const {canvas} = this
    canvas.onclick = event => event.stopPropagation()
    canvas.onpointerdown = !on ? null : event => {
      if (event.button !== 0) return
      canvas.setPointerCapture(event.pointerId)
      const id = crypto.randomUUID().slice(0, 13)
      let batch = []
      const point = e => {
        const f = this.frame()
        if (!f) return
        const box = canvas.getBoundingClientRect()
        const clamp = v => Math.round(Math.min(1, Math.max(0, v)) * 1e4) / 1e4
        batch.push(clamp((e.clientX - box.left - f.x) / f.w), clamp((e.clientY - box.top - f.y) / f.h))
      }
      const flush = () => {
        for (; batch.length; batch = batch.slice(400)) send(id, batch.slice(0, 400))
      }
      const timer = setInterval(flush, 33)
      point(event)
      flush()
      canvas.onpointermove = e => { for (const one of e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) point(one) }
      canvas.onpointerup = canvas.onpointercancel = () => {
        clearInterval(timer)
        flush()
        canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null
      }
    }
  }
}

export const cleanStroke = raw => {
  if (!raw || !/^[\w-]{1,40}$/.test(raw.id) || typeof raw.to !== 'string' || !Array.isArray(raw.p)) return null
  const p = raw.p
  if (!p.length || p.length > 400 || p.length % 2 || !p.every(v => Number.isFinite(v) && v >= 0 && v <= 1)) return null
  return {id: raw.id, to: raw.to.slice(0, 64), p}
}

/**
 * Программа на этом компьютере. Запускается ссылкой brospeak-marker://, дальше страница
 * разговаривает с ней напрямую. Порт и ключ каждый раз новые, чужая страница их не знает.
 * status: off | starting | on | missing
 */
export class MarkerApp extends EventTarget {
  status = 'off'
  full = false
  screens = [] // ['1920x1080*', ...], звёздочка у выбранного
  #socket = null
  #deadline = 0
  #address = ''

  #set(status) {
    this.status = status
    this.dispatchEvent(new Event('change'))
  }

  start() {
    if (this.status === 'on' || this.status === 'starting') return
    const bytes = crypto.getRandomValues(new Uint8Array(18))
    const token = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
    const port = 20000 + crypto.getRandomValues(new Uint16Array(1))[0] % 20000
    this.#address = `ws://127.0.0.1:${port}/${token}`
    this.#deadline = Date.now() + 25_000
    // Через скрытую рамку: сама страница никуда не уходит и звонок не прерывается.
    const frame = document.createElement('iframe')
    frame.hidden = true
    frame.src = `brospeak-marker://start/${port}/${token}`
    document.body.append(frame)
    setTimeout(() => frame.remove(), 30_000)
    this.#set('starting')
    setTimeout(() => this.#connect(), 700)
  }

  #connect() {
    if (this.status !== 'starting') return
    if (Date.now() > this.#deadline) return this.#set('missing')
    let socket
    try {
      socket = new WebSocket(this.#address)
    } catch {
      return this.#set('missing')
    }
    this.#socket = socket
    socket.onmessage = ({data}) => {
      const [kind, value, screens] = String(data).split('|')
      if (kind === 'ready') {
        this.screens = screens.split(',')
        this.#set('on')
      }
      if (kind === 'full') {
        this.full = value === '1'
        this.#set(this.status)
      }
    }
    socket.onclose = () => {
      if (this.#socket !== socket) return
      this.#socket = null
      if (this.status === 'starting') return setTimeout(() => this.#connect(), 700)
      this.full = false
      this.#set('off')
    }
  }

  stop() {
    this.#send('q')
    const socket = this.#socket
    this.#socket = null
    this.full = false
    if (this.status !== 'off') this.#set('off')
    setTimeout(() => socket?.close(), 300)
  }

  #send(text) {
    if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(text)
  }

  line(id, color, points) {
    this.#send(`l|${id}|${color}|${points.join(',')}`)
  }

  screen(index) {
    this.#send(`m|${index}`)
  }

  /** Показывают одно окно: линии рисуются по его границам, а не по всему экрану */
  target(track) {
    const own = /^window:(\d+)/.exec(track?.label ?? '')
    if (own) this.#send(`w|${own[1]}`)
    else this.screen(Math.max(0, this.screens.findIndex(s => s.endsWith('*'))))
  }
}
