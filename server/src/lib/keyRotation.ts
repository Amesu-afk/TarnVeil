import { prisma } from './prisma'

// Ротация пары ключей E2EE — единственная необратимая операция в проекте.
//
// Сообщения шифруются общим секретом ECDH(мой приватный, открытый собеседника).
// Стоит заменить пару — и весь прежний шифротекст перестаёт открываться: сами
// сообщения в базе целы, но ключа к ним больше нет нигде. 2026-07-29 это стоило
// живому аккаунту 128 сообщений (см. RetiredKey в schema.prisma).
//
// Отсюда два правила, которые держит СЕРВЕР, а не интерфейс:
//  1. Прежняя пара архивируется в той же транзакции, где записывается новая.
//  2. Ротация для аккаунта с перепиской требует явного согласия в запросе.
// Клиенту это доверять нельзя: он может потерять сеть между двумя запросами,
// закрыть вкладку или просто не успеть — а на кону единственная копия ключа.

export interface KeyState {
  pubKey: string | null
  encPrivKey: string | null
  escrowEncPrivKey: string | null
  recoveryEncPrivKey: string | null
  adminRecoveryEncPrivKey: string | null
  adminRecoveryCodeSealed: string | null
}

export const KEY_STATE_SELECT = {
  pubKey: true,
  encPrivKey: true,
  escrowEncPrivKey: true,
  recoveryEncPrivKey: true,
  adminRecoveryEncPrivKey: true,
  adminRecoveryCodeSealed: true
} as const

// Меняет ли запрос пару. Присланный тот же самый ключ ротацией не считается:
// клиент повторяет pubKey и при обычной перешифровке под новый пароль.
export function isRotation(current: KeyState, nextPubKey?: string): boolean {
  return !!nextPubKey && !!current.pubKey && nextPubKey !== current.pubKey
}

// Что дописать в data при смене пары: архивная копия прежней + обнуление обёрток,
// которые к новой паре отношения не имеют.
//
// Коды восстановления обязаны уехать в архив вместе с парой: они закрывают ПРЕЖНИЙ
// приватный ключ. Оставить их на аккаунте — значит обещать пользователю возврат
// доступа кодом, который к новому ключу не подойдёт (клиент это ловит сверкой
// с открытым ключом, но обещание в интерфейсе уже прозвучало бы).
export function retirementData(current: KeyState) {
  const archivable = current.pubKey && current.encPrivKey
  return {
    ...(archivable
      ? {
          retiredKeys: {
            create: {
              pubKey: current.pubKey as string,
              encPrivKey: current.encPrivKey as string,
              escrowEncPrivKey: current.escrowEncPrivKey,
              recoveryEncPrivKey: current.recoveryEncPrivKey,
              adminRecoveryEncPrivKey: current.adminRecoveryEncPrivKey,
              adminRecoveryCodeSealed: current.adminRecoveryCodeSealed
            }
          }
        }
      : {}),
    recoveryEncPrivKey: null,
    recoveryCreatedAt: null,
    recoveryCodeHash: null,
    adminRecoveryEncPrivKey: null,
    adminRecoveryCodeSealed: null,
    adminRecoveryIssuedAt: null,
    adminRecoveryCodeHash: null,
    // Master Key закрывал ПРЕЖНИЙ ключ переписки — к новой паре он не относится.
    // Обнуляем вместе с обёртками: клиент заведёт новый сразу после смены пароля,
    // а оставленный «полуживой» Master Key открывался бы в ключ от мёртвой пары.
    mkEncPrivKey: null,
    mkVersion: 0,
    keyWrappers: { deleteMany: {} }
  }
}

// Есть ли что терять. Групповая личка и сообщества не E2EE — они от пары не зависят,
// поэтому смотрим только на личные сообщения.
export async function hasEncryptedHistory(userId: string): Promise<boolean> {
  // Проверка нужна перед необратимым сбросом ключа, поэтому она не имеет права
  // читать всю таблицу DirectMessage: `content LIKE 'e2e:%'` вместе с OR по
  // двум сторонам раньше уходил в seq scan. Частичные индексы
  // (senderId/recipientId) WHERE content LIKE 'e2e:%' (см. миграцию
  // 20261119121000_encrypted_history_index) позволяют каждой ветке ответить
  // первой же строкой, а UNION ALL обрывается на первом попадании.
  const found = await prisma.$queryRaw<{ one: number }[]>`
    SELECT 1 AS one FROM (
      (SELECT 1 FROM "DirectMessage"
        WHERE "senderId" = ${userId} AND "content" LIKE 'e2e:%'
        LIMIT 1)
      UNION ALL
      (SELECT 1 FROM "DirectMessage"
        WHERE "recipientId" = ${userId} AND "content" LIKE 'e2e:%'
        LIMIT 1)
    ) AS encrypted
    LIMIT 1
  `
  return found.length > 0
}

export interface RotationRefusal {
  error: string
  code: 'key_loss_confirmation_required'
  rescue: { hasEscrowBackup: boolean; hasRecoveryCode: boolean }
}

// Отказ с описанием того, чем ещё можно спастись. Решение принимает сервер, а не
// браузер: у него полное состояние ключей и нет гонки с сетью, из-за которой
// клиентская проверка может не успеть до отправки формы.
export function rotationRefusal(current: KeyState): RotationRefusal {
  return {
    error:
      'Смена ключа переписки оборвёт доступ к прежней личной переписке. Подтвердите явно, если это действительно нужно.',
    code: 'key_loss_confirmation_required',
    rescue: {
      hasEscrowBackup: !!current.escrowEncPrivKey,
      hasRecoveryCode: !!(current.recoveryEncPrivKey || current.adminRecoveryEncPrivKey)
    }
  }
}
