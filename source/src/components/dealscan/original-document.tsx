import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { ownReceiptPath } from "@/lib/x1-session";

/** Keep the private original inside the receipt page, never navigate to storage. */
export function OriginalDocumentButton({ path, mimeType }: { path: string; mimeType: string }) {
  const { session, user } = useAuth();
  const queryClient = useQueryClient();
  const allowed = !!session && !!user && ownReceiptPath(path, user.id);
  const [documentUrl, setDocumentUrl] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const document = useQuery({
    queryKey: ["receipt-original", user?.id, path],
    enabled: open && allowed,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    queryFn: async () => {
      if (!allowed) throw new Error("Document indisponible");
      const { data, error } = await supabase.storage.from("receipts").download(path);
      if (error || !data) throw new Error("Document indisponible");
      return data;
    },
  });
  // A receipt with no stored file (e.g. synthetic test data) must not offer a viewer that can only fail.
  const presence = useQuery({
    queryKey: ["receipt-original-exists", user?.id, path],
    enabled: allowed,
    retry: false,
    queryFn: async () => {
      if (!allowed) return false;
      const slash = path.lastIndexOf("/");
      const name = path.slice(slash + 1);
      const { data, error } = await supabase.storage.from("receipts").list(path.slice(0, Math.max(slash, 0)), { search: name, limit: 5 });
      if (error || !data) return null; // unknown: keep the button usable
      return data.some((file) => file.name === name);
    },
  });
  const missing = presence.data === false;
  useEffect(() => {
    if (!open || !allowed || !document.data) { setDocumentUrl(null); return; }
    const url = URL.createObjectURL(document.data);
    setDocumentUrl(url);
    return () => { URL.revokeObjectURL(url); setDocumentUrl(null); };
  }, [open, allowed, user?.id, path, document.data]);
  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") {
        setOpen(false);
        for (const prefix of ["receipt-original", "receipt-original-exists"]) {
          void queryClient.cancelQueries({ queryKey: [prefix] });
          queryClient.removeQueries({ queryKey: [prefix] });
        }
      }
    });
    return () => data.subscription.unsubscribe();
  }, [queryClient]);
  const pdf = mimeType === "application/pdf";

  return (
    <Dialog open={open && allowed} onOpenChange={(value) => { setOpen(value); setZoomed(false); setImageFailed(false); }}>
      <DialogTrigger asChild><Button size="sm" variant="outline" disabled={missing || !allowed} title={missing ? "Aucun document n’est conservé pour ce ticket." : undefined}>{missing ? "Document original indisponible" : "Voir le document original"}</Button></DialogTrigger>
      <DialogContent className="flex h-[90dvh] max-h-[900px] w-[calc(100%-1rem)] max-w-4xl flex-col gap-3 overflow-hidden rounded-2xl p-3 sm:p-5">
        <div className="shrink-0 pr-8">
          <DialogTitle>Document original</DialogTitle>
          <DialogDescription className="mt-1">Le document conservé avec votre ticket.</DialogDescription>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
          <DialogClose asChild>
            <Button size="sm" variant="outline"><ArrowLeft className="h-4 w-4" /> Retour au ticket</Button>
          </DialogClose>
          {!pdf && documentUrl && !imageFailed ? (
            <Button size="sm" variant="ghost" onClick={() => setZoomed(!zoomed)}>
              {zoomed ? <ZoomOut className="h-4 w-4" /> : <ZoomIn className="h-4 w-4" />}
              {zoomed ? "Ajuster à l’écran" : "Agrandir"}
            </Button>
          ) : null}
        </div>
        <div className="min-h-0 min-w-0 flex-1 overflow-auto rounded-xl border border-border bg-muted/30">
          {document.isPending ? <p role="status" className="p-4 text-sm text-muted-foreground">Chargement du document…</p> : null}
          {document.isError || imageFailed ? (
            <div className="space-y-3 p-4">
              <p role="alert" className="text-sm text-destructive">Impossible d’afficher le document original. Vous pouvez revenir au ticket ou réessayer.</p>
              <Button size="sm" variant="outline" onClick={() => { setImageFailed(false); void document.refetch(); }}>Réessayer</Button>
            </div>
          ) : documentUrl ? pdf ? (
            <iframe title="Ticket original PDF" src={`${documentUrl}#view=FitH`} className="h-full w-full border-0" />
          ) : (
            <img
              src={documentUrl}
              alt="Document original du ticket"
              className={zoomed ? "block h-auto w-[200%] max-w-none" : "block h-full w-full object-contain"}
              onError={() => setImageFailed(true)}
            />
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}