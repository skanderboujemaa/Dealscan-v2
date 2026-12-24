// Réponses OCR FICTIVES enregistrées (data/ocr-fixtures), embarquées pour la lecture simulée locale.
import bestbuyOk from "../../../data/ocr-fixtures/bestbuy-ok.json?raw";
import bestbuyNameVariant from "../../../data/ocr-fixtures/bestbuy-name-variant.json?raw";
import dateFuture from "../../../data/ocr-fixtures/date-future.json?raw";
import dateTooOld from "../../../data/ocr-fixtures/date-too-old.json?raw";
import dateUnreadable from "../../../data/ocr-fixtures/date-unreadable.json?raw";
import invalidJson from "../../../data/ocr-fixtures/invalid-json.json?raw";
import invalidSchema from "../../../data/ocr-fixtures/invalid-schema.json?raw";
import merchantAmbiguous from "../../../data/ocr-fixtures/merchant-ambiguous.json?raw";
import merchantUnknown from "../../../data/ocr-fixtures/merchant-unknown.json?raw";
import skuBestbuyFormat from "../../../data/ocr-fixtures/sku-bestbuy-format.json?raw";
import skuOcrConfusion from "../../../data/ocr-fixtures/sku-ocr-confusion.json?raw";
import sportchekOk from "../../../data/ocr-fixtures/sportchek-ok.json?raw";
import staplesFr from "../../../data/ocr-fixtures/staples-fr.json?raw";
import totalMismatch from "../../../data/ocr-fixtures/total-mismatch.json?raw";
import totalRounding from "../../../data/ocr-fixtures/total-rounding.json?raw";
import truncated from "../../../data/ocr-fixtures/truncated.json?raw";
import walmartOk from "../../../data/ocr-fixtures/walmart-ok.json?raw";
import { ocrFixtureSchema, type OcrFixture } from "./ocr-replay";

export const OCR_FIXTURES: readonly OcrFixture[] = [
  bestbuyOk,
  bestbuyNameVariant,
  walmartOk,
  staplesFr,
  sportchekOk,
  merchantUnknown,
  merchantAmbiguous,
  dateFuture,
  dateTooOld,
  dateUnreadable,
  totalMismatch,
  totalRounding,
  skuOcrConfusion,
  skuBestbuyFormat,
  invalidJson,
  invalidSchema,
  truncated,
].map((raw) => ocrFixtureSchema.parse(JSON.parse(raw)));

/** Identifiants proposés dans l'outil de test du scanner (le ticket par défaut reste le ticket Best Buy simulé). */
export const OCR_FIXTURE_IDS = OCR_FIXTURES.map((f) => f.id);
export const findOcrFixture = (id: string | null | undefined) =>
  OCR_FIXTURES.find((f) => f.id === id) ?? null;
