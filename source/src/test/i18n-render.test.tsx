import { expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { OriginalDocumentButton } from "@/components/dealscan/original-document";
import { LocaleContext } from "@/hooks/use-locale";

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ session: { access_token: "local-test" }, user: { id: "owner" } }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    storage: { from: () => ({ download: vi.fn(), list: async () => ({ data: [{ name: "original.png" }], error: null }) }) },
    auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }) },
  },
}));

const view = (locale: "fr" | "en") =>
  render(
    <LocaleContext.Provider value={locale}>
      <QueryClientProvider client={new QueryClient()}>
        <OriginalDocumentButton path="owner/original.png" mimeType="image/png" />
      </QueryClientProvider>
    </LocaleContext.Provider>,
  );

it("renders the same component in English or French from the locale context", () => {
  expect(view("en").getByRole("button", { name: "View original document" })).toBeInTheDocument();
  expect(view("fr").getByRole("button", { name: "Voir le document original" })).toBeInTheDocument();
});
