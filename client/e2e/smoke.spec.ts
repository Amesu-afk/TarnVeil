import { test, expect, type Page } from '@playwright/test'

// Сквозной дым по настоящему стеку (сервер + БД + собранный клиент в браузере):
// регистрация двух аккаунтов, дружба через UI, обмен личными сообщениями
// в обе стороны с доставкой по сокету без перезагрузки.

const suffix = String(Date.now()).slice(-8)
const userA = `ea${suffix}`
const userB = `eb${suffix}`
const password = 'e2e-password-1'

async function register(page: Page, username: string): Promise<void> {
  await page.goto('/')
  await page.getByText('Нет аккаунта? Создать').click()
  await page.locator('input[placeholder="например, alex"]').fill(username)
  await page.locator('input[type="password"]').fill(password)
  await page.getByRole('button', { name: 'Зарегистрироваться' }).click()
  // После регистрации приложение показывает код восстановления и ждёт подтверждения;
  // токен в localStorage кладёт onAuth уже после этого клика — ждём экран, а не токен.
  const ack = page.getByRole('button', { name: 'Я сохранил код — продолжить' })
  await ack.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {})
  if (await ack.isVisible().catch(() => false)) {
    await ack.evaluate((el) => (el as HTMLButtonElement).click())
    await ack.waitFor({ state: 'hidden', timeout: 15_000 }).catch(() => {})
  }
  await page.waitForFunction(() => !!localStorage.getItem('token'), undefined, { timeout: 15_000 })
  // Экран первого входа («начните за 4 шага») закрываем, если встретился.
  const dismissWelcome = page.getByRole('button', { name: 'Больше не показывать это приветствие' })
  await dismissWelcome.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {})
  if (await dismissWelcome.isVisible().catch(() => false)) {
    await dismissWelcome.evaluate((el) => (el as HTMLButtonElement).click())
  }
}

async function currentUserId(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const token = localStorage.getItem('token')
    const response = await fetch('http://127.0.0.1:3001/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    })
    const data = await response.json()
    return (data.id ?? data.user?.id) as string
  })
}

test('двое пользователей: дружба через UI и обмен личными сообщениями', async ({ browser }) => {
  const contextA = await browser.newContext()
  const contextB = await browser.newContext()
  const a = await contextA.newPage()
  const b = await contextB.newPage()
  try {
    await register(a, userA)
    await register(b, userB)
    const aId = await currentUserId(a)
    const bId = await currentUserId(b)
    expect(aId).toBeTruthy()
    expect(bId).toBeTruthy()
    expect(aId).not.toBe(bId)

    // A отправляет заявку B через UI друзей.
    await a.goto('/#/friends')
    await a.getByRole('button', { name: 'Добавить друга' }).first().click()
    await a.locator('input[placeholder="например, alex"]').fill(userB)
    await a.getByRole('button', { name: 'Отправить заявку' }).click()
    await expect(a.locator('.fr-add-msg.ok')).toBeVisible()
    await a.keyboard.press('Escape')

    // B принимает заявку.
    await b.goto('/#/friends')
    const row = b.locator('.fr-row', { hasText: userA })
    await expect(row).toBeVisible()
    await row.getByRole('button', { name: 'Принять' }).click()
    await expect(row.getByText('Хочет добавить вас в друзья')).toBeHidden()

    // A пишет B в личку.
    await a.goto(`/#/messages/${bId}`)
    const composerA = a.locator('textarea[placeholder^="Сообщение для"]')
    await composerA.fill('Привет из e2e')
    await composerA.press('Enter')
    await expect(a.locator('.ms-bubble', { hasText: 'Привет из e2e' })).toBeVisible()

    // B видит сообщение в истории и отвечает.
    await b.goto(`/#/messages/${aId}`)
    await expect(b.locator('.ms-bubble', { hasText: 'Привет из e2e' })).toBeVisible()
    const composerB = b.locator('textarea[placeholder^="Сообщение для"]')
    await composerB.fill('Ответ из e2e')
    await composerB.press('Enter')
    await expect(b.locator('.ms-bubble', { hasText: 'Ответ из e2e' })).toBeVisible()

    // A получает ответ по сокету, без перезагрузки.
    await expect(a.locator('.ms-bubble', { hasText: 'Ответ из e2e' })).toBeVisible()
  } finally {
    await contextA.close()
    await contextB.close()
  }
})
