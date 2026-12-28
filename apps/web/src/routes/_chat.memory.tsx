import { createFileRoute } from "@tanstack/react-router";
import { MemoryWorkspace } from "../components/MemoryWorkspace";

export const Route = createFileRoute("/_chat/memory")({ component: MemoryWorkspace });
