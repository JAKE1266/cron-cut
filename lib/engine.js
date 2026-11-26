/**
 * Scheduler — fires tasks when their cron schedule is due. Time and the
 * executor are injectable, so tests are deterministic and instant.
 *
 * catch-up semantics: when a task's nextRunAt is FAR in the past (daemon was
 * down), it fires ONCE and the next run is scheduled from NOW — no avalanche
 * of missed runs.
 */
import { parseCron, nextRun } from './cron.js'

export class Scheduler {
  constructor({ store, runner = null, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pollMs = 1000, onFire = () => {} } = {}) {
    this.store = store
    this.runner = runner ?? (async () => ({ ok: true, code: 0, durationMs: 0, output: '' }))
    this.now = now
    this.sleep = sleep
    this.pollMs = pollMs
    this.onFire = onFire
    this.running = false
    this.cronCache = new Map() // expr → parsed
  }

  /** Parse (and cache) a cron expression. */
  cron(expr) {
    let c = this.cronCache.get(expr)
    if (!c) { c = parseCron(expr); this.cronCache.set(expr, c) }
    return c
  }

  /** Create/validate a task and persist it with a computed nextRunAt. */
  addTask({ name, cron, command, enabled = true }, nowMs = this.now()) {
    const parsed = this.cron(cron) // throws on bad expr
    const task = {
      id: `job_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      name: String(name ?? '').trim() || cron,
      cron: String(cron).trim(),
      command: String(command ?? '').trim(),
      enabled: enabled !== false,
      nextRunAt: nextRun(parsed, nowMs),
      lastRunAt: null,
      lastResult: null,
      runCount: 0,
      createdAt: nowMs,
    }
    if (!task.command) throw new Error('任务缺少 command')
    this.store.save(task)
    return task
  }

  /**
   * One scheduling pass: fire every due enabled task exactly once, then push
   * nextRunAt past now. Returns the fired tasks.
   */
  async tick() {
    const t = this.now()
    const fired = []
    for (const task of this.store.all()) {
      if (task.enabled === false) continue // undefined/true → enabled
      if (!(task.nextRunAt != null && t >= task.nextRunAt)) continue
      this.onFire({ type: 'fire', task })
      const result = await this.runner(task)
      task.lastRunAt = t
      task.lastResult = result
      task.runCount = (task.runCount ?? 0) + 1
      // Catch-up guard: schedule from NOW, not from the overdue nextRunAt.
      task.nextRunAt = nextRun(this.cron(task.cron), t)
      this.store.save(task)
      fired.push(task)
    }
    return fired
  }

  /** Fire one task immediately (manual run): bypasses the schedule. */
  async runTask(taskId) {
    const task = this.store.get(taskId)
    if (!task) throw new Error(`任务不存在: ${taskId}`)
    this.onFire({ type: 'manual', task })
    const result = await this.runner(task)
    task.lastRunAt = this.now()
    task.lastResult = result
    task.runCount = (task.runCount ?? 0) + 1
    this.store.save(task)
    return { task, result }
  }

  async start(pollMs = this.pollMs) {
    if (this.running) return
    this.running = true
    while (this.running) {
      try { await this.tick() } catch (e) { this.onFire({ type: 'tick-error', error: e.message }) }
      await this.sleep(pollMs)
    }
  }

  stop() { this.running = false }

  /** UI snapshot: tasks sorted by next run. */
  snapshot() {
    return [...this.store.all()]
      .sort((a, b) => (a.nextRunAt ?? 0) - (b.nextRunAt ?? 0))
      .map((t) => ({ ...t }))
  }
}
