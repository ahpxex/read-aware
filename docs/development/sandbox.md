# 沙箱：多开互不干扰的 ReadAware

`bun run sandbox` 在本机启动任意多个 ReadAware 实例。每个实例有自己的数据目录、设置、
webview 存储和设备身份，与已安装的 ReadAware、`bun run dev` 以及其他实例都不共用任何东西。
一个沙箱是一组设备，加上只属于它们的同步 relay、可以弄坏的网络、假的模型服务和假的 WebDAV 服务器。
可以同时开多个沙箱。

它由 [端到端测试](e2e-testing.md) 的部件拼成：同一个隔离构建（`com.readaware.app.e2e`）、同一个
`LocalRelay`、故障代理、假模型和假 WebDAV。区别是沙箱一直开着、数据会留下、由命令行随时操作，
而测试用完即删。

## 上手

```sh
bun run sandbox up laptop phone          # 构建，启动 relay 和两台设备
bun run sandbox import laptop ~/书/*.epub # 给一台设备加书
bun run sandbox connect laptop phone     # 两台登录同一个账号，开始同步
bun run sandbox show phone               # 把它的窗口带到前面（macOS）
bun run sandbox down                     # 全部退出，数据留着，下次 up 接着用
bun run sandbox rm                       # 连同数据一起删掉
```

窗口出现在其他窗口后面，不抢焦点，也没有 Dock 图标。`status` 列出所有地址、账号、进程和数据目录。
命令默认作用于名为 `default` 的沙箱，`--in <名字>` 指定另一个。完整命令见 `bun run sandbox --help`。

## 能操控什么

| 对象 | 命令 | 作用 |
| --- | --- | --- |
| 设备 | `start` `stop` `restart` `crash` `forget` | `crash` 直接杀进程（SIGKILL），等于断电；`forget` 删掉这台设备 |
| 一台设备的网络 | `net phone offline` / `online` | 只断这一台，其他设备照常 |
| | `net phone status 503 --path /v1/events --times 3` | 接下来 3 个匹配的请求由代理回 503 |
| | `net phone lose-response` | 服务器已处理，回应丢失；另有 `reset`、`truncate`、`delay <ms>` |
| | `net phone chaos 0.2 --seed 7` | 每个请求有 20% 的概率遇到随机故障，同一个 seed 结果相同 |
| | `net phone log` / `clear` | 最近的请求和它们遇到的事 / 恢复干净的网络 |
| relay | `relay halt` / `resume` | 服务器整个消失再回来，存的数据不丢 |
| WebDAV | `connect phone --to webdav`，`net webdav …`，`webdav down` | 所有设备共用一条 WebDAV 网络；内容在内存里，`down` 之后清空 |
| 模型 | `connect laptop --to model`，`model reply <文字>`、`tool <名字> <json>`、`fail 429` | 决定下一个提问得到的回答；`model log` 显示请求有多大，以及工具返回了多少、花了多久 |
| 界面 | `ui laptop snapshot`、`ui laptop click …` | 经 Understudy 操作界面 |
| 书库 | `ra laptop books list` | 对这台设备的书库运行 `ra` |

`connect` 按真实用户的步骤点界面，所以设备要用英文界面（默认就是）；`--locale zh-CN` 的设备请手动登录，
账号和密码在 `status` 里，登录链接由本地 relay 直接填进对话框，不发邮件。

## 大书库

```sh
bun run sandbox --in big up shelf --no-relay --optimized
bun run sandbox --in big import shelf --books 10000
```

量速度要用 `--optimized`：默认的 e2e 构建没有优化，读一次 1 万本书的书库要 1.2 秒，优化后 0.3 秒，拿前者的
数字会误判。沙箱记得自己用哪种构建，`--no-optimized` 换回去；换之前先 `down`。

`--books` 当场生成互不相同的 EPUB：中英文书名、作者、主题、系列、封面和正文，同样的参数得到同样的书。
`--kilobytes` 是每本的正文量，`--megabytes` 加上不可压缩的数据模拟扫描版。生成的文件缓存在
`.sandbox/.books`，所有沙箱共用。

## 数据在哪里

沙箱都在仓库根目录的 `.sandbox/` 下（git 忽略），环境变量 `READAWARE_SANDBOX_ROOT` 可以换地方：

- `sandbox.json`：设备、端口和账号状态。端口固定，应用里存着的地址下次仍然有效。
- `host.log`、`host.json`：常驻进程的日志和地址。它结束时，它启动的一切都随之结束。
- `profiles/`：每台设备的主目录和 `app.log`。每次启动换一个新目录，把上一次的主目录移进去。
- `relay/`：relay 的数据库、邮箱和文件。

代码在 `apps/desktop/sandbox`：`cli.ts` 是命令行，`host.ts` 是常驻进程，`books.ts` 生成书库。
`e2e/sandbox.e2e.ts` 验证设备之间的隔离，以及崩溃和重启之后数据与登录都还在。
