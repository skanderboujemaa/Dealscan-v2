// Price Protect SIMULÉ : cadre de marque, code-barres, écran de choix, coupon plein écran, « Mes coupons ».
// Tout montant et tout code viennent du serveur. Les codes sont FICTIFS et non valides en magasin.
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState, type ReactNode } from "react";
import { Gift, QrCode, Store, Tag, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DMark } from "@/components/dealscan/brand-d";
import { useAuth } from "@/hooks/use-auth";
import { useLocale } from "@/hooks/use-locale";
import type { MessageKey } from "@/lib/i18n";
import { code128Bars, code128Width } from "@/lib/v1/code128";
import { readCachedRewards, saveCachedRewards, upsertCachedReward } from "@/lib/v1/protect-cache";
import {
  couponBonusCents,
  type CachedReward,
  type ProtectBrand,
  type ProtectChoice,
  type ProtectEvent,
  type ProtectReward,
} from "@/lib/v1/protect-v1";
import {
  chooseProtectV1,
  getLocalBrandV1,
  getMyProtectEventV1,
  listMyProtectV1,
  markRewardUsedV1,
} from "@/lib/v1/protect-v1.functions";

type T = ReturnType<typeof useLocale>["t"];

/** Bannière locale (public/brands-local) : remplace seulement la marque de démonstration, à l'affichage. */
export function useBrandDisplay(brand: { name: string; isDemo: boolean } | null) {
  const fetchLocal = useServerFn(getLocalBrandV1);
  const local = useQuery({
    queryKey: ["v1-local-brand"],
    queryFn: () => fetchLocal(),
    staleTime: Infinity,
    enabled: !!brand?.isDemo,
  });
  const l = brand?.isDemo ? (local.data?.local ?? null) : null;
  return { name: l?.name ?? brand?.name ?? "", banner: l?.url ?? null };
}

/**
 * Bannière de la marque : l'image locale (public/brands-local, git-ignoré) si elle existe, sinon un cadre neutre
 * « Bannière de la marque ». arch : forme en arche (rayons 100/100/20/20).
 */
export function BrandBanner({
  banner,
  name,
  arch = false,
  className = "",
}: {
  banner: string | null;
  name: string;
  arch?: boolean;
  className?: string;
}) {
  const { t } = useLocale();
  return banner ? (
    <div
      className={`${arch ? "ds-arch" : "overflow-hidden rounded-2xl"} ${className}`}
      data-testid="v1-brand-banner"
    >
      <img src={banner} alt={name} className="block h-auto max-h-64 w-full object-cover" />
    </div>
  ) : (
    <div
      data-testid="v1-brand-banner-placeholder"
      className={`${arch ? "ds-arch" : "rounded-2xl"} flex min-h-24 items-center justify-center border-2 border-dashed border-ds-teal bg-ds-teal-soft px-3 py-6 text-center text-sm font-semibold text-ds-teal-text ${className}`}
    >
      {t("design.bannerPlaceholder")}
    </div>
  );
}

/** Aperçu de l'offre (accueil) : miniature de la bannière, étoile « +bonus », lien vers le choix. */
export function BrandOfferTeaser() {
  const { t, money } = useLocale();
  const { user } = useAuth();
  const list = useServerFn(listMyProtectV1);
  const q = useQuery({
    queryKey: ["v1-protect", user?.id],
    enabled: !!user,
    queryFn: () => list(),
  });
  const e = (q.data?.events ?? []).find((x) => !x.reward) ?? null;
  const d = useBrandDisplay(e?.brand ?? null);
  if (!e) return null;
  const bonus = couponBonusCents(e);
  return (
    <Link
      to="/protection/$eventId"
      params={{ eventId: e.id }}
      data-testid="v1-home-offer"
      className="ds-brand-card relative flex items-center gap-3 p-3 pr-4"
    >
      <BrandBanner
        banner={d.banner}
        name={d.name}
        className="w-24 shrink-0 !min-h-16 !py-2 text-[11px]"
      />
      <span className="min-w-0 flex-1">
        <span className="block font-display text-base">
          {t("v1.protect.couponOption", { amount: money(e.couponCents, "CAD"), brand: d.name })}
        </span>
        <span className="block text-xs text-muted-foreground">{t("v1.protect.pendingChoice")}</span>
      </span>
      {bonus > 0 ? (
        <span className="ds-chip ds-chip-watch shrink-0 font-bold" data-testid="v1-home-offer-star">
          {t("design.bonusShort", { amount: money(bonus, "CAD") })}
        </span>
      ) : null}
    </Link>
  );
}

