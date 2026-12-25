import { test } from "node:test";
import assert from "node:assert/strict";
import { select, testDependencies } from "../scripts/test-changed.mjs";

const deps = testDependencies();
// 路径用 p() 拼出：写成字面量会让本测试也被算作这些文件的依赖方。
const p = (...parts) => parts.join("/");
const testsFor = (...files) => select(files, deps).tests;

test("依赖图覆盖 import 以外的读取：目录、JSON 和子进程脚本", () => {
  const golden = p("tests", "golden.test.mjs");
  // build.mjs 用目录名和文件名拼出前端路径，不经过 import。
  assert.ok(testsFor(p("src", "views", "today.js")).includes(golden));
  assert.ok(testsFor(p("demo", "masterdata.json")).includes(golden));
  assert.deepEqual(testsFor(p("scripts", "kingdee-check.mjs")), [p("tests", "kingdee-wiring.test.mjs")]);
  assert.ok(!testsFor(p("server", "http.mjs")).includes(golden));
});

test("只改文档不跑测试；无法判断的改动跑全部", () => {
  assert.deepEqual(testsFor("AGENTS.md", p("docs", "deploy.md")), []);
  for (const file of ["package.json", p("server", "deleted.mjs")]) {
    const { tests, unknown } = select(["AGENTS.md", file], deps);
    assert.deepEqual(unknown, [file]);
    assert.equal(tests.length, deps.size);
  }
});
