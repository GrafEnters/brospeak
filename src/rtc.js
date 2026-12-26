// Настройки кодеков поверх обычного RTCPeerConnection.
// Голос: моно, 40 кбит/с, в тишине почти ничего не шлём, при потерях добавляем запас.
// Звук игры: стерео на высоком битрейте.

const OPUS = {
  voice: {stereo: '0', maxaveragebitrate: '128000', useinbandfec: '1', usedtx: '1'},
  music: {stereo: '1', maxaveragebitrate: '192000', useinbandfec: '1', usedtx: '0'},
  // Что готовы принимать сами
  local: {stereo: '1', 'sprop-stereo': '1', maxaveragebitrate: '192000', useinbandfec: '1'}
}

const payloadOf = (section, codec) => section.match(new RegExp(`a=rtpmap:(\\d+) ${codec}/48000`, 'i'))?.[1]

function tuneAudio(section, style) {
  const opus = payloadOf(section, 'opus')
  if (!opus) return section
  const red = payloadOf(section, 'red')
  return section
    .replace(new RegExp(`a=fmtp:${opus} (.*)`), (_, line) => {
      const params = Object.fromEntries(line.trim().split(';').map(p => p.trim().split('=')))
      return `a=fmtp:${opus} ` + Object.entries({...params, ...OPUS[style]}).map(([k, v]) => `${k}=${v}`).join(';')
    })
    // Звук не участвует в замерах канала: иначе при потерях браузер шлёт впустую сотни кбит/с проб.
    .replace(/a=rtcp-fb:\d+ transport-cc\r\n/g, '')
    .replace(/a=extmap:\S+ \S*(transport-wide-cc|abs-send-time|ssrc-audio-level)\S*\r\n/g, '')
    // Первым стоит кодек, которым будем отправлять.
    .replace(/^(m=audio \S+ \S+ )(.*)/, (line, head, list) => {
      if (!red || style === 'local') return line
      const rest = list.trim().split(' ').filter(p => p !== red && p !== opus)
      return head + [...(style === 'voice' ? [red, opus] : [opus, red]), ...rest].join(' ')
    })
}

const tuneSdp = (sdp, styleOf) => sdp.split(/(?=^m=)/m).map(section =>
  section.startsWith('m=audio') ? tuneAudio(section, styleOf(section.match(/a=mid:(\S+)/)?.[1])) : section
).join('')

// track -> {maxBitrate, codec, degradation, voice, priority}
const profiles = new WeakMap()

export const setTrackProfile = (track, profile) => profiles.set(track, profile)

// Настройки одного отправителя меняются строго по очереди, иначе браузер отбросит одну из правок.
const queues = new WeakMap()

/** paused: друг свернул вкладку, видео для него не кодируем и не отправляем. */
export function applyProfile(sender, paused = false) {
  const run = async () => {
    const profile = sender.track && profiles.get(sender.track)
    if (!profile) return
    const params = sender.getParameters()
    const [encoding] = params.encodings ?? []
    if (!encoding) return
    encoding.maxBitrate = profile.maxBitrate
    encoding.active = !(paused && sender.track.kind === 'video')
    if (profile.priority) encoding.priority = encoding.networkPriority = profile.priority
    if (profile.degradation) params.degradationPreference = profile.degradation
    await sender.setParameters(params)
  }
  const next = (queues.get(sender) ?? Promise.resolve()).then(run).catch(() => {})
  queues.set(sender, next)
  return next
}

/** Сколько прошлых кусочков голоса повторять. Начинаем с одного, пока не знаем связь. */
class Spare {
  depth = 1
  #calm = 0
  #worker = new Worker(new URL('./red.worker.js', import.meta.url), {type: 'module'})

  attach(sender) {
    sender.transform = new RTCRtpScriptTransform(this.#worker)
  }

  /** loss: доля потерь по отчёту друга. Поднимаем сразу, снимаем после 20 секунд покоя. */
  update(loss, now = performance.now()) {
    const want = loss >= 0.08 ? 2 : loss >= 0.01 ? 1 : 0
    if (want >= this.depth) this.#calm = now
    if (want < this.depth && now - this.#calm < 20_000) return
    if (want === this.depth) return
    this.#calm = now
    this.depth = want
    this.#worker.postMessage(want)
  }

  close() {
    this.#worker.terminate()
  }
}

export class TunedPeerConnection extends RTCPeerConnection {
  spare = null

  addTrack(track, ...streams) {
    const sender = super.addTrack(track, ...streams)
    const profile = profiles.get(track)
    if (profile?.voice && !this.spare && 'RTCRtpScriptTransform' in globalThis) {
      this.spare = new Spare()
      this.spare.attach(sender)
    }
    const all = profile?.codec && globalThis.RTCRtpReceiver?.getCapabilities?.('video')?.codecs
    const transceiver = all && this.getTransceivers().find(t => t.sender === sender)
    if (transceiver?.setCodecPreferences) {
      const wanted = c => c.mimeType.toLowerCase() === profile.codec
      try {
        transceiver.setCodecPreferences([...all.filter(wanted), ...all.filter(c => !wanted(c))])
      } catch {
        // Останется порядок кодеков по умолчанию.
      }
    }
    return sender
  }

  /** Раз в пару секунд: по потерям у друга решаем, нужен ли запас. */
  async adapt() {
    const sender = this.spare && this.getSenders().find(s => profiles.get(s.track)?.voice)
    if (!sender) return
    for (const s of (await sender.getStats()).values()) {
      if (s.type === 'remote-inbound-rtp' && s.fractionLost != null) this.spare.update(s.fractionLost)
    }
  }

  async setLocalDescription(description) {
    if (description?.type === 'rollback') return super.setLocalDescription(description)
    let desc = description
    if (!desc?.sdp) {
      desc = this.signalingState === 'have-remote-offer' ? await this.createAnswer() : await this.createOffer()
    }
    return super.setLocalDescription({type: desc.type, sdp: tuneSdp(desc.sdp, () => 'local')})
  }

  setRemoteDescription(description) {
    if (!description?.sdp) return super.setRemoteDescription(description)
    // Описание друга задаёт, как кодируем мы. Микрофон публикуется первым, поэтому без дорожки это голос.
    const style = mid => {
      const track = this.getTransceivers().find(t => t.mid === mid)?.sender.track
      return !track || profiles.get(track)?.voice ? 'voice' : 'music'
    }
    return super.setRemoteDescription({type: description.type, sdp: tuneSdp(description.sdp, style)})
  }

  close() {
    this.spare?.close()
    super.close()
  }
}
