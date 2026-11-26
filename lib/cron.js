/**
 * 5-field cron parser + nextRun calculator. Zero dependencies.
 *
 * Fields: minute(0-59) hour(0-23) day-of-month(1-31) month(1-12)
 * day-of-week(0-7, 7 = Sunday). Supports star, star-slash-step, ranges
 * (a-b, a-b/n), lists (a,b,c) and the aliases
 * @hourly/@daily/@weekly/@monthly/@yearly.
 *
 * POSIX day semantics: when BOTH day-of-month and day-of-week are restricted,
 * a day matches if EITHER matches; when only one is restricted, that one must
 * match. When neither is restricted every day matches.
 *
 * Time is LOCAL (cron tradition); nextRun uses month/hour jumps to avoid
 * scanning millions of minutes.
 */

const ALIASES = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
  '@yearly': '0 0 1 1 *',
}

const FIELDS = [
  { min: 0, max: 59, name: '分钟' },
  { min: 0, max: 23, name: '小时' },
  { min: 1, max: 31, name: '日' },
  { min: 1, max: 12, name: '月' },
  { min: 0, max: 7, name: '星期' },
]

function parseField(field, min, max, name) {
  const set = new Set()
  for (const part of String(field).split(',')) {
    const [range, stepStr] = part.split('/')
    const step = stepStr != null ? Number(stepStr) : 1
    if (!Number.isInteger(step) || step < 1) throw new Error(`${name} 域步长无效: "${part}"`)
    let lo
    let hi
    if (range === '*') { lo = min; hi = max }
    else if (range.includes('-')) {
      const bits = range.split('-')
      lo = Number(bits[0])
      hi = Number(bits[bits.length - 1])
    } else {
      lo = hi = Number(range)
    }
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < min || hi > max || lo > hi) {
      throw new Error(`${name} 域超出范围 ${min}-${max}: "${part}"`)
    }
    for (let v = lo; v <= hi; v += step) set.add(v)
  }
  return set
}

export function parseCron(expr) {
  let e = String(expr ?? '').trim().toLowerCase()
  e = ALIASES[e] ?? e
  const parts = e.split(/\s+/)
  if (parts.length !== 5) throw new Error(`cron 需要 5 个字段(分 时 日 月 周): "${expr}"`)

  const [min, hour, dom, mon, dow] = parts.map((p, i) => parseField(p, FIELDS[i].min, FIELDS[i].max, FIELDS[i].name))
  // 0 和 7 都是周日 → 7 折叠为 0
  if (dow.has(7)) { dow.delete(7); dow.add(0) }

  const domRestricted = parts[2] !== '*'
  const dowRestricted = parts[4] !== '*'

  const cron = {
    expr: String(expr).trim(),
    minutes: min,
    hours: hour,
    dom: dom,
    mon: mon,
    dow: dow,
    domRestricted,
    dowRestricted,
  }
  cron.match = (ms) => cronMatches(cron, new Date(ms))
  cron.nextRun = (fromMs, opts) => nextRun(cron, fromMs, opts)
  return cron
}

function dayMatches(cron, d) {
  const dom = d.getDate()
  const dow = d.getDay()
  if (cron.domRestricted && cron.dowRestricted) return cron.dom.has(dom) || cron.dow.has(dow)
  if (cron.domRestricted) return cron.dom.has(dom)
  if (cron.dowRestricted) return cron.dow.has(dow)
  return true
}

function cronMatches(cron, d) {
  return cron.minutes.has(d.getMinutes())
    && cron.hours.has(d.getHours())
    && cron.mon.has(d.getMonth() + 1)
    && dayMatches(cron, d)
}

/**
 * Next matching minute strictly AFTER fromMs. Jumps by month/hour/day when a
 * field cannot match, and gives up after `limitYears` (default 3).
 */
export function nextRun(cronOrExpr, fromMs, { limitYears = 3 } = {}) {
  const cron = cronOrExpr.minutes ? cronOrExpr : parseCron(cronOrExpr)
  const limit = fromMs + limitYears * 366 * 24 * 3600 * 1000
  let t = Math.floor(fromMs / 60000) * 60000 + 60000

  while (t <= limit) {
    const d = new Date(t)
    if (!cron.mon.has(d.getMonth() + 1)) {
      t = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime()
      continue
    }
    if (!dayMatches(cron, d)) {
      t = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime()
      continue
    }
    if (!cron.hours.has(d.getHours())) {
      t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime()
      continue
    }
    if (cron.minutes.has(d.getMinutes())) return t
    t += 60000
  }
  throw new Error(`3 年内没有匹配的触发时间: ${cron.expr}`)
}

/** Next N run times after fromMs (exclusive of fromMs itself). */
export function nextRuns(cronOrExpr, fromMs, count = 5) {
  const cron = cronOrExpr.minutes ? cronOrExpr : parseCron(cronOrExpr)
  const out = []
  let t = fromMs
  for (let i = 0; i < count; i++) {
    t = nextRun(cron, t)
    out.push(t)
  }
  return out
}

/** Human description of the schedule. */
export function describeCron(expr) {
  const cron = parseCron(expr)
  const desc = (set, names) => [...set].sort((a, b) => a - b).map((v) => names?.[v] ?? v).join(',')
  if (cron.expr.toLowerCase().startsWith('@')) return `${cron.expr}(= ${cron.expr.replace(/@\w+/, '')}标准 5 字段)`
  const parts = cron.expr.split(/\s+/)
  const aliasNames = { jan: '1月' }
  void aliasNames
  const months = desc(cron.mon, { 1: '1月', 2: '2月', 3: '3月', 4: '4月', 5: '5月', 6: '6月', 7: '7月', 8: '8月', 9: '9月', 10: '10月', 11: '11月', 12: '12月' })
  const dows = desc(cron.dow, { 0: '周日', 1: '周一', 2: '周二', 3: '周三', 4: '周四', 5: '周五', 6: '周六' })
  return `分钟 ${desc(cron.minutes)} · 小时 ${desc(cron.hours)} · 日 ${desc(cron.dom)} · 月 ${months} · 周 ${dows}`
}
