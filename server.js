/**
 * cron-cut server — zero dependency. Scheduler + task API + panel.
 *
 *   node server.js            → http://127.0.0.1:8798(内嵌调度器随服务启动)
 *   PORT=9000 CRON_DATA_DIR=/x CRON_POLL=500 node server.js
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TaskStore } from './lib/store.js'
import { Scheduler } from './lib/engine.js'
import { spawnRunner } from './lib/runner.js'
import { parseCron, nextRuns, describeCron } from './lib/cron.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const dataDir = process.env.CRON_DATA_DIR || path.join(__dirname, 'data')
const PORT = Number(process.env.PORT) || 8798

const store = new TaskStore(dataDir)
const runner = spawnRunner({ onLog: (m) => console.log(m) })
const scheduler = new Scheduler({
  store,
  runner,
  pollMs: Number(process.env.CRON_POLL) || 1000,
  onFire: (e) => { events.push({ ...e, t: Date.now() }); if (events.length > 100) events.shift() },
})
const events = []

scheduler.start(Number(process.env.CRON_POLL) || 1000)

const json = (res, code, data) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' })
  res.end(JSON.stringify(data))
}
const readBody = (req, limit = 1e6) => new Promise((resolve, reject) => {
  let buf = ''
  req.on('data', (c) => { buf += c; if (buf.length > limit) reject(new Error('body too large')) })
  req.on('end', () => { try { resolve(buf ? JSON.parse(buf) : {}) } catch { reject(new Error('invalid JSON')) } })
  req.on('error', reject)
})

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://${req.headers.host}`)
  try {
    if (u.pathname === '/api/jobs' && req.method === 'GET') {
      return json(res, 200, { now: Date.now(), jobs: scheduler.snapshot(), events: events.slice(-20).reverse() })
    }
    if (u.pathname === '/api/jobs' && req.method === 'POST') {
      const body = await readBody(req)
      let task
      try {
        task = scheduler.addTask({ name: body.name, cron: body.cron, command: body.command, enabled: body.enabled !== false })
      } catch (e) {
        return json(res, 400, { error: e.message })
      }
      return json(res, 200, { ok: true, job: task })
    }
    const runMatch = u.pathname.match(/^\/api\/jobs\/([^/]+)\/run$/)
    if (runMatch && req.method === 'POST') {
      try {
        const { result } = await scheduler.runTask(decodeURIComponent(runMatch[1]))
        return json(res, 200, { ok: result.ok, result })
      } catch (e) {
        return json(res, 404, { error: e.message })
      }
    }
    const delMatch = u.pathname.match(/^\/api\/jobs\/([^/]+)$/)
    if (delMatch && req.method === 'DELETE') {
      const id = decodeURIComponent(delMatch[1])
      return json(res, 200, { ok: store.remove(id) })
    }
    if (u.pathname === '/api/preview' && req.method === 'GET') {
      try {
        const c = parseCron(u.searchParams.get('cron') ?? '')
        return json(res, 200, {
          times: nextRuns(c, Date.now(), 5).map((ms) => ({ ts: ms, iso: new Date(ms).toLocaleString('zh-CN', { hour12: false }) })),
          describe: describeCron(c.expr),
        })
      } catch (e) {
        return json(res, 400, { error: e.message })
      }
    }
    if (u.pathname === '/' && req.method === 'GET') {
      const p = path.join(__dirname, 'public', 'index.html')
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      return res.end(fs.readFileSync(p))
    }
    return json(res, 404, { error: 'Not found' })
  } catch (e) {
    return json(res, 500, { error: e.message })
  }
})

let cronModule = null
import('./lib/cron.js').then((m) => { cronModule = m })

server.listen(PORT, '127.0.0.1', () => {
  console.log(`cron-cut → http://127.0.0.1:${PORT}`)
  console.log(`调度器已启动(轮询 ${process.env.CRON_POLL ?? 1000}ms),任务文件 ${dataDir}`)
})
process.on('SIGINT', () => { scheduler.stop(); server.close(); process.exit(0) })
