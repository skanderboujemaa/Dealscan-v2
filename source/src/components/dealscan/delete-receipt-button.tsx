import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel } from "@/components/ui/alert-dialog";
import { deleteReceipt } from "@/lib/receipts.functions";
import { useLocale } from "@/hooks/use-locale";

export function DeleteReceiptButton({ receiptId, returnToList = false }: { receiptId: string; returnToList?: boolean }) {
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const remove = useServerFn(deleteReceipt);
  const { t } = useLocale();
  const mutation = useMutation({
    mutationFn: () => remove({ data: { receiptId } }),
    onSuccess: async (result) => {
      if (result.status !== "deleted") {
        toast.error(result.status === "processing" ? t("del.processing") : result.status === "has_claim" ? t("del.hasClaim") : t("del.notFound"));
        return;
      }
      setOpen(false);
      toast.success(t("del.done"));
      queryClient.removeQueries({ queryKey: ["receipt", receiptId] });
      queryClient.removeQueries({ queryKey: ["receipt-engine", receiptId] });
      await queryClient.invalidateQueries({ queryKey: ["receipts"] });
      if (returnToList) await navigate({ to: "/tickets" });
    },
    onError: () => toast.error(t("del.failed")),
  });
  return (
    <AlertDialog open={open} onOpenChange={(value) => { if (!mutation.isPending) setOpen(value); }}>
      <AlertDialogTrigger asChild>
        <Button variant="outline" size="sm" className="relative z-10 text-destructive"><Trash2 className="h-4 w-4" />{t("del.button")}</Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("del.title")}</AlertDialogTitle>
          <AlertDialogDescription>{t("del.text")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={mutation.isPending}>{t("common.cancel")}</AlertDialogCancel>
          <Button variant="destructive" disabled={mutation.isPending} onClick={() => mutation.mutate()}>{mutation.isPending ? t("del.deleting") : t("del.confirm")}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
