/**
 * Command runner — executes a task's command in a shell, capturing output.
 * Runs async so the scheduler never blocks on long jobs. Zero dependencies.
 */
import { spawn } from 'node:child_process'

/** Returns an async runner(task) → { ok, code, durationMs, output }. */
export function spawnRunner({ outputLimit = 4000, timeoutMs = 3600000, onLog = () => {} } = {}) {
  return (task) => new Promise((resolve) => {
    const started = Date.now()
    let out = ''
    let child
    try {
      child = spawn(task.command, { shell: true, windowsHide: true })
    } catch (e) {
      return resolve({ ok: false, code: null, durationMs: 0, output: e.message })
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
    }, timeoutMs)
    child.stdout?.on('data', (d) => { out += d })
    child.stderr?.on('data', (d) => { out += d })
    child.on('error', (e) => {
      clearTimeout(timer)
      resolve({ ok: false, code: null, durationMs: Date.now() - started, output: e.message.slice(0, outputLimit) })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      onLog(`[cron-cut] "${task.name}" exited ${code} (${Date.now() - started}ms)`)
      resolve({
        ok: code === 0,
        code,
        durationMs: Date.now() - started,
        output: out.slice(0, outputLimit),
      })
    })
  })
}
