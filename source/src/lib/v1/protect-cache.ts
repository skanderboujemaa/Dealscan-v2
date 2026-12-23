// Copie des coupons dans le navigateur (localStorage), par compte : l'écran du code s'ouvre et reste lisible sans
// connexion. Effacée à la déconnexion et à la suppression du compte. Ne contient que des codes FICTIFS.
import { FICTIVE_CODE, REWARD_CACHE_PREFIX, type CachedReward } from "./protect-v1";

const key = (userId: string) => `${REWARD_CACHE_PREFIX}${userId}`;

export function saveCachedRewards(userId: string, rewards: CachedReward[]) {
  try {
    window.localStorage.setItem(
      key(userId),
      JSON.stringify(rewards.filter((r) => FICTIVE_CODE.test(r.code))),
    );
  } catch {
    /* stockage indisponible : l'écran du code demandera le réseau */
  }
}

export function readCachedRewards(userId: string): CachedReward[] {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(key(userId)) ?? "[]");
    return Array.isArray(v)
      ? (v as CachedReward[]).filter(
          (r) => r && typeof r.code === "string" && FICTIVE_CODE.test(r.code),
        )
      : [];
  } catch {
    return [];
  }
}

export function upsertCachedReward(userId: string, reward: CachedReward) {
  saveCachedRewards(userId, [
    reward,
    ...readCachedRewards(userId).filter((r) => r.id !== reward.id),
  ]);
}

/** Efface toutes les copies locales (tous comptes) : déconnexion, suppression du compte. */
export function clearCachedRewards() {
  try {
    for (const k of Object.keys(window.localStorage))
      if (k.startsWith(REWARD_CACHE_PREFIX)) window.localStorage.removeItem(k);
  } catch {
    /* rien à effacer */
  }
}
