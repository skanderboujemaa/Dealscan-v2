// Profil V1 : statut de membre du magasin, demandé une seule fois ici. Sert au délai (ex. 30 ou 60 jours) ;
// « Je ne sais pas » garde le délai membre « à confirmer ».
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { useLocale } from "@/hooks/use-locale";
import { MEMBER_CHOICES, type MemberChoice } from "@/lib/v1/profile-v1";
import { getMyMemberStatusV1, setMyMemberStatusV1 } from "@/lib/v1/profile-v1.functions";

export function MemberStatusV1() {
  const { user } = useAuth();
  const { t } = useLocale();
  const qc = useQueryClient();
  const get = useServerFn(getMyMemberStatusV1);
  const set = useServerFn(setMyMemberStatusV1);
  const q = useQuery({ queryKey: ["v1-member", user?.id], enabled: !!user, queryFn: () => get() });
  const m = useMutation({
    mutationFn: (member: MemberChoice) => set({ data: { member } }),
    onSuccess: () => {
      toast.success(t("v1.profile.memberSaved"));
      void qc.invalidateQueries({ queryKey: ["v1-member"] });
      void qc.invalidateQueries({ queryKey: ["v1-receipt"] });
      void qc.invalidateQueries({ queryKey: ["v1-receipts"] });
      void qc.invalidateQueries({ queryKey: ["v1-home"] });
      void qc.invalidateQueries({ queryKey: ["v1-wallet"] });
    },
    onError: () => toast.error(t("v1.profile.memberFailed")),
  });
  const current = q.data?.member;
  return (
    <section
      className="mb-4 space-y-3 rounded-3xl border border-border bg-card p-5"
      data-testid="v1-member-status"
    >
      <h2 className="font-bold">{t("v1.profile.memberTitle")}</h2>
      <p className="text-xs text-muted-foreground">{t("v1.profile.memberHelp")}</p>
      <div role="radiogroup" aria-label={t("v1.profile.memberTitle")} className="grid gap-2">
        {MEMBER_CHOICES.map((c) => (
          <label
            key={c}
            className={`flex cursor-pointer items-center gap-2 rounded-2xl border p-3 text-sm ${current === c ? "border-primary" : "border-border"}`}
          >
            <input
              type="radio"
              name="v1-member"
              value={c}
              checked={current === c}
              disabled={!q.isSuccess || m.isPending}
              onChange={() => m.mutate(c)}
            />
            {t(`v1.profile.member.${c}`)}
          </label>
        ))}
      </div>
    </section>
  );
}