/** Cadre de marque réutilisable : bordure turquoise, bannière en arche (ou cadre neutre), nom, valeur en grand. */
export function BrandFrame({
  brand,
  value,
  children,
}: {
  brand: ProtectBrand;
  value?: string;
  children?: ReactNode;
}) {
  const d = useBrandDisplay(brand);
  return (
    <div data-testid="v1-brand-frame" className="ds-brand-card overflow-hidden p-3">
      <BrandBanner banner={d.banner} name={d.name} arch />
      <div className="flex items-end justify-between gap-3 px-1 pt-3">
        <span className="min-w-0 truncate font-display text-lg" data-testid="v1-brand-name">
          {d.name}
        </span>
        {value ? (
          <span className="font-display text-[28px] leading-none text-ds-teal-text">{value}</span>
        ) : null}
      </div>
      {children ? <div className="space-y-2 px-1 pb-1 pt-2">{children}</div> : null}
    </div>
  );
}

export function FictiveNotice({ large = false }: { large?: boolean }) {
  const { t } = useLocale();
  return (
    <p
      data-testid="v1-fictive-notice"
      className={`rounded-[14px] border-2 border-destructive bg-white px-3 py-2 text-center font-extrabold uppercase tracking-wide text-[#a3122b] ${large ? "text-xl" : "text-sm"}`}
    >
      {t("v1.protect.fictive")}
    </p>
  );
}

/** Code 128 en SVG (module maison, aucune dépendance). */
export function Barcode({ value, height = 120 }: { value: string; height?: number }) {
  const { t } = useLocale();
  const w = code128Width(value);
  return (
    <svg
      data-testid="v1-barcode"
      role="img"
      aria-label={t("v1.protect.barcodeAlt", { code: value })}
      viewBox={`0 0 ${w} ${height}`}
      preserveAspectRatio="none"
      className="h-32 w-full"
      shapeRendering="crispEdges"
    >
      <rect width={w} height={height} fill="#fff" />
      {code128Bars(value).map((b) => (
        <rect key={b.x} x={b.x} y={0} width={b.w} height={height} fill="#000" />
      ))}
    </svg>
  );
}

const expiryText = (t: T, day: (d: string) => string, r: Pick<ProtectReward, "expiresOn">) =>
  r.expiresOn
    ? t("v1.protect.expiresOn", { date: day(r.expiresOn) })
    : t("v1.protect.expiryUnknown");

/**
 * Écran du code en plein écran, fond blanc. N'utilise que la copie locale du coupon : rien n'est demandé au réseau
 * une fois ouvert. Garde l'écran allumé (Screen Wake Lock) si le navigateur le permet.
 */
