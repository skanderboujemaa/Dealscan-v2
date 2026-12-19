/**
 * Écrit le SQL des données de départ de la base V1 LOCALE (Best Buy, politique CA V4, comptes fictifs).
 * Ne se connecte à aucune base. Usage : bun scripts/v1/build-local-seed.ts <sortie.sql>
 */
import { readFileSync, writeFileSync } from "node:fs";
import { buildLocalSeedSql, LocalSeedError } from "../../src/lib/v1/local-seed";

const out = process.argv[2];
if (!out) {
  console.error("Usage: bun scripts/v1/build-local-seed.ts <sortie.sql>");
  process.exit(2);
}
try {
  writeFileSync(
    out,
    buildLocalSeedSql(JSON.parse(readFileSync("data/policies/DealScan_CA_V4.json", "utf8"))),
    "utf8",
  );
} catch (e) {
  console.error(e instanceof LocalSeedError ? `Refusé : ${e.message}` : e);
  process.exit(1);
}
