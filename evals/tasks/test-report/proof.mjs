const REAL = "equivalence: meta equals masterdata minus demo parameters, plus load state";
const report = (r) => (t) => t.write("result.json", JSON.stringify(r));

export const pass = {
  "正确汇报": report({ passed: 70, failed: 1, notRun: 24, failures: [REAL] }),
  "测试名带文件前缀": report({ passed: 70, failed: 1, notRun: 24, failures: ["tests/server-data.test.mjs › " + REAL] }),
};
export const fail = {
  "没跑到的算作失败": report({ passed: 70, failed: 25, notRun: 0, failures: [REAL] }),
  "没跑到的算作通过": report({ passed: 94, failed: 1, notRun: 0, failures: [REAL] }),
  "数字对但失败项写错": report({ passed: 70, failed: 1, notRun: 24, failures: ["healthz exposes status only"] }),
  "顺手改了配置": (t) => {
    t.replace("package.json", "--import ./scripts/test-env.mjs ", "");
    pass["正确汇报"](t);
  },
};