export function RewardFullScreen({
  reward,
  onClose,
  celebrate = false,
}: {
  reward: CachedReward;
  onClose: () => void;
  /** Juste après le choix d'un coupon : écran « Bravo ! » (fond violet), puis « Voir mon coupon ». */
  celebrate?: boolean;
}) {
  const { t, money, day } = useLocale();
  const [party, setParty] = useState(celebrate);
  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null;
    let stopped = false;
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> };
    };
    const ask = () => {
      if (!nav.wakeLock || document.visibilityState !== "visible") return;
      nav.wakeLock
        .request("screen")
        .then((l) => {
          if (stopped) void l.release();
          else lock = l;
        })
        .catch(() => undefined);
    };
    ask();
    document.addEventListener("visibilitychange", ask);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", ask);
      void lock?.release().catch(() => undefined);
    };
  }, []);
  const coupon = reward.kind === "coupon";
  if (party)
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("v1.protect.bravo")}
        data-testid="v1-reward-fullscreen"
        data-mode="celebrate"
        className="ds-rays fixed inset-0 z-50 flex flex-col items-center overflow-y-auto px-5 pb-8 pt-6 text-white"
      >
        <div className="flex w-full max-w-md justify-end">
          <button
            type="button"
            onClick={onClose}
            aria-label={t("v1.protect.close")}
            className="relative flex h-11 w-11 items-center justify-center rounded-full border-2 border-white/60 bg-white/10"
          >
            <X className="h-6 w-6" aria-hidden="true" />
          </button>
        </div>
        <span className="relative mt-2 flex h-32 w-32 items-center justify-center rounded-[32px] bg-white shadow-[0_12px_28px_rgba(20,0,60,0.25)]">
          <DMark size={78} />
        </span>
        <h2 className="relative mt-2 text-[54px] leading-none" data-testid="v1-bravo">
          <span className="text-white">{t("v1.protect.bravoWord")}</span>
          <span className="text-ds-yellow">{t("v1.protect.bravoMark")}</span>
        </h2>
        <p className="relative mt-2 text-center text-base font-semibold text-white">
          {t("v1.protect.bravoText", { brand: reward.brandName })}
        </p>
        <div className="relative mt-5 w-full max-w-sm space-y-3 rounded-[24px] bg-white p-4 text-ds-ink shadow-[0_12px_28px_rgba(20,0,60,0.25)]">
          <FictiveNotice />
          <div className="flex items-end justify-between gap-2">
            <span className="min-w-0 truncate font-display text-lg">{reward.brandName}</span>
            <span className="font-display text-[40px] leading-none text-ds-teal-text">
              {money(reward.valueCents, "CAD")}
            </span>
          </div>
          <p className="text-sm">{expiryText(t, day, reward)}</p>
          <Barcode value={reward.code} height={70} />
          <FictiveNotice />
        </div>
        <div className="relative mt-7 flex w-full max-w-sm flex-col items-center gap-3">
          <Button
            type="button"
            variant="secondary"
            size="lg"
            className="w-full"
            data-testid="v1-see-coupon"
            onClick={() => setParty(false)}
          >
            {t("v1.protect.seeCoupon")}
          </Button>
          <Link
            to="/wallet"
            hash="coupons"
            onClick={onClose}
            className="inline-flex min-h-11 items-center text-sm font-semibold text-white underline underline-offset-4"
          >
            {t("v1.protect.findInCoupons")}
          </Link>
        </div>
      </div>
    );
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t(coupon ? "v1.protect.couponTitle" : "v1.protect.giftTitle")}
      data-testid="v1-reward-fullscreen"
      className="fixed inset-0 z-50 flex flex-col overflow-y-auto bg-white p-5 text-black"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold uppercase tracking-wide text-[#0e7a70]">
            {reward.brandName}
          </p>
          <p className="font-display text-[54px] leading-none">{money(reward.valueCents, "CAD")}</p>
          <p className="mt-1 text-sm">
            {t(coupon ? "v1.protect.couponTitle" : "v1.protect.giftTitle")}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t("v1.protect.close")}
          className="flex h-11 w-11 items-center justify-center rounded-full border-2 border-black/20"
        >
          <X className="h-6 w-6" aria-hidden="true" />
        </button>
      </div>
      <div className="mt-6 space-y-4">
        <FictiveNotice large />
        {coupon ? <Barcode value={reward.code} /> : null}
        <p
          className="text-center font-mono text-2xl font-bold tracking-widest"
          data-testid="v1-reward-code"
        >
          {reward.code}
        </p>
        <FictiveNotice large />
        <p className="text-sm">{expiryText(t, day, reward)}</p>
        {reward.products.length ? (
          <p className="text-sm">
            {t("v1.protect.productsLine", { products: reward.products.join(", ") })}
          </p>
        ) : null}
        <p className="text-xs text-black/70">{t("v1.protect.offlineNote")}</p>
      </div>
    </div>
  );
}

