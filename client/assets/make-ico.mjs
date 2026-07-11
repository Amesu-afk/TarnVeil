// Собираем build/icon.ico для Windows-сборки Electron из assets/icon-only.png.
// ВАЖНО про формат: PNG-сжатие внутри ICO Windows гарантированно понимает только
// для кадра 256×256; мелкие размеры (их и рисует проводник в списках) должны быть
// классическими BMP (DIB), иначе Explorer местами показывает пустую иконку —
// наступили на это с портативным exe. .NET при этом PNG-кадры читает, так что
// проверка «иконка достаётся» может врать.
// sharp идёт зависимостью @capacitor/assets — как и в rasterize.mjs.
import sharp from 'sharp'
import { mkdir, writeFile } from 'fs/promises'

const SRC = 'assets/icon-only.png'
const OUT = 'build/icon.ico'
const SIZES = [256, 128, 64, 48, 32, 24, 16]

// В исходнике призрак занимает лишь ~половину кадра (bbox 235..723 × 249..771 —
// наследие Android-раскладки с большими полями). Для Windows-иконки его нужно
// приблизить, иначе в 16 px (заголовок окна, списки проводника) остаётся тёмная
// клякса. Кропим квадрат вокруг центра призрака (479, 510) — он занимает ~77% кадра.
const CROP = 680
const LEFT = 139
const TOP = 170

// Слегка скругляем углы, чтобы иконка не была глухим тёмным квадратом.
const R = 120
const mask = Buffer.from(
  `<svg width="1024" height="1024"><rect width="1024" height="1024" rx="${R}" ry="${R}"/></svg>`
)
const rounded = await sharp(SRC)
  .extract({ left: LEFT, top: TOP, width: CROP, height: CROP })
  .resize(1024, 1024)
  .composite([{ input: mask, blend: 'dest-in' }])
  .png()
  .toBuffer()

// BMP-кадр иконки: BITMAPINFOHEADER + пиксели BGRA снизу вверх + AND-маска.
// Прозрачность целиком в альфа-канале, поэтому AND-маска — нули.
function toDib(raw, size) {
  const rowSize = size * 4
  const maskRow = Math.ceil(size / 32) * 4
  const header = Buffer.alloc(40)
  header.writeUInt32LE(40, 0) // размер заголовка
  header.writeInt32LE(size, 4)
  header.writeInt32LE(size * 2, 8) // высота двойная: цветные пиксели + AND-маска
  header.writeUInt16LE(1, 12) // плоскости
  header.writeUInt16LE(32, 14) // бит на пиксель
  header.writeUInt32LE(0, 16) // без сжатия (BI_RGB)
  header.writeUInt32LE(rowSize * size + maskRow * size, 20)
  const xor = Buffer.alloc(rowSize * size)
  for (let y = 0; y < size; y++) {
    const srcRow = size - 1 - y // BMP хранит строки снизу вверх
    for (let x = 0; x < size; x++) {
      const si = (srcRow * size + x) * 4 // sharp отдаёт RGBA
      const di = y * rowSize + x * 4
      xor[di] = raw[si + 2]
      xor[di + 1] = raw[si + 1]
      xor[di + 2] = raw[si]
      xor[di + 3] = raw[si + 3]
    }
  }
  const and = Buffer.alloc(maskRow * size)
  return Buffer.concat([header, xor, and])
}

const frames = []
for (const size of SIZES) {
  if (size === 256) {
    frames.push(await sharp(rounded).resize(size, size).png().toBuffer())
  } else {
    const raw = await sharp(rounded).resize(size, size).ensureAlpha().raw().toBuffer()
    frames.push(toDib(raw, size))
  }
}

// ICONDIR (6 байт) + ICONDIRENTRY (16 байт на размер) + кадры подряд
const header = Buffer.alloc(6)
header.writeUInt16LE(0, 0) // зарезервировано
header.writeUInt16LE(1, 2) // тип: 1 = иконка
header.writeUInt16LE(SIZES.length, 4)

const entries = []
let offset = 6 + 16 * SIZES.length
for (let i = 0; i < SIZES.length; i++) {
  const entry = Buffer.alloc(16)
  entry.writeUInt8(SIZES[i] === 256 ? 0 : SIZES[i], 0) // ширина (0 означает 256)
  entry.writeUInt8(SIZES[i] === 256 ? 0 : SIZES[i], 1) // высота
  entry.writeUInt8(0, 2) // палитра не используется
  entry.writeUInt8(0, 3) // зарезервировано
  entry.writeUInt16LE(1, 4) // цветовые плоскости
  entry.writeUInt16LE(32, 6) // бит на пиксель
  entry.writeUInt32LE(frames[i].length, 8)
  entry.writeUInt32LE(offset, 12)
  entries.push(entry)
  offset += frames[i].length
}

await mkdir('build', { recursive: true })
await writeFile(OUT, Buffer.concat([header, ...entries, ...frames]))
console.log('wrote', OUT, `(256 px = PNG, ${SIZES.slice(1).join(', ')} px = BMP)`)
