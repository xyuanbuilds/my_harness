# 单机 SQLite（Drizzle + better-sqlite3）

MVP 的 Gateway 只跑一个实例，数据存在单个 SQLite 文件里（WAL 模式），不依赖外部数据库。ORM 选了 Drizzle，没选 Prisma：Drizzle 的 schema 就是 TypeScript 代码，同步驱动 better-sqlite3 也让 Seq 分配和写入能在同一个同步临界区里完成。

## Consequences

- better-sqlite3 有原生构建脚本，必须在 `pnpm-workspace.yaml` 的 `allowBuilds` 里显式批准。
- 单 Turn 互斥和 Seq 分配都依赖进程内状态。要水平扩展 Gateway，就得先把这两件事搬到共享存储上。
