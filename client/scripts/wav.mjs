// Чтение и запись WAV для офлайновых прогонов боевого аудиотракта.
//
// Лежит отдельным файлом, потому что таких прогонов теперь два — подавитель ударов
// и сама модель, — и разъехавшиеся копии чтения WAV молча дали бы двум ступеням
// разный вход (например, разную нормировку 16 бит) на одном и том же файле.

export function readWav(buffer) {
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('это не WAV')
  }
  let offset = 12
  let format = null
  let data = null
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    const body = buffer.subarray(offset + 8, offset + 8 + size)
    if (id === 'fmt ') {
      format = {
        tag: body.readUInt16LE(0),
        channels: body.readUInt16LE(2),
        sampleRate: body.readUInt32LE(4),
        bits: body.readUInt16LE(14),
      }
    } else if (id === 'data') {
      data = body
    }
    offset += 8 + size + (size % 2)   // чанки выровнены по чётному байту
  }
  if (!format || !data) throw new Error('в WAV нет fmt или data')

  const { channels, bits, tag } = format
  const frames = data.length / (channels * (bits / 8))
  const samples = new Float32Array(frames)
  for (let i = 0; i < frames; i++) {
    let sum = 0
    for (let c = 0; c < channels; c++) {
      const at = (i * channels + c) * (bits / 8)
      if (tag === 3 && bits === 32) sum += data.readFloatLE(at)
      else if (bits === 16) sum += data.readInt16LE(at) / 32768
      else if (bits === 32) sum += data.readInt32LE(at) / 2147483648
      else throw new Error(`неподдержанный формат: tag ${tag}, ${bits} бит`)
    }
    samples[i] = sum / channels
  }
  return { samples, sampleRate: format.sampleRate }
}

export function writeWav(samples, sampleRate) {
  const header = Buffer.alloc(44)
  const bytes = samples.length * 4
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + bytes, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(3, 20)          // IEEE float
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 4, 28)
  header.writeUInt16LE(4, 32)
  header.writeUInt16LE(32, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(bytes, 40)
  const body = Buffer.alloc(bytes)
  for (let i = 0; i < samples.length; i++) body.writeFloatLE(samples[i], i * 4)
  return Buffer.concat([header, body])
}
