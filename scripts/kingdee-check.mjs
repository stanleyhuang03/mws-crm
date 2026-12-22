// No flags = offline. --account checks only the authenticated account.
// --sample checks one row per mapping. --live reconciles both configured sources.
// Never print RPC response bodies.
import {
  clientFromEnv,
  readKingdeeMapping,
  sampleKingdee,
  withKingdee,
  withSession,
} from "../server/kingdee/source.mjs";
import { CRM_FORMS, KingdeeError } from "../server/kingdee/client.mjs";
import { createFeishuClient } from "../server/feishu/client.mjs";
import {
  createBitableSource,
  readMapping,
} from "../server/data/sources/bitable.mjs";
import { assemble } from "../server/data/service.mjs";

const env = process.env;
const args = process.argv.slice(2);
const emit = (value) => console.log(JSON.stringify(value));

function requireKeys(keys) {
  const missing = keys.filter((k) => !env[k]);
  if (missing.length) {
    console.error(JSON.stringify({ missing }));
    throw Error("missing_credentials");
  }
}

async function check() {
  if (
    args.length > 1 ||
    (args.length &&
      !["--account", "--schema", "--sample", "--live"].includes(args[0]))
  )
    throw Error("invalid_arguments");
  if (args[0] === "--account") {
    requireKeys(["KINGDEE_EXPECTED_DATA_CENTER_NAME"]);
    const result = await withSession(clientFromEnv(env), (c) =>
      c.verifyAccount(),
    );
    emit({ stage: "account", verified: result.verified });
    return;
  }
  if (args[0] === "--schema") {
    const counts = await withSession(clientFromEnv(env), async (client) => {
      await client.verifyAccount();
      await client.currentOrganization();
      const counts = {};
      for (const form of CRM_FORMS)
        counts[form] = (await client.describe(form)).length;
      return counts;
    });
    emit({ stage: "schema", organizationResolved: true, counts });
    return;
  }

  if (!env.CRM_KINGDEE_MAPPING) throw Error("missing_mapping");
  if (args[0] === "--sample") {
    const result = await sampleKingdee(env);
    emit({ stage: "sample", ...result });
    if (!result.verified) process.exitCode = 1;
    return;
  }
  const map = await readKingdeeMapping(env.CRM_KINGDEE_MAPPING);
  const enabled = ["customers", "products", "shipments"].filter(
    (k) => map[k]?.enabled,
  );
  emit({ stage: "mapping", enabled });
  if (args[0] !== "--live") return;

  requireKeys(["FEISHU_APP_ID", "FEISHU_APP_SECRET", "CRM_BITABLE_MAPPING"]);
  const feishu = createFeishuClient({
    appId: env.FEISHU_APP_ID,
    appSecret: env.FEISHU_APP_SECRET,
    apiBase: "https://open.feishu.cn",
    accountsBase: "https://accounts.feishu.cn",
  });
  const base = createBitableSource({
    feishu,
    mapping: await readMapping(env.CRM_BITABLE_MAPPING, {
      externalShipments: map.shipments?.enabled === true,
    }),
    asOf: env.CRM_AS_OF || undefined,
  });
  const raw = await (await withKingdee(base, env)).load();
  const { report } = assemble(raw);
  emit({
    stage: "reconciliation",
    kingdee: raw.stats.kingdee,
    excluded: Object.fromEntries(
      Object.entries(report.counts).map(([k, v]) => [k, v.excluded]),
    ),
    fatal: report.fatal,
    errors: report.errors.length,
  });
  if (report.fatal || report.errors.length) process.exitCode = 1;
}

try {
  await check();
} catch (error) {
  const reason = [
    "invalid_arguments",
    "missing_mapping",
    "missing_credentials",
  ].includes(error.message)
    ? error.message
    : error instanceof KingdeeError
      ? error.code
      : "source_error";
  const stage = args[0] === "--sample" ? "sample" : undefined;
  console.error(JSON.stringify({ stage, ok: false, reason }));
  process.exitCode = 1;
}
