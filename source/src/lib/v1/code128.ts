// Code 128 (jeu B) en SVG, sans dépendance. Sert seulement aux coupons FICTIFS de la simulation : le vrai format de
// coupon sera choisi avec l'enseigne. Aucun hasard : un même texte donne toujours le même code-barres.

/** Largeurs barre/espace des 107 symboles (0 à 105, puis 106 = arrêt), norme Code 128. */
export const CODE128_PATTERNS = [
  "212222",
  "222122",
  "222221",
  "121223",
  "121322",
  "131222",
  "122213",
  "122312",
  "132212",
  "221213",
  "221312",
  "231212",
  "112232",
  "122132",
  "122231",
  "113222",
  "123122",
  "123221",
  "223211",
  "221132",
  "221231",
  "213212",
  "223112",
  "312131",
  "311222",
  "321122",
  "321221",
  "312212",
  "322112",
  "322211",
  "212123",
  "212321",
  "232121",
  "111323",
  "131123",
  "131321",
  "112313",
  "132113",
  "132311",
  "211313",
  "231113",
  "231311",
  "112133",
  "112331",
  "132131",
  "113123",
  "113321",
  "133121",
  "313121",
  "211331",
  "231131",
  "213113",
  "213311",
  "213131",
  "311123",
  "311321",
  "331121",
  "312113",
  "312311",
  "332111",
  "314111",
  "221411",
  "431111",
  "111224",
  "111422",
  "121124",
  "121421",
  "141122",
  "141221",
  "112214",
  "112412",
  "122114",
  "122411",
  "142112",
  "142211",
  "241211",
  "221114",
  "413111",
  "241112",
  "134111",
  "111242",
  "121142",
  "121241",
  "114212",
  "124112",
  "124211",
  "411212",
  "421112",
  "421211",
  "212141",
  "214121",
  "412121",
  "111143",
  "111341",
  "131141",
  "114113",
  "114311",
  "411113",
  "411311",
  "113141",
  "114131",
  "311141",
  "411131",
  "211412",
  "211214",
  "211232",
  "2331112",
] as const;

const START_B = 104;
const STOP = 106;
export const CODE128_QUIET_MODULES = 10;

export class Code128Error extends Error {}

/** Valeurs des symboles : départ B, données, somme de contrôle (modulo 103), arrêt. */
export function code128Values(text: string): number[] {
  if (!text.length || text.length > 48) throw new Code128Error("length");
  const data = [...text].map((ch) => {
    const c = ch.charCodeAt(0);
    if (c < 32 || c > 126) throw new Code128Error("character");
    return c - 32;
  });
  const check = data.reduce((sum, v, i) => sum + v * (i + 1), START_B) % 103;
  return [START_B, ...data, check, STOP];
}

/** Modules du code-barres (true = barre), zone de silence comprise de chaque côté. */
export function code128Modules(text: string): boolean[] {
  const out: boolean[] = Array<boolean>(CODE128_QUIET_MODULES).fill(false);
  for (const v of code128Values(text)) {
    const widths = CODE128_PATTERNS[v]!;
    [...widths].forEach((w, i) => {
      for (let k = 0; k < Number(w); k++) out.push(i % 2 === 0);
    });
  }
  for (let k = 0; k < CODE128_QUIET_MODULES; k++) out.push(false);
  return out;
}

/** Barres regroupées en rectangles {x, w} (en modules), pour un SVG compact. */
export function code128Bars(text: string): { x: number; w: number }[] {
  const m = code128Modules(text);
  const bars: { x: number; w: number }[] = [];
  m.forEach((on, x) => {
    if (!on) return;
    const last = bars[bars.length - 1];
    if (last && last.x + last.w === x) last.w++;
    else bars.push({ x, w: 1 });
  });
  return bars;
}

export const code128Width = (text: string) => code128Modules(text).length;
