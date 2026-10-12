// Local, read-only review of a self-contained A/B artifact. No application API.
import { createServer } from 'node:http'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
const args = new Map()
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i], process.argv[i + 1])
if (!args.get('--file')) throw new Error('Missing --file')
const port = Number(args.get('--port') ?? 5179)
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid port')
const file = resolve(args.get('--file')), html = await readFile(file)
const server = createServer((request, response) => {
  const path = request.url?.split('?')[0]
  if (!['GET', 'HEAD'].includes(request.method) || !['/', '/AB.html'].includes(path)) {
    response.writeHead(404); response.end(); return
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': html.length, 'Cache-Control': 'no-store' })
  response.end(request.method === 'HEAD' ? undefined : html)
})
server.listen(port, '127.0.0.1', async () => {
  if (args.get('--pid-file')) await writeFile(resolve(args.get('--pid-file')), JSON.stringify({ pid: process.pid, file, port, localOnly: true }))
  console.log(`A/B ready: http://127.0.0.1:${port}/AB.html`)
})
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close())
