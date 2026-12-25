// node:test 报告器：通过的测试不输出，只留失败详情、stderr 和汇总。
// 不用内置 dot：测试文件加载失败（如 import 写错）时，它不显示原因。
import { Readable } from "node:stream";
import { spec } from "node:test/reporters";

const SUMMARY = /^(tests|pass|fail|cancelled|duration_ms) /;
async function* relevant(source) {
  for await (const event of source)
    if (
      event.type === "test:fail" ||
      event.type === "test:stderr" ||
      (event.type === "test:diagnostic" && event.data.nesting === 0 && SUMMARY.test(event.data.message))
    )
      yield event;
}
export default async function* quiet(source) {
  yield* Readable.from(relevant(source)).compose(new spec());
}
