# sharedao 域名部署

| 域名 | 服务 | 本机端口 |
|------|------|----------|
| `api.sharedao.site` | `platform-api` | 3100 |
| `song.sharedao.site` | `ai-supermarket/song-factory` | 8790 |

## 微信小程序后台（开发 → 开发管理 → 开发设置 → 服务器域名）

- request 合法域名：`https://api.sharedao.site`、`https://song.sharedao.site`
- downloadFile 合法域名：`https://song.sharedao.site`
- AppID：`wxa7ce01371234dd64`（已写入小程序 manifest）
- AppSecret 只放服务器 `.env`，勿提交仓库

## Cloudflare

DNS A/CNAME 已指向 Cloudflare 即可；源站用本目录 nginx 反代，SSL 建议 Full (strict)。

## 源站

```bash
# API
cd saas-platform
# 填好根目录 .env（含 WECHAT_MP_*）后：
docker compose -f docker-compose.yml -f docker-compose.staging.yml up -d --build

# Songs
cd ai-supermarket/song-factory && ./start.sh
```

nginx 示例：`deploy/nginx/api.sharedao.site.conf`；歌曲侧见 `ai-supermarket/deploy/nginx/song.sharedao.site.conf`。
