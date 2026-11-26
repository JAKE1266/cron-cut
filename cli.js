#!/usr/bin/env node
/**
 * cron-cut CLI — zero-dependency scheduled task runner.
 *
 *   cron-cut daemon  [--jobs FILE] [--poll MS]   启动调度器(阻塞,Ctrl+C 退出)
 *   cron-cut list    [--jobs FILE]               任务列表
 *   cron-cut add --name N --cron "EXPR" --cmd "CMD" [--jobs FILE]
 *   cron-cut remove <id> [--jobs FILE]
 *   cron-cut run <id> [--jobs FILE]               立即执行一次
 *   cron-cut next "<cron>"                        显示接下来 5 次触发时间
 *
 * 默认任务文件:./data/jobs.json
 */
import fs from 'node:fs'
import path from 'node:path'
import { parseCron, nextRuns, describeCron } from './lib/cron.js'
import { TaskStore } from './lib/store.js'
import { Scheduler } from './lib/engine.js'
import { spawnRunner } from './lib/runner.js'

function usage() {
  return [
    'cron-cut — 零依赖定时任务面板',
    '',
    '用法:',
    '  cron-cut daemon  [--jobs FILE] [--poll MS]      启动调度器',
    '  cron-cut list    [--jobs FILE]                  任务列表',
    '  cron-cut add --name N --cron "EXPR" --cmd "CMD" [--jobs FILE]',
    '  cron-cut remove <id>    [--jobs FILE]',
    '  cron-cut run <id>       [--jobs FILE]           立即执行一次',
    '  cron-cut next "<cron>"                          接下来 5 次触发时间',
    '',
    '默认任务文件:./data/jobs.json',
  ].join('\n')
}

function parseArgv(argv) {
  const pos = []
  const opts = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const key = a.slice(2)
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith('--')) { opts[key] = next; i++ }
      else opts[key] = true
    } else pos.push(a)
  }
  return { pos, opts }
}

const fmtTime = (ms) => (ms == null ? '—' : new Date(ms).toLocaleString('zh-CN', { hour12: false }))
const pad = (s, n) => (String(s).length >= n ? String(s) : String(s).padEnd(n))

export async function main(argv = process.argv.slice(2)) {
  const { pos, opts } = parseArgv(argv)
  const cmd = pos[0]
  if (!cmd || cmd === 'help' || opts.help) { console.log(usage()); return 0 }

  const jobsFile = path.resolve(opts.jobs ?? path.join('data', 'jobs.json'))
  const store = new TaskStore(path.dirname(jobsFile), { file: path.basename(jobsFile) })
  const runner = spawnRunner({ onLog: (m) => console.log(m) })

  switch (cmd) {
    case 'daemon': {
      const s = new Scheduler({ store, runner, pollMs: Number(opts.poll) || 1000, onFire: (e) => {
        if (e.type === 'fire') console.log(`[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ▶ 触发 "${e.task.name}"`)
        if (e.type === 'tick-error') console.error(`[tick-error] ${e.error}`)
      } })
      console.log(`cron-cut daemon 启动 · 任务 ${store.all().length} 个 · jobs 文件 ${jobsFile}`)
      console.log('Ctrl+C 退出')
      await s.start(Number(opts.poll) || 1000)
      return 0
    }
    case 'list': {
      const tasks = store.all()
      if (!tasks.length) { console.log('(没有任务,用 add 添加)'); return 0 }
      console.log(`${pad('ID', 22)} ${pad('名称', 14)} ${pad('CRON', 14)} 状态      上次运行            下次运行`)
      for (const t of tasks) {
        const state = t.enabled === false ? '停用' : t.lastResult ? (t.lastResult.ok ? '✓' : `✗ code=${t.lastResult.code}`) : '待运行'
        console.log(`${pad(t.id, 22)} ${pad(t.name, 14)} ${pad(t.cron, 14)} ${pad(state, 9)} ${fmtTime(t.lastRunAt)}  ${fmtTime(t.nextRunAt)}`)
      }
      return 0
    }
    case 'add': {
      const task = new Scheduler({ store }).addTask({
        name: opts.name,
        cron: opts.cron,
        command: opts.cmd,
        enabled: true,
      })
      console.log(`已添加 ${task.id}`)
      console.log(`  名称: ${task.name}`)
      console.log(`  cron: ${task.cron}(${describeCron(task.cron)})`)
      console.log(`  命令: ${task.command}`)
      console.log(`  下次: ${fmtTime(task.nextRunAt)}`)
      return 0
    }
    case 'remove': {
      const ok = store.remove(pos[1])
      console.log(ok ? `已删除 ${pos[1]}` : `任务不存在: ${pos[1]}`)
      return ok ? 0 : 1
    }
    case 'run': {
      const s = new Scheduler({ store, runner })
      const { result } = await s.runTask(pos[1])
      console.log(`执行完成:${result.ok ? '✓' : `✗ code=${result.code}`}(${result.durationMs}ms)`)
      if (result.output) console.log(result.output)
      return result.ok ? 0 : 1
    }
    case 'next': {
      const runs = nextRuns(next(pos[1]), Date.now(), 5)
      runs.forEach((ms, i) => console.log(`${i + 1}. ${fmtTime(ms)}`))
      return 0
    }
    default:
      throw new Error(`未知命令: ${cmd}\n\n${usage()}`)
  }
}

function next(expr) {
  try { return parseCron(expr) } catch (e) { throw new Error(`cron 无效: ${e.message}`) }
}

if (process.argv[1] && process.argv[1].endsWith('cli.js')) {
  main().then(
    (code) => { process.exitCode = code },
    (e) => { console.error(`错误: ${e.message}`); process.exitCode = 1 },
  )
}
