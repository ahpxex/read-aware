# 书籍文件的存放位置

读者可以在“设置 → 数据与同步 → 存储”里把书籍原文件放到别的文件夹，例如另一块磁盘。搬走的
只有书籍原文件（`bookfile:` blob）：数据库、封面、字体、插件和可重建的正文缓存始终留在应用数据
目录，因为它们小、要随时可读，而 SQLite 不能放在随时会断开的盘上。

位置是**本机状态**：不写事件、不同步，完整恢复保留目标设备自己的位置（`PreserveDevice`），清空
数据也保留它。手机端没有这一项。

## 规则与代码

规则在 [`book_storage.rs`](../../crates/store/src/storage/book_storage.rs)，桌面端和 `ra` 共用；
搬移线程、命令和事件在桌面壳的 [`book_storage.rs`](../../apps/desktop/src-tauri/src/book_storage.rs)；
界面是 [`BookStorageRow.tsx`](../../apps/web/src/features/settings/sections/BookStorageRow.tsx)。

| 表 | 内容 |
| --- | --- |
| `book_roots` | 选过的文件夹：标识与当前路径 |
| `book_placements` | 哪个 blob 在哪个文件夹；没有记录就是在数据目录 |
| `book_storage` | 当前位置，是否暂停搬移 |
| `book_leftovers` | 已搬走、等待删除的旧文件 |

- `blob_objects.storage_uri` 仍是逻辑名 `blobs/<文件>`，不含绝对路径。读书籍文件一律经过
  `get_blob_record_inner` 或 `blob_place`，不能自己拼 `data_dir/blobs`。
- ReadAware 在所选文件夹里建 `ReadAware Books`，并写入标记文件 `.readaware-books.json`。文件夹
  是否可用看标记里的标识，不看路径是否存在：同一盘符换了另一块盘不会被误认。盘换了路径时，再选
  一次那个文件夹即可认回，不复制。
- 新导入和同步下载的书直接写进当前位置。

## 搬移

选好位置后，后台线程逐本搬移，读者可以照常看书，也可以暂停。每本书先复制（同一卷上用硬链接）、
核对 SHA-256、落盘，再在一个事务里改登记，旧文件过一段宽限期后才删除，这样正在读它的窗口不受
影响。任何一步中断，书仍从登记的位置打开，下次启动接着搬。开始前检查目标的可用空间。

备份和恢复进行时搬移会让开（`hold_book_files`）。

## 文件夹不在时

盘没连接时书架、笔记和进度照常；打开书会得到 `library/book-storage-unavailable`，不会当成“文件
丢失”。新书也不能导入，不会悄悄落回系统盘。同步上传留在队列里等待，元数据补全保持未完成，盘回来
后继续。确定找不回时，可以选“不再寻找”：这些书变成“文件不在本机”，之后可从同步或重新导入补回，
文件夹里的东西不动。

读过的书在最后一次使用 10 秒后关闭文件（`book_files.rs`），所以读完可以正常弹出硬盘；页面还要内容时
会重新打开，盘断开又回来后也不会拿着失效的句柄。

| 错误码 | 含义 |
| --- | --- |
| `library/book-storage-unavailable` | 文件夹现在访问不到 |
| `library/book-storage-invalid` | 不能用作存放位置（例如在数据目录里） |
| `library/book-storage-full` | 目标空间不足 |

## 与完整备份的关系

导出时书籍文件从所在位置直接写进归档，不先复制到系统盘。恢复仍先在系统盘的数据目录里准备归档
内容，提交后再由搬移线程送到所选文件夹，所以恢复几十 GB 的书库时，系统盘需要临时有数倍于书库
的空间。

## 验收

`apps/desktop/e2e/book-storage.e2e.ts` 在真实应用里走完：选位置、搬移、打开、导入、`ra` 导出、
盘断开后重启、换路径认回、搬回数据目录。存储规则的失败与中断情形由 `book_storage_tests.rs` 覆盖。跨盘的复制在同一块盘上不会
发生（那时只是硬链接），所以 `book_storage_volume_tests.rs` 和 e2e 都借用第二块盘：macOS 挂一个小的
ExFAT 映像（能写满、能拔掉、能正常弹出），Linux 用 `/dev/shm`，Windows 用另一个盘符。
