// Phase 9 — « Direction B » : éléments visuels réutilisables (mascotte Tiki, étoile de badge, pièces, confettis).
// Purement décoratif : aucune logique métier, aucun montant calculé ici (les montants viennent des props).
// Règle : Tiki n'apparaît JAMAIS dans l'admin ni sur un écran de lecture refusée ou d'erreur.
import { Link } from "@tanstack/react-router";
import type { CSSProperties, ReactNode } from "react";
import { ScanLine } from "lucide-react";
import { useLocale } from "@/hooks/use-locale";

const INK = "#1B1640";

export type TikiMood = "sourire" | "fête";

/** Mascotte Tiki (viewBox 0 0 130 128). role="img" + aria-label traduit. */
export function Tiki({
  size = 96,
  mood = "sourire",
  coin = false,
  className = "",
  label,
}: {
  size?: number;
  mood?: TikiMood;
  coin?: boolean;
  className?: string;
  /** Texte alternatif ; par défaut « Tiki, la mascotte de DealScan ». */
  label?: string;
}) {
  const { t } = useLocale();
  const party = mood === "fête";
  return (
    <svg
      viewBox="0 0 130 128"
      width={size}
      height={(size * 128) / 130}
      role="img"
      aria-label={label ?? t("design.tiki")}
      className={className}
      data-testid="tiki"
      data-mood={mood}
    >
      <g fill="none" stroke={INK} strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
        {party ? (
          <>
            <path d="M22 62 Q6 52 8 30" />
            <path d="M98 62 Q114 52 112 30" />
          </>
        ) : (
          <>
            <path d="M22 62 Q8 56 10 40" />
            <path d="M98 62 Q113 58 112 46" />
          </>
        )}
        <path
          d="M22 14 Q22 6 30 6 H90 Q98 6 98 14 V118 L90 110 L82 118 L74 110 L66 118 L58 110 L50 118 L42 110 L34 118 L26 110 L22 118 Z"
          fill="#FFFFFF"
        />
      </g>
      <path d="M40 88h40M40 100h26" stroke="#BDB5EE" strokeWidth="4" strokeLinecap="round" />
      <circle cx="46" cy="42" r="5.5" fill={INK} />
      <circle cx="74" cy="42" r="5.5" fill={INK} />
      <circle cx="37" cy="54" r="6" fill="#FF9DB0" />
      <circle cx="83" cy="54" r="6" fill="#FF9DB0" />
      {party ? (
        <path
          d="M46 56 Q60 76 74 56 Z"
          fill="#FF5C7A"
          stroke={INK}
          strokeWidth="3.5"
          strokeLinejoin="round"
        />
      ) : (
        <path
          d="M50 58 Q60 70 70 58"
          fill="none"
          stroke={INK}
          strokeWidth="3.5"
          strokeLinecap="round"
        />
      )}
      {party ? (
        <>
          <circle cx="8" cy="26" r="5" fill="#FFC93C" stroke={INK} strokeWidth="3" />
          <circle cx="112" cy="26" r="5" fill="#FFC93C" stroke={INK} strokeWidth="3" />
        </>
      ) : null}
      {coin && !party ? (
        <g className="ds-bob" style={{ transformBox: "fill-box", transformOrigin: "center" }}>
          <circle cx="112" cy="34" r="14" fill="#FFC93C" stroke={INK} strokeWidth="3" />
          <text
            x="112"
            y="40"
            textAnchor="middle"
            fontSize="17"
            fontWeight="800"
            fill={INK}
            fontFamily="var(--ds-font-display)"
          >
            $
          </text>
        </g>
      ) : null}
    </svg>
  );
}

/** Points d'un polygone étoilé à 12 pointes. */
function starPoints(cx: number, cy: number, outer: number, inner: number, n = 12) {
  const pts: string[] = [];
  for (let i = 0; i < n * 2; i++) {
    const r = i % 2 ? inner : outer;
    const a = (Math.PI * i) / n - Math.PI / 2;
    pts.push(`${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`);
  }
  return pts.join(" ");
}
const STAR = starPoints(50, 50, 47, 38);

/** Étoile de badge (« +2 $ OFFERTS », « 10 $ ») : 12 pointes, fond jaune, contour encre 3 px, inclinée. */
export function StarBadge({
  children,
  size = 84,
  tilt = -8,
  wobble = true,
  className = "",
  testId,
}: {
  children: ReactNode;
  size?: number;
  tilt?: number;
  wobble?: boolean;
  className?: string;
  testId?: string;
}) {
  return (
    <span
      data-testid={testId}
      className={`relative inline-flex shrink-0 items-center justify-center ${wobble ? "ds-wobble" : ""} ${className}`}
      style={
        {
          width: size,
          height: size,
          "--ds-tilt": `${tilt}deg`,
          rotate: `${tilt}deg`,
        } as CSSProperties
      }
    >
      <svg viewBox="0 0 100 100" className="absolute inset-0 h-full w-full" aria-hidden="true">
        <polygon points={STAR} fill="#FFC93C" stroke={INK} strokeWidth="3" strokeLinejoin="round" />
      </svg>
      <span className="relative px-2 text-center font-display text-[13px] leading-tight text-ds-ink">
        {children}
      </span>
    </span>
  );
}

