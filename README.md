# L4D2 创意工坊 API

Left 4 Dead 2（AppID `550`）创意工坊后端，兼容 `LytVpk.Avalonia` / `LaoYutang/lytvpk` 自定义 API 协议。支持 **Cloudflare Workers** 和 **Node.js** 部署。

## 部署：Cloudflare Workers

```bash
npm install
npx wrangler login
npx wrangler secret put STEAM_API_KEY
npx wrangler deploy
```

## 部署：云服务器（Node.js 20+）

```bash
git clone <repo-url> /opt/l4d2-workshop-api
cd /opt/l4d2-workshop-api
npm ci
npm run build
npm prune --omit=dev
STEAM_API_KEY=你的Key PORT=8787 node dist/entry-node.js
```

更新：

```bash
cd /opt/l4d2-workshop-api && git pull && npm ci && npm run build
```

## 使用

把部署后的地址（如 `https://your-worker.workers.dev` 或 `https://api.example.com`）填进客户端的自定义 API 基础地址即可。

验证：

```bash
curl https://your-api-url/health
```

## 本地开发

```bash
npm install
npm run dev:node     # Node.js
npm run dev:worker   # Cloudflare Workers
```

## 环境变量

Steam Web API Key 申请：<https://steamcommunity.com/dev/apikey>

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `STEAM_API_KEY` | - | `/list`、`/detail` 必需，缺失返回 `503` |
| `APP_ID` | `550` | 游戏 AppID |
| `PAGE_SIZE` | `20` | 每页条数（`1..50`） |
| `CACHE_TTL_LIST` | `120` | 列表缓存秒数 |
| `CACHE_TTL_DETAIL` | `300` | 详情缓存秒数 |
| `CORS_ORIGIN` | `*` | CORS 来源 |
| `PORT` | `8787` | Node.js 监听端口 |
| `REQUEST_TIMEOUT_MS` | `10000` | 请求 Steam 超时（毫秒） |
| `IP_POOL_JSON` | - | 自定义 CDN IP 池 JSON |
| `PARSE_FALLBACK_URL` | - | 可选，直链缺失时的回退解析 URL |

示例见 [.env.example](.env.example)。

## 协议

本项目采用 [GNU AGPL-3.0](LICENSE) 开源协议。
