import { useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { Camera, Loader2, Mail, Upload } from "lucide-react";
import { toast } from "sonner";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { checkReceiptFile, sha256Hex } from "@/lib/receipt-file";
import { prepareReceipt, registerReceipt } from "@/lib/receipts.functions";

type Step = "choose" | "preview" | "sending";

export function ScanSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const cameraRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step>("choose");
  const [file, setFile] = useState<File | null>(null);
  const [source, setSource] = useState<"camera" | "upload">("upload");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const prepare = useServerFn(prepareReceipt);
  const register = useServerFn(registerReceipt);
  const navigate = useNavigate();
  const qc = useQueryClient();

  function reset() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setFile(null);
    setPreviewUrl(null);
    setStep("choose");
  }

  function pick(f: File | undefined, src: "camera" | "upload") {
    if (!f) return;
    const check = checkReceiptFile(f.type, f.size);
    if (!check.ok) {
      toast.error(check.reason);
      return;
    }
    setFile(f);
    setSource(src);
    setPreviewUrl(f.type.startsWith("image/") ? URL.createObjectURL(f) : null);
    setStep("preview");
  }

  async function confirm() {
    if (!file) return;
    setStep("sending");
    try {
      const hash = await sha256Hex(await file.arrayBuffer());
      const input = { hash, mime: file.type, size: file.size, source };
      const prep = await prepare({ data: input });
      if (prep.status === "invalid") throw new Error(prep.reason);
      if (prep.status === "duplicate") {
        toast.warning("Ce ticket est déjà enregistré.");
        onOpenChange(false);
        reset();
        void navigate({ to: "/tickets" });
        return;
      }
      const up = await supabase.storage.from("receipts").upload(prep.path, file, { contentType: file.type, upsert: true });
      if (up.error) throw new Error("Échec de l'envoi du fichier.");
      const res = await register({ data: input });
      if (res.status === "invalid") throw new Error(res.reason);
      if (res.status === "duplicate") toast.warning("Ce ticket est déjà enregistré.");
      else toast.success("Ticket reçu. Son analyse automatique est lancée.");
      await qc.invalidateQueries({ queryKey: ["receipts"] });
      onOpenChange(false);
      reset();
      void navigate({ to: "/tickets" });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Une erreur est survenue.");
      setStep("preview");
    }
  }

  return (
    <Drawer open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) reset(); }}>
      <DrawerContent className="mx-auto max-w-lg">
        <DrawerHeader>
          <DrawerTitle>{step === "choose" ? "Scanner un ticket" : "Vérifiez votre ticket"}</DrawerTitle>
          <DrawerDescription>
            {step === "choose" ? "Choisissez comment ajouter votre ticket." : "Assurez-vous que le ticket est entier et lisible."}
          </DrawerDescription>
        </DrawerHeader>
        <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { pick(e.target.files?.[0], "camera"); e.target.value = ""; }} />
        <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf" className="hidden" onChange={(e) => { pick(e.target.files?.[0], "upload"); e.target.value = ""; }} />

        {step === "choose" ? (
          <div className="grid gap-3 px-4 pb-8">
            <Choice icon={Camera} title="Prendre une photo" text="Utilisez l'appareil photo de votre téléphone" onClick={() => cameraRef.current?.click()} />
            <Choice icon={Upload} title="Télécharger un ticket" text="JPEG, PNG, HEIC ou PDF, jusqu'à 15 Mo" onClick={() => fileRef.current?.click()} />
            <Choice icon={Mail} title="Importer par email" text="Bientôt disponible" disabled />
          </div>
        ) : (
          <div className="space-y-4 px-4 pb-8">
            <div className="flex max-h-[45vh] items-center justify-center overflow-hidden rounded-2xl border border-border bg-muted">
              {previewUrl ? (
                <img src={previewUrl} alt="Aperçu du ticket" className="max-h-[45vh] w-auto object-contain" />
              ) : (
                <p className="py-10 text-sm text-muted-foreground">PDF : {file?.name}</p>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Button variant="outline" size="lg" onClick={reset} disabled={step === "sending"}>Recommencer</Button>
              <Button size="lg" onClick={() => void confirm()} disabled={step === "sending"}>
                {step === "sending" ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                Confirmer
              </Button>
            </div>
          </div>
        )}
      </DrawerContent>
    </Drawer>
  );
}

function Choice({ icon: Icon, title, text, onClick, disabled }: { icon: typeof Camera; title: string; text: string; onClick?: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex items-center gap-4 rounded-2xl border border-border bg-card p-4 text-left transition-all hover:border-primary/40 hover:shadow-elegant disabled:cursor-not-allowed disabled:opacity-55 disabled:hover:shadow-none"
    >
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-secondary text-secondary-foreground">
        <Icon className="h-5 w-5" />
      </span>
      <span className="min-w-0">
        <span className="block font-semibold">{title}</span>
        <span className="block text-sm text-muted-foreground">{text}</span>
      </span>
    </button>
  );
}
