import { describe, expect, it } from 'vitest'
import type { DMMessage, PersonUser } from '../app/AppData'
import {
  applyMessageUpdate,
  applyReactionUpdate,
  mergeDelivered,
  replyPreviewText,
  withDeliveryFromRead,
} from './dmMessages'

const me: PersonUser = { id: 'me', username: 'amesu1' }
const peer: PersonUser = { id: 'peer', username: 'other' }

const msg = (over: Partial<DMMessage> & { id: string }): DMMessage => ({
  content: 'текст',
  createdAt: '2026-07-21T12:00:00.000Z',
  senderId: 'me',
  sender: me,
  ...over,
})

describe('mergeDelivered — эхо отправленного сообщения', () => {
  it('добавляет сообщение, которого в списке ещё нет', () => {
    const next = mergeDelivered([msg({ id: 'a' })], msg({ id: 'b' }))
    expect(next.map((m) => m.id)).toEqual(['a', 'b'])
    expect(next[1].delivery).toBe('sent')
  })

  it('заменяет оптимистичное сообщение, найденное по clientId', () => {
    const list = [msg({ id: 'temp', clientId: 'c1', delivery: 'sending' })]
    const next = mergeDelivered(list, msg({ id: 'real', clientId: 'c1' }))

    expect(next).toHaveLength(1)
    expect(next[0].id).toBe('real')
    expect(next[0].delivery).toBe('sent')
  })

  // Регресс, который виден пользователю: пришедшее позже эхо не должно превращать
  // две галочки обратно в одну.
  it('не откатывает уже прочитанное до просто доставленного', () => {
    const list = [msg({ id: 'a', clientId: 'c1', delivery: 'read' })]
    const next = mergeDelivered(list, msg({ id: 'a', clientId: 'c1' }))
    expect(next[0].delivery).toBe('read')
  })

  // Если в списке оказались и оптимистичная копия, и настоящая (гонка сокета и
  // HTTP-ответа), схлопываем их в одну — иначе сообщение задваивается в чате.
  it('схлопывает дубли, а не оставляет два одинаковых сообщения', () => {
    const list = [
      msg({ id: 'real', content: 'привет' }),
      msg({ id: 'temp', clientId: 'c1', delivery: 'sending', content: 'привет' }),
    ]
    const next = mergeDelivered(list, msg({ id: 'real', clientId: 'c1', content: 'привет' }))

    expect(next).toHaveLength(1)
    expect(next[0].id).toBe('real')
  })

  it('не сопоставляет по пустому clientId', () => {
    const list = [msg({ id: 'a', clientId: null })]
    const next = mergeDelivered(list, msg({ id: 'b', clientId: null }))
    expect(next.map((m) => m.id)).toEqual(['a', 'b'])
  })
})

describe('withDeliveryFromRead — галочки при загрузке истории', () => {
  const readAt = '2026-07-21T12:00:00.000Z'

  it('помечает прочитанными свои сообщения не позже отметки прочтения', () => {
    const list = [
      msg({ id: 'before', createdAt: '2026-07-21T11:59:00.000Z' }),
      msg({ id: 'exactly', createdAt: readAt }),
      msg({ id: 'after', createdAt: '2026-07-21T12:01:00.000Z' }),
    ]
    const next = withDeliveryFromRead(list, 'me', readAt)

    expect(next.map((m) => m.delivery)).toEqual(['read', 'read', 'sent'])
  })

  it('никогда не ставит галочки на чужие сообщения', () => {
    const list = [msg({ id: 'x', senderId: 'peer', sender: peer, createdAt: '2026-07-21T11:00:00.000Z' })]
    expect(withDeliveryFromRead(list, 'me', readAt)[0].delivery).toBe('sent')
  })

  it('без отметки прочтения оставляет всё доставленным', () => {
    const list = [msg({ id: 'x', createdAt: '2026-07-21T11:00:00.000Z' })]
    expect(withDeliveryFromRead(list, 'me', null)[0].delivery).toBe('sent')
  })
})

describe('replyPreviewText', () => {
  it('удалённое сообщение важнее его прежнего текста', () => {
    expect(replyPreviewText(msg({ id: 'a', content: 'секрет', deletedAt: '2026-07-21T12:00:00.000Z' })))
      .toBe('Сообщение удалено')
  })

  it('показывает текст, если он есть', () => {
    expect(replyPreviewText(msg({ id: 'a', content: 'привет' }))).toBe('привет')
  })

  it('для вложения без текста показывает имя файла, иначе общую подпись', () => {
    expect(replyPreviewText(msg({ id: 'a', content: '', attachmentName: 'cat.png' }))).toBe('📎 cat.png')
    expect(replyPreviewText(msg({ id: 'a', content: '' }))).toBe('Вложение')
  })
})

describe('applyMessageUpdate — правка сообщения', () => {
  it('обновляет сам изменённый элемент', () => {
    const next = applyMessageUpdate([msg({ id: 'a', content: 'старое' })], msg({ id: 'a', content: 'новое' }))
    expect(next[0].content).toBe('новое')
  })

  it('сохраняет две галочки после правки', () => {
    const list = [msg({ id: 'a', delivery: 'read' })]
    expect(applyMessageUpdate(list, msg({ id: 'a', content: 'правка' }))[0].delivery).toBe('read')
  })

  it('оставляет прежние реакции, если правка их не принесла', () => {
    const reactions = [{ emoji: '👍', count: 2, mine: false }]
    const list = [msg({ id: 'a', reactions })]
    expect(applyMessageUpdate(list, msg({ id: 'a', content: 'правка' }))[0].reactions).toEqual(reactions)
  })

  // Превью ответа — отдельная копия текста в другом сообщении. Если её не обновить,
  // в чате остаётся старая редакция процитированного сообщения.
  it('подтягивает правку в превью ответа у других сообщений', () => {
    const original = msg({ id: 'a', content: 'старое' })
    const reply = msg({
      id: 'b',
      content: 'ответ',
      replyTo: { id: 'a', content: 'старое', senderId: 'me', sender: me },
    })
    const next = applyMessageUpdate([original, reply], msg({ id: 'a', content: 'новое' }))

    expect(next[1].replyTo?.content).toBe('новое')
  })

  it('показывает удаление оригинала в превью ответа', () => {
    const reply = msg({
      id: 'b',
      replyTo: { id: 'a', content: 'старое', senderId: 'me', sender: me },
    })
    const deleted = msg({ id: 'a', content: '', deletedAt: '2026-07-21T12:00:00.000Z' })
    const next = applyMessageUpdate([reply], deleted)

    expect(replyPreviewText(next[0].replyTo!)).toBe('Сообщение удалено')
  })

  it('не трогает посторонние сообщения', () => {
    const other = msg({ id: 'z' })
    const next = applyMessageUpdate([other], msg({ id: 'a', content: 'новое' }))
    expect(next[0]).toBe(other)
  })
})

describe('applyReactionUpdate', () => {
  it('меняет реакции только у нужного сообщения', () => {
    const other = msg({ id: 'z' })
    const reactions = [{ emoji: '🔥', count: 1, mine: true }]
    const next = applyReactionUpdate([msg({ id: 'a' }), other], 'a', reactions)

    expect(next[0].reactions).toEqual(reactions)
    expect(next[1]).toBe(other)
  })
})
