import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel } from "@/components/ui/alert-dialog";
import { deleteReceipt } from "@/lib/receipts.functions";

export function DeleteReceiptButton({ receiptId, returnToList = false }: { receiptId: string; returnToList?: boolean }) {
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const remove = useServerFn(deleteReceipt);
  const mutation = useMutation({
    mutationFn: () => remove({ data: { receiptId } }),
    onSuccess: async (result) => {
      if (result.status !== "deleted") {
        toast.error(result.status === "processing" ? "Analyse en cours : attendez sa fin avant de supprimer ce ticket." : result.status === "has_claim" ? "Ce ticket est lié à une demande de remboursement et doit être conservé." : "Ticket introuvable.");
        return;
      }
      setOpen(false);
      toast.success("Ticket supprimé.");
      queryClient.removeQueries({ queryKey: ["receipt", receiptId] });
      queryClient.removeQueries({ queryKey: ["receipt-engine", receiptId] });
      await queryClient.invalidateQueries({ queryKey: ["receipts"] });
      if (returnToList) await navigate({ to: "/tickets" });
    },
    onError: () => toast.error("Suppression impossible. Réessayez dans un instant."),
  });
  return (
    <AlertDialog open={open} onOpenChange={(value) => { if (!mutation.isPending) setOpen(value); }}>
      <AlertDialogTrigger asChild>
        <Button variant="outline" size="sm" className="relative z-10 text-destructive"><Trash2 className="h-4 w-4" />Supprimer le ticket</Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Supprimer ce ticket ?</AlertDialogTitle>
          <AlertDialogDescription>Le ticket, son document et ses surveillances seront supprimés définitivement. Les connaissances partagées seront conservées. Un ticket en cours d’analyse ou lié à une demande de remboursement ne peut pas être supprimé.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={mutation.isPending}>Annuler</AlertDialogCancel>
          <Button variant="destructive" disabled={mutation.isPending} onClick={() => mutation.mutate()}>{mutation.isPending ? "Suppression…" : "Supprimer définitivement"}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
