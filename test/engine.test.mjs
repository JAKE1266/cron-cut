/** Scheduler tests — injected clock/runner/store, deterministic and instant. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Scheduler } from '../lib/engine.js'
import { TaskStore } from '../lib/store.js'

let n = 0
const pending = []
const test = (name, fn) => {
  pending.push(async () => {
    try { await fn(); console.log(`ok   ${name}`); n++ }
    catch (e) { console.error(`FAIL ${name}\n     ${e.stack}`); process.exitCode = 1 }
  })
}

let t = 0
const sleeps = []
const mkScheduler = ({ tasks = [], runner, pollMs = 1000 } = {}) => {
  t = 0
  sleeps.length = 0
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cron-cut-eng-'))
  const store = new TaskStore(dir)
  for (const task of tasks) store.save({ id: `job_${Math.random().toString(36).slice(2, 8)}`, runCount: 0, lastRunAt: null, lastResult: null, ...task })
  const calls = []
  const s = new Scheduler({
    store,
    runner: runner ?? (async (task) => { calls.push(task.id); return { ok: true, code: 0, durationMs: 1, output: '' } }),
    now: () => t,
    sleep: async (ms) => { sleeps.push(ms); t += ms },
    pollMs,
  })
  return { s, store, calls, dir }
}

test('tick fires due tasks and advances nextRunAt into the future', async () => {
  const { s, store, calls } = mkScheduler({
    tasks: [{ name: '每分钟', cron: '* * * * *', command: 'echo hi', nextRunAt: t - 1000 }],
  })
  const fired = await s.tick()
  assert.equal(fired.length, 1)
  assert.equal(calls.length, 1)
  const task = store.all()[0]
  assert.equal(task.runCount, 1)
  assert.ok(task.lastRunAt != null)
  assert.equal(task.lastResult.ok, true)
  assert.ok(task.nextRunAt > t, `nextRunAt=${task.nextRunAt} 必须推进到未来(t=${t})`)
  // 再 tick:未到期,不重复触发
  const again = await s.tick()
  assert.equal(again.length, 0)
})

test('not-yet-due tasks do not fire', async () => {
  const { s, calls } = mkScheduler({
    tasks: [{ name: '未来', cron: '0 9 * * *', command: 'x', nextRunAt: t + 86_400_000 }],
  })
  const fired = await s.tick()
  assert.equal(fired.length, 0)
  assert.equal(calls.length, 0)
})

test('disabled tasks never fire', async () => {
  const { s, calls } = mkScheduler({
    tasks: [{ name: '停用', cron: '* * * * *', command: 'x', enabled: false, nextRunAt: t - 5000 }],
  })
  const fired = await s.tick()
  assert.equal(fired.length, 0)
  assert.equal(calls.length, 0)
})

test('catch-up: overdue by a week fires ONCE and reschedules from now', async () => {
  const weekAgo = t - 7 * 86_400_000
  const { s, store, calls } = mkScheduler({
    tasks: [{ name: '欠账', cron: '* * * * *', command: 'x', nextRunAt: weekAgo }],
  })
  const fired = await s.tick()
  assert.equal(fired.length, 1, '错过多次只补一次')
  assert.equal(calls.length, 1)
  const task = store.all()[0]
  assert.ok(task.nextRunAt > t, 'nextRunAt 基于 now 推进(防雪崩)')
})

test('failing runner does not remove the task; result recorded', async () => {
  const { s, store } = mkScheduler({
    tasks: [{ name: '会挂', cron: '* * * * *', command: 'x', nextRunAt: t - 1 }],
    runner: async () => ({ ok: false, code: 2, durationMs: 5, output: 'boom' }),
  })
  const fired = await s.tick()
  assert.equal(fired.length, 1)
  const task = store.all()[0]
  assert.equal(task.lastResult.ok, false)
  assert.equal(task.lastResult.code, 2)
  assert.equal(task.runCount, 1)
  assert.ok(task.nextRunAt > t, '失败后仍继续调度')
})

test('runTask fires immediately regardless of schedule', async () => {
  const { s, store, calls } = mkScheduler({
    tasks: [{ name: '手动', cron: '0 9 * * *', command: 'x', nextRunAt: t + 999_999_999 }],
  })
  const { result } = await s.runTask(store.all()[0].id)
  assert.equal(result.ok, true)
  assert.equal(calls.length, 1)
  assert.equal(store.all()[0].runCount, 1)
  assert.equal(store.all()[0].nextRunAt, t + 999_999_999, '手动运行不改排期')
  await assert.rejects(() => s.runTask('ghost'), /不存在/)
})

test('addTask validates cron and computes nextRunAt', async () => {
  const { s, store } = mkScheduler()
  const task = s.addTask({ name: '新任务', cron: '*/5 * * * *', command: 'echo x' })
  assert.ok(task.nextRunAt > t)
  assert.ok(store.get(task.id))
  assert.throws(() => s.addTask({ name: 'bad', cron: '99 * * * *', command: 'x' }), /分钟/)
  assert.throws(() => s.addTask({ name: 'no-cmd', cron: '* * * * *', command: '' }), /command/)
})

test('store round-trip: a fresh Scheduler picks up persisted tasks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cron-cut-store-'))
  const store = new TaskStore(dir)
  store.save({ id: 'persisted', name: 'P', cron: '* * * * *', command: 'x', enabled: true, nextRunAt: t - 1 })
  const s = new Scheduler({ store, now: () => t, sleep: async () => {}, runner: async () => ({ ok: true, code: 0, durationMs: 0, output: '' }) })
  const fired = await s.tick()
  assert.equal(fired.length, 1)
  assert.equal(fired[0].id, 'persisted')
})

test('start/stop drives ticks via injected sleep', async () => {
  let ticks = 0
  const { s } = mkScheduler({
    tasks: [{ name: 'x', cron: '0 9 * * *', command: 'x', nextRunAt: t + 999_999_999 }],
    pollMs: 100,
  })
  const origTick = s.tick.bind(s)
  s.tick = async () => { ticks++; return origTick() }
  const runnerPromise = s.start(100)
  for (let i = 0; i < 100 && ticks < 3; i++) await Promise.resolve()
  s.stop()
  await runnerPromise
  assert.ok(ticks >= 3, `循环至少 3 个 tick(实际 ${ticks})`)
})

test('corrupt tasks.json is backed up, store starts clean', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cron-cut-corrupt-'))
  fs.writeFileSync(path.join(dir, 'tasks.json'), '{broken', 'utf8')
  const store = new TaskStore(dir)
  assert.deepEqual(store.all(), [])
  assert.ok(fs.readdirSync(dir).some((f) => f.includes('.corrupt-')))
})

for (const p of pending) await p()
console.log(`\n${n} passed${process.exitCode ? ', some FAILED' : ', 0 failed'}`)
