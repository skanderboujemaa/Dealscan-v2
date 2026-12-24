// Vérifie la configuration du futur test OCR réel SANS aucun appel réseau. Ne montre jamais la clé.
// Usage (depuis source) : bun scripts/v1/ocr-check.ts   (Bun lit .env.local automatiquement)
import { ocrReadiness } from "../../src/lib/v1/ocr-v1-provider.server";

globalThis.fetch = (() => {
  throw new Error("Vérification OCR : aucun appel réseau autorisé.");
}) as typeof fetch;
const r = ocrReadiness(process.env);
console.log(`Fournisseur OCR : ${r.provider} ; modèle : ${r.model ?? "aucun (simulation)"}`);
if (r.ready)
  console.log(r.provider === "simulated" ? "Lecture simulée : aucun appel externe." : "Prêt.");
else console.log(`${r.code} : ${r.message.fr}`);
process.exit(0);
