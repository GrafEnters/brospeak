// Встроенные звуки синтезируются на месте, свои файлы лежат в IndexedDB этого браузера.

const TAU = Math.PI * 2
const noise = () => Math.random() * 2 - 1
const saw = phase => 2 * (phase - Math.floor(phase + 0.5))

const BUILTIN = {
  Дудка: [1.5, () => {
    const phases = [0, 0, 0]
    return (t, dt) => {
      const env = t < 0.12 ? 1 : t < 0.17 ? 0 : t < 0.29 ? 1 : t < 0.34 ? 0 : Math.min(1, (1.5 - t) * 6)
      const bend = 1 - 0.04 * Math.exp(-((t % 0.17) * 40))
      return env * 0.28 * [466, 587, 698].reduce((sum, f, i) => sum + saw(phases[i] += f * bend * dt), 0)
    }
  }],
  'Бадум-тсс': [1.5, () => {
    let phase = 0
    return (t, dt) => {
      const hit = t < 0.17 ? t : t < 0.36 ? t - 0.17 : 9
      phase += (t < 0.17 ? 190 : 130) * (1 + 0.8 * Math.exp(-hit * 40)) * dt
      const drum = hit < 1 ? Math.sin(TAU * phase) * Math.exp(-hit * 16) + noise() * 0.25 * Math.exp(-hit * 60) : 0
      return drum * 0.9 + (t > 0.36 ? noise() * 0.5 * Math.exp(-(t - 0.36) * 4.5) : 0)
    }
  }],
  'Печальный тромбон': [2.5, () => {
    let phase = 0
    return (t, dt) => {
      const note = Math.min(3, Math.floor(t / 0.4))
      const local = t - note * 0.4
      const vibrato = note === 3 ? 1 + 0.025 * Math.sin(TAU * 6 * t) - local * 0.03 : 1
      phase += [294, 277, 262, 247][note] * vibrato * dt
      const env = Math.min(1, local * 30) * (note === 3 ? Math.max(0, 1 - local / 1.3) : Math.min(1, (0.4 - local) * 20))
      return env * 0.45 * (Math.sin(TAU * phase) + 0.5 * Math.sin(2 * TAU * phase) + 0.3 * Math.sin(3 * TAU * phase))
    }
  }],
  Сверчки: [3, () => t => {
    const chirp = t % 1
    const pulse = chirp < 0.36 ? Math.max(0, Math.sin(TAU * chirp * 14)) : 0
    return 0.3 * pulse * Math.sin(TAU * 4300 * t)
  }],
  Аплодисменты: [3, rate => {
    const out = new Float32Array(rate * 3)
    for (let i = 0; i < 420; i++) {
      const start = Math.floor(Math.random() ** 1.3 * 2.7 * rate)
      const loud = 0.15 + Math.random() * 0.3
      const decay = 90 + Math.random() * 120
      for (let j = 0; j < rate * 0.04 && start + j < out.length; j++) out[start + j] += noise() * loud * Math.exp(-j / rate * decay)
    }
    return (t, dt, i) => out[i] * Math.min(1, t * 5) * Math.min(1, (3 - t) * 1.2)
  }],
  Неверно: [0.8, () => t => {
    const env = Math.min(1, t * 100) * Math.min(1, (0.8 - t) * 20)
    return env * 0.3 * (Math.sign(Math.sin(TAU * 146 * t)) + 0.6 * Math.sign(Math.sin(TAU * 155 * t)))
  }]
}

export function builtinSounds(ctx) {
  const rate = ctx.sampleRate
  return Object.entries(BUILTIN).map(([name, [seconds, make]]) => {
    const buffer = ctx.createBuffer(1, Math.ceil(rate * seconds), rate)
    const data = buffer.getChannelData(0)
    const sample = make(rate)
    for (let i = 0; i < data.length; i++) data[i] = Math.max(-1, Math.min(1, sample(i / rate, 1 / rate, i)))
    return {id: `builtin:${name}`, name, buffer}
  })
}

const done = request => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})

let database
const store = async mode => {
  database ??= (() => {
    const request = indexedDB.open('brospeak', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('sounds', {keyPath: 'id'})
    return done(request)
  })()
  return (await database).transaction('sounds', mode).objectStore('sounds')
}

export async function savedSounds(ctx) {
  const rows = await done((await store('readonly')).getAll())
  rows.sort((a, b) => a.added - b.added)
  const sounds = []
  for (const row of rows) {
    try {
      sounds.push({id: row.id, name: row.name, custom: true, buffer: await ctx.decodeAudioData(await row.file.arrayBuffer())})
    } catch {
      // Файл больше не читается: пропускаем его, остальные звуки работают.
    }
  }
  return sounds
}

export async function addSound(ctx, file) {
  if (file.size > 20 * 1024 * 1024) throw new Error('файл больше 20 МБ')
  let buffer
  try {
    buffer = await ctx.decodeAudioData(await file.arrayBuffer())
  } catch {
    throw new Error('браузер не понимает этот формат')
  }
  const sound = {id: crypto.randomUUID(), name: file.name.replace(/\.[^.]+$/, '').slice(0, 40)}
  await done((await store('readwrite')).put({...sound, file, added: Date.now()}))
  return {...sound, custom: true, buffer}
}

export async function removeSound(id) {
  await done((await store('readwrite')).delete(id))
}
