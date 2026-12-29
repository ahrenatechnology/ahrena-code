import { createFileRoute, redirect } from "@tanstack/react-router";

// Memory controls live in the Memory modal; this entry opens it on its Settings section.
export const Route = createFileRoute("/_chat/settings/memory")({
  beforeLoad: () => {
    throw redirect({ to: "/memory", search: { section: "settings" }, replace: true });
  },
});
