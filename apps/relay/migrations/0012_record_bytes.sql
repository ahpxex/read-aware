-- 两本账：blob_bytes_used 只记文件（书籍原文件、封面、字体），对应套餐的存储额度；
-- record_bytes_used 记以 blob 形式存放的阅读数据（超过一条记录的事件正文
-- `eventbody:`、发布的投影检查点 `snapshot:`），对应 maxAccountRecordBytes 这条
-- 合理使用上限。哪本账由键前缀决定（packages/core sync.ts `syncBlobLedger`）。
-- 迁移前的账号把阅读数据也记在 blob_bytes_used 里，由下一条迁移的拆账标记处理。
ALTER TABLE accounts ADD COLUMN record_bytes_used INTEGER NOT NULL DEFAULT 0;
