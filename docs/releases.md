# 仓库管理与发布手册

下列内容是管理员操作清单。文件随仓库交付，远端权限、保护规则、GitHub Actions 运行和飞书发布状态以各平台实际记录为准。

## 1. 建立协作边界

本项目使用个人账号 `stanleyhuang03` 下的独立私有仓库 `mws-crm`。所有者管理仓库和邀请。Settings → Collaborators → Add people，按核实后的 GitHub 用户名逐人邀请，接受邀请后再测试分支推送和拉取请求。

[个人私有仓库协作者](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/repository-access-and-collaboration/permission-levels-for-a-personal-account-repository)具有写权限。仅看效果的业务人员使用演示地址，不邀请为协作者。未经另行授权，不把个人网站仓库、网站部署和飞书应用管理权限交给开发者。成员离开项目时撤销协作者身份、检查未合并分支，并按公司要求核对本地副本。

部署权限、飞书应用管理员权限、金蝶数据权限单独审批。人员转岗或离职时同步清理这四处权限。

## 2. 保护主分支

1. 在 Settings → Actions → General 允许工作流使用 GitHub 官方的 checkout、setup-node。将默认令牌权限设为只读，关闭工作流创建或批准 PR 的能力。禁止向分支检查提供生产密钥。
2. 首次导入后在 Actions 里运行 CRM checks，确认 `crm-verify` 成功。检查包含 Node.js 24 下的测试、构建、静态入口和已跟踪文件变更检查，不会部署。
3. 在 Settings → Rules → Rulesets 新建分支规则，范围为默认分支 `main`。要求 PR、至少一名其他成员批准、更新后撤销过期批准、解决全部讨论、分支与目标保持最新，并将 GitHub Actions 的 `crm-verify` 设为必需检查。禁止强推和删除。启用规则，避免设置常规绕过人员。
4. 在 Settings → General 启用 Squash merge。若要只允许这一种合并方式，关闭普通合并提交和变基合并。
5. 为 `v*` 建立标签规则，禁止改动或删除已有标签。另建一条限制创建的标签规则，仅指定发布人员可绕过创建限制。当前使用个人仓库，如需指定代码所有者，使用已获写权限的个人用户名。
6. 以普通开发者提交一条文档 PR，核对检查名、批准要求和合并权限。记录验收人、日期和 PR 链接。

若当前私有仓库套餐不支持规则集或分支保护，评审流程只能人工执行。管理员应记录缺口，确认个人套餐与权限后再开放多人写入。参阅 GitHub 的[规则集说明](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets)和[可配置规则](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets)。

## 3. 从提交到版本

- 预发布用 `v0.2.0-rc.1` 一类标签。正式标签用 `v主版本.次版本.修订号`，分别表达不兼容变更、兼容新增和修复。版本号示例不代表已创建的标签。
- 发布从干净的 `main` 提交生成。先更新版本和变更记录，核对构建与测试，再选择此前未使用的版本。以下命令由有权限的发布人在独立的干净克隆中执行。

```sh
set -eu
git switch main
git pull --ff-only
test -z "$(git status --porcelain)"
test "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)"
npm test
npm run build
test -s dist/crm/index.html
test -z "$(git status --porcelain)"
git rev-parse HEAD
```

确认输出的提交号与已通过检查的目标一致。把下方示例标签和提交号替换为已核验的值。

```sh
VERSION=v0.2.0-rc.1
COMMIT=替换为完整提交号
test "$(git rev-parse HEAD)" = "$COMMIT" &&
git tag -a "$VERSION" "$COMMIT" -m "CRM $VERSION" &&
git push origin "refs/tags/$VERSION"
```

在 GitHub Releases 选择刚创建的标签，候选版本勾选预发布。注明涉及的岗位、业务变化、关联 PR、验证结果和已知局限。发布登记至少包含以下项目。

| 版本与提交 | 环境和地址 | 部署记录或产物校验值 | 飞书应用版本与可见范围 | 验收人和时间 | 上一可用部署 |
| --- | --- | --- | --- | --- | --- |
| 待填写 | 待填写 | 待填写 | 待填写 | 待填写 | 待填写 |

## 4. 分开发布

**演示站。** 在隔离的预览地址挂载 `dist/`，从 `/crm/` 打开。检查直接访问、刷新、四个岗位、两条渠道、客户搜索、待办、矩阵和手机布局。确认网络请求只读取模拟数据。由网站维护人审核后，将演示版本发布到指定路径，保留旧部署标识。若原站存在同名动态路由，先在预览环境明确静态文件与服务端路由的优先级，禁止直接覆盖其他页面或员工入口。

**员工应用。** 静态演示产物不具备员工数据访问能力。员工入口先在隔离测试环境完成飞书身份、服务端授权、真实业务接口与审批跳转验收，再对指定人员灰度开放。仓库版本、站点部署记录、飞书后台版本分别登记。单纯网页更新可能保留原应用配置，涉及权限、入口或可见范围的调整按飞书后台要求另行提审。

## 5. 回滚

1. 出现越权或真实数据误公开时先断开受影响的数据入口，按[安全手册](../SECURITY.md)处置。其他重大故障暂停扩大发布范围。
2. 从登记表找出上一份已验收的部署。优先由发布人在托管平台重新启用该部署。没有保留部署时，从对应标签创建独立工作目录，使用该版本的构建说明重建并验证，随后恢复相同路径。
3. 若修改过飞书配置，单独恢复上一可用入口、权限与可见范围，按后台要求重新提交审核。代码回滚不会自动撤销已发起的业务审批。
4. 用授权和未授权测试账号检查入口、数据范围、两条渠道及流程状态。演示站仅核对模拟数据。记录影响时间、恢复部署与验证人。
5. 从最新 `main` 新建 `fix/revert-事项号`，用 `git revert <已合并的单个提交号>` 生成反向提交，经测试和 PR 合并后发新修订版本。保留原标签和发布记录，不强推主分支。
