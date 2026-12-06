import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import globals from 'globals'

// Один конфиг на весь репозиторий: клиент и сервер — отдельные npm-пакеты, но правила
// у них общие, а различия (браузер против Node, React-хуки) добиваются блоками ниже.
// Запуск: npm run lint в корне. Тот же прогон стоит в CI рядом с typecheck.
//
// Философия набора: typecheck уже ловит типы, поэтому ESLint здесь нужен ради того,
// чего компилятор не видит — забытый await у промиса, неполные зависимости useEffect,
// мёртвые переменные. Стилевые придирки (кавычки, точки с запятой) сознательно НЕ
// включены: форматирование в проекте и так единообразное, а спорить с ним — шум.
export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/dist-electron/**',
      '**/build/**',
      'client/release*/**',
      'client/android/**',
      'client/src-tauri/**',
      'client/public/**',
      'server/prisma/migrations/**',
      // Чужое, лежит внутри репозитория, но нами не пишется: кэш Gradle (тянется
      // при сборке APK), скачанные веса и рантаймы моделей шумодава, вендоренный
      // DeepFilterNet. Без этих строк 89% замечаний приходили из чужой минифицированной
      // документации Gradle, а не из нашего кода.
      '.gradle-release-cache/**',
      'client/gtcrn-assets/**',
      'client/dfn3-assets/**',
      'client/smartnet-assets/**',
      'server/gtcrn/**',
      'server/dfn3/**',
      'server/smartnet/**',
      'client/src/lib/audio/vendor/**',
      // AssemblyScript kernels use AS-only syntax/decorators and are regenerated
      // by their own compiler, not parsed by the TypeScript ESLint parser.
      'client/scripts/voice-robustness/aec-kernels/*.as.ts',
      '**/*.min.js',
      // Go-часть медиасервера и подмодули со своими тулчейнами.
      'tarnmedia/**',
      'denoise/**',
      'github-pages/**',
      'tmp/**',
      // Рабочие каталоги (в т.ч. конвертированные данные и разовые аудит-скрипты):
      // правило `tmp/**` их не ловит, потому что точка/префикс меняют имя каталога.
      '.tmp/**',
      'client/tmp/**',
      'output/**',
      '.playwright-cli/**',
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    files: ['client/marketing/**/*.js'],
    languageOptions: { globals: globals.browser },
  },

  // Правила, которым нужен тип: включаем ТОЛЬКО на своих исходниках (по чужим файлам
  // тайп-чекер ходить не должен — это и медленно, и бессмысленно). Полный
  // recommendedTypeChecked не берём: он тонет в no-unsafe-* на любом чужом any.
  {
    // server/scripts сюда НЕ входит: его tsconfig не покрывает (include: ["src"]),
    // и тайп-чекер спотыкается о файлы вне проекта. Обычные правила там работают.
    files: ['client/src/**/*.{ts,tsx}', 'server/src/**/*.ts'],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      // Главное, ради чего всё затевалось: проглоченный промис в realtime-коде —
      // это молча потерянная отправка или незакрытое соединение.
      //
      // socket.join/leave объявлены как `void | Promise<void>`: промис они возвращают
      // только с внешним адаптером (Redis), которого у нас нет. Без этого исключения
      // 13 из 15 серверных срабатываний были ложными и прятали настоящие.
      '@typescript-eslint/no-floating-promises': [
        'error',
        { allowForKnownSafeCalls: [{ from: 'package', package: 'socket.io', name: ['join', 'leave'] }] },
      ],
      // checksVoidReturn.attributes выключен: `onClick={async () => …}` — обычный
      // React-идиом, React возвращённый промис просто игнорирует. 145 срабатываний
      // из 158 приходились на него и топили оставшиеся 13, которые разобрать стоит.
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { attributes: false } }],
      '@typescript-eslint/await-thenable': 'error',
    },
  },

  {
    files: ['client/src/**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser, ...globals.worker },
    },
    plugins: { 'react-hooks': reactHooks, 'react-refresh': reactRefresh },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // В проекте контексты и их hooks намеренно живут рядом с Provider-компонентами.
      // Это ограничивает только HMR во время разработки и не влияет на production.
      // Отдельный `npm run lint:react-architecture` сохраняет полный отчёт.
      'react-refresh/only-export-components': 'off',

      // Ниже — предупреждения, а не ошибки, и это осознанный разбор, а не «замести
      // под ковёр». Цена срабатывания на клиенте и на сервере РАЗНАЯ: в Node
      // необработанный reject валит процесс, поэтому на сервере те же правила
      // остаются ошибками и там всё вычищено до нуля. В браузере тот же промис —
      // строчка в консоли. Список ниже разбирается постепенно; держать 200 красных
      // ошибок в гейте нельзя — линтер, который всегда падает, просто перестают
      // запускать, и он не поймает уже НОВЫЕ ошибки, ради которых заведён.
      '@typescript-eslint/no-floating-promises': 'warn',
      // Тот же класс, что и onClick={async …}: асинхронная функция там, где ждут void
      // (setTimeout, addEventListener, поле контекста). Отклонение — строчка в консоли.
      '@typescript-eslint/no-misused-promises': 'warn',
      // Реальные ловушки (протухшие замыкания, лишние перерисовки), но каждая требует
      // разбора конкретного эффекта — списком их не чинят.
      'react-hooks/exhaustive-deps': 'warn',
      // Recommended-набор React Compiler считает нарушением даже обычный запуск
      // async-загрузки из effect, если та синхронно выставляет loading. Компилятор в
      // production-сборке не используется; держим правило в отдельном аудите, чтобы
      // основной lint снова сигнализировал только о новых исправимых проблемах.
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/refs': 'warn',
      'react-hooks/purity': 'warn',
      'react-hooks/globals': 'warn',
      // Скрипты сборки и воркеты, где require осмыслен.
      '@typescript-eslint/no-require-imports': 'warn',
    },
  },

  {
    files: ['server/**/*.ts', '**/*.cjs', '**/*.mjs', 'client/electron/**/*.{js,cjs}', 'marketing/**/*.js'],
    languageOptions: { globals: globals.node },
  },

  // Исследовательские скрипты голосового тракта живут в двух мирах: часть
  // запускается Node-ом, часть исполняется в странице браузера или прямо в
  // AudioWorklet (document, AudioContext, AudioWorkletProcessor, registerProcessor).
  // Это не прод-код (client/scripts в сборку не входит), поэтому даём им объединённый
  // набор глобалов, а не выписываем по файлу.
  {
    files: ['client/scripts/voice-robustness/**/*.{mjs,ts}'],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.worker,
        AudioWorkletProcessor: 'readonly',
        registerProcessor: 'readonly',
        sampleRate: 'readonly',
        currentTime: 'readonly',
        currentFrame: 'readonly',
      },
    },
  },


  // .cjs — это и есть CommonJS: главный процесс Electron, preload и сборочные скрипты.
  // require там не пережиток, а единственно верная форма.
  {
    files: ['**/*.cjs'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['marketing/ads-ru/render-video.js'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },

  // Неиспользуемое: аргументы с подчёркиванием — осознанная заглушка (сигнатура
  // навязана библиотекой), их не ругаем. Всё остальное — ошибка.
  {
    rules: {
      // Оставшиеся any — это разбор недокументированного ответа Klipy, намеренно
      // обобщённая сигнатура обработчика сокет-событий и моки в тестах. Загонять их
      // в unknown значит добавить шума без выигрыша в безопасности; но новые any
      // пусть будут заметны.
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      // Пустой catch {} — осознанный идиом best-effort уборки: остановить уже
      // остановленный поток, закрыть узел, который мог не открыться, не шуметь
      // вторичной ошибкой поверх первичной. Пустые if/else/try остаются ошибкой.
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },

  // Последним блоком, чтобы перебить строгий error выше. В исследовательских
  // скриптах мёртвые переменные и экспорты часто заготовки под следующий прогон или
  // A/B-ручки; гейтом это держать нельзя, но предупреждение остаётся видимым.
  // Прод-код (client/src, server/src) по-прежнему требует error.
  {
    files: ['client/scripts/**/*.{mjs,ts,cjs}'],
    rules: { '@typescript-eslint/no-unused-vars': 'warn' },
  },
)
