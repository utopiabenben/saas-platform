# 最小上线清单（Staging → Prod）

## 架构要点

- **中台** `saas-platform/platform-api`：身份、订阅、权益、支付、事件 Inbox
- **业务应用** `ai-supermarket/ai-smart-english`：Tenant App；事件经 **Vite BFF** 签名，密钥不下发浏览器
- **支付**：默认 `PAYMENT_PROVIDER=sandbox`；微信为 stub，配好商户号后再切 `wechat`

## Staging 启动

```bash
# 1) 基础设施 + API
cd saas-platform
cp platform-api/.env.example platform-api/.env   # 改 JWT_SECRET
docker compose -f docker-compose.yml -f docker-compose.staging.yml up -d --build

# 2) 种子数据（租户 / 应用凭证 / 套餐）
docker compose -f docker-compose.staging.yml exec api npx prisma db seed

# 3) 英语 App（本机或另一台）
cd ../ai-supermarket/ai-smart-english
cp .env.example .env.local
# 填写 PLATFORM_*（见 seed 输出）与 VITE_PLATFORM_*
# 服务端密钥勿加 VITE_ 前缀：
#   PLATFORM_API_URL / PLATFORM_TENANT_ID / PLATFORM_CLIENT_ID
#   PLATFORM_WEBHOOK_SECRET / PLATFORM_TENANT_APP_ID
npm run dev
```

## 上线前检查

- [ ] `JWT_SECRET` / `PLATFORM_WEBHOOK_SECRET` / DB 密码非默认值
- [ ] CORS 仅允许业务域；浏览器无 `CLIENT_SECRET`
- [ ] `GET /api/platform/health` 显示 `hasWebhookSecret: true`
- [ ] 登录 → 权益拉取 → `VITE_PLATFORM_GATE_STRICT=true` 时无权益路由被拦截
- [ ] `POST /billing/checkout` → sandbox complete → 订阅与 entitlement 生效
- [ ] `POST /internal/events` 无签名或错误签名被拒（生产）
- [ ] Postgres / Redis 有备份与监控
- [ ] 真实支付：配 `WECHAT_MCH_ID` + `WECHAT_WEBHOOK_SECRET`，`PAYMENT_PROVIDER=wechat`
- [x] 小程序 AppID `wxa7ce01371234dd64`（Secret 仅在服务器 `.env`）
- [x] 域名：`api.sharedao.site`、`song.sharedao.site`
- [ ] 微信后台配置 request/downloadFile 合法域名（上述两个 HTTPS）
- [ ] Cloudflare 源站反代已指向 platform-api / song-factory（见 `deploy/`）
- [ ] `WECHAT_MP_DEV_OPENID=false`，真实 code2session 可用
- [ ] 歌曲：`song-factory` 已导入 songs-01-30，`GET https://song.sharedao.site/api/songs` ≥ 30
- [ ] 微信开发者工具导入 `ai-smart-english-mp/dist/build/mp-weixin` 冒烟通过

## 关键别说明

| 能力 | Staging | Production |
|------|---------|------------|
| 支付 | sandbox 自动完成 | 微信/支付宝正式 SDK |
| 事件签名 | 建议开启 | 必须开启 |
| 权益挡门 | 可 `GATE_STRICT=false` 联调 | `true` |
| HTTPS / 域名 | 可选 | 必须 |
