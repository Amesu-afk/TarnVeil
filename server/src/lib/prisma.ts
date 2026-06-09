import { PrismaClient } from '@prisma/client'

// Единый экземпляр Prisma на всё приложение.
// Через него идут все запросы к базе данных.
export const prisma = new PrismaClient()
