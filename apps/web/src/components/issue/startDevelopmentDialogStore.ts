import type { EnvironmentId, IssueRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";

export interface StartDevelopmentTarget {
  readonly environmentId: EnvironmentId;
  readonly input: IssueRef & { readonly host: string };
  readonly reference: IssueRef;
}

export const startDevelopmentTargetAtom = Atom.make<StartDevelopmentTarget | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("issues:start-development-dialog"),
);

/** The dialog is hosted at the root, so it outlives the preview card that opened it. */
export function openStartDevelopmentDialog(target: StartDevelopmentTarget): void {
  appAtomRegistry.set(startDevelopmentTargetAtom, target);
}

export function closeStartDevelopmentDialog(target: StartDevelopmentTarget): void {
  if (appAtomRegistry.get(startDevelopmentTargetAtom) === target) {
    appAtomRegistry.set(startDevelopmentTargetAtom, null);
  }
}
