// Prénom et initiales affichés (phase 10) : lus seulement dans le profil de connexion (user_metadata, par ex.
// fourni par Google). Rien n'est écrit, rien n'est deviné : sans nom connu, pas de prénom (juste « Bonjour »).
type Meta = Record<string, unknown> | null | undefined;
type UserLike = { email?: string | null; user_metadata?: Meta } | null | undefined;

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

function fullName(meta: Meta): string | null {
  if (!meta) return null;
  const given = str(meta["given_name"]);
  const family = str(meta["family_name"]);
  if (given) return family ? `${given} ${family}` : given;
  return str(meta["full_name"]) ?? str(meta["name"]);
}

/** Prénom connu, sinon null. */
export function firstName(user: UserLike): string | null {
  const meta = user?.user_metadata;
  const given = meta ? str(meta["given_name"]) : null;
  if (given) return given;
  const full = fullName(meta);
  return full ? (full.split(/\s+/)[0] ?? null) : null;
}

/** Initiales (2 lettres au plus) : du nom connu, sinon la première lettre du courriel, sinon null. */
export function initials(user: UserLike): string | null {
  const full = fullName(user?.user_metadata);
  if (full) {
    const parts = full.split(/\s+/).filter(Boolean);
    const letters = [parts[0], parts.length > 1 ? parts[parts.length - 1] : undefined]
      .map((p) => (p ? Array.from(p)[0] : ""))
      .join("");
    return letters.toLocaleUpperCase() || null;
  }
  const email = str(user?.email);
  return email ? Array.from(email)[0]!.toLocaleUpperCase() : null;
}

/** Nom de fichier local d'une enseigne ou d'un produit : minuscules, sans accents, tirets. */
export function slugify(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " et ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
