import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { getAppMode } from "@/lib/v1/receipts-v1.functions";

/** Modèle de données servi (« legacy » tant que le serveur ne dit pas « v1 »). */
export function useAppMode() {
  const fetchMode = useServerFn(getAppMode);
  const q = useQuery({ queryKey: ["app-mode"], queryFn: () => fetchMode(), staleTime: Infinity });
  return {
    ready: q.isSuccess,
    dataModel: q.data?.dataModel ?? "legacy",
    simulation: q.data?.simulation ?? false,
  };
}
