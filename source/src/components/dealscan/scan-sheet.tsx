import { useEffect, useRef, useState } from "react";
import { assessPhoto, measurePhoto, type PhotoQuality } from "@/lib/photo-quality";
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { Camera, Loader2, Mail, Upload } from "lucide-react";
import { toast } from "sonner";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { checkReceiptFile, sha256Hex } from "@/lib/receipt-file";
import { prepareReceipt, registerReceipt } from "@/lib/receipts.functions";
import {
  listOcrFixturesV1,
  prepareReceiptV1,
  registerReceiptV1,
} from "@/lib/v1/receipts-v1.functions";
import { useQuery } from "@tanstack/react-query";
import { useAppMode } from "@/hooks/use-app-mode";
import { useLocale } from "@/hooks/use-locale";
import type { MessageKey } from "@/lib/i18n";

type Step = "choose" | "preview" | "sending";

/** startWith "camera" : ouvre directement l'appareil photo (« Reprendre la photo », un seul clic, aucun formulaire).
 *  startWith "upload" : ouvre directement le choix de fichier (bouton « Importer un fichier » du Scanner). */
export function ScanSheet({
  open,
  onOpenChange,
  startWith,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  startWith?: "camera" | "upload" | undefined;
}) {
  const cameraRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open || !startWith) return;
    // Si le navigateur refuse l'ouverture automatique, les deux choix restent visibles dans le panneau.
    const id = setTimeout(() => {
      if (startWith !== "camera") fileRef.current?.click();
      else cameraRef.current?.click();
    }, 50);
    return () => clearTimeout(id);
  }, [open, startWith]);
  const [step, setStep] = useState<Step>("choose");
  const [file, setFile] = useState<File | null>(null);
  const [source, setSource] = useState<"camera" | "upload">("upload");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const mode = useAppMode();
  const prepareLegacy = useServerFn(prepareReceipt);
  const registerLegacy = useServerFn(registerReceipt);
  const prepareV1 = useServerFn(prepareReceiptV1);
  const registerV1 = useServerFn(registerReceiptV1);
  const v1 = mode.dataModel === "v1";
  // Outil de test (simulation locale) : rejouer une réponse OCR enregistrée, fictive.
  const listFixtures = useServerFn(listOcrFixturesV1);
  const fixtures = useQuery({
    queryKey: ["v1-ocr-fixtures"],
    queryFn: () => listFixtures(),
    enabled: v1 && mode.simulation,
  });
  const [fixture, setFixture] = useState("");
  // V1 : conseil photo (trop petite ou trop sombre), sans dépendance ; l'envoi reste possible.
  const [quality, setQuality] = useState<PhotoQuality>("ok");
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { t, locale } = useLocale();
  const fileError = (code: string | undefined) =>
    t((code ? `file.${code}` : "file.invalid") as MessageKey);

  function reset() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setFile(null);
    setPreviewUrl(null);
    setQuality("ok");
    setStep("choose");
  }

  function pick(f: File | undefined, src: "camera" | "upload") {
    if (!f) return;
    const check = checkReceiptFile(f.type, f.size);
    if (!check.ok) {
      toast.error(fileError(check.code));
      return;
    }
    setFile(f);
    setSource(src);
    setPreviewUrl(f.type.startsWith("image/") ? URL.createObjectURL(f) : null);
    setQuality("ok");
    if (v1 && f.type.startsWith("image/"))
      void measurePhoto(f).then((m) => setQuality(m ? assessPhoto(m) : "ok"));
    setStep("preview");
  }

  async function confirm() {
    if (!file) return;
    setStep("sending");
    try {
      const hash = await sha256Hex(await file.arrayBuffer());
      const input = { hash, mime: file.type, size: file.size, source };
      const prep = v1 ? await prepareV1({ data: input }) : await prepareLegacy({ data: input });
      if (prep.status === "invalid") throw new Error(fileError(prep.code));
      if (prep.status === "duplicate") {
        toast.warning(t("scan.duplicate"));
        onOpenChange(false);
        reset();
        // V1 : on ouvre directement le ticket déjà enregistré.
        if (v1 && prep.receiptId)
          void navigate({ to: "/tickets/$receiptId", params: { receiptId: prep.receiptId } });
        else void navigate({ to: "/tickets" });
        return;
      }
      // V1 : pas d'écrasement (le stockage n'autorise que l'ajout) ; un fichier déjà présent est revérifié par le serveur.
      const up = await supabase.storage
        .from("receipts")
        .upload(prep.path, file, { contentType: file.type, upsert: !v1 });
      if (up.error && !(v1 && /exists|duplicate/i.test(up.error.message)))
        throw new Error(t("scan.uploadFailed"));
      if (v1) {
        const res = await registerV1({ data: fixture ? { ...input, fixture } : input });
        if (res.status === "invalid") throw new Error(fileError(res.code));
        if (res.status === "duplicate") toast.warning(t("scan.duplicate"));
        else toast.success(res.analysis === "saved" ? t("v1.received") : t("v1.receivedPending"));
        await qc.invalidateQueries({ queryKey: ["v1-receipts"] });
        // V1 : après l'envoi, le détail du ticket s'ouvre directement.
        if (res.receiptId) {
          onOpenChange(false);
          reset();
          void navigate({ to: "/tickets/$receiptId", params: { receiptId: res.receiptId } });
          return;
        }
      } else {
        const res = await registerLegacy({ data: input });
        if (res.status === "invalid") throw new Error(fileError(res.code));
        if (res.status === "duplicate") toast.warning(t("scan.duplicate"));
        else toast.success(t("scan.received"));
        await qc.invalidateQueries({ queryKey: ["receipts"] });
      }
      onOpenChange(false);
      reset();
      void navigate({ to: "/tickets" });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("common.error"));
      setStep("preview");
    }
  }

  return (
    <Drawer
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) reset();
      }}
    >
      <DrawerContent className="mx-auto max-w-lg">
        <DrawerHeader>
          <DrawerTitle className="font-display text-xl">
            {step === "choose" ? t("scan.titleChoose") : t("scan.titlePreview")}
          </DrawerTitle>
          <DrawerDescription>
            {step === "choose" ? t("scan.descChoose") : t("scan.descPreview")}
          </DrawerDescription>
        </DrawerHeader>
        <input
          ref={cameraRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            pick(e.target.files?.[0], "camera");
            e.target.value = "";
          }}
        />
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf"
          className="hidden"
          onChange={(e) => {
            pick(e.target.files?.[0], "upload");
            e.target.value = "";
          }}
        />

        {step === "choose" ? (
          <div className="grid gap-3 px-4 pb-8">
            <Choice
              icon={Camera}
              title={t("scan.photo")}
              text={t("scan.photoText")}
              onClick={() => cameraRef.current?.click()}
            />
            <Choice
              icon={Upload}
              title={t("scan.upload")}
              text={t("scan.uploadText")}
              onClick={() => fileRef.current?.click()}
            />
            <Choice icon={Mail} title={t("scan.email")} text={t("common.comingSoon")} disabled />
          </div>
        ) : (
          <div className="space-y-4 px-4 pb-8">
            <div className="flex max-h-[45vh] items-center justify-center overflow-hidden rounded-[20px] border-2 border-dashed border-ds-teal bg-muted">
              {previewUrl ? (
                <img
                  src={previewUrl}
                  alt={t("scan.previewAlt")}
                  className="max-h-[45vh] w-auto object-contain"
                />
              ) : (
                <p className="py-10 text-sm text-muted-foreground">
                  {t("scan.pdf", { name: file?.name ?? "" })}
                </p>
              )}
            </div>
            {v1 && quality !== "ok" ? (
              <div
                role="status"
                data-testid="v1-photo-quality"
                className="space-y-1 rounded-[16px] border border-border bg-ds-yellow-soft p-3 text-sm"
              >
                <p className="font-semibold">{t("v1.scan.retake")}</p>
                <p className="text-muted-foreground">
                  {t(`v1.scan.quality.${quality}` as MessageKey)}
                </p>
              </div>
            ) : null}
            {v1 && mode.simulation && fixtures.data?.fixtures.length ? (
              <label
                className="block space-y-1 rounded-2xl border border-dashed border-border p-3 text-sm"
                data-testid="v1-ocr-fixture"
              >
                <span className="font-medium">{t("v1.scan.fixture")}</span>
                <select
                  className="h-10 w-full rounded-xl border border-input bg-background px-2"
                  value={fixture}
                  onChange={(e) => setFixture(e.target.value)}
                >
                  <option value="">{t("v1.scan.fixtureDefault")}</option>
                  {fixtures.data.fixtures.map((f) => (
                    <option key={f.id} value={f.id}>
                      {locale === "en" ? f.en : f.fr}
                    </option>
                  ))}
                </select>
                <span className="block text-xs text-muted-foreground">
                  {t("v1.scan.fixtureNote")}
                </span>
              </label>
            ) : null}
            <div className="grid grid-cols-2 gap-3">
              <Button variant="outline" size="lg" onClick={reset} disabled={step === "sending"}>
                {t("scan.restart")}
              </Button>
              <Button size="lg" onClick={() => void confirm()} disabled={step === "sending"}>
                {step === "sending" ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {t("scan.confirm")}
              </Button>
            </div>
          </div>
        )}
      </DrawerContent>
    </Drawer>
  );
}

function Choice({
  icon: Icon,
  title,
  text,
  onClick,
  disabled,
}: {
  icon: typeof Camera;
  title: string;
  text: string;
  onClick?: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex items-center gap-4 ds-card p-4 text-left transition-all hover:border-primary/40 hover:shadow-elegant disabled:cursor-not-allowed disabled:opacity-55 disabled:hover:shadow-none"
    >
      <span
        className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-ds-yellow-soft text-primary"
        aria-hidden="true"
      >
        <Icon className="h-5 w-5" />
      </span>
      <span className="min-w-0">
        <span className="block font-semibold">{title}</span>
        <span className="block text-sm text-muted-foreground">{text}</span>
      </span>
    </button>
  );
}