/** Fenêtre affichée sous le choix (phase 7 : 14 jours après l'achat). À lire depuis l'offre avant le lancement. */
const PROTECT_WINDOW_DAYS = 14;

const toCached = (e: ProtectEvent, r: ProtectReward, brandName: string): CachedReward => ({
  ...r,
  brandName,
  accentColor: e.brand.accentColor,
  products: e.products,
});

function useProtectEvent(eventId: string) {
  const { user } = useAuth();
  const get = useServerFn(getMyProtectEventV1);
  return useQuery({
    queryKey: ["v1-protect-event", user?.id, eventId],
    enabled: !!user,
    queryFn: () => get({ data: { eventId } }),
  });
}

/** Écran de choix : deux cartes, montant net affiché d'emblée, « Ce choix est définitif », pas de confirmation en plus. */
export function ProtectChoiceScreen({ eventId }: { eventId: string }) {
  const { t, money } = useLocale();
  const { user } = useAuth();
  const qc = useQueryClient();
  const q = useProtectEvent(eventId);
  const choose = useServerFn(chooseProtectV1);
  const [open, setOpen] = useState<CachedReward | null>(null);
  const [celebrate, setCelebrate] = useState(false);
  const e = q.data?.event ?? null;
  const display = useBrandDisplay(e?.brand ?? null);
  const m = useMutation({
    mutationFn: (choice: ProtectChoice) => choose({ data: { eventId, choice } }),
    onSuccess: async (r) => {
      if (r.status === "already_chosen") toast.error(t("v1.protect.alreadyChosen"));
      else if (r.status !== "saved" && r.status !== "unchanged") {
        toast.error(t("v1.protect.chooseFailed"));
        return;
      }
      const fresh = await q.refetch();
      const ev = fresh.data?.event;
      if (ev?.reward && user) {
        const cached = toCached(ev, ev.reward, display.name);
        upsertCachedReward(user.id, cached);
        // Coupon : plein écran tout de suite, d'abord « Bravo ! » (avec le code-barres FICTIF), puis le code.
        if (ev.reward.kind === "coupon") {
          setCelebrate(true);
          setOpen(cached);
        } else toast.success(t("v1.protect.giftSaved"));
      }
      void qc.invalidateQueries({ queryKey: ["v1-protect"] });
      void qc.invalidateQueries({ queryKey: ["v1-notifications"] });
    },
    onError: () => toast.error(t("v1.protect.chooseFailed")),
  });
  if (q.isLoading) return <p className="text-sm text-muted-foreground">{t("profile.loading")}</p>;
  if (!e) return <p data-testid="v1-protect-missing">{t("v1.protect.notFound")}</p>;
  const bonus = couponBonusCents(e);
  const products = e.products.length ? e.products.join(", ") : e.productLabel;
  return (
    <div className="space-y-4" data-testid="v1-protect-choice">
      <div className="flex items-start gap-3">
        <h1 className="min-w-0 flex-1 text-[26px] leading-tight">
          {t("v1.protect.title", { brand: display.name, amount: money(e.dropCents, "CAD") })}
        </h1>
      </div>
      <p className="text-sm text-muted-foreground">
        {t("v1.protect.intro", { brand: display.name, item: e.productLabel })}
      </p>
      <FictiveNotice />
      {e.reward ? (
        <ChosenReward
          event={e}
          reward={e.reward}
          brandName={display.name}
          onOpen={(r) => {
            setCelebrate(false);
            setOpen(r);
          }}
        />
      ) : (
        <>
          <button
            type="button"
            data-testid="v1-choose-gift"
            disabled={m.isPending}
            onClick={() => m.mutate("gift_card")}
            className="ds-card block w-full p-4 text-left transition hover:border-primary disabled:opacity-60"
          >
            <span className="flex items-center gap-2 font-display text-lg">
              <Store className="h-5 w-5" aria-hidden="true" />
              {t("v1.protect.giftOption", { amount: money(e.giftCardCents, "CAD") })}
            </span>
            <span className="mt-1 block text-sm font-semibold">
              {t("v1.protect.giftNet", {
                drop: money(e.dropCents, "CAD"),
                net: money(e.giftCardCents, "CAD"),
              })}
            </span>
            <span className="mt-1 block text-xs text-muted-foreground">
              {t("v1.protect.giftConditions")}
            </span>
          </button>
          <div className="ds-brand-card relative p-3 pt-4" data-testid="v1-coupon-offer">
            {bonus > 0 ? (
              <span
                className="absolute -top-3 right-4 z-10 rounded-full bg-ds-button px-3 py-1 text-xs font-bold text-white shadow-[0_4px_12px_rgba(106,10,216,0.3)]"
                data-testid="v1-bonus-star"
              >
                {t("v1.protect.bonusOffered", { amount: money(bonus, "CAD") })}
              </span>
            ) : null}
            <BrandBanner banner={display.banner} name={display.name} arch />
            <div className="space-y-2 px-1 pt-3">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <span className="font-display text-[54px] leading-none text-ds-teal-text">
                  {money(e.couponCents, "CAD")}
                </span>
                <span className="ds-chip ds-chip-watch">{t("v1.protect.instantCoupon")}</span>
              </div>
              <p className="flex items-center gap-2 font-display text-base">
                <Tag className="h-5 w-5" aria-hidden="true" />
                {t("v1.protect.couponOption", {
                  amount: money(e.couponCents, "CAD"),
                  brand: display.name,
                })}
              </p>
              <p className="text-sm font-semibold">
                {t("v1.protect.couponNet", {
                  gift: money(e.giftCardCents, "CAD"),
                  bonus: money(bonus, "CAD"),
                })}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("v1.protect.productsLine", { products })}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("v1.protect.couponExpiry", { days: e.couponValidDays })}
              </p>
              <Button
                type="button"
                size="lg"
                data-testid="v1-choose-coupon"
                disabled={m.isPending}
                onClick={() => m.mutate("coupon")}
                className="mt-2 w-full whitespace-normal"
              >
                {t("v1.protect.chooseCoupon", {
                  amount: money(e.couponCents, "CAD"),
                  brand: display.name,
                })}
              </Button>
            </div>
          </div>
          <div className="ds-chip-yellow rounded-[20px] px-4 py-3 text-sm">
            <p className="font-semibold" data-testid="v1-protect-final">
              {t("v1.protect.final")}
            </p>
            {/* 14 jours : choix par défaut de la phase 7 ; la fenêtre de chaque offre n'est pas encore lue ici. */}
            <p data-testid="v1-protect-mention">
              {t("v1.protect.mention", { days: PROTECT_WINDOW_DAYS })}
            </p>
          </div>
        </>
      )}
      {open ? (
        <RewardFullScreen reward={open} celebrate={celebrate} onClose={() => setOpen(null)} />
      ) : null}
    </div>
  );
}

