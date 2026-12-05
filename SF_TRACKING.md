# 顺丰国际物流查询接入说明

`/services/shipping` 页的查询框现已支持顺丰运单号，与原有燕文通道、自有仓储记录共用同一个前端面板和接口 `/api/tracking`。

## 工作原理

```
用户输入单号 → /api/tracking?q=<单号>&phone=<手机号后四位>
   ├─ SF 前缀单号（如 SF1011603494291）→ 顺丰 EXP_RECE_SEARCH_ROUTES
   ├─ 燕文单号 / 尾程单号              → 燕文 /api/tracking
   ├─ 12 位纯数字                      → 先燕文，查不到再用顺丰兜底
   └─ 自有产品编号（CY-...）           → D1 logistics_records
```

- 顺丰官方接口：`POST https://bspgw.sf-express.com/std/service`，`serviceCode=EXP_RECE_SEARCH_ROUTES`，OAuth2 鉴权（token 有效期 2 小时，服务端自动缓存刷新）。
- 香港生产网关：`https://sfapi-hk.sf-express.com/std/service`（设 `SF_ENV=hk`）。
- 沙箱：`SF_ENV=sandbox`（网关与 token 端点自动切换为沙箱地址）。
- 顾客编码与校验码只存在于 Cloudflare Worker 环境变量中，绝不下发浏览器；浏览器只调用本站 `/api/tracking`。
- 轨迹节点按时间升序归一化后交给前端，状态映射到前端统一标签（已揽收 / 运输中 / 派送中 / 已签收 / 异常 / 已退回等），英文 remark 会配中文操作名。

## 需要在 Cloudflare Pages 配置的环境变量

进入 **Cloudflare Pages → cyndi-global-website → Settings → Environment variables**，添加：

| 变量名 | 值 | 说明 |
| --- | --- | --- |
| `SF_PARTNER_ID` | 顺丰顾客编码 / partnerID | 必填，控制台「开发者对接」中创建应用后获得 |
| `SF_CHECKWORD` | 顺丰校验码 / checkWord / secret | 必填，OAuth2 取 token 用；也可用别名 `SF_SECRET` |
| `SF_ENV` | `production` / `hk` / `sandbox` | 可选，默认 `production`（内地网关） |
| `SF_GATEWAY` | 自定义网关完整 URL | 可选，覆盖 `SF_ENV` 的网关地址 |
| `SF_TOKEN_URL` | 自定义 token 端点完整 URL | 可选，覆盖 `SF_ENV` 的 token 地址 |

> 建议只加到 **Production**；如需在预览环境测试可另外加到 Preview。修改环境变量后需要重新部署才会生效。

## 顺丰侧开通条件（容易踩坑）

1. 应用必须关联 `EXP_RECE_SEARCH_ROUTES` 接口并已上线，否则平台返回 `A1004 无对应服务权限`。测试中状态用沙箱地址，已上线状态用生产地址。
2. 按顺丰运单号查询（trackingType=1）默认**仅限月结付款**，且运单绑定的月结卡需与该 partnerID 有关联；否则路由为空。
3. 现结 / 非月结件需要传收寄人手机号后四位：前端「Phone last 4 (for SF, optional)」输入框会自动作为 `checkPhoneNo` 传给顺丰。
4. 顺丰只保留 **3 个月内**运单路由，超期会返回空轨迹。
5. 如果顺丰后台开启了 IP 白名单校验，Cloudflare Workers 出口 IP 不固定，会返回 `A1003 IP 无效`；需在顺丰后台关闭该校验或改为专用出口方案。
6. 限流：单顾客编码单接口 30 次/秒、3000 次/天。当前前端无缓存，请避免高频刷新。

## 验证

```bash
# 未配置凭证时应返回 503 + SF_TRACKING_NOT_CONFIGURED
curl -s -o /dev/null -w '%{http_code}\n' "https://www.cyndiglobal.com/api/tracking?q=SF1011603494291"

# 配置后应返回 JSON（found=true 时含 events 轨迹数组）
curl -s "https://www.cyndiglobal.com/api/tracking?q=<真实顺丰单号>&phone=<后四位>"
```

前端验证：打开 `https://www.cyndiglobal.com/services/shipping`，输入顺丰单号并点击 Track；点击「中文」可切换中英双语。

## 新增 / 改动文件

| 文件 | 说明 |
| --- | --- |
| `functions/_lib/sf.js` | 新增：OAuth2、路由查询、轨迹归一化、单号识别 |
| `functions/api/tracking.js` | 改动：新增顺丰分流与 12 位数字兜底；错误码规范化 |
| `product-showcase/src/services/TrackingPanel.jsx` | 改动：占位提示支持 SF 单号；新增可选手机号后四位 |
| `SF_TRACKING.md` | 本文档 |

推送 main 后 Cloudflare Pages 会自动构建部署；无需手动操作。
