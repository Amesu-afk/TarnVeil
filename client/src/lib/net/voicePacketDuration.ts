export type VoicePacketDuration = 10 | 20
const STORAGE_KEY = 'voice.packetDuration'

export function readVoicePacketDuration(): VoicePacketDuration {
  try { return localStorage.getItem(STORAGE_KEY) === '10' ? 10 : 20 } catch { return 20 }
}

export function saveVoicePacketDuration(duration: VoicePacketDuration): boolean {
  try { localStorage.setItem(STORAGE_KEY, String(duration)); return true } catch { return false }
}

// The SFU's first receiving Opus slot is the microphone uplink. A remote SDP
// preference controls the browser encoder; changing our answer alone does not.
// Preserve the screen-audio and subscriber slots, and never force a jitter size.
export function preferMicrophonePacketDuration(sdp: string, duration: VoicePacketDuration): string {
  const lines = sdp.split(/\r?\n/)
  for (let start = 0; start < lines.length; start++) {
    if (!/^m=audio (?!0(?:\s|\/))/.test(lines[start])) continue
    let end = start + 1
    while (end < lines.length && !lines[end].startsWith('m=')) end++
    const section = lines.slice(start, end)
    if (!section.some(line => /^a=rtpmap:\d+\s+opus\/48000/i.test(line))) continue
    if (section.includes('a=sendonly') || section.includes('a=inactive')) continue
    const kept = section.filter(line => !/^a=(?:max)?ptime:/.test(line))
    while (kept.at(-1) === '') kept.pop()
    kept.push(`a=ptime:${duration}`, `a=maxptime:${duration}`)
    if (end === lines.length && lines.at(-1) === '') kept.push('')
    lines.splice(start, end - start, ...kept)
    return lines.join('\r\n')
  }
  return sdp
}
