import Avatar from '../../components/ui/Avatar'
import { Icon } from '../../components/ui/Icon'
import type { UserAudioMenuState } from '../../components/ui/UserAudioMenu'
import type { PersonUser } from '../../app/AppData'
import type { CallParticipant, CallVideo } from '../../hooks/useVoice'
import { cx } from '../../lib/ui'
import { plural } from '../../lib/format'

export interface VoiceParticipantRow {
  participant: CallParticipant
  name: string
  profile: PersonUser | null
  isOwner: boolean
  speaking: boolean
  micMuted: boolean
  mutedLocally: boolean
  screen?: CallVideo
}

export default function VoiceParticipants({ rows, selectedScreenId, onSelectScreen, onProfile, onAudioMenu }: {
  rows: VoiceParticipantRow[]
  selectedScreenId: string | null
  onSelectScreen: (id: string) => void
  onProfile: (profile: PersonUser) => void
  onAudioMenu: (menu: UserAudioMenuState) => void
}) {
  const screens = rows.filter((row) => row.screen).length
  return <div className="cmu-vparts">
    <div className="cmu-vparts-head">
      <span>Люди в комнате</span><b>{rows.length}</b>
      {screens > 0 && <span className="cmu-vshare-count"><Icon name="screen" size={13} />{screens} {plural(screens, 'трансляция', 'трансляции', 'трансляций')}</span>}
    </div>
    <div className="cmu-vparts-list" role="list" aria-label="Участники голосовой комнаты">
      {rows.map((row) => {
        const { participant, name, profile, screen } = row
        const identity = <>
          <span className="cmu-vpart-avatar">
            <Avatar name={name} url={participant.avatarUrl || profile?.avatarUrl} size={36} />
            {(row.micMuted || row.mutedLocally) && <span className="cmu-vpart-mic" title={row.mutedLocally ? 'Звук отключён для вас' : 'Микрофон выключен'}><Icon name={row.mutedLocally ? 'deafen' : 'mic-off'} size={11} /></span>}
          </span>
          <span className="cmu-vpart-info"><span className="cmu-vpart-name">
            <span className="cmu-vpart-label" data-i18n-skip>{name}</span>
            {row.isOwner && <span className="cmu-vpart-owner" title="Владелец сообщества">★</span>}
            {participant.isLocal && <span className="cmu-vpart-you">Вы</span>}
          </span></span>
        </>
        return <div className={cx('cmu-vpart', row.speaking && 'speaking', row.mutedLocally && 'locally-muted')} role="listitem" key={participant.identity}
          onContextMenu={(event) => {
            if (participant.isLocal) return
            event.preventDefault()
            onAudioMenu({ username: participant.username, name, x: event.clientX, y: event.clientY })
          }}>
          {profile ? <button type="button" className="cmu-vpart-profile" aria-label={`Открыть профиль ${name}`} onClick={() => onProfile(profile)}>{identity}</button> : <div className="cmu-vpart-profile">{identity}</div>}
          <div className="cmu-vpart-tools">
            {screen && <button type="button" className={cx('cmu-vpart-share', selectedScreenId === screen.id && 'active')}
              title={participant.isLocal ? 'Открыть предпросмотр вашей демонстрации' : `Смотреть демонстрацию ${name}`}
              aria-label={participant.isLocal ? 'Открыть предпросмотр демонстрации' : `Смотреть демонстрацию ${name}`}
              aria-pressed={selectedScreenId === screen.id} onClick={() => onSelectScreen(screen.id)}><Icon name="screen" size={17} /></button>}
            {!participant.isLocal && <button type="button" className="cmu-vpart-more" aria-label={`Настроить звук ${name}`} aria-haspopup="dialog" title="Громкость и звук"
              onClick={(event) => { const rect = event.currentTarget.getBoundingClientRect(); onAudioMenu({ username: participant.username, name, x: rect.right, y: rect.bottom + 6 }) }}><Icon name="dots" size={19} /></button>}
          </div>
        </div>
      })}
    </div>
  </div>
}
