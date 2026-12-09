import { test, expect, type Page, type BrowserContext } from '@playwright/test'

// Сквозной дым по настоящему стеку (сервер + БД + собранный клиент в браузере):
// регистрация трёх аккаунтов, дружба через UI, личка в обе стороны с доставкой
// по сокету и группа: создание, сообщение с десктопа и правило «мобильный
// Enter не отправляет» с мобильного контекста.
// Регистраций в файле ровно три — сервер лимитирует /auth/register (5/5 мин с IP).

const suffix = String(Date.now()).slice(-8)
const userA = `ea${suffix}`
const userB = `eb${suffix}`
const userC = `ec${suffix}`
const password = 'e2e-password-1'

async function confirmRecoveryAndWelcome(page: Page): Promise<void> {
  // После регистрации приложение показывает код восстановления и ждёт подтверждения;
  // токен в localStorage кладёт onAuth уже после этого клика.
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

async function register(page: Page, username: string): Promise<void> {
  await page.goto('/')
  await page.getByText('Нет аккаунта? Создать').click()
  await page.locator('input[placeholder="например, alex"]').fill(username)
  await page.locator('input[type="password"]').fill(password)
  await page.getByRole('button', { name: 'Зарегистрироваться' }).click()
  await confirmRecoveryAndWelcome(page)
}

async function login(page: Page, username: string): Promise<void> {
  await page.goto('/')
  await page.locator('input[placeholder="например, alex"]').fill(username)
  await page.locator('input[type="password"]').fill(password)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await confirmRecoveryAndWelcome(page)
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

async function befriendViaUi(
  sender: Page,
  receiver: Page,
  receiverUsername: string,
  senderUsername: string
): Promise<void> {
  await sender.goto('/#/friends')
  await sender.getByRole('button', { name: 'Добавить друга' }).first().click()
  await sender.locator('input[placeholder="например, alex"]').fill(receiverUsername)
  await sender.getByRole('button', { name: 'Отправить заявку' }).click()
  await expect(sender.locator('.fr-add-msg.ok')).toBeVisible()
  await sender.keyboard.press('Escape')

  await receiver.goto('/#/friends')
  const row = receiver.locator('.fr-row', { hasText: senderUsername })
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: 'Принять' }).click()
  await expect(row.getByText('Хочет добавить вас в друзья')).toBeHidden()
}

let contextA: BrowserContext
let contextB: BrowserContext
let pageA: Page
let pageB: Page
let aId: string
let bId: string

test.beforeAll(async ({ browser }) => {
  // Локаль контекста пиним в русскую: иначе язык интерфейса зависит от ОС
  // (en-US в CI даст английские подписи кнопок) и селекторы поплывут.
  contextA = await browser.newContext({ locale: 'ru-RU' })
  contextB = await browser.newContext({ locale: 'ru-RU' })
  // Фейковые медиаустройства для звонкового сценария: настоящий микрофон
  // в headless-браузере недоступен, а без него звонок не поднимается.
  // Document.hidden патчим, чтобы фоновая вкладка не душила таймеры и сокет.
  for (const context of [contextA, contextB]) {
    await context.addInitScript(() => {
      // Части изолированы: падение аудио-графа (нет устройства в CI-контейнере)
      // не должно срывать установку остальных фейков.
      let stream: MediaStream | null = null
      try {
        const audioCtx = new AudioContext()
        const destination = audioCtx.createMediaStreamDestination()
        const oscillator = audioCtx.createOscillator()
        oscillator.connect(destination)
        oscillator.start()
        stream = destination.stream
        const keep = audioCtx.createOscillator()
        const gain = audioCtx.createGain()
        gain.gain.value = 0.0001
        keep.connect(gain)
        gain.connect(audioCtx.destination)
        keep.start()
      } catch {
        stream = null
      }
      try {
        Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
          value: async () => (stream ? stream.clone() : new MediaStream()),
          writable: true,
          configurable: true,
        })
      } catch {}
      try {
        Object.defineProperty(Document.prototype, 'hidden', { get: () => false, configurable: true })
      } catch {}
    })
  }
  pageA = await contextA.newPage()
  pageB = await contextB.newPage()

  await register(pageA, userA)
  await register(pageB, userB)
  aId = await currentUserId(pageA)
  bId = await currentUserId(pageB)
  expect(aId).toBeTruthy()
  expect(bId).toBeTruthy()
  expect(aId).not.toBe(bId)

  // Дружба A+B нужна обоим тестам; A+C — только группе (третья регистрация).
  await befriendViaUi(pageA, pageB, userB, userA)
  const contextC = await browser.newContext()
  const pageC = await contextC.newPage()
  await register(pageC, userC)
  await befriendViaUi(pageA, pageC, userC, userA)
  await contextC.close()
})

