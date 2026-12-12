import type { MaterialInput } from "@workspace/api-client-react";

export type MaterialDraft = { fields: MaterialInput; seed: MaterialInput };
type Baselines = Record<string, MaterialInput | null>;
const names: (keyof MaterialInput)[] = ["subject", "preheader", "headline", "body", "cta_label", "cta_url", "accent"];
export const sameMaterial = (a: MaterialInput | null | undefined, b: MaterialInput | null | undefined) =>
  a == null || b == null ? a == null && b == null : names.every(f => a[f] === b[f]);

export function reconcileMaterials(previous: Baselines, server: Baselines, drafts: Record<string, MaterialDraft>) {
  const base: Baselines = { ...previous };
  const conflicts: Record<string, true> = {};
  for (const k of new Set([...Object.keys(previous), ...Object.keys(server), ...Object.keys(drafts)])) {
    const before = previous[k] ?? null, after = server[k] ?? null, draft = drafts[k];
    // Absence IS a null baseline, not an uninitialized state: another tab may
    // have created this tuple while the local user was composing a new variant.
    if (!sameMaterial(before, after) && draft && !sameMaterial(draft.fields, draft.seed)) conflicts[k] = true;
    base[k] = after;
  }
  return { base, conflicts };
}

export class MaterialOverwriteCancelled extends Error {
  constructor() { super("material-overwrite-cancelled"); }
}
/** Runs INSIDE the serialized write, after the brief save. A snapshot arriving
 * while queued must not turn a previously approved save into a silent overwrite. */
export function guardedMaterialWrite<T>(
  conflicted: boolean, expected: MaterialInput | null, current: MaterialInput | null,
  label: string, confirm: (message: string) => boolean, write: () => T,
): T {
  if ((conflicted || !sameMaterial(expected, current)) &&
      !confirm("Этот материал изменился на сервере. Заменить его вашей ручной версией — «" + label + "»?")) {
    throw new MaterialOverwriteCancelled();
  }
  return write();
}

export function variableTarget(channel: "email" | "sms", requested: keyof MaterialInput): keyof MaterialInput {
  return channel === "sms" || requested === "accent" || requested === "cta_url" ? "body" : requested;
}
export function insertMaterialVariable(
  fields: MaterialInput, channel: "email" | "sms", requested: keyof MaterialInput,
  token: string, start?: number | null, end?: number | null,
) {
  const target = variableTarget(channel, requested), text = fields[target];
  const from = Math.max(0, Math.min(start ?? text.length, text.length));
  const to = Math.max(from, Math.min(end ?? from, text.length));
  return { target, value: text.slice(0, from) + token + text.slice(to), caret: from + token.length };
}
