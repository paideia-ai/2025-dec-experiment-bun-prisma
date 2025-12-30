import { PrismaBunPostgres } from '@experiment/prisma-adapter-bun-postgres'

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) {
  throw new Error('Missing `DATABASE_URL` env var')
}

const adapter = new PrismaBunPostgres(databaseUrl)
const { PrismaClient } = await import('../generated/client')
const prisma = new PrismaClient({ adapter })

async function main() {
  await prisma.user.deleteMany()

  const created = await prisma.user.create({
    data: { email: `user_${crypto.randomUUID()}@example.com`, name: 'Bun + Prisma' },
  })

  const users = await prisma.user.findMany({ orderBy: { id: 'asc' } })
  console.log({ created, usersCount: users.length, firstUser: users[0] })
}

await main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
