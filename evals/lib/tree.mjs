// 导出题目的起始目录：不含原仓库历史，只有一个新提交，答案无法从 git log 中读到。
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { delimiter, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const evalsDir = fileURLToPath(new URL("..", import.meta.url));
export const repo = resolve(evalsDir, "..");
const tasksDir = join(evalsDir, "tasks");

// 测试数量和行为随 Node 版本变化，与仓库 engines、CI 保持一致。
if (Number(process.versions.node.split(".")[0]) < 24) {
  console.error(`需要 Node 24 或更高版本，当前是 ${process.version}`);
  process.exit(2);
}

export const taskIds = () => readdirSync(tasksDir).filter((id) => existsSync(join(tasksDir, id, "task.json"))).sort();

export function loadTask(id) {
  if (!taskIds().includes(id)) throw Error(`没有题目 ${id}。可选：${taskIds().join("、")}`);
  const dir = join(tasksDir, id);
  const task = JSON.parse(readFileSync(join(dir, "task.json"), "utf8"));
  if (task.id !== id) throw Error(`${id}/task.json 的 id 与目录名不一致`);
  return { ...task, dir, prompt: readFileSync(join(dir, "prompt.md"), "utf8").trim() };
}

const git = (cwd, args, opts = {}) => execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28, ...opts });

/** 浅克隆或只有 main 的克隆里可能没有起始提交，先按哈希补取，不行再按 PR 编号。 */
export function ensureCommit({ commit, ref }) {
  const has = () => { try { git(repo, ["cat-file", "-e", commit + "^{commit}"]); return true; } catch { return false; } };
  if (has()) return;
  for (const want of [commit, ref].filter(Boolean)) {
    try { git(repo, ["fetch", "--quiet", "--no-tags", "origin", want]); } catch { /* 下面统一报错 */ }
    if (has()) return;
  }
  throw Error(`缺少提交 ${commit.slice(0, 7)}。请联网后执行：git fetch origin ${ref ?? commit}`);
}

/** 把某个提交的文件铺到空目录，不建仓库。 */
export function exportTree(source, dir) {
  ensureCommit(source);
  mkdirSync(dir, { recursive: true });
  if (readdirSync(dir).length) throw Error("目标目录不为空：" + dir);
  execFileSync("tar", ["-x", "-C", dir], { input: git(repo, ["archive", "--format=tar", source.commit]) });
}

/** 起始目录 = 起始提交 + 题目的 setup/ + 可选的 AGENTS.md，再建一个只有一次提交的新仓库。 */
export function prepare(task, dir, { agentsMd } = {}) {
  exportTree(task.start, dir);
  if (existsSync(join(task.dir, "setup"))) cpSync(join(task.dir, "setup"), dir, { recursive: true });
  if (agentsMd) cpSync(agentsMd, join(dir, "AGENTS.md"));
  const env = cleanEnv(dir);
  git(dir, ["init", "--quiet", "--initial-branch=main"], { env });
  git(dir, ["add", "--all"], { env });
  git(dir, ["-c", "user.name=eval", "-c", "user.email=eval@example.invalid", "-c", "commit.gpgsign=false", "commit", "--quiet", "--no-verify", "-m", "起始版本"], { env });
}

/** 子进程环境：去掉会指回原仓库或影响测试的变量，登录和代理变量保留。 */
// 作答的代理和它写的代码都在这个环境里运行：凡是名字像凭据的变量一律不传。
// 代理自身的登录变量（ANTHROPIC_、CLAUDE_ 开头）除外，否则它无法启动。
const SECRET = /^(?!ANTHROPIC_|CLAUDE_).*(SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|PRIVATE|API_?KEY|ACCESS_?KEY|COOKIE)|^(AWS|GH|GITHUB|AZURE|GOOGLE|GCP|OPENAI|NPM|SSH)_/i;
export function cleanEnv(cwd) {
  const env = { ...process.env, PWD: cwd };
  for (const k of Object.keys(env))
    if (/^(npm_|GIT_|CRM_|FEISHU_|KINGDEE_|NODE_TEST)/i.test(k) || ["INIT_CWD", "OLDPWD", "NODE_OPTIONS", "UPDATE_GOLDEN", "CLAUDECODE"].includes(k) || SECRET.test(k)) delete env[k];
  const outside = (p) => p && p !== repo && !p.startsWith(repo + sep);
  // 与运行器同一个 Node，避免机器上的旧版本混入。
  env.PATH = [dirname(process.execPath), ...(env.PATH ?? "").split(delimiter).filter(outside)].join(delimiter);
  return env;
}

/** 运行命令并合并输出；超时结束整个进程组。 */
export function run(command, args, { cwd, input = "", timeoutMs, shell = false }) {
  return new Promise((done) => {
    const started = Date.now();
    const child = spawn(command, args, { cwd, env: cleanEnv(cwd), shell, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "", timedOut = false;
    child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
    const stop = () => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* 已退出 */ } };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    const finish = (code, error) => {
      clearTimeout(timer);
      done({ code, error, timedOut, stdout, stderr, seconds: Math.round((Date.now() - started) / 100) / 10 });
    };
    child.on("error", (e) => finish(null, e.message));
    // 主进程退出后收走后台子进程，再等管道读完；脱离进程组的子进程最多等 2 秒。
    child.on("exit", (code) => { stop(); setTimeout(() => finish(code), 2000).unref(); });
    child.on("close", (code) => finish(code));
    child.stdin.on("error", () => {}); // 对方可能不读提示词
    child.stdin.end(input);
  });
}

/** 运行题目的检查。返回 {pass, reason}；检查程序自身出错时 pass 为 null。 */
export async function check(task, dir, timeoutMs = 600_000) {
  if (!existsSync(join(dir, "package.json"))) return { pass: null, reason: "不是作答目录：" + dir };
  const r = await run(process.execPath, [join(task.dir, "check.mjs"), dir], { cwd: dir, timeoutMs });
  if (r.timedOut) return { pass: false, reason: "检查超时" };
  try {
    const { pass, reason } = JSON.parse(r.stdout.trim().split("\n").at(-1));
    if (typeof pass === "boolean") return { pass, reason };
  } catch { /* 落到下面 */ }
  return { pass: null, reason: "检查程序出错：" + (r.stderr.trim().split("\n").at(-1) || "退出码 " + r.code) };
}
