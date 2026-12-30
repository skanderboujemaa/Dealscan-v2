// Phase 10 : identité visuelle des maquettes, dessinée en code (aucun fichier image, aucune vraie marque).
// - DMark : le « D » violet en dégradé, volume doux, trait de lumière animé (coupé avec prefers-reduced-motion).
// - LogoSquare : carré violet avec le D blanc ; MapleLeaf : feuille d'érable simple.
// - StoreBadge / ProductThumb : lisent un fichier LOCAL de public/brands-local/ (ignoré par git) s'il existe,
//   sinon une lettre (enseigne) ou une icône neutre (produit). Jamais de logo dans le dépôt.
import { useId, useState } from "react";
import { slugify } from "@/lib/display-name";

const D_OUTER =
  "M32 14H58C90 14 108 35 108 60C108 85 90 106 58 106H32Q20 106 20 94V26Q20 14 32 14Z";
const D_INNER = "M48 40H58C71 40 80 48 80 60C80 72 71 80 58 80H48Z";

/** Le grand « D ». Décoratif (aria-hidden) : le bouton qui l'entoure porte le libellé.
 *  size = hauteur visible de la lettre en px ; le faisceau (halo flou + trait) dépasse de chaque côté. */
export function DMark({
  size = 130,
  light = true,
  tone = "violet",
  className,
}: {
  size?: number;
  light?: boolean;
  /** « card » : D plus clair, pour la carte violette du Wallet. */
  tone?: "violet" | "card";
  className?: string;
}) {
  const id = useId().replace(/:/g, "");
  const unit = size / 92; // la lettre fait 92 unités de haut dans le viewBox
  const stops =
    tone === "card" ? ["#d6b8fd", "#a45ef6", "#6a2ad6"] : ["#b46cfa", "#7c10fb", "#4a0fb0"];
  return (
    <svg
      viewBox="-30 0 180 124"
      width={180 * unit}
      height={124 * unit}
      aria-hidden="true"
      focusable="false"
      data-testid="d-mark"
      className={className}
    >
      <defs>
        <linearGradient id={`${id}-body`} x1="0.85" y1="0" x2="0.15" y2="1">
          <stop offset="0" stopColor={stops[0]} />
          <stop offset="0.5" stopColor={stops[1]} />
          <stop offset="1" stopColor={stops[2]} />
        </linearGradient>
        <linearGradient id={`${id}-shine`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.38" />
          <stop offset="0.45" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={`${id}-shade`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0.55" stopColor="#1a0050" stopOpacity="0" />
          <stop offset="1" stopColor="#1a0050" stopOpacity="0.28" />
        </linearGradient>
        <linearGradient id={`${id}-beam`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#fff" stopOpacity="0" />
          <stop offset="0.3" stopColor="#f3e6ff" stopOpacity="0.9" />
          <stop offset="0.5" stopColor="#fff" stopOpacity="1" />
          <stop offset="0.7" stopColor="#f3e6ff" stopOpacity="0.9" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <radialGradient id={`${id}-glow`}>
          <stop offset="0" stopColor="#d4b0ff" stopOpacity="0.95" />
          <stop offset="0.6" stopColor="#b47cff" stopOpacity="0.35" />
          <stop offset="1" stopColor="#b47cff" stopOpacity="0" />
        </radialGradient>
        <filter id={`${id}-blur`} x="-30%" y="-300%" width="160%" height="700%">
          <feGaussianBlur stdDeviation="2.4" />
        </filter>
      </defs>
      {tone === "violet" ? (
        <ellipse
          cx="64"
          cy="114"
          rx="36"
          ry="3.5"
          fill="#5a0fd0"
          opacity="0.09"
          filter={`url(#${id}-blur)`}
        />
      ) : null}
      <path d={`${D_OUTER}${D_INNER}`} fillRule="evenodd" fill={`url(#${id}-body)`} />
      <path d={`${D_OUTER}${D_INNER}`} fillRule="evenodd" fill={`url(#${id}-shade)`} />
      <path d={`${D_OUTER}${D_INNER}`} fillRule="evenodd" fill={`url(#${id}-shine)`} />
      {light ? (
        <g className="ds-scanline" data-testid="d-mark-light">
          <ellipse
            cx="62"
            cy="60"
            rx="62"
            ry="9"
            fill={`url(#${id}-glow)`}
            filter={`url(#${id}-blur)`}
          />
          <ellipse
            cx="62"
            cy="60"
            rx="30"
            ry="2.6"
            fill="#fff"
            opacity="0.85"
            filter={`url(#${id}-blur)`}
          />
          <rect x="-4" y="58.9" width="132" height="2.2" rx="1.1" fill={`url(#${id}-beam)`} />
        </g>
      ) : null}
    </svg>
  );
}

/** Carré violet avec le D blanc (en-tête). */
export function LogoSquare({ size = 40 }: { size?: number }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg viewBox="0 0 48 48" width={size} height={size} aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={`${id}-sq`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#992ffc" />
          <stop offset="1" stopColor="#620bd9" />
        </linearGradient>
      </defs>
      <rect width="48" height="48" rx="12" fill={`url(#${id}-sq)`} />
      <svg x="9.6" y="9.6" width="28.8" height="28.8" viewBox="0 0 120 120">
        <path d={`${D_OUTER}${D_INNER}`} fillRule="evenodd" fill="#fff" />
      </svg>
    </svg>
  );
}

/** Le D blanc seul (logo dans la carte violette du Wallet). */
export function LogoGlyph({ size = 24 }: { size?: number }) {
  return (
    <svg viewBox="16 10 96 100" width={size} height={size} aria-hidden="true" focusable="false">
      <path d={`${D_OUTER}${D_INNER}`} fillRule="evenodd" fill="#fff" />
    </svg>
  );
}

/** Feuille d'érable simple (décorative). */
export function MapleLeaf({ size = 20, className }: { size?: number; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      data-testid="maple-leaf"
      className={className}
    >
      <path
        fill="var(--ds-maple)"
        d="M12 2l1.6 3.6 2-1L15 9l3.4-1.8-.6 2.2 3.2.4-1.8 2.2 1.2 1.4-5 1 .4 1.6-3.2-.8V21h-1.2v-5.8l-3.2.8.4-1.6-5-1 1.2-1.4L3 9.8l3.2-.4-.6-2.2L9 9l-.6-4.4 2 1z"
      />
    </svg>
  );
}

// Fichiers locaux déjà essayés : on ne redemande pas un fichier absent à chaque affichage.
const tried = new Map<string, "png" | "svg" | "none">();
const EXTS = ["png", "svg"] as const;

function useLocalImage(folder: "stores" | "products", name: string | null | undefined) {
  const slug = name ? slugify(name) : "";
  const known = slug ? tried.get(`${folder}/${slug}`) : "none";
  const [ext, setExt] = useState<"png" | "svg" | "none">(known ?? "png");
  if (!slug || ext === "none") return { src: null, onError: undefined, onLoad: undefined };
  return {
    src: `/brands-local/${folder}/${slug}.${ext}`,
    onError: () => {
      const next = EXTS[EXTS.indexOf(ext as "png" | "svg") + 1] ?? "none";
      tried.set(`${folder}/${slug}`, next);
      setExt(next);
    },
    onLoad: () => tried.set(`${folder}/${slug}`, ext),
  };
}

/** Pastille d'enseigne : fichier local s'il existe, sinon un rond lilas avec la première lettre. */
export function StoreBadge({
  name,
  size = 44,
}: {
  name: string | null | undefined;
  size?: number;
}) {
  const img = useLocalImage("stores", name);
  const letter = name ? (Array.from(name.trim())[0] ?? "?").toLocaleUpperCase() : "?";
  return img.src ? (
    <img
      src={img.src}
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      onError={img.onError}
      onLoad={img.onLoad}
      data-testid="store-badge-image"
      className="shrink-0 rounded-xl bg-card object-contain"
      style={{ width: size, height: size }}
    />
  ) : (
    <span
      aria-hidden="true"
      data-testid="store-badge-letter"
      className="flex shrink-0 items-center justify-center rounded-full bg-ds-yellow-soft font-bold text-primary"
      style={{ width: size, height: size, fontSize: size * 0.42 }}
    >
      {letter}
    </span>
  );
}

/** Vignette produit : fichier local s'il existe, sinon une icône neutre. */
export function ProductThumb({
  name,
  size = 64,
}: {
  name: string | null | undefined;
  size?: number;
}) {
  const img = useLocalImage("products", name);
  return img.src ? (
    <img
      src={img.src}
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      onError={img.onError}
      onLoad={img.onLoad}
      data-testid="product-thumb-image"
      className="shrink-0 rounded-2xl bg-card object-cover"
      style={{ width: size, height: size }}
    />
  ) : (
    <span
      aria-hidden="true"
      data-testid="product-thumb-neutral"
      className="flex shrink-0 items-center justify-center rounded-2xl bg-ds-yellow-soft text-primary"
      style={{ width: size, height: size }}
    >
      <svg
        viewBox="0 0 24 24"
        width={size * 0.45}
        height={size * 0.45}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M21 8l-9-5-9 5 9 5 9-5z" />
        <path d="M3 8v8l9 5 9-5V8" />
        <path d="M12 13v8" />
      </svg>
    </span>
  );
}

/** Icônes de la barre du bas : contour au repos, pleines (violettes) quand l'onglet est actif. */
export function TabIcon({
  name,
  active,
}: {
  name: "home" | "scan" | "tickets" | "wallet" | "policies";
  active: boolean;
}) {
  const common = {
    viewBox: "0 0 24 24",
    width: 26,
    height: 26,
    "aria-hidden": true as const,
    focusable: "false" as const,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  const on = active ? "currentColor" : "none";
  const inner = active ? "#fff" : "currentColor";
  switch (name) {
    case "home":
      return (
        <svg {...common} fill={on} stroke="currentColor" strokeWidth="1.9">
          <path d="M4 10.5L12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5H15v-5.5a3 3 0 0 0-6 0v5.5H5.5A1.5 1.5 0 0 1 4 19z" />
        </svg>
      );
    case "scan":
      return (
        <svg {...common} fill="none" stroke="currentColor" strokeWidth="1.9">
          <g strokeWidth={active ? 2.4 : 1.9}>
            <path d="M5 9V7a2 2 0 0 1 2-2h2M15 5h2a2 2 0 0 1 2 2v2M19 15v2a2 2 0 0 1-2 2h-2M9 19H7a2 2 0 0 1-2-2v-2" />
            <path d="M8 12h8" />
          </g>
        </svg>
      );
    case "tickets":
      return (
        <svg {...common} fill="none" stroke="currentColor" strokeWidth="1.9">
          <rect x="4" y="3.5" width="16" height="17" rx="3.5" fill={on} />
          <path d="M8 9h8M8 13h8M8 17h5" stroke={inner} />
        </svg>
      );
    case "wallet":
      return (
        <svg {...common} fill="none" stroke="currentColor" strokeWidth="1.9">
          <rect x="3" y="5.5" width="18" height="14" rx="3.5" fill={on} />
          <path d="M21 10h-4a2 2 0 0 0 0 4h4" stroke={inner} />
          <path d="M17 12h.01" stroke={inner} strokeWidth="2.4" />
        </svg>
      );
    case "policies":
      return (
        <svg {...common} fill="none" stroke="currentColor" strokeWidth="1.9">
          <path d="M12 3l7.5 3v5.5c0 4.5-3.2 8.2-7.5 9.5-4.3-1.3-7.5-5-7.5-9.5V6z" fill={on} />
          <path d="M8.8 12.2l2.2 2.2 4.3-4.5" stroke={inner} />
        </svg>
      );
  }
}
