// Растеризуем SVG-исходники иконки в PNG 1024×1024 для @capacitor/assets.
// sharp идёт зависимостью @capacitor/assets, рендерит SVG (с запасом по плотности — чётче).
import sharp from 'sharp'

const files = ['icon-foreground', 'icon-background', 'icon-only']
for (const name of files) {
  await sharp(`assets/${name}.svg`, { density: 192 })
    .resize(1024, 1024)
    .png()
    .toFile(`assets/${name}.png`)
  console.log('wrote', `assets/${name}.png`)
}
