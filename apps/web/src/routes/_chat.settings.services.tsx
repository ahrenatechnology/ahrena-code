import { createFileRoute } from "@tanstack/react-router";
import { ServicesSettingsPanel } from "../components/settings/OwnedMemorySection";

export const Route = createFileRoute("/_chat/settings/services")({
  component: ServicesSettingsPanel,
});
