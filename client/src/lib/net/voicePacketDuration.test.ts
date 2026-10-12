import { afterEach, describe, expect, it, vi } from 'vitest'
import { preferMicrophonePacketDuration, readVoicePacketDuration, saveVoicePacketDuration } from './voicePacketDuration'
afterEach(() => vi.unstubAllGlobals())

const session = 'v=0\r\na=group:BUNDLE 0 1 2 3\r\n'
const mic = 'm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\na=recvonly\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;useinbandfec=1\r\na=ptime:20\r\na=maxptime:60\r\n'
const video = 'm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:1\r\na=rtpmap:96 VP8/90000\r\n'
const screen = mic.replace('a=mid:0', 'a=mid:2')
const receiver = mic.replace('a=mid:0', 'a=mid:3').replace('a=recvonly', 'a=sendonly')

describe('microphone Opus packet duration', () => {
  it('defaults to 20 ms and accepts only an explicitly saved 10 ms preference', () => {
    const getItem = vi.fn(() => 'invalid'), setItem = vi.fn()
    vi.stubGlobal('localStorage', { getItem, setItem })
    expect(readVoicePacketDuration()).toBe(20)
    getItem.mockReturnValue('10')
    expect(readVoicePacketDuration()).toBe(10)
    expect(saveVoicePacketDuration(20)).toBe(true)
    expect(setItem).toHaveBeenCalledWith('voice.packetDuration', '20')
  })
  it('keeps the stable default and reports persistence failure when storage is unavailable', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw Error('blocked') }, setItem: () => { throw Error('blocked') } })
    expect(readVoicePacketDuration()).toBe(20)
    expect(saveVoicePacketDuration(10)).toBe(false)
  })
  it('changes only the receiving microphone slot in a bundled offer', () => {
    const result = preferMicrophonePacketDuration(session + mic + video + screen + receiver, 10)
    expect(result).toBe(session + mic.replace('ptime:20', 'ptime:10').replace('maxptime:60', 'maxptime:10') + video + screen + receiver)
    expect(result).not.toMatch(/\r\n\r\n/)
  })
  it('is idempotent and supports returning to 20 ms', () => {
    const ten = preferMicrophonePacketDuration(session + mic, 10)
    expect(preferMicrophonePacketDuration(ten, 10)).toBe(ten)
    expect(preferMicrophonePacketDuration(ten, 20)).toContain('a=ptime:20\r\na=maxptime:20\r\n')
  })
  it('keeps FEC, unrelated codecs and descriptions with no microphone uplink', () => {
    expect(preferMicrophonePacketDuration(session + receiver + video, 10)).toBe(session + receiver + video)
    const noOpus = mic.replace('opus/48000/2', 'PCMU/8000')
    expect(preferMicrophonePacketDuration(session + noOpus, 10)).toBe(session + noOpus)
    const result = preferMicrophonePacketDuration(session + mic, 10)
    expect(result).toContain('minptime=10;useinbandfec=1')
  })
})
