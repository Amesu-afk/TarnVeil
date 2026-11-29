import { describe, expect, it } from 'vitest'
import {
  groupDmMessageOutput,
  isGroupDmMessageReadable,
  isGroupDmMessageVisible,
  type GroupDmMessageViewer,
  type GroupDmMessageWithRelations
} from './groupDmMessage'

const joinedAt = new Date('2026-01-01T00:00:00.000Z')
const createdAt = new Date('2026-01-02T00:00:00.000Z')
const message = { groupId: 'group', senderId: 'sender', createdAt, deletedAt: null }
const viewer = (overrides: Partial<GroupDmMessageViewer> = {}): GroupDmMessageViewer => ({
  userId: 'viewer',
  membership: { groupId: 'group', joinedAt },
  blockedIds: new Set(),
  ...overrides
})

describe('isGroupDmMessageVisible', () => {
  it('разрешает видимое сообщение участнику той же группы', () => {
    expect(isGroupDmMessageVisible(message, viewer())).toBe(true)
    expect(isGroupDmMessageVisible({ ...message, createdAt: joinedAt }, viewer())).toBe(true)
  })

  it('требует членство именно в этой группе', () => {
    expect(isGroupDmMessageVisible(message, viewer({ membership: null }))).toBe(false)
    expect(isGroupDmMessageVisible(message, viewer({
      membership: { groupId: 'other', joinedAt }
    }))).toBe(false)
  })

  it('скрывает метаданные сообщений старше вступления, но оставляет видимый tombstone', () => {
    expect(isGroupDmMessageVisible({
      ...message,
      createdAt: new Date(joinedAt.getTime() - 1)
    }, viewer())).toBe(false)
    const deleted = { ...message, deletedAt: new Date() }
    expect(isGroupDmMessageVisible(deleted, viewer())).toBe(true)
    expect(isGroupDmMessageReadable(deleted, viewer())).toBe(false)
  })

  it('скрывает сообщение заблокированного зрителем отправителя', () => {
    expect(isGroupDmMessageVisible(message, viewer({ blockedIds: new Set(['sender']) }))).toBe(false)
  })
})

const sender = { id: 'sender', username: 'sender', displayName: null, avatarUrl: null }
const blocked = { id: 'blocked', username: 'blocked', displayName: null, avatarUrl: null }
const fullMessage = (overrides: Partial<GroupDmMessageWithRelations> = {}): GroupDmMessageWithRelations => ({
  id: 'message',
  clientId: null,
  groupId: 'group',
  senderId: sender.id,
  content: 'visible text',
  createdAt,
  replyToId: 'reply',
  editedAt: null,
  deletedAt: null,
  pinned: false,
  attachmentUrl: null,
  attachmentName: null,
  attachmentType: null,
  attachmentSize: null,
  sender,
  replyTo: {
    id: 'reply',
    groupId: 'group',
    content: 'reply text',
    createdAt,
    senderId: sender.id,
    attachmentUrl: null,
    attachmentName: null,
    attachmentType: null,
    editedAt: null,
    deletedAt: null,
    sender
  },
  reactions: [
    { emoji: '👍', userId: sender.id, createdAt, user: sender },
    { emoji: '👍', userId: blocked.id, createdAt, user: blocked }
  ],
  ...overrides
})

describe('groupDmMessageOutput', () => {
  it('не раскрывает скрытую цитату и реакции заблокированных', () => {
    const output = groupDmMessageOutput(fullMessage({
      replyTo: {
        ...fullMessage().replyTo!,
        senderId: blocked.id,
        content: 'hidden reply',
        sender: blocked
      }
    }), viewer({ blockedIds: new Set([blocked.id]) }))

    expect(output.replyTo).toBeNull()
    expect(output.replyToId).toBeNull()
    expect(output.reactions).toHaveLength(1)
    expect(output.reactions[0].reactors.map((reactor) => reactor.id)).toEqual([sender.id])
  })

  it('оставляет видимую цитату и видимые реакции', () => {
    const output = groupDmMessageOutput(fullMessage(), viewer())
    expect(output.replyTo).toMatchObject({ id: 'reply', content: 'reply text' })
    expect(output.reactions[0].count).toBe(2)
  })

  it('удалённая цитата не возвращается даже владельцу сообщения', () => {
    const output = groupDmMessageOutput(fullMessage({
      replyTo: { ...fullMessage().replyTo!, deletedAt: new Date() }
    }), viewer())
    expect(output.replyTo).toBeNull()
    expect(output.replyToId).toBeNull()
  })
})
