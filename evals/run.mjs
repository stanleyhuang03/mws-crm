// 运行代理评测。用法见 evals/README.md 或 node evals/run.mjs --help。
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { check, evalsDir, loadTask, prepare, repo, run, taskIds } from "./lib/tree.mjs";

const HELP = `用法：node evals/run.mjs [选项]

  --task <id>          只跑这道题，可重复。默认全部：${taskIds().join("、")}
  --trials <n>         每题跑几次，默认 1
  --concurrency <n>    同时跑几个，默认 2
  --agents-md <文件>   用这份 AGENTS.md 覆盖起始目录里的，比较不同写法时用
  --agent <命令>       换一个代理。命令经 sh 执行，在作答目录中运行，提示词从标准输入读取
  --model <名称>       传给默认的 claude 命令
  --minutes <n>        每次的时间上限，默认取题目的设置
  --workdir <目录>     作答目录放在这里并保留，默认用系统临时目录、跑完删除
  --dry-run            只准备作答目录并打印将要执行的命令，不启动代理
  --check-only <目录>  只检查一个已有的作答目录，须同时指定一个 --task`;

function options() {
  const { values: o } = parseArgs({
    options: {
      task: { type: "string", multiple: true }, trials: { type: "string", default: "1" }, concurrency: { type: "string", default: "2" },
      "agents-md": { type: "string" }, agent: { type: "string" }, model: { type: "string" }, minutes: { type: "string" },
      workdir: { type: "string" }, "dry-run": { type: "boolean" }, "check-only": { type: "string" }, help: { type: "boolean", short: "h" },
    },
  });
  const count = (name) => {
    if (o[name] === undefined) return undefined;
    const n = Number(o[name]);
    if (!(n > 0) || (name !== "minutes" && !Number.isInteger(n))) throw Error(`--${name} 应为正数`);
    return n;
  };
  const agentsMd = o["agents-md"] && resolve(o["agents-md"]);
  if (agentsMd && !existsSync(agentsMd)) throw Error("找不到文件 " + agentsMd);
  return { ...o, agentsMd, trials: count("trials"), concurrency: count("concurrency"), minutes: count("minutes"), tasks: (o.task ?? taskIds()).map(loadTask) };
}

/** 默认代理。只放行题目列出的命令，改文件限于作答目录；没有放行的操作在非交互模式下会被拒绝。 */
function agentCommand(task, o) {
  if (o.agent) return { command: o.agent, args: [], shell: true };
  return {
    command: "claude",
    args: [
      "-p", "--output-format", "json", "--no-session-persistence",
      "--setting-sources", "project", "--strict-mcp-config", // 不带个人设置和 MCP，结果才可比
      "--permission-mode", "acceptEdits", "--tools", "Read,Edit,Write,Glob,Grep,Bash", "--allowedTools", task.allow.join(","),
      ...(o.model ? ["--model", o.model] : []),
    ],
  };
}

const show = ({ command, args }) => [command, ...args.map((a) => (/^[\w,./-]+$/.test(a) ? a : `'${a}'`))].join(" ");

async function trial(task, n, o, out) {
  const name = `${task.id}/trial${n}`;
  const root = o.workdir ? resolve(o.workdir) : mkdtempSync(join(tmpdir(), "crm-eval-"));
  const dir = o.workdir ? join(root, task.id, "trial" + n) : join(root, "crm");
  try {
    prepare(task, dir, o);
    const agent = agentCommand(task, o);
    if (o["dry-run"]) {
      console.log(`${name}\n  目录：${dir}\n  命令：${show(agent)}`);
      return null;
    }
    const minutes = o.minutes ?? task.minutes;
    const r = await run(agent.command, agent.args, { cwd: dir, input: task.prompt, timeoutMs: minutes * 60_000, shell: agent.shell });
    const log = join(out, task.id, "trial" + n);
    mkdirSync(log, { recursive: true });
    writeFileSync(join(log, "agent.log"), r.stdout + (r.stderr ? "\n--- stderr ---\n" + r.stderr : ""));
    let diff = "";
    try {
      execFileSync("git", ["add", "--all"], { cwd: dir, stdio: "ignore" });
      const [first] = execFileSync("git", ["rev-list", "--max-parents=0", "HEAD"], { cwd: dir, encoding: "utf8" }).split("\n");
      diff = execFileSync("git", ["diff", "--cached", first], { cwd: dir, encoding: "utf8", maxBuffer: 1 << 28 });
    } catch { /* 代理可能删了 .git，不影响检查 */ }
    writeFileSync(join(log, "changes.patch"), diff);

    const result = { task: task.id, trial: n, seconds: r.seconds, ...usage(r.stdout) };
    // 代理没有正常结束（未登录、命令不存在）不算答错，单独统计。
    if (!r.timedOut && r.code !== 0)
      return { ...result, status: "error", reason: "代理未正常结束：" + (r.error ?? result.message ?? (r.stderr || r.stdout).trim().split("\n").at(-1) ?? "").slice(0, 200) };
    if (r.timedOut) return { ...result, status: "fail", reason: `超过 ${minutes} 分钟` };
    const { pass, reason } = await check(task, dir);
    return { ...result, status: pass === null ? "error" : pass ? "pass" : "fail", reason };
  } catch (e) {
    return { task: task.id, trial: n, seconds: 0, status: "error", reason: e.message };
  } finally {
    if (!o.workdir && !o["dry-run"]) rmSync(root, { recursive: true, force: true });
  }
}