test.afterAll(async () => {
  await contextA.close()
  await contextB.close()
})

test('личные сообщения доставляются в обе стороны по сокету', async () => {
  // A пишет B в личку.
  await pageA.goto(`/#/messages/${bId}`)
  const composerA = pageA.locator('textarea[placeholder^="Сообщение для"]')
  await composerA.fill('Привет из e2e')
  await composerA.press('Enter')
  await expect(pageA.locator('.ms-bubble', { hasText: 'Привет из e2e' })).toBeVisible()

  // B видит сообщение в истории и отвечает.
  await pageB.goto(`/#/messages/${aId}`)
  await expect(pageB.locator('.ms-bubble', { hasText: 'Привет из e2e' })).toBeVisible()
  const composerB = pageB.locator('textarea[placeholder^="Сообщение для"]')
  await composerB.fill('Ответ из e2e')
  await composerB.press('Enter')
  await expect(pageB.locator('.ms-bubble', { hasText: 'Ответ из e2e' })).toBeVisible()

  // A получает ответ по сокету, без перезагрузки.
  await expect(pageA.locator('.ms-bubble', { hasText: 'Ответ из e2e' })).toBeVisible()
})

test('группа: создание через UI, сообщение с десктопа и мобильный Enter не отправляет', async ({ browser }) => {
  // A создаёт группу с B и C.
  await pageA.goto('/')
  await pageA.locator('button[title="Создать группу"]').click()
  await pageA.locator('input[placeholder="Например, Поход на выходных"]').fill('E2E группа')
  for (const username of [userB, userC]) {
    const row = pageA.locator('.gdm-create-friend', { hasText: username })
    await expect(row).toBeVisible()
    await row.locator('input[type="checkbox"]').check()
  }
  await pageA.getByRole('button', { name: 'Создать чат' }).click()
  await pageA.waitForURL('**/messages/group/**')
  const groupHash = new URL(pageA.url()).hash
  expect(groupHash).toContain('/messages/group/')

  // A пишет в группу с десктопа: Enter отправляет.
  const composerA = pageA.locator('textarea[placeholder^="Сообщение в"]')
  await composerA.fill('Всем привет из группы')
  await composerA.press('Enter')
  await expect(pageA.locator('.gdm-bubble', { hasText: 'Всем привет из группы' })).toBeVisible()

  // B открывает ту же группу и видит сообщение.
  await pageB.goto(`/${groupHash}`)
  await expect(pageB.locator('.gdm-bubble', { hasText: 'Всем привет из группы' })).toBeVisible()

  // C с мобильного контекста: Enter переносит строку, а не отправляет.
  const mobileContext = await browser.newContext({ locale: 'ru-RU', viewport: { width: 390, height: 844 } })
  const pageC = await mobileContext.newPage()
  try {
    await login(pageC, userC)
    await pageC.goto(`/${groupHash}`)
    const composerC = pageC.locator('textarea[placeholder^="Сообщение в"]')
    await expect(composerC).toBeVisible()
    await composerC.fill('Черновик с мобилки')
    await composerC.press('Enter')
    await expect(composerC).toHaveValue(/Черновик с мобилки\n$/)
    await expect(pageC.locator('.gdm-bubble', { hasText: 'Черновик с мобилки' })).toBeHidden()

    // Отправка кнопкой доходит C сам и B на десктопе.
    await pageC.locator('.ms-send').click()
    await expect(pageC.locator('.gdm-bubble', { hasText: 'Черновик с мобилки' })).toBeVisible()
    await expect(pageB.locator('.gdm-bubble', { hasText: 'Черновик с мобилки' })).toBeVisible()
  } finally {
    await mobileContext.close()
  }
})

