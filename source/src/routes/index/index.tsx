import { createFileRoute, redirect } from "@tanstack/react-router";

// Keep the preview's /index address compatible with the canonical Scanner page.
export const Route = createFileRoute("/index/")({
  beforeLoad: () => {
    throw redirect({ to: "/", replace: true });
  },
});