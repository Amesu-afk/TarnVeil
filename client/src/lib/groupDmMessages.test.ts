import { describe, expect, it } from 'vitest'
import type { GroupDmMessage, PersonUser } from '../app/AppData'
import {
  applyGroupMessageUpdate,
  applyGroupReactionUpdate,
  mergeGroupMessage,
  replyPreviewText,
} from './groupDmMessages'

const me: PersonUser = { id: 'me', username: 'amesu1' }

const msg = (over: Partial<GroupDmMessage> & { id: string }): GroupDmMessage => ({
  groupId: 'g1',
  content: 'текст',
  createdAt: '2026-07-21T12:00:00.000Z',
  senderId: 'me',
  sender: me,
  ...over,
})

describe('mergeGroupMessage — эхо отправленного сообщения', () => {
  it('добавляет сообщение, которого в списке ещё нет', () => {
    const next = mergeGroupMessage([msg({ id: 'a' })], msg({ id: 'b' }))
    expect(next.map((m) => m.id)).toEqual(['a', 'b'])
    expect(next[1].delivery).toBe('sent')
  })

  it('заменяет оптимистичное сообщение, найденное по clientId', () => {
    const list = [msg({ id: 'temp', clientId: 'c1', delivery: 'sending' })]
    const next = mergeGroupMessage(list, msg({ id: 'real', clientId: 'c1' }))

    expect(next).toHaveLength(1)
    expect(next[0].id).toBe('real')
    expect(next[0].delivery).toBe('sent')
  })

  it('заменяет по совпадению id, когда clientId уже не нужен', () => {
    const list = [msg({ id: 'a', content: 'старое' })]
    const next = mergeGroupMessage(list, msg({ id: 'a', content: 'новое' }))

    expect(next).toHaveLength(1)
    expect(next[0].content).toBe('новое')
  })

  // Обычная гонка: сокет-эхо и HTTP-ответ приносят одно сообщение дважды. Оба канала
  // несут clientId (см. groupDmMessageOutput на сервере), поэтому первое же слияние
  // убирает оптимистичную копию и второе уже не находит, что задваивать.
  it('устойчив к повторному слиянию того же сообщения', () => {
    const optimistic = [msg({ id: 'temp', clientId: 'c1', delivery: 'sending' })]
    const delivered = msg({ id: 'real', clientId: 'c1' })

    const afterSocket = mergeGroupMessage(optimistic, delivered)
    const afterHttp = mergeGroupMessage(afterSocket, delivered)

    expect(afterHttp).toHaveLength(1)
    expect(afterHttp[0].id).toBe('real')
  })

  it('не сопоставляет по пустому clientId', () => {
    const list = [msg({ id: 'a', clientId: null })]
    const next = mergeGroupMessage(list, msg({ id: 'b', clientId: null }))
    expect(next.map((m) => m.id)).toEqual(['a', 'b'])
  })

  // Отличие от лички: в группах нет отметок о прочтении, у GroupDmMessage вообще нет
  // статуса 'read'. Поэтому здесь всегда 'sent' — беречь нечего.
  it('всегда выставляет доставлено: статуса «прочитано» в группах нет', () => {
    const list = [msg({ id: 'a', clientId: 'c1', delivery: 'sending' })]
    expect(mergeGroupMessage(list, msg({ id: 'a', clientId: 'c1' }))[0].delivery).toBe('sent')
  })
})

describe('applyGroupMessageUpdate — правка сообщения', () => {
  it('обновляет сам изменённый элемент', () => {
    const next = applyGroupMessageUpdate([msg({ id: 'a', content: 'старое' })], msg({ id: 'a', content: 'новое' }))
    expect(next[0].content).toBe('новое')
  })

  it('подтягивает правку в превью ответа у других сообщений', () => {
    const reply = msg({
      id: 'b',
      replyTo: { id: 'a', content: 'старое', senderId: 'me', sender: me },
    })
    const next = applyGroupMessageUpdate([reply], msg({ id: 'a', content: 'новое' }))

    expect(next[0].replyTo?.content).toBe('новое')
  })

  it('показывает удаление оригинала в превью ответа', () => {
    const reply = msg({
      id: 'b',
      replyTo: { id: 'a', content: 'старое', senderId: 'me', sender: me },
    })
    const deleted = msg({ id: 'a', content: '', deletedAt: '2026-07-21T12:00:00.000Z' })
    const next = applyGroupMessageUpdate([reply], deleted)

    expect(replyPreviewText(next[0].replyTo!)).toBe('Сообщение удалено')
  })

  it('не трогает посторонние сообщения', () => {
    const other = msg({ id: 'z' })
    const next = applyGroupMessageUpdate([other], msg({ id: 'a', content: 'новое' }))
    expect(next[0]).toBe(other)
  })
})

describe('replyPreviewText в группах', () => {
  it('удалённое сообщение важнее его прежнего текста', () => {
    expect(replyPreviewText(msg({ id: 'a', content: 'секрет', deletedAt: '2026-07-21T12:00:00.000Z' })))
      .toBe('Сообщение удалено')
  })

  it('показывает текст, если он есть', () => {
    expect(replyPreviewText(msg({ id: 'a', content: 'привет' }))).toBe('привет')
  })

  // Отличие от лички: у групп есть отдельная подпись для голосовых, а имя файла
  // показывается без значка скрепки.
  it('различает голосовое сообщение по типу вложения', () => {
    expect(replyPreviewText(msg({ id: 'a', content: '', attachmentType: 'audio/webm' })))
      .toBe('Голосовое сообщение')
  })

  it('для прочих вложений показывает имя файла, иначе общую подпись', () => {
    expect(replyPreviewText(msg({ id: 'a', content: '', attachmentName: 'cat.png' }))).toBe('cat.png')
    expect(replyPreviewText(msg({ id: 'a', content: '' }))).toBe('Вложение')
  })
})

describe('applyGroupReactionUpdate', () => {
  it('меняет реакции только у нужного сообщения', () => {
    const other = msg({ id: 'z' })
    const reactions = [{ emoji: '🔥', count: 1, mine: true }]
    const next = applyGroupReactionUpdate([msg({ id: 'a' }), other], 'a', reactions)

    expect(next[0].reactions).toEqual(reactions)
    expect(next[1]).toBe(other)
  })
})
