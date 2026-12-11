import type { ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { appAtomRegistry } from "../rpc/atomRegistry";

export const explicitHandoffDialogAtom = Atom.make<ScopedThreadRef | null>(null).pipe(
  Atom.keepAlive,
);

export function openExplicitHandoffDialog(thread: ScopedThreadRef): void {
  appAtomRegistry.set(explicitHandoffDialogAtom, thread);
}