test('реакции, правка и удаление в личке доходят до собеседника', async () => {
  const bubbleA = (text: string) => pageA.locator('.ms-bubble', { hasText: text })
  const bubbleB = (text: string) => pageB.locator('.ms-bubble', { hasText: text })

  await pageA.goto(`/#/messages/${bId}`)
  const composerA = pageA.locator('textarea[placeholder^="Сообщение для"]')
  await composerA.fill('Сообщение для проверки действий')
  await composerA.press('Enter')
  await expect(bubbleA('Сообщение для проверки действий')).toBeVisible()

  // Реакция через контекстное меню: видна у обеих сторон.
  await bubbleA('Сообщение для проверки действий').click({ button: 'right' })
  await expect(pageA.locator('.ms-ctx')).toBeVisible()
  await pageA.getByTitle('Реакция 👍').click()
  await expect(bubbleA('Сообщение для проверки действий').locator('.ms-reactions')).toBeVisible()

  await pageB.goto(`/#/messages/${aId}`)
  await expect(bubbleB('Сообщение для проверки действий').locator('.ms-reactions')).toBeVisible()

  // Правка своего сообщения: B видит новый текст живым обновлением.
  await bubbleA('Сообщение для проверки действий').click({ button: 'right' })
  await expect(pageA.locator('.ms-ctx')).toBeVisible()
  await pageA.getByRole('button', { name: 'Изменить' }).click()
  const editor = pageA.locator('textarea[placeholder="Измените сообщение…"]')
  await expect(editor).toBeVisible()
  await editor.fill('Отредактировано в e2e')
  await editor.press('Enter')
  await expect(bubbleA('Отредактировано в e2e')).toBeVisible()
  await expect(bubbleB('Отредактировано в e2e')).toBeVisible()

  // Удаление у всех: сообщение исчезает у обеих сторон.
  await bubbleA('Отредактировано в e2e').click({ button: 'right' })
  await expect(pageA.locator('.ms-ctx')).toBeVisible()
  await pageA.getByRole('button', { name: 'Удалить' }).click()
  await pageA.locator('.ms-del-check input[type="checkbox"]').check()
  await pageA.locator('.ms-del-opt.danger').click()
  await expect(bubbleA('Отредактировано в e2e')).toBeHidden({ timeout: 15_000 })
  await expect(bubbleB('Отредактировано в e2e')).toBeHidden({ timeout: 15_000 })
})

test('звонок между двумя аккаунтами поднимается и завершается', async () => {
  await pageA.goto(`/#/messages/${bId}`)
  await pageA.locator('button.ms-action-call[title="Позвонить"]').click()

  // B получает входящий звонок и принимает. Клик — атомарным query+click
  // внутри страницы: на CI контролы звонка перемонтируются так часто, что
  // даже evaluate по локатору не успевает застать элемент живым.
  await expect(pageB.locator('.incall')).toBeVisible({ timeout: 30_000 })
  await pageB.waitForFunction(
    () => {
      const btn = document.querySelector<HTMLButtonElement>('.incall-accept')
      if (!btn) return false
      btn.click()
      return true
    },
    undefined,
    { timeout: 30_000 }
  )

  // У обеих сторон активный звонок: экран звонка с кнопкой завершения.
  const endCallA = pageA.locator('button[aria-label="Завершить звонок"]')
  const endCallB = pageB.locator('button[aria-label="Завершить звонок"]')
  await expect(endCallA).toBeVisible({ timeout: 30_000 })
  await expect(endCallB).toBeVisible({ timeout: 30_000 })

  // A завершает — тем же атомарным query+click внутри страницы.
  await pageA.waitForFunction(
    () => {
      const btn = document.querySelector<HTMLButtonElement>('button[aria-label="Завершить звонок"]')
      if (!btn) return false
      btn.click()
      return true
    },
    undefined,
    { timeout: 30_000 }
  )
  await expect(endCallA).toBeHidden({ timeout: 15_000 })

  // У B звонок персистентный: экран не закрывается, а уходит в ожидание
  // («Ожидаем участников…») — завершает его уже сам B.
  await expect(pageB.locator('text=Ожидаем участников…').first()).toBeVisible({ timeout: 15_000 })
  await expect(endCallB).toBeVisible()
  await pageB.waitForFunction(
    () => {
      const btn = document.querySelector<HTMLButtonElement>('button[aria-label="Завершить звонок"]')
      if (!btn) return false
      btn.click()
      return true
    },
    undefined,
    { timeout: 30_000 }
  )
  await expect(endCallB).toBeHidden({ timeout: 15_000 })
})