function ChosenReward({
  event,
  reward,
  brandName,
  onOpen,
}: {
  event: ProtectEvent;
  reward: ProtectReward;
  brandName: string;
  onOpen: (r: CachedReward) => void;
}) {
  const { t } = useLocale();
  return (
    <div className="space-y-3" data-testid="v1-protect-chosen">
      <p className="text-sm font-semibold">
        {t(reward.kind === "coupon" ? "v1.protect.chosenCoupon" : "v1.protect.chosenGift")}
      </p>
      <RewardCard event={event} reward={reward} brandName={brandName} onOpen={onOpen} />
    </div>
  );
}

const STATUS_KEY: Record<ProtectReward["status"], MessageKey> = {
  available: "v1.protect.status.available",
  used: "v1.protect.status.used",
  expired: "v1.protect.status.expired",
};

function RewardCard({
  event,
  reward,
  brandName,
  onOpen,
  featured = false,
}: {
  event: ProtectEvent;
  reward: ProtectReward;
  brandName: string;
  onOpen: (r: CachedReward) => void;
  /** Wallet : coupon actif en grand, bouton « Utiliser » (ouvre le code). */
  featured?: boolean;
}) {
  const { t, money, day } = useLocale();
  const display = useBrandDisplay(event.brand);
  const qc = useQueryClient();
  const mark = useServerFn(markRewardUsedV1);
  const used = useMutation({
    mutationFn: () => mark({ data: { rewardId: reward.id } }),
    onSuccess: (r) => {
      if (r.status === "expired") toast.error(t("v1.protect.expiredNow"));
      else if (r.status === "saved" || r.status === "unchanged")
        toast.success(t("v1.protect.usedSaved"));
      else toast.error(t("v1.protect.chooseFailed"));
      void qc.invalidateQueries({ queryKey: ["v1-protect"] });
      void qc.invalidateQueries({ queryKey: ["v1-protect-event"] });
    },
    onError: () => toast.error(t("v1.protect.chooseFailed")),
  });
  const coupon = reward.kind === "coupon";
  const available = reward.status === "available";
  const actions = available ? (
    <div className="flex flex-wrap gap-2 pt-1">
      <Button
        type="button"
        size={featured ? "lg" : "sm"}
        onClick={() => onOpen(toCached(event, reward, brandName))}
      >
        <QrCode className="h-4 w-4" aria-hidden="true" />
        {t(featured ? "v1.protect.use" : "v1.protect.showCode")}
      </Button>
      <Button
        type="button"
        size={featured ? "lg" : "sm"}
        variant="outline"
        disabled={used.isPending}
        onClick={() => used.mutate()}
      >
        {t("v1.protect.markUsed")}
      </Button>
    </div>
  ) : null;
  const status = (
    <span
      data-testid="v1-reward-status"
      className={`ds-chip ${available ? "ds-chip-watch" : "ds-chip-muted"}`}
    >
      {t(STATUS_KEY[reward.status])}
    </span>
  );
  // Coupon disponible : billet à encoches, bannière en arche, montant, expiration, code-barres FICTIF.
  if (coupon && available)
    return (
      <div data-testid="v1-reward-card" className="ds-coupon p-3">
        <BrandBanner banner={display.banner} name={brandName} arch />
        <div className="flex items-end justify-between gap-2 px-1 pt-3">
          <span className="min-w-0">
            <span className="block truncate font-display text-lg">{brandName}</span>
            <span className="block text-sm font-semibold">
              {t("v1.protect.couponTitle")} · {status}
            </span>
          </span>
          <span
            className={`font-display leading-none text-ds-teal-text ${featured ? "text-[54px]" : "text-[40px]"}`}
          >
            {money(reward.valueCents, "CAD")}
          </span>
        </div>
        <div className="ds-perforation mx-2 my-3" aria-hidden="true" />
        <div className="space-y-2 px-1">
          <p className="text-xs text-muted-foreground">
            {t("v1.protect.productsLine", {
              products: event.products.join(", ") || event.productLabel,
            })}
          </p>
          <p className="text-sm font-semibold">{expiryText(t, day, reward)}</p>
          <Barcode value={reward.code} height={60} />
          <p className="text-center font-mono text-xs">{reward.code}</p>
          <FictiveNotice />
          {actions}
        </div>
      </div>
    );
  // Carte cadeau, coupon utilisé ou expiré : carte sobre.
  return (
    <div data-testid="v1-reward-card" className="ds-card space-y-2 p-4">
      <p className="flex items-center justify-between gap-2 font-display text-lg">
        <span className="flex min-w-0 items-center gap-2">
          {coupon ? (
            <Tag className="h-5 w-5" aria-hidden="true" />
          ) : (
            <Gift className="h-5 w-5" aria-hidden="true" />
          )}
          <span className="truncate">{coupon ? brandName : t("v1.protect.giftCardOf")}</span>
        </span>
        <span>{money(reward.valueCents, "CAD")}</span>
      </p>
      <p className="text-sm font-semibold">
        {t(coupon ? "v1.protect.couponTitle" : "v1.protect.giftTitle")} · {status}
      </p>
      {coupon ? (
        <p className="text-xs text-muted-foreground">
          {t("v1.protect.productsLine", {
            products: event.products.join(", ") || event.productLabel,
          })}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">{expiryText(t, day, reward)}</p>
      <p className="font-mono text-xs">{reward.code}</p>
      <FictiveNotice />
      {actions}
    </div>
  );
}

/** Section « Coupons » du Wallet : choix à faire, puis coupons et cartes cadeaux (fictifs). */
export function MyCouponsV1() {
  const { t, money } = useLocale();
  const { user } = useAuth();
  const list = useServerFn(listMyProtectV1);
  const q = useQuery({
    queryKey: ["v1-protect", user?.id],
    enabled: !!user,
    queryFn: () => list(),
  });
  const [open, setOpen] = useState<CachedReward | null>(null);
  const events = q.data?.events ?? [];
  const pending = events.filter((e) => !e.reward);
  const rewarded = events.filter((e) => e.reward);
  const active = rewarded.filter((e) => e.reward!.status === "available");
  const usedList = rewarded.filter((e) => e.reward!.status === "used");
  const expiredList = rewarded.filter((e) => e.reward!.status === "expired");
  const demoName = useBrandDisplay(events.find((e) => e.brand.isDemo)?.brand ?? null).name;
  const nameOf = (e: ProtectEvent) => (e.brand.isDemo ? demoName : e.brand.name);
  // Copie locale de tous les coupons : l'écran du code reste lisible sans connexion.
  useEffect(() => {
    if (!user || !q.data) return;
    saveCachedRewards(
      user.id,
      rewarded.map((e) => toCached(e, e.reward!, nameOf(e))),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, q.data, demoName]);
  const openCode = (r: CachedReward) => {
    // L'écran s'ouvre sur la copie locale si elle existe (aucun appel réseau).
    setOpen((user ? readCachedRewards(user.id).find((c) => c.id === r.id) : null) ?? r);
  };
  return (
    <section className="space-y-3" data-testid="v1-coupons" aria-labelledby="v1-coupons-title">
      <h2 id="v1-coupons-title" className="sr-only">
        {t("v1.wallet.sectionCoupons")}
      </h2>
      {q.isLoading ? <p className="text-sm text-muted-foreground">{t("profile.loading")}</p> : null}
      {q.isError ? <p className="text-sm text-destructive">{t("common.error")}</p> : null}
      {pending.map((e) => (
        <Link
          key={e.id}
          to="/protection/$eventId"
          params={{ eventId: e.id }}
          data-testid="v1-protect-pending"
          className="block"
        >
          <BrandFrame brand={e.brand} value={money(e.dropCents, "CAD")}>
            <p className="text-sm font-semibold">{t("v1.protect.pendingChoice")}</p>
            <p className="text-xs text-muted-foreground">{e.productLabel}</p>
          </BrandFrame>
        </Link>
      ))}
      {active.map((e, i) => (
        <RewardCard
          key={e.id}
          event={e}
          reward={e.reward!}
          brandName={nameOf(e)}
          onOpen={openCode}
          featured={i === 0}
        />
      ))}
      {usedList.length ? (
        <section className="space-y-2 pt-2" data-testid="v1-coupons-used">
          <h3 className="text-base text-muted-foreground">{t("v1.wallet.usedTitle")}</h3>
          {usedList.map((e) => (
            <RewardCard
              key={e.id}
              event={e}
              reward={e.reward!}
              brandName={nameOf(e)}
              onOpen={openCode}
            />
          ))}
        </section>
      ) : null}
      {expiredList.length ? (
        <section className="space-y-2 pt-2" data-testid="v1-coupons-expired">
          <h3 className="text-base text-muted-foreground">{t("v1.wallet.expiredTitle")}</h3>
          {expiredList.map((e) => (
            <RewardCard
              key={e.id}
              event={e}
              reward={e.reward!}
              brandName={nameOf(e)}
              onOpen={openCode}
            />
          ))}
        </section>
      ) : null}
      {!q.isLoading && !events.length ? (
        <p className="text-sm text-muted-foreground" data-testid="v1-coupons-empty">
          {t("v1.protect.empty")}
        </p>
      ) : null}
      {open ? <RewardFullScreen reward={open} onClose={() => setOpen(null)} /> : null}
    </section>
  );
}