/** Pastille jaune inclinée contenant un « $ » (remplace les anciennes icônes de baisse). */
export function DollarBadge({ size = 48, className = "" }: { size?: number; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center rounded-2xl border-[3px] border-ds-ink bg-ds-yellow font-display text-ds-ink ${className}`}
      style={{ width: size, height: size, transform: "rotate(-6deg)", fontSize: size * 0.5 }}
    >
      $
    </span>
  );
}

/** Pièces « $ » qui flottent (décor, aria-hidden). */
export function FloatingCoins({ className = "" }: { className?: string }) {
  const coins = [
    { left: "86%", top: "44%", s: 26, d: "0s" },
    { left: "76%", top: "62%", s: 20, d: ".4s" },
    { left: "88%", top: "78%", s: 30, d: ".8s" },
  ];
  return (
    <span aria-hidden="true" className={`pointer-events-none absolute inset-0 ${className}`}>
      {coins.map((c) => (
        <span
          key={c.left}
          className="ds-bob absolute inline-flex items-center justify-center rounded-full border-[3px] border-ds-ink bg-ds-yellow font-display text-ds-ink"
          style={{
            left: c.left,
            top: c.top,
            width: c.s,
            height: c.s,
            fontSize: c.s * 0.5,
            animationDelay: c.d,
          }}
        >
          $
        </span>
      ))}
    </span>
  );
}

/** Confettis (décor, aria-hidden). */
export function Confetti({ count = 14 }: { count?: number }) {
  const colors = ["#FFC93C", "#FF9DB0", "#14B8A6", "#FFFFFF", "#FF5C7A"];
  return (
    <span aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      {Array.from({ length: count }, (_, i) => (
        <span
          key={i}
          className="ds-drift absolute block rounded-sm"
          style={{
            left: `${(i * 37) % 100}%`,
            top: `${(i * 13) % 40}%`,
            width: 8,
            height: i % 3 ? 12 : 8,
            backgroundColor: colors[i % colors.length],
            animationDelay: `${(i % 7) * 0.25}s`,
          }}
        />
      ))}
    </span>
  );
}

/** Trait ondulé jaune sous un mot (slogan). */
export function Squiggle({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 120 12"
      preserveAspectRatio="none"
      aria-hidden="true"
      className={`absolute -bottom-2 left-0 h-3 w-full ${className}`}
    >
      <path
        d="M2 8 Q12 2 22 8 T42 8 T62 8 T82 8 T102 8 T118 8"
        fill="none"
        stroke="#FFC93C"
        strokeWidth="4"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Pastille d'info (rayon 14) ; tons : success, neutral, watch, muted, yellow. */
export function Chip({
  tone,
  children,
  testId,
  className = "",
}: {
  tone: "success" | "neutral" | "watch" | "muted" | "yellow";
  children: ReactNode;
  testId?: string;
  className?: string;
}) {
  const cls = {
    success: "ds-chip ds-chip-success",
    neutral: "ds-chip ds-chip-neutral",
    watch: "ds-chip ds-chip-watch",
    muted: "ds-chip ds-chip-muted",
    yellow: "ds-chip ds-chip-yellow",
  }[tone];
  return (
    <span data-testid={testId} className={`${cls} ${className}`}>
      {tone === "success" ? (
        <span aria-hidden="true" className="h-2 w-2 rounded-full bg-[var(--ds-success)]" />
      ) : null}
      {children}
    </span>
  );
}

/** Héros violet avec le slogan ; le mot mis en avant (« dollars » / « money ») est en jaune, souligné. */
export function SloganHero({ action, children }: { action?: ReactNode; children?: ReactNode }) {
  const { t } = useLocale();
  const accent = t("scanner.headlineAccent");
  const word = t("design.heroWord");
  const i = accent.indexOf(word);
  return (
    <section className="ds-hero relative mt-10 px-6 pb-7 pt-8" data-testid="ds-hero">
      <FloatingCoins />
      <Tiki size={92} coin className="absolute -top-12 right-3" />
      <h2
        data-testid="slogan"
        className="relative max-w-[15rem] text-[30px] leading-[1.1] text-white"
      >
        {t("scanner.headline")}{" "}
        {i >= 0 ? (
          <>
            {accent.slice(0, i)}
            <span className="relative inline-block text-ds-yellow">
              {word}
              <Squiggle />
            </span>
            {accent.slice(i + word.length)}
          </>
        ) : (
          accent
        )}
      </h2>
      <p data-testid="slogan-note" className="relative mt-4 max-w-xs text-sm text-white">
        {t("scanner.lead")}
      </p>
      {action ? <div className="relative mt-5">{action}</div> : null}
      {children}
    </section>
  );
}

/** Lien « Scanner un ticket » au style du bouton jaune (pilule, ombre marche). */
export function ScanLinkButton({ className = "" }: { className?: string }) {
  const { t } = useLocale();
  return (
    <Link
      to="/"
      className={`inline-flex h-[58px] items-center gap-2 rounded-full bg-ds-yellow px-7 font-semibold text-ds-ink shadow-[0_5px_0_var(--ds-yellow-dark)] transition-transform hover:-translate-y-0.5 ${className}`}
    >
      <ScanLine className="h-5 w-5" aria-hidden="true" />
      {t("home.scan")}
    </Link>
  );
}
