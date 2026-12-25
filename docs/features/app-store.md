# App Store 版（iPhone 和 iPad）

App Store 版和其他平台用同一套代码，只有下面几处因审核规则而不同。Mac 不上 App Store，仍从官网下载。

## 套餐

- 三个付费套餐在 iPhone 和 iPad 上只经 App Store 购买，其他平台经 Stripe。渠道由
  [purchase-channel.ts](../../apps/web/src/platform/purchase-channel.ts) 决定，产品 id 和协议在
  [sync-plans.ts](../../packages/core/src/sync-plans.ts)。产品 id 在 App Store Connect 里删掉后也不能再用。
- 购买时把 ReadAware 账号 id 作为 `appAccountToken` 交给苹果。应用把苹果签名的交易送到中继
  （[app-store-delivery.ts](../../apps/web/src/platform/sync/app-store-delivery.ts)），中继自己验证签名和证书链
  （[app-store.ts](../../apps/relay/src/app-store.ts)），收下之后应用才向 StoreKit 确认完成。中继连不上时交易留着，
  下次同步成功后再送。中继拒绝的交易报 `app-store/unconfirmed`，不会说套餐已生效。
- 续订、到期和退款由苹果通知中继：`POST /v1/billing/app-store/notifications`。
- 一份订阅只归一个 ReadAware 账号。账号删除后订阅记录留下，但不再指向任何人，新账号可以认领；删除账号不会取消
  App Store 订阅，界面会提醒去 Apple 账户里取消。
- App Store 套餐和 Stripe 套餐分开记，生效的是两者中较高的一档。套餐在哪里买，就在哪里管理（`planSource`）。

## 登录

Apple、Google 和 GitHub 登录都在系统自己的登录面板里完成，不离开应用；Apple 排在最前。中继保存苹果签发的
refresh token，只用于删除账号时撤销授权（[apple-identity.ts](../../apps/relay/src/apple-identity.ts)）。

## AI 授权

第一次向某个 AI 服务发送文本之前，应用说明发给谁、发什么、是否经过 ReadAware，并征得同意
（[ai-consent.ts](../../apps/web/src/features/ai/lib/ai-consent.ts)）。同意按服务保存在本机，换服务会再问。没有同意时
`getAgentRuntime` 不给出运行时，后台任务也就不会发送任何内容。

## 插件市场

举报、下架名单和插件链接在所有平台都有，规则见
[Plugin System](../plugins/plugin-system.md#reports-withdrawals-and-links)。

## 验证

- `bun run --filter @read-aware/desktop test:e2e:ios` 里的 `ios/app-store.e2e.ts` 在模拟器上走一遍 AI 授权、登录方式、
  套餐和举报。价格来自 `e2e/ios/plans.storekit`，由 StoreKit 的本地测试会话提供。
- 本地测试会话的交易不是苹果签的，中继会拒绝，所以“付款后套餐生效”只能用 TestFlight 的沙盒账号验证。

## 上线前的配置

| 在哪里 | 要做什么 |
| --- | --- |
| 中继数据库 | 先执行迁移 `0014_app_store_subscriptions.sql`，再部署 |
| 中继密钥 | `APPLE_SIGN_IN_KEY_ID`、`APPLE_SIGN_IN_KEY`；没有它们时应用里的 Apple 登录回 501，网页登录 `/v1/auth/oauth/apple/start` 回 404 |
| App Store Connect | 一个订阅组、三个按月订阅，服务器通知地址指向中继 |
| App Store 页面 | 文案、截图和审核说明在 [`marketing/app-store`](../../marketing/app-store/README.md)，用其中的 `connect.ts` 写入；年龄分级 13+，声明含第三方内容（Open Library、RSS、词典），手动发布 |
| App Store Connect 网页 | 付费协议（含银行和税务）、欧盟交易商身份、App 隐私问卷、审核联系人，接口里没有或只能由账号持有人填写 |
| Apple 开发者后台 | App ID 打开 Sign in with Apple 和 Associated Domains；网页登录用的 Services ID；登记发信域名，否则隐藏邮箱的读者收不到登录邮件 |
| 官网 | `/.well-known/apple-app-site-association` 随官网发布 |
