import {BUILTIN} from './icons.js'

const files = import.meta.glob('./sounds/*.mp3', {eager: true, query: '?url', import: 'default'})

export async function builtinSounds(ctx) {
  const loaded = await Promise.allSettled(Object.entries(BUILTIN).map(async ([name, file]) => {
    const response = await fetch(files[`./sounds/${file}.mp3`])
    if (!response.ok) throw new Error(response.status)
    return {id: `builtin:${file}`, name, buffer: await ctx.decodeAudioData(await response.arrayBuffer())}
  }))
  return loaded.filter(r => r.status === 'fulfilled').map(r => r.value)
}

// Свои файлы лежат в IndexedDB этого браузера.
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
