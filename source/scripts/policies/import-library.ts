/**
 * Prints the SQL that imports a policy library (e.g. data/policies/DealScan_CA_V4.json).
 * It never connects to a database: review the output, then apply it to a disposable
 * database only, e.g. `psql -v ON_ERROR_STOP=1 -f out.sql <disposable-db>`.
 *
 * Usage: bun scripts/policies/import-library.ts <library.json> [--report] [--out <file.sql>]
 * --out writes UTF-8 (Windows PowerShell 5.1 would write UTF-16 with `>`).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { planPolicyImport, policyImportSql, PolicyImportError } from "../../src/lib/policy-import";

const args = process.argv.slice(2);
const file = args[0];
const flag = args.includes("--report") ? "--report" : undefined;
const outIndex = args.indexOf("--out");
const out = outIndex > 0 ? args[outIndex + 1] : undefined;
if (!file || file.startsWith("--") || (outIndex > 0 && !out)) {
  console.error(
    "Usage: bun scripts/policies/import-library.ts <library.json> [--report] [--out <file.sql>]",
  );
  process.exit(2);
}
try {
  const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
  const plan = planPolicyImport(raw);
  if (flag === "--report") console.log(JSON.stringify(plan.report, null, 2));
  else if (out) writeFileSync(out, policyImportSql(raw, plan), "utf8");
  else process.stdout.write(policyImportSql(raw, plan));
} catch (e) {
  console.error(
    e instanceof PolicyImportError || e instanceof SyntaxError ? `Import refusé : ${e.message}` : e,
  );
  process.exit(1);
}
