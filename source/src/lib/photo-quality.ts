// Aide à la photo (scanner) : détection simple d'une image trop petite ou trop sombre, SANS dépendance
// (canvas du navigateur). C'est un conseil : l'envoi reste possible, rien n'est bloqué ni deviné.

/** Côté court minimal (pixels) d'une photo de ticket lisible ; à recalibrer sur de vrais tickets. */
export const PHOTO_MIN_SHORT_SIDE = 500;
/** Luminance moyenne minimale (0 à 255) ; en dessous, la photo est jugée trop sombre. */
export const PHOTO_MIN_MEAN_LUMA = 60;
const SAMPLE = 64;

export type PhotoMeasure = { width: number; height: number; meanLuma: number };
export type PhotoQuality = "ok" | "too_small" | "too_dark";

export function assessPhoto(m: PhotoMeasure): PhotoQuality {
  if (!(m.width > 0 && m.height > 0)) return "ok"; // mesure impossible : aucun conseil plutôt qu'un faux
  if (Math.min(m.width, m.height) < PHOTO_MIN_SHORT_SIDE) return "too_small";
  if (m.meanLuma < PHOTO_MIN_MEAN_LUMA) return "too_dark";
  return "ok";
}

/** Luminance moyenne (BT.709) de pixels RGBA. */
export function meanLuma(rgba: ArrayLike<number>): number {
  let sum = 0;
  let n = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    sum += 0.2126 * rgba[i]! + 0.7152 * rgba[i + 1]! + 0.0722 * rgba[i + 2]!;
    n++;
  }
  return n ? sum / n : 0;
}

/** Mesure dans le navigateur ; null si impossible (format, navigateur ancien) : alors aucun conseil. */
export async function measurePhoto(file: Blob): Promise<PhotoMeasure | null> {
  try {
    if (typeof createImageBitmap !== "function" || typeof document === "undefined") return null;
    const bmp = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = SAMPLE;
    canvas.height = SAMPLE;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bmp, 0, 0, SAMPLE, SAMPLE);
    const m = {
      width: bmp.width,
      height: bmp.height,
      meanLuma: meanLuma(ctx.getImageData(0, 0, SAMPLE, SAMPLE).data),
    };
    bmp.close();
    return m;
  } catch {
    return null;
  }
}
