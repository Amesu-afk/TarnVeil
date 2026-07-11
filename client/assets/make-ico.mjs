// Собираем build/icon.ico для Windows-сборки Electron из assets/icon-only.png.
// Формат ICO простой: заголовок + каталог размеров + PNG-блобы (Windows Vista+
// умеет PNG внутри ICO), поэтому пакуем сами, без отдельной зависимости.
// sharp идёт зависимостью @capacitor/assets — как и в rasterize.mjs.
import sharp from 'sharp'
import { mkdir, writeFile } from 'fs/promises'

const SRC = 'assets/icon-only.png'
const OUT = 'build/icon.ico'
const SIZES = [256, 128, 64, 48, 32, 24, 16]

// Слегка скругляем углы, чтобы иконка не была глухим тёмным квадратом
// (исходник 1024×1024 залит фоном целиком).
const R = 120
const mask = Buffer.from(
  `<svg width="1024" height="1024"><rect width="1024" height="1024" rx="${R}" ry="${R}"/></svg>`
)
const rounded = await sharp(SRC)
  .composite([{ input: mask, blend: 'dest-in' }])
  .png()
  .toBuffer()

const pngs = []
for (const size of SIZES) {
  pngs.push(await sharp(rounded).resize(size, size).png().toBuffer())
}

// ICONDIR (6 байт) + ICONDIRENTRY (16 байт на размер) + данные PNG подряд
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
  entry.writeUInt32LE(pngs[i].length, 8)
  entry.writeUInt32LE(offset, 12)
  entries.push(entry)
  offset += pngs[i].length
}

await mkdir('build', { recursive: true })
await writeFile(OUT, Buffer.concat([header, ...entries, ...pngs]))
console.log('wrote', OUT, `(${SIZES.join(', ')} px)`)
