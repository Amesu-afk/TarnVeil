import { prisma } from './prisma'

// Запись действия администратора в журнал (аудит модерации). Никогда не роняет основной
// поток — ошибки логирования глотаем (журнал не должен мешать самому действию).
export async function logAdminAction(
  admin: { userId: string; username: string },
  action: string, // ban | unban | delete_user | reset_password | resolve_report
  targetType: string, // user | report
  targetId: string,
  details = '',
  targetName?: string | null
) {
  return prisma.adminAction
    .create({
      data: {
        adminId: admin.userId,
        adminName: admin.username,
        action,
        targetType,
        targetId,
        targetName: targetName ?? null,
        details: details.slice(0, 500)
      }
    })
    .catch(() => null)
}
