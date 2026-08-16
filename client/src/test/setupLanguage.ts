// Язык интерфейса при первом запуске берётся из списка языков браузера, а jsdom
// объявляет себя английским. Тесты писались для русского интерфейса и проверяют
// русские подписи, поэтому среда объявляется русской здесь — один раз для всех.
// Тесту, которому нужен другой язык, достаточно переопределить navigator.languages
// у себя: своё значение перекроет это.
Object.defineProperty(navigator, 'languages', { value: ['ru-RU', 'ru'], configurable: true })
Object.defineProperty(navigator, 'language', { value: 'ru-RU', configurable: true })

export {}
