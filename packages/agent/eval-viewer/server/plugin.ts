/**
 * Eval viewer 的数据面走 vite dev 中间件（本地开发工具，dev 模式即产品形态）。
 * 路由分组：runs-api（套件目录、运行工件、人工评审、手动会话）与
 * traces-api（trace 数据集与开放编码标注）。
 *  - /api/events   SSE：fs.watch 工件根，有任何写入即广播——前端借此
 *    在 eval 跑动时自动刷新，不需要手动刷新页面。标注文件的写入不广播：
 *    标注页自己持有草稿，回声刷新只会打断输入。
 * 工件含书文本、读者对话与模型输出，属本地诊断数据——server 只绑 localhost。
 */
import { existsSync, watch } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { Plugin, ViteDevServer } from "vite";
import { sendJson } from "./http";
import { runsApi } from "./runs-api";
import { tracesApi } from "./traces-api";

export interface EvalDataOptions {
  /** Run bundle roots, scanned for runs and watched for live updates. */
  evalRoots: readonly string[];
  /** Trace datasets and annotations.json (`eval:traces` output). */
  tracesRoot: string;
}

export function evalDataPlugin(options: EvalDataOptions): Plugin {
  return {
    name: "readaware-eval-data",
    configureServer(server: ViteDevServer) {
      const sseClients = new Set<import("node:http").ServerResponse>();
      let debounce: ReturnType<typeof setTimeout> | undefined;
      const broadcast = () => {
        clearTimeout(debounce);
        debounce = setTimeout(() => {
          for (const client of sseClients) client.write(`data: changed\n\n`);
        }, 400);
      };
      const tracesRoot = resolve(options.tracesRoot);
      for (const root of options.evalRoots) {
        try {
          if (!existsSync(root)) continue;
          watch(root, { recursive: true }, (_event, filename) => {
            const path = filename ? join(root, filename.toString()) : undefined;
            if (path && !relative(tracesRoot, path).startsWith("..")) return;
            broadcast();
          });
        } catch {
          // watch 失败只是丢直播，不影响静态取数
        }
      }
      const heartbeat = setInterval(() => {
        for (const client of sseClients) client.write(`: ping\n\n`);
      }, 25_000);
      heartbeat.unref?.();

      const runs = runsApi(server, options.evalRoots, broadcast);
      const handlers = [tracesApi(tracesRoot), runs.handle];
      server.httpServer?.once("close", () => {
        clearInterval(heartbeat);
        runs.dispose();
      });

      // Every API request is answered inside this try/catch, so the handler never rejects.
      server.middlewares.use((req, res, next) => {
        void (async () => {
          const url = new URL(req.url ?? "/", "http://localhost");
          if (!url.pathname.startsWith("/api/")) return next();
          try {
            if (url.pathname === "/api/events") {
              res.writeHead(200, {
                "content-type": "text/event-stream",
                "cache-control": "no-cache",
                connection: "keep-alive",
              });
              res.write(`data: connected\n\n`);
              sseClients.add(res);
              req.on("close", () => sseClients.delete(res));
              return;
            }
            for (const handle of handlers) if (await handle(req, res, url)) return;
            sendJson(res, { error: "unknown endpoint" }, 404);
          } catch (error) {
            sendJson(res, { error: String(error) }, 500);
          }
        })();
      });
    },
  };
}
