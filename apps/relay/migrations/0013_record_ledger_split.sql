-- 0012 之前，事件正文与检查点也记在 blob_bytes_used（文件账）里。本列标记账号的
-- 两本账是否已拆开：迁移前已有的账号为 0，中继在为它服务第一个请求之前，从存储里
-- 汇总阅读数据前缀（eventbody: / snapshot:）下的字节，用一条带 `record_ledger_split = 0`
-- 条件的 UPDATE 从文件账移到阅读数据账并置 1（src/router.ts splitLedgers）。此后的
-- 新账号建号时即为 1。按存储实况计数而非估算；条件更新保证并发请求只移一次。
ALTER TABLE accounts ADD COLUMN record_ledger_split INTEGER NOT NULL DEFAULT 0;
