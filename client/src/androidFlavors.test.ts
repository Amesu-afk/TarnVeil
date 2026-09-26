import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// Каталоги приложений отклоняют сборку, которая умеет ставить APK: у них свой
// апдейтер, а установщик пакетов внутри приложения антивирусные движки считают
// признаком дроппера — на этом Uptodown отклонил TarnVeil в сентябре 2026.
//
// Поэтому самообновление живёт ТОЛЬКО во флейворе `direct` (APK с tarnveil.ru).
// Тест сторожит границу: право и код установщика легко вернуть в общий main,
// собираться и работать оно будет, и разъедется молча — до следующего отказа.
const ANDROID = resolve(__dirname, '..', 'android', 'app', 'src')
const read = (...parts: string[]) => readFileSync(resolve(ANDROID, ...parts), 'utf8')

const INSTALL_PERMISSION = 'android.permission.REQUEST_INSTALL_PACKAGES'

describe('android: самообновление только во флейворе direct', () => {
  it('право на установку пакетов объявлено в direct и нигде больше', () => {
    expect(read('direct', 'AndroidManifest.xml')).toContain(INSTALL_PERMISSION)
    expect(read('main', 'AndroidManifest.xml')).not.toContain(INSTALL_PERMISSION)
  })

  it('в store-сборке нет манифеста, который мог бы это право добавить', () => {
    let storeManifest = ''
    try {
      storeManifest = read('store', 'AndroidManifest.xml')
    } catch {
      // Манифеста у флейвора может не быть вовсе — это и есть нужное состояние.
    }
    expect(storeManifest).not.toContain(INSTALL_PERMISSION)
  })

  it('плагин установки APK лежит в исходниках direct, а не в общих', () => {
    const plugin = 'AppUpdatePlugin.java'
    expect(() => read('direct', 'java', 'ru', 'tarnveil', 'app', plugin)).not.toThrow()
    expect(() => read('main', 'java', 'ru', 'tarnveil', 'app', plugin)).toThrow()
    expect(() => read('store', 'java', 'ru', 'tarnveil', 'app', plugin)).toThrow()
  })

  it('MainActivity регистрирует обновление через флейворную заглушку', () => {
    const activity = read('main', 'java', 'ru', 'tarnveil', 'app', 'MainActivity.java')
    // Прямая регистрация в общем коде не собралась бы в store — там класса нет.
    expect(activity).not.toContain('registerPlugin(AppUpdatePlugin.class)')
    expect(activity).toContain('UpdateSupport.register(this)')
    // В store-заглушке имя плагина встречается только в пояснении, зарегистрировать
    // его там нечем: класса в этом исходном наборе нет.
    expect(read('store', 'java', 'ru', 'tarnveil', 'app', 'UpdateSupport.java'))
      .not.toContain('registerPlugin')
  })
})
