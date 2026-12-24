// Banc d'essai OCR V1 : rejoue les réponses ENREGISTRÉES (fichiers fictifs de data/ocr-fixtures) et mesure
// le taux de reconnaissance et les jetons par ticket. AUCUN appel réseau : fetch est neutralisé.
// Usage (depuis source) : bun scripts/v1/ocr-bench.ts [dossier]
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ocrFixtureSchema,
  runOcrBench,
  SONNET_PRICE_USD_PER_MTOK,
} from "../../src/lib/v1/ocr-replay";

globalThis.fetch = (() => {
  throw new Error("Banc d'essai OCR : aucun appel réseau autorisé.");
}) as typeof fetch;

const dir = process.argv[2] ?? join(import.meta.dirname, "../../data/ocr-fixtures");
const fixtures = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => ocrFixtureSchema.parse(JSON.parse(readFileSync(join(dir, f), "utf8"))));
const library = JSON.parse(
  readFileSync(join(import.meta.dirname, "../../data/policies/DealScan_CA_V4.json"), "utf8"),
) as {
  policies: { merchant: string }[];
};
// Les 43 enseignes de CA V4 (lecture seule) ; les alias viennent de src/lib/v1/merchant-aliases.ts.
const merchants = library.policies.map((p) => ({
  id: p.merchant,
  name: p.merchant,
  aliases: [] as string[],
}));

const r = runOcrBench(fixtures, merchants);
const pct = (x: number) => `${(x * 100).toFixed(0)} %`;
const mark = (v: boolean | null) => (v === null ? "-" : v ? "ok" : "ÉCHEC");
console.log("Banc d'essai OCR V1 (réponses enregistrées fictives, aucun appel réseau)\n");
console.log(
  "ticket".padEnd(24),
  "lecture".padEnd(15),
  "enseigne date  total SKU   contrôles  file  surveillées  résultat",
);
for (const x of r.rows)
  console.log(
    x.id.padEnd(24),
    x.parse.padEnd(15),
    mark(x.merchantOk).padEnd(8),
    mark(x.dateOk).padEnd(5),
    mark(x.totalOk).padEnd(5),
    mark(x.skusOk).padEnd(5),
    mark(x.checksOk).padEnd(10),
    (x.adminQueue ? "oui" : "-").padEnd(5),
    `${x.watchedLines}/${x.productLines}`.padEnd(12),
    x.pass ? "OK" : "ÉCHEC",
  );
console.log(`\nRésultat : ${r.passed}/${r.total} conformes à l'attendu.`);
console.log(
  `Taux : enseigne ${pct(r.rates.merchant)}, date ${pct(r.rates.date)}, total ${pct(r.rates.total)}, SKU ${pct(r.rates.sku)}, contrôles ${pct(r.rates.checks)}.`,
);
console.log(
  `File admin « À corriger » : ${pct(r.rates.adminQueue)} des tickets (objectif : le plus bas possible ; ces réponses fictives sont volontairement difficiles). Lignes surveillées : ${pct(r.rates.watchedLines)}.`,
);
console.log(
  `Jetons (FICTIFS ici ; réels au futur test) : ${r.tokens.perTicketInput} en entrée et ${r.tokens.perTicketOutput} en sortie par ticket, sur ${r.tokens.tickets} réponses.`,
);
console.log(
  `Coût estimé par ticket au prix Sonnet (${SONNET_PRICE_USD_PER_MTOK.input} $ US / ${SONNET_PRICE_USD_PER_MTOK.output} $ US par million de jetons, à reconfirmer) : ${r.costPerTicketUsd?.toFixed(4) ?? "inconnu"} $ US.`,
);
process.exit(r.passed === r.total ? 0 : 1);
