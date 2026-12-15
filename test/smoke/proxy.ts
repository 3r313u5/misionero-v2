import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { createServer } from 'node:https'
import { join } from 'node:path'

const temp = process.env.RUNNER_TEMP
if (!temp || process.env.GITHUB_ACTIONS !== 'true' || process.platform !== 'linux') {
  throw new Error('El proxy de prueba solo se ejecuta en el runner Linux')
}

const server = createServer({
  key: readFileSync(join(temp, 'misio.key')),
  cert: readFileSync(join(temp, 'misio.pem')),
}, (req, res) => {
  if (req.headers.host !== '127.0.0.1:8443') {
    res.writeHead(400).end()
    return
  }

  const upstream = request({
    host: '127.0.0.1',
    port: 3000,
    method: req.method,
    path: req.url,
    headers: { ...req.headers, 'x-forwarded-proto': 'https' },
  }, response => {
    res.writeHead(response.statusCode ?? 502, response.headers)
    response.pipe(res)
  })
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502)
    res.end()
  })
  res.on('close', () => upstream.destroy())
  req.pipe(upstream)
})

server.listen(8443, '127.0.0.1')
