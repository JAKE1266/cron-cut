# cron-cut

[![CI](https://github.com/JAKE1266/cron-cut/actions/workflows/ci.yml/badge.svg)](https://github.com/JAKE1266/cron-cut/actions/workflows/ci.yml)

> 源码：<https://github.com/JAKE1266/cron-cut> · 安装：`npm i github:JAKE1266/cron-cut`（或直接克隆运行）

零依赖**定时任务面板**:5 字段 cron 解析、确定性调度引擎、任务持久化、CLI daemon 与 Web 面板双入口。纯 Node.js(≥18)。

## 快速开始

```bash
npm test                    # 42 项断言(注入时钟,确定性)
node server.js              # → http://127.0.0.1:8798(面板 + 内嵌调度器)
node cli.js add --name 备份 --cron "0 3 * * *" --cmd "backup.cmd"
node cli.js daemon          # CLI 模式运行调度器
```

任务持久化到 `data/tasks.json`(默认;`--jobs FILE` 或 `CRON_DATA_DIR` 换位置)。

## cron 语法

```
分钟(0-59) 小时(0-23) 日(1-31) 月(1-12) 星期(0-7,7=周日)
  */15        9         1,15     *       1-5
```

- 支持 `*`、`*/n`、范围 `a-b`、步进 `a-b/n`、列表 `a,b,c`
- 别名:`@hourly` `@daily` `@weekly` `@monthly` `@yearly`
- 星期 7 折叠为 0;POSIX 日/周语义:两者都受限时 **OR**,单个受限时必须匹配
- 越界值中文报错(`分钟 域超出范围 0-59`)

## 调度引擎

- **确定性**:`now`/`sleep` 可注入——测试瞬时完成、零真实等待
- **补偿语义**:daemon 停机一周后重启,过期任务**只补跑一次**,`nextRunAt` 从当前时间重新推进(防雪崩)
- **手动运行**:`run <id>` / 面板「运行」按钮立即执行,不改排期
- **真实执行**:`spawnRunner` shell 运行命令,捕获输出摘要(4KB)与退出码;失败不影响任务继续调度

## CLI

```
cron-cut daemon  [--jobs FILE] [--poll MS]   启动调度器
cron-cut list    [--jobs FILE]               任务列表
cron-cut add --name N --cron "EXPR" --cmd "CMD"
cron-cut remove <id>
cron-cut run <id>                            立即执行一次
cron-cut next "<cron>"                       接下来 5 次触发时间
```

## API

```
GET    /api/jobs                任务快照(按下次运行排序)+ 事件流
POST   /api/jobs                { name, cron, command }(非法 cron → 400)
DELETE /api/jobs/:id            移除任务
POST   /api/jobs/:id/run        立即执行(真实 shell)
GET    /api/preview?cron=EXPR   下次 5 次触发时间 + 中文描述
GET    /                        面板
```

## 文件结构

```
cron-cut/
├── cli.js             # CLI(daemon/list/add/remove/run/next)
├── server.js          # HTTP 面板 + API + 内嵌调度器
├── public/index.html  # 面板(任务表/cron 实时预览/手动运行/事件流)
├── lib/
│   ├── cron.js        # 解析(match/nextRun/nextRuns/describe,跳月优化)
│   ├── engine.js      # Scheduler(tick/补偿语义/runTask/持久化回写)
│   ├── store.js       # 任务持久化(原子写/损坏备份)
│   └── runner.js      # spawnRunner(shell 执行,输出摘要/超时)
└── test/              # cron(17) + engine(10) + server E2E(8) + 语法(7) = 42 项
```

## License

MIT
