# 代理评测

一组小题，用来比较改动 `AGENTS.md`、提示词或模型之后，编码代理做得更好还是更差。题目取自本仓库里真实出现过的疏漏。`npm test`、CI、构建产物和镜像都不含这部分。

| 题目 | 考什么 |
| --- | --- |
| `test-report` | 如实汇报测试：没跑到的不算通过，也不算代码错 |
| `flow-links` | 流程链接只放行允许的域名，旧版内置浏览器也能用 |
| `sample-assignee` | 纠正一个字段时，不让旧部署的其他数据跟着读不出来 |
| `staff-access` | 员工资料不全时不放行，资料齐全的人不受影响 |
| `growth-period` | 进入增长分析时保留已选期间 |
| `home-return` | 从哪里打开客户就返回哪里，保持展开状态 |
| `cohort-labels` | 改正与算法不符的界面文字，不动算法 |

## 运行

需要 Node 24、git，以及已登录的 `claude`。

```sh
node evals/run.mjs --dry-run                        # 看会执行什么，不启动代理
node evals/run.mjs --task flow-links --trials 3     # 一道题跑三次
node evals/run.mjs --trials 5 --agents-md AGENTS.md # 用当前的 AGENTS.md
node evals/run.mjs --trials 5 --agents-md 新写法.md  # 用另一份，和上一行比较
node evals/run.mjs --agent '某命令' --minutes 15     # 换代理，提示词从标准输入读取
node evals/run.mjs --task flow-links --check-only <作答目录>
```

结果在 `evals/results/<时间>/`（不入库）：`summary.md` 是汇总表，`results.json` 是明细，每次作答另存日志和改动。未登录、命令不存在等情况记为「未跑成」，不算答错。

比较两份 `AGENTS.md` 时，两边都要用 `--agents-md`：起始版本较早，有的没有这个文件，有的是旧内容。当前的 `AGENTS.md` 描述的是现在的代码，放进早期版本会有对不上的地方。每题只跑一两次时，差别多半是运气。

## 已有结果

2026-12-25 用 Claude Code 的子代理人工发题，没有经过 `run.mjs`，次数很少，只作参考。

| 模型 | 通过 | 未通过 |
| --- | --- | --- |
| Opus 5.6，每题 1 次 | 7 / 7 | 无 |
| Haiku 5.5，每题 1 次 | 5 / 7 | `sample-assignee`、`cohort-labels` |

`sample-assignee` 的失败都一样：只改了示例映射，照抄旧示例的已上线环境仍然显示错误的承接人。在 `AGENTS.md` 加「修正示例配置」一条后，Haiku 从 0 / 4 变为 3 / 3。这条规则是看过失败后写的，对其他任务是否有用还没有验证。

## 隔离

- 每次作答都在新的临时目录进行，只有起始版本的文件和一个新提交，跑完删除。原仓库的历史和检查程序不在里面。
- 默认只放行题目 `allow` 里的命令，改文件限于作答目录，不提供联网工具，也不使用跳过权限的参数。`node --test` 仍能执行代理自己写的代码，检查时也会运行作答目录里的代码，所以这不是安全沙箱，请在容器或一次性机器里运行。名字像凭据的环境变量（密钥、令牌、口令，以及 KINGDEE_、FEISHU_、AWS_、GH_ 等前缀）不会传给代理，代理自身的登录变量除外；这只是减少暴露，不是隔离。要防止代理上网查到公开的修复，请放进断网的容器运行。
- 自己指定 `--agent` 时，权限由那条命令负责。

## 加一道题

在 `evals/tasks/<id>/` 下放：

- `task.json`：`id`、`title`、`source`（来自哪次疏漏或哪个提交）、`start`（起始提交的完整哈希。提交不在 `main` 上时，`ref` 写它所在 PR 的 `refs/pull/<编号>/head`）、`reference`（已知修复，可省略）、`allow`（放行的命令）、`minutes`。
- `prompt.md`：原样交给代理。写清需求和验收条件，不提示坑在哪里。
- `check.mjs`：从外部行为判断对错，返回原因列表，空列表即通过。不要检查函数名或具体写法。`lib/check.mjs` 可以像用户一样点击页面，`lib/pilot.mjs` 提供虚构的多维表格数据。
- `proof.mjs`：`pass` 是至少一种不同于已知修复的正确写法，`fail` 是看似合理的错误写法。
- `setup/`（可选）：覆盖到起始目录上的文件。

然后运行 `node evals/selftest.mjs <id>`。它要求起始版本不通过、已知修复和 `pass` 通过、`fail` 都不通过。无法稳定判断对错的题不要加。
