/**
 * HTTP E2E — boots the real cron-cut server (isolated data dir + ephemeral
 * port, real shell runner) and verifies: dashboard, add (cron validation),
 * list with nextRunAt, manual run (real command), delete, persistence.
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

let n = 0
const pending = []
const test = (name, fn) => {
  pending.push(async () => {
    try { await fn(); console.log(`ok   ${name}`); n++ }
    catch (e) { console.error(`FAIL ${name}\n     ${e.stack}`); process.exitCode = 1 }
  })
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer()
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)) })
  })
}
function killTree(child) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else child.kill('SIGKILL')
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cron-cut-e2e-'))
const port = await freePort()
const base = `http://127.0.0.1:${port}`
const child = spawn(process.execPath, ['server.js'], {
  cwd: ROOT,
  env: { ...process.env, CRON_DATA_DIR: tmp, PORT: String(port), CRON_POLL: '200' },
  stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
})
const logs = []
child.stdout.on('data', (d) => logs.push(d.toString()))
child.stderr.on('data', (d) => logs.push(d.toString()))

let up = false
for (let i = 0; i < 50 && !up; i++) {
  try { up = (await fetch(`${base}/api/jobs`)).ok } catch { await sleep(250) }
}

try {
  if (!up) throw new Error('服务器未启动: ' + logs.join('').slice(-500))

  test('面板静态页可访问', async () => {
    const res = await fetch(`${base}/`)
    assert.equal(res.status, 200)
    assert.match(await res.text(), /cron-cut/)
  })

  let jobId
  test('POST /api/jobs 添加任务(合法 cron)', async () => {
    const res = await fetch(`${base}/api/jobs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '每分钟任务', cron: '* * * * *', command: 'node -e "process.exit(0)"' }),
    })
    assert.equal(res.status, 200)
    const d = await res.json()
    jobId = d.job.id
    assert.ok(d.job.nextRunAt > Date.now() - 1000, 'nextRunAt 已计算')
    const onDisk = JSON.parse(fs.readFileSync(path.join(tmp, 'tasks.json'), 'utf8'))
    assert.ok(onDisk.some((t) => t.id === jobId), '任务持久化到 tasks.json')
  })

  test('非法 cron 返回 400(中文消息)', async () => {
    const res = await fetch(`${base}/api/jobs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'bad', cron: '99 * * * *', command: 'x' }),
    })
    assert.equal(res.status, 400)
    assert.match((await res.json()).error, /分钟/)
    const missingCmd = await fetch(`${base}/api/jobs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'no-cmd', cron: '* * * * *', command: '' }),
    })
    assert.equal(missingCmd.status, 400)
  })

  test('/api/preview 返回接下来 5 次触发时间', async () => {
    const res = await fetch(`${base}/api/preview?cron=${encodeURIComponent('*/15 * * * *')}`)
    assert.equal(res.status, 200)
    const d = await res.json()
    assert.equal(d.times.length, 5)
    assert.match(d.describe, /分钟 0,15,30,45/)
    const bad = await fetch(`${base}/api/preview?cron=99 * * * *`)
    assert.equal(bad.status, 400)
  })

  test('GET /api/jobs 列表带 nextRunAt', async () => {
    const d = await (await fetch(`${base}/api/jobs`)).json()
    assert.equal(d.jobs.length, 1)
    assert.ok(d.jobs[0].nextRunAt != null)
  })

  test('POST /api/jobs/:id/run 真实执行 shell 命令', async () => {
    const res = await fetch(`${base}/api/jobs/${encodeURIComponent(jobId)}/run`, { method: 'POST' })
    assert.equal(res.status, 200)
    const d = await res.json()
    assert.equal(d.ok, true, d.result?.error)
    assert.equal(d.result.code, 0)
    const s = await (await fetch(`${base}/api/jobs`)).json()
    const job = s.jobs.find((j) => j.id === jobId)
    assert.equal(job.runCount, 1, '手动运行计入 runCount')
    assert.equal(job.lastResult.ok, true)
  })

  test('daemon 调度器真实触发每分钟任务(等下一次分钟边界)', async () => {
    // cron '* * * * *' 最多等 ~65s;CRON_POLL=200ms 保证及时性
    let fired = false
    for (let i = 0; i < 80 && !fired; i++) {
      await sleep(1000)
      const s = await (await fetch(`${base}/api/jobs`)).json()
      const job = s.jobs.find((j) => j.id === jobId)
      fired = job && job.runCount >= 2 // 1 手动 + 1 调度触发
    }
    assert.equal(fired, true, '调度器应在分钟边界真实触发任务')
  })

  test('DELETE /api/jobs/:id 移除并持久化', async () => {
    const res = await fetch(`${base}/api/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' })
    assert.equal(res.status, 200)
    const onDisk = JSON.parse(fs.readFileSync(path.join(tmp, 'tasks.json'), 'utf8'))
    assert.ok(!onDisk.some((t) => t.id === jobId))
    const s = await (await fetch(`${base}/api/jobs`)).json()
    assert.equal(s.jobs.length, 0)
  })

  // Drain the queued tests INSIDE the try — killing the server before this
  // point (finally) would fail every fetch below.
  for (const p of pending) await p()
} finally {
  killTree(child)
  await sleep(500)
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
}
console.log(`\n${n} passed${process.exitCode ? ', some FAILED' : ', 0 failed'}`)
