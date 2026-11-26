/** Cron parser + nextRun tests (deterministic, local-time semantics). */
import assert from 'node:assert/strict'
import { parseCron, nextRun, nextRuns, describeCron } from '../lib/cron.js'

let n = 0
function test(name, fn) {
  try { fn(); console.log(`ok   ${name}`); n++ }
  catch (e) { console.error(`FAIL ${name}\n     ${e.stack}`); process.exitCode = 1 }
}

// 本地时区固定日期构造:new Date(2026, 10, 21, 9, 30) = 2026-11-21 09:30 本地
const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime()

test('parse * fills every slot', () => {
  const c = parseCron('* * * * *')
  assert.equal(c.minutes.size, 60)
  assert.equal(c.hours.size, 24)
  assert.equal(c.dom.size, 31)
  assert.equal(c.mon.size, 12)
  assert.equal(c.dow.size, 7)
})

test('parse */n steps, ranges, lists', () => {
  const c = parseCron('*/15 * * * *')
  assert.deepEqual([...c.minutes].sort((a, b) => a - b), [0, 15, 30, 45])
  const r = parseCron('1-5 * * * *')
  assert.deepEqual([...r.minutes].sort((a, b) => a - b), [1, 2, 3, 4, 5])
  assert.ok(r.hours.has(9), '小时域 * → 全部')
  const l = parseCron('0 9 1,15,25 * *')
  assert.ok(l.dom.has(15) && l.dom.has(1))
})

test('range with step: 10-30/10', () => {
  const c = parseCron('10-30/10 * * * *')
  assert.deepEqual([...c.minutes].sort((a, b) => a - b), [10, 20, 30])
})

test('out-of-range values throw with field names', () => {
  assert.throws(() => parseCron('60 * * * *'), /分钟/)
  assert.throws(() => parseCron('* 24 * * *'), /小时/)
  assert.throws(() => parseCron('* * 32 * *'), /日/)
  assert.throws(() => parseCron('* * * 13 *'), /月/)
  assert.throws(() => parseCron('* * * * 8'), /星期/)
  assert.throws(() => parseCron('0-70 * * * *'), /分钟/)
})

test('wrong field count throws', () => {
  assert.throws(() => parseCron('* * *'), /5 个字段/)
  assert.throws(() => parseCron(''), /5 个字段/)
})

test('aliases expand', () => {
  const d = parseCron('@daily')
  assert.deepEqual([...d.minutes], [0])
  assert.deepEqual([...d.hours], [0])
  const w = parseCron('@weekly')
  assert.ok(w.dow.has(0))
})

test('dow 7 folds into 0 (Sunday)', () => {
  const c = parseCron('0 0 * * 7')
  assert.ok(c.dow.has(0))
  assert.ok(!c.dow.has(7))
})

test('match: weekday hours', () => {
  const c = parseCron('0 9 * * 1-5')
  // 2026-11-21 是周六
  assert.equal(c.match(at(2026, 11, 21, 9, 0)), false)
  // 2026-11-20 是周五
  assert.equal(c.match(at(2026, 11, 20, 9, 0)), true)
  assert.equal(c.match(at(2026, 11, 20, 10, 0)), false)
})

test('dom+dow both restricted → OR (POSIX)', () => {
  const c = parseCron('0 0 13 * 5') // 13 号 或 周五
  // 2026-11-13 是周五 → dom 命中
  assert.equal(c.match(at(2026, 11, 13, 0, 0)), true)
  // 2026-11-09 是周一,dom 不中 → false
  assert.equal(c.match(at(2026, 11, 9, 0, 0)), false)
  // 2026-11-20 是周五 → dow 命中
  assert.equal(c.match(at(2026, 11, 20, 0, 0)), true)
})

test('only dom restricted → AND (day must match)', () => {
  const c = parseCron('0 0 1 * *') // 每月 1 号
  assert.equal(c.match(at(2026, 12, 1, 0, 0)), true)
  assert.equal(c.match(at(2026, 12, 8, 0, 0)), false)
})

test('nextRun: same minute excluded, next matching minute returned', () => {
  const c = parseCron('* * * * *')
  const from = at(2026, 11, 21, 9, 30)
  assert.equal(nextRun(c, from), from + 60000)
})

test('nextRun across days: 0 9 * * 1-5 from Friday 10:00 → Monday 09:00', () => {
  const c = parseCron('0 9 * * 1-5')
  // 2026-11-20 周五 10:00(已过 9 点)→ 下一个触发是周一 2026-11-23 09:00
  assert.equal(nextRun(c, at(2026, 11, 20, 10, 0)), at(2026, 11, 23, 9, 0))
})

test('nextRun crosses month boundary: 0 0 1 * *', () => {
  const c = parseCron('0 0 1 * *')
  assert.equal(nextRun(c, at(2026, 11, 30, 12, 0)), at(2026, 12, 1, 0, 0))
  // 跨年
  assert.equal(nextRun(c, at(2026, 12, 31, 12, 0)), at(2027, 1, 1, 0, 0))
})

test('nextRun same-day earlier hour', () => {
  const c = parseCron('30 8 * * *')
  assert.equal(nextRun(c, at(2026, 11, 21, 6, 0)), at(2026, 11, 21, 8, 30))
})

test('nextRuns returns ascending list of N times', () => {
  const c = parseCron('*/15 * * * *')
  const runs = nextRuns(c, at(2026, 11, 21, 9, 0), 4)
  assert.equal(runs.length, 4)
  assert.equal(runs[0], at(2026, 11, 21, 9, 15))
  assert.equal(runs[1], at(2026, 11, 21, 9, 30))
  for (let i = 1; i < runs.length; i++) assert.ok(runs[i] > runs[i - 1])
})

test('nextRun respects the last-minute-of-day edge (23:59 → next day 00:00)', () => {
  const c = parseCron('0 0 * * *')
  assert.equal(nextRun(c, at(2026, 11, 21, 23, 59)), at(2026, 11, 22, 0, 0))
})

test('describeCron renders Chinese field names', () => {
  assert.match(describeCron('0 9 * * 1-5'), /分钟 0/)
  assert.match(describeCron('0 9 * * 1-5'), /周一/)
})

console.log(`\n${n} passed${process.exitCode ? ', some FAILED' : ', 0 failed'}`)
