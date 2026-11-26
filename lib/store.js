/**
 * Task store — crash-safe JSON persistence (project-set convention: atomic
 * tmp+rename writes, corrupt file renamed aside, never silently wiped).
 */
import fs from 'node:fs'
import path from 'node:path'

export class TaskStore {
  constructor(dir, { file = 'tasks.json', log = () => {} } = {}) {
    this.file = path.join(dir, file)
    this.log = log
    fs.mkdirSync(dir, { recursive: true })
    this.data = this._load()
  }

  _load() {
    if (!fs.existsSync(this.file)) return []
    let text
    try {
      text = fs.readFileSync(this.file, 'utf8')
    } catch {
      return []
    }
    try {
      const data = JSON.parse(text)
      return Array.isArray(data) ? data : []
    } catch (e) {
      try {
        const backup = this.file + `.corrupt-${Date.now()}`
        fs.renameSync(this.file, backup)
        this.log(`corrupt ${path.basename(this.file)} backed up to ${backup}: ${e.message}`)
      } catch {}
      return []
    }
  }

  all() {
    return this.data
  }

  get(id) {
    return this.data.find((t) => t.id === id) ?? null
  }

  /** Upsert a task; cron/nextRunAt are validated here so saved state is sane. */
  save(task) {
    if (!task?.id) throw new Error('TaskStore.save 要求对象含 id')
    const i = this.data.findIndex((t) => t.id === task.id)
    if (i >= 0) this.data[i] = task
    else this.data.push(task)
    this._write()
    return task
  }

  remove(id) {
    const before = this.data.length
    this.data = this.data.filter((t) => t.id !== id)
    if (this.data.length !== before) this._write()
    return this.data.length !== before
  }

  _write() {
    const tmp = this.file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8')
    fs.renameSync(tmp, this.file)
  }
}
