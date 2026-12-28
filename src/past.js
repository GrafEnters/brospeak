// Последние чаты этого браузера: ссылка на комнату, своё название и кто приходил.
// Переписка не хранится, только то, что нужно, чтобы вернуться в ту же комнату.

const KEY = 'brospeak-chats'
const read = () => {
  try {
    const list = JSON.parse(localStorage.getItem(KEY))
    return Array.isArray(list) ? list.filter(c => /^\w{8}\.\w{24}$/.test(c?.room)) : []
  } catch {
    return []
  }
}
const write = list => {
  try { localStorage.setItem(KEY, JSON.stringify(list.sort((a, b) => b.at - a.at).slice(0, 100))) } catch {}
}

export const pastChats = read
export const pastChat = room => read().find(c => c.room === room)

/** Дополняет запись о чате или заводит новую */
export function remember(room, patch) {
  const list = read()
  const old = list.find(c => c.room === room)
  write([{room, hash: room, title: '', people: [], at: Date.now(), ...old, ...patch}, ...list.filter(c => c !== old)])
}
export const forget = room => write(read().filter(c => c.room !== room))

const DAY = 86_400_000
const midnight = time => new Date(time).setHours(0, 0, 0, 0)
export function when(at) {
  const date = new Date(at)
  const time = date.toLocaleTimeString('ru', {hour: '2-digit', minute: '2-digit'})
  const days = Math.round((midnight(Date.now()) - midnight(at)) / DAY)
  if (days === 0) return `сегодня, ${time}`
  if (days === 1) return `вчера, ${time}`
  const year = date.getFullYear() === new Date().getFullYear() ? {} : {year: 'numeric'}
  return `${date.toLocaleDateString('ru', {day: 'numeric', month: 'long', ...year})}, ${time}`
}
