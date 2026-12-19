import { test } from "node:test";
import assert from "node:assert/strict";
import { sampleCohort } from "../server/data/sources/bitable.mjs";
import { assemble } from "../scripts/build.mjs";

test("试样按自然月分组，跨月一天也归入上月，界面不承诺按天计算", async () => {
  const asOf = "2027-01-01";
  assert.equal(sampleCohort("2026-08-31", asOf), undefined);
  assert.equal(sampleCohort("2026-09-01", asOf), 0);
  assert.equal(sampleCohort("2026-12-31", asOf), 3);
  assert.equal(sampleCohort("2027-01-01", asOf), 4);
  const app = await assemble();
  assert.match(app, /前四个月试样转化率/);
  assert.match(app, /本月未转化/);
  assert.doesNotMatch(app, /满期未转化|30\s*天首单转化率|满\s*30\s*天|寄样后\s*30\s*天/);
});
