# 原站前端交接

本仓库用静态模拟站跑独立验收。个人站点仍通过 Astro 路由加载四个前端资源。维护人需要同步时，在干净的原站克隆中创建短期分支，通过独立 PR 更新资源。团队成员只操作本仓库，不需要原站权限。

## 发布检查

1. 从已验收的 CRM 标签运行 `npm test` 和 `npm run build`。在原站从最新 main 创建分支，例如 `sync/crm-v0.1.1`。若原站 CRM 自基线后有更改，先人工核对差异，不能覆盖。
2. 原站维护人执行 `node scripts/site-sync.mjs /原站临时克隆的绝对路径`。脚本只接受基线完全匹配的工作树，写入以下资源。不会推送、部署或更改身份服务。

| 独立构建产物 | 原站文件 |
| --- | --- |
| dist/crm/app.js | src/crm/browser.txt |
| dist/crm/styles.css | src/crm/styles.css 与 desk.css，按原站边界切分 |
| dist/crm/matches.js | src/crm/catalog/view.js |
| dist/crm/matches.css | src/crm/catalog/view.css |

3. 保留原站 index 模板和 data-view 切换，不复制静态入口和样本。复核变更范围，仅允许上表资源。按原站锁文件安装依赖并构建，执行原站测试。确认加载 /crm/example、按客户读取动态矩阵、只读接口拒绝写入。员工态不可访问时记录为未验证。
4. 用原站分支提交 PR，在描述中放入 CRM 标签、完整提交号、测试结果。原站所有者复核后合并，记录部署标识和回滚目标。下次同步在审核后更新脚本中的源版本指纹，或迁移为引用受审查的版本化资源。严禁跨仓库共享部署令牌。

## v0.2.0 起的接口变化（同步前必读）

- 主数据已从前端移入快照的 `meta`（演示样本见 `demo/masterdata.json`，字段见 `server/types.mjs` 的 `Meta`）。原站的 `/crm/example` 接口必须在快照中返回 `meta`，可选返回 `trends` 和 `signals`。缺少 `meta` 或其必需字段时，工作台抛出「主数据缺失」并拒绝加载（`src/core.js` 的 `useMeta`）。
- `scripts/site-sync.mjs` 中固定的原站资源哈希对应旧基线。下次同步前须重新人工审查原站差异，再更新这些哈希。