/** claude --output-format json 的用量。其他代理没有就留空。 */
function usage(stdout) {
  try {
    const r = JSON.parse(stdout.trim().split("\n").at(-1));
    return { costUsd: r.total_cost_usd, turns: r.num_turns, ...(r.is_error && { message: String(r.result) }) };
  } catch {
    return {};
  }
}

function table(results) {
  const label = { pass: "通过", fail: "未通过", error: "未跑成" };
  const rows = Object.entries(Object.groupBy(results, (r) => r.task)).map(([id, rs]) => {
    const ran = rs.filter((r) => r.status !== "error");
    const seconds = ran.map((r) => r.seconds).sort((a, b) => a - b);
    return `| ${id} | ${ran.filter((r) => r.status === "pass").length} / ${ran.length} | ${rs.length - ran.length} | ${seconds.length ? seconds[Math.floor((seconds.length - 1) / 2)] + " 秒" : "—"} |`;
  });
  const notes = results.filter((r) => r.status !== "pass").map((r) => `- ${r.task} 第 ${r.trial} 次${label[r.status]}：${r.reason}`);
  return ["| 题目 | 通过 / 有效次数 | 未跑成 | 用时中位数 |", "| --- | --- | --- | --- |", ...rows, "", ...notes].join("\n").trim();
}

async function main() {
  if (process.argv.slice(2).some((a) => a === "--help" || a === "-h")) return console.log(HELP);
  const o = options();
  if (o["check-only"]) {
    if (o.task?.length !== 1) throw Error("--check-only 须同时用 --task 指定一道题");
    const { pass, reason } = await check(o.tasks[0], resolve(o["check-only"]));
    console.log(`${o.tasks[0].id}：${pass ? "通过" : pass === null ? reason : "未通过，" + reason}`);
    process.exitCode = pass ? 0 : pass === null ? 2 : 1;
    return;
  }
  const started = new Date().toISOString();
  const out = join(evalsDir, "results", started.replace(/[:.]/g, "-"));
  const queue = o.tasks.flatMap((task) => Array.from({ length: o.trials }, (_, i) => [task, i + 1]));
  const results = [];
  await Promise.all(Array.from({ length: Math.min(o["dry-run"] ? 1 : o.concurrency, queue.length) }, async () => {
    for (let next; (next = queue.shift()); ) {
      const r = await trial(...next, o, out);
      if (!r) continue;
      results.push(r);
      console.error(`${r.task} 第 ${r.trial} 次：${r.status}（${r.seconds} 秒）`);
    }
  }));
  if (o["dry-run"]) {
    for (const r of results) console.error(`${r.task}：${r.reason}`);
    process.exitCode = results.length ? 2 : 0;
    return;
  }
  results.sort((a, b) => a.task.localeCompare(b.task) || a.trial - b.trial);
  mkdirSync(out, { recursive: true });
  const summary = table(results);
  writeFileSync(join(out, "results.json"), JSON.stringify({
    started,
    commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim(),
    node: process.version,
    agent: o.agent ?? "claude",
    model: o.model,
    agentsMd: o.agentsMd && { file: o.agentsMd, sha256: createHash("sha256").update(readFileSync(o.agentsMd)).digest("hex") },
    results,
  }, null, 2) + "\n");
  writeFileSync(join(out, "summary.md"), summary + "\n");
  console.log(`${summary}\n\n结果：${out}`);
  process.exitCode = results.some((r) => r.status === "error") ? 2 : 0;
}

await main().catch((e) => {
  console.error(e.message);
  process.exitCode = 2;
});
