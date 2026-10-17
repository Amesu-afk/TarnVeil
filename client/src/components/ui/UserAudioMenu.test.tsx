// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import UserAudioMenu from './UserAudioMenu'
const voice = vi.hoisted(() => ({ mutedUsers: new Set<string>(), volumes: { alice: 1 } as Record<string, number>, setUserVolume: vi.fn(), setUserMuted: vi.fn() }))
vi.mock('../../app/VoiceProvider', () => ({ useVoiceCtx: () => voice }))
afterEach(() => { cleanup(); vi.clearAllMocks(); voice.mutedUsers.clear() })
describe('меню звука участника', () => {
  it('меняет громкость и локальный mute выбранного username и возвращает фокус после Escape', () => {
    const trigger=document.createElement('button');document.body.appendChild(trigger);trigger.focus();const close=vi.fn();const view=render(<UserAudioMenu menu={{ username:'alice',name:'Алиса',x:100,y:50 }} onClose={close} />)
    const slider=screen.getByRole('slider',{name:'Громкость Алиса'});expect(document.activeElement).toBe(slider);fireEvent.change(slider,{target:{value:'50'}});expect(voice.setUserVolume).toHaveBeenCalledWith('alice',.5)
    fireEvent.click(screen.getByRole('button',{name:'Заглушить для меня'}));expect(voice.setUserMuted).toHaveBeenCalledWith('alice',true);fireEvent.keyDown(document,{key:'Escape'});expect(close).toHaveBeenCalledTimes(1);view.unmount();expect(document.activeElement).toBe(trigger);trigger.remove()
  })
})
