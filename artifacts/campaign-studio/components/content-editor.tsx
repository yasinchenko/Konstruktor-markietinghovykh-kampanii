"use client";
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  deleteMaterial,
  getMaterials,
  getGetMaterialsQueryKey,
  previewMaterial,
  saveMaterial,
  useGetMaterials,
  type AssistantInput,
  type AssistantSuggestion,
  type Campaign,
  type MaterialInput,
  type MaterialPreview,
  type MaterialSegment,
} from "@workspace/api-client-react";
import type { AudienceRun } from "@/components/audience-editor";
import { SaveAbort, problem } from "@/lib/util";
import { describeMaterialError as describe, type MaterialMessage as KeyMsg } from "@/lib/material-errors";
import { AssistantPanel } from "@/components/assistant-panel";
import { ExpandableTextField } from "@/components/expandable-text-field";
import { contextKey, overwrites, proposalFields, stageMaterial } from "@/lib/assistant-state";
import { guardedMaterialWrite, insertMaterialVariable, MaterialOverwriteCancelled, reconcileMaterials, sameMaterial as same, variableTarget, type MaterialDraft as Draft } from "@/lib/material-state";

export type Channel = "email" | "sms";
export type ContentEditorHandle = {
  /** Saves every dirty draft through the parent queue. Returns human-readable failures (empty = all saved). */
  flushAllDirty: () => Promise<string[]>;
  hasDirtyForSegment: (id: string) => boolean;
};

type Field = keyof MaterialInput;
const FIELDS: Field[] = ["subject", "preheader", "headline", "body", "cta_label", "cta_url", "accent"];
const MAX: Record<Field, number> = { subject: 200, preheader: 300, headline: 300, body: 10000, cta_label: 120, cta_url: 2048, accent: 7 };
const LABEL: Record<Field, string> = { subject: "Тема письма", preheader: "Прехедер", headline: "Заголовок", body: "Текст", cta_label: "Текст кнопки", cta_url: "Ссылка кнопки", accent: "Акцентный цвет" };
const DEFAULT_ACCENT = "#24565A";
const EMPTY: MaterialInput = { subject: "", preheader: "", headline: "", body: "", cta_label: "", cta_url: "", accent: DEFAULT_ACCENT };
const CH_LABEL: Record<Channel, string> = { email: "Email", sms: "SMS" };
const KNOWN = /\{\{(promo_code|game_url)\}\}/g;

const key = (seg: string, ch: Channel) => seg + ":" + ch;
const splitKey = (k: string) => { const i = k.lastIndexOf(":"); return { seg: k.slice(0, i), ch: k.slice(i + 1) as Channel }; };
type PreviewState = { key: string; sent: MaterialInput; loading: boolean; res?: MaterialPreview; err?: string };

function validate(f: MaterialInput, ch: Channel, usePromo: boolean, useGame: boolean): Partial<Record<Field, string>> {
  const e: Partial<Record<Field, string>> = {};
  for (const name of FIELDS) {
    const v = f[name];
    if (name !== "accent" && v.length > MAX[name]) e[name] = "Не больше " + MAX[name] + " символов.";
    if (name === "accent" || name === "cta_url") continue;
    const rest = v.replace(KNOWN, "");
    if (/[{}]/.test(rest)) e[name] = "Неизвестная или незакрытая переменная. Доступны только {{promo_code}} и {{game_url}}, без пробелов внутри.";
    else if (v.includes("{{promo_code}}") && !usePromo) e[name] = "{{promo_code}} требует модуль «Промокод» (шаг 2).";
    else if (v.includes("{{game_url}}") && !useGame) e[name] = "{{game_url}} требует модуль «Игра» (шаг 2).";
  }
  if (ch === "sms") {
    for (const name of FIELDS) if (name !== "body" && name !== "accent" && f[name]) e[name] = "В SMS это поле не используется.";
    return e;
  }
  if (!/^#[0-9a-fA-F]{6}$/.test(f.accent)) e.accent = "Цвет в формате #RRGGBB.";
  const u = f.cta_url;
  if (u) {
    if (u === "{{game_url}}") { if (!useGame) e.cta_url = "{{game_url}} требует модуль «Игра» (шаг 2)."; }
    else if (/[\s\\\u0000-\u001f\u007f]/.test(u)) e.cta_url = "Ссылка без пробелов, обратных слешей и управляющих символов.";
    else if (/[{}]/.test(u)) e.cta_url = "В ссылке допустима только точная переменная {{game_url}} целиком.";
    else {
      try {
        const p = new URL(u);
        if (!/^https:\/\//i.test(u) || p.protocol !== "https:" || !p.hostname) e.cta_url = "Только абсолютная ссылка https://…";
        else if (p.username || p.password) e.cta_url = "Ссылка не должна содержать логин или пароль.";
      } catch { e.cta_url = "Только абсолютная ссылка https://…"; }
    }
  }
  if (!!f.cta_label !== !!f.cta_url && !e.cta_url) {
    if (!f.cta_label) e.cta_label = "Укажите текст кнопки или очистите ссылку.";
    else e.cta_url = "Укажите ссылку или очистите текст кнопки.";
  }
  return e;
}

type Props = {
  campaignId: string;
  hidden: boolean;
  busy: boolean;
  readOnly: boolean;
  useEmail: boolean;
  useSms: boolean;
  usePromo: boolean;
  useGame: boolean;
  run: AudienceRun;
  onGuard: (reason: string | null) => void;
  onSaving: (saving: boolean) => void;
  onSnapshot: (c: Campaign) => void;
  preparePreview: () => Promise<void>;
  onBack: () => void;
  /** Serialized parent brief + modules (unsaved edits included). */
  assistContext: string;
  revision: number;
  assistBlocked: string | null;
  onSuggest: (body: AssistantInput) => Promise<AssistantSuggestion>;
};

export const ContentEditor = forwardRef<ContentEditorHandle, Props>(function ContentEditor(props, ref) {
  const { campaignId, hidden, busy, readOnly, useEmail, useSms, usePromo, useGame, run, onBack } = props;
  const qc = useQueryClient();
  const q = useGetMaterials(campaignId, { query: { enabled: !!campaignId, queryKey: getGetMaterialsQueryKey(campaignId), refetchOnWindowFocus: true } });
  const data = q.data;

  const onSnapshotRef = useRef(props.onSnapshot); onSnapshotRef.current = props.onSnapshot;
  const onGuardRef = useRef(props.onGuard); onGuardRef.current = props.onGuard;
  const onSavingRef = useRef(props.onSaving); onSavingRef.current = props.onSaving;

  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const knownSegments = useRef(new Map<string, MaterialSegment>());
  const segments = useMemo(() => {
    const s = data?.segments ?? [...knownSegments.current.values()];
    for (const item of s) knownSegments.current.set(item.id, item);
    const result = [...s], seen = new Set(s.map(item => item.id));
    // Another tab can delete an unused segment while this tab has unsaved text.
    // Retain an accessible local entry so the user can copy/discard that text.
    for (const [k, draft] of Object.entries(drafts)) {
      const { seg } = splitKey(k), prior = knownSegments.current.get(seg);
      if (!same(draft.fields, draft.seed) && !seen.has(seg) && prior) {
        result.push({ ...prior, name: prior.name + " (удалён)" }); seen.add(seg);
      }
    }
    return result.sort((a, b) => (a.key === "all" ? -1 : b.key === "all" ? 1 : 0));
  }, [data, drafts]);
  const allId = segments.find((s) => s.key === "all")?.id ?? null;

  // Latest saved server fields; separate draft seeds retain the user's original edits.
  const [base, setBase] = useState<Record<string, MaterialInput | null>>({});
  const baseRef = useRef(base); baseRef.current = base;
  const draftsRef = useRef(drafts); draftsRef.current = drafts;
  const [conflicts, setConflicts] = useState<Record<string, true>>({});
  const conflictsRef = useRef(conflicts); conflictsRef.current = conflicts;
  const lastRev = useRef(-1);

  const isDirty = (d: Draft | undefined) => !!d && !same(d.fields, d.seed);
  function clearConflict(k: string) {
    const next = { ...conflictsRef.current }; delete next[k];
    conflictsRef.current = next; setConflicts(next);
  }

  useEffect(() => {
    if (!data) return;
    if (data.campaign.revision < lastRev.current) return; // stale response
    lastRev.current = data.campaign.revision;
    const server: Record<string, MaterialInput> = {};
    for (const m of data.materials) server[key(m.segment_id, m.channel)] = m.fields;
    const merged = reconcileMaterials(baseRef.current, server, draftsRef.current);
    // Publish the target baselines/conflicts BEFORE the newer campaign revision:
    // a queued write sees both even before React has committed the next render.
    baseRef.current = merged.base;
    conflictsRef.current = { ...conflictsRef.current, ...merged.conflicts };
    setBase(merged.base);
    setConflicts(conflictsRef.current);
    onSnapshotRef.current(data.campaign);
    // Unedited drafts were only views of an old seed — drop them so they re-seed.
    setDrafts((d) => { const o: Record<string, Draft> = {}; for (const [k, v] of Object.entries(d)) if (isDirty(v)) o[k] = v; return o; });
  }, [data]);

  const enabled: Channel[] = [...(useEmail ? ["email" as const] : []), ...(useSms ? ["sms" as const] : [])];
  const [selSeg, setSelSeg] = useState<string | null>(null);
  const [selCh, setSelCh] = useState<Channel>("email");
  const seg = selSeg && segments.some((s) => s.id === selSeg) ? selSeg : allId ?? segments[0]?.id ?? null;
  const ch: Channel = enabled.includes(selCh) ? selCh : enabled[0] ?? "email";
  const curKey = seg ? key(seg, ch) : "";
  const orphan = !!data && !!seg && !data.segments.some(s => s.id === seg);

  function seedFor(s: string, c: Channel, b = baseRef.current): MaterialInput {
    const own = b[key(s, c)];
    if (own) return own;
    if (allId && s !== allId && b[key(allId, c)]) return b[key(allId, c)]!;
    return { ...EMPTY };
  }
  function statusOf(s: string, c: Channel, b = base): "own" | "inherited" | "missing" {
    if (b[key(s, c)]) return "own";
    if (allId && s !== allId && b[key(allId, c)]) return "inherited";
    return "missing";
  }

  const draft = curKey ? drafts[curKey] : undefined;
  const fields = draft?.fields ?? (seg ? seedFor(seg, ch, base) : EMPTY);
  const curDirty = isDirty(draft);
  const status = seg ? statusOf(seg, ch) : "missing";

  const dirtyKeys = Object.keys(drafts).filter((k) => isDirty(drafts[k]));
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const savingRef = useRef(false);
  const locked = busy || !!savingKey || readOnly;

  const guard = dirtyKeys.length ? "Контент: не сохранено вариантов — " + dirtyKeys.length + "." : null;
  useEffect(() => { onGuardRef.current(guard); }, [guard]);
  useEffect(() => () => { onGuardRef.current(null); onSavingRef.current(false); }, []);

  const [errs, setErrs] = useState<Record<string, Partial<Record<Field, string>>>>({});
  const [msgs, setMsgs] = useState<Record<string, KeyMsg | undefined>>({});
  const [flash, setFlash] = useState<string | null>(null);
  useEffect(() => { if (!flash) return; const t = setTimeout(() => setFlash(null), 3200); return () => clearTimeout(t); }, [flash]);

  const segName = (s: string) => segments.find((x) => x.id === s)?.name ?? "сегмент";

  function edit(f: Field, v: string) {
    if (!seg || locked) return;
    const k = curKey;
    setDrafts((d) => {
      const cur = d[k] ?? { fields: seedFor(seg, ch), seed: seedFor(seg, ch) };
      return { ...d, [k]: { ...cur, fields: { ...cur.fields, [f]: v } } };
    });
    setErrs((e) => (e[k]?.[f] ? { ...e, [k]: { ...e[k], [f]: undefined } } : e));
  }

  async function saveKey(k: string): Promise<string | null> {
    const { seg: s, ch: c } = splitKey(k);
    const label = segName(s) + " · " + CH_LABEL[c];
    if (data && !data.segments.some(item => item.id === s)) {
      setMsgs(m => ({ ...m, [k]: { tone: "error", title: "Сегмент удалён", text: "Текст остался на экране. Скопируйте его в существующий сегмент или явно отмените эти правки." } }));
      return label + ": сегмент удалён, ручной текст оставлен на экране.";
    }
    const expected = baseRef.current[k] ?? null;
    const sent = draftsRef.current[k]?.fields ?? seedFor(s, c);
    const v = validate(sent, c, usePromo, useGame);
    if (Object.keys(v).length) { setErrs((e) => ({ ...e, [k]: v })); return label + ": исправьте поля."; }
    savingRef.current = true; setSavingKey(k); onSavingRef.current(true);
    setMsgs((m) => ({ ...m, [k]: undefined })); setErrs((e) => ({ ...e, [k]: {} }));
    try {
      const camp = await run(async (headers) => {
        // A campaign-only refresh can advance the shared revision before the
        // materials query catches up. Read the actual tuple before confirming;
        // If-Match still protects any change between this read and the PUT.
        const fresh = await getMaterials(campaignId);
        qc.setQueryData<Awaited<ReturnType<typeof getMaterials>>>(getGetMaterialsQueryKey(campaignId),
          old => !old || fresh.campaign.revision >= old.campaign.revision ? fresh : old);
        const current = fresh.materials.find(m => m.segment_id === s && m.channel === c)?.fields ?? null;
        return guardedMaterialWrite(!!conflictsRef.current[k], expected, current, label,
          message => window.confirm(message), () => saveMaterial(campaignId, s, c, sent, { headers }));
      });
      lastRev.current = Math.max(lastRev.current, camp.revision);
      setBase((b) => ({ ...b, [k]: sent }));
      baseRef.current = { ...baseRef.current, [k]: sent };
      setDrafts((d) => { if (!d[k] || !same(d[k].fields, sent)) return d; const o = { ...d }; delete o[k]; return o; });
      clearConflict(k);
      setFlash("Сохранено: " + label + ".");
      void qc.invalidateQueries({ queryKey: getGetMaterialsQueryKey(campaignId) });
      void qc.invalidateQueries({ queryKey: ["/api/v1/campaigns/" + campaignId + "/audience"] });
      return null;
    } catch (x) {
      if (x instanceof MaterialOverwriteCancelled) {
        setMsgs(m => ({ ...m, [k]: { tone: "warn", title: "Замена отменена", text: "Серверный материал не изменён. Ваш ручной текст остался на экране." } }));
        return label + ": замена отменена, ручной текст сохранён на экране.";
      }
      const p = problem(x);
      if (p.field && p.status === 422 && FIELDS.includes(p.field as Field)) setErrs((e) => ({ ...e, [k]: { [p.field as Field]: p.message } }));
      else setMsgs((m) => ({ ...m, [k]: describe(x) }));
      return label + ": " + (p.field ? p.message : describe(x).title);
    } finally {
      savingRef.current = false; setSavingKey(null); onSavingRef.current(false);
    }
  }

  async function removeKey(s: string, c: Channel) {
    const k = key(s, c);
    const isAll = s === allId;
    let text = "Удалить собственный вариант «" + segName(s) + "» · " + CH_LABEL[c] + "?";
    if (isAll) {
      const heirs = segments.filter((x) => x.id !== allId && !base[key(x.id, c)]).map((x) => x.name);
      text = "Удалить резервный вариант «all» · " + CH_LABEL[c] + "? " + (heirs.length ? "Без материала останутся сегменты, которые его наследуют: " + heirs.join(", ") + "." : "Сейчас его никто не наследует.");
    } else {
      text += base[key(allId ?? "", c)] ? " Сегмент снова будет получать вариант «all»." : " Резервного варианта «all» нет — сегмент останется без материала.";
    }
    if (isDirty(drafts[k])) text += " Несохранённые правки этого варианта тоже будут отброшены.";
    if (!window.confirm(text)) return;
    savingRef.current = true; setSavingKey(k); onSavingRef.current(true); setMsgs((m) => ({ ...m, [k]: undefined }));
    try {
      const camp = await run((headers) => deleteMaterial(campaignId, s, c, { headers }));
      lastRev.current = Math.max(lastRev.current, camp.revision);
      setBase((b) => ({ ...b, [k]: null }));
      baseRef.current = { ...baseRef.current, [k]: null };
      // Drop the deleted tuple and unedited views that may have been seeded from it.
      setDrafts((d) => { const o: Record<string, Draft> = {}; for (const [dk, dv] of Object.entries(d)) if (dk !== k && isDirty(dv)) o[dk] = dv; return o; });
      clearConflict(k);
      setFlash("Вариант удалён.");
      void qc.invalidateQueries({ queryKey: getGetMaterialsQueryKey(campaignId) });
      void qc.invalidateQueries({ queryKey: ["/api/v1/campaigns/" + campaignId + "/audience"] });
    } catch (x) {
      setMsgs((m) => ({ ...m, [k]: describe(x) }));
    } finally {
      savingRef.current = false; setSavingKey(null); onSavingRef.current(false);
    }
  }

  function discardKey(k: string) {
    if (!window.confirm("Отбросить несохранённые правки этого варианта?")) return;
    setDrafts((d) => { const o = { ...d }; delete o[k]; return o; });
    clearConflict(k);
    setErrs((e) => ({ ...e, [k]: {} }));
  }
  function discardDisabled() {
    if (!window.confirm("Отбросить только НЕСОХРАНЁННЫЕ правки выключенных каналов? Сохранённые материалы останутся.")) return;
    setDrafts(d => Object.fromEntries(Object.entries(d).filter(([k]) => enabled.includes(splitKey(k).ch))));
  }

  const saveKeyRef = useRef(saveKey); saveKeyRef.current = saveKey;
  const enabledRef = useRef(enabled); enabledRef.current = enabled;
  useImperativeHandle(ref, () => ({
    hasDirtyForSegment: (id) => Object.entries(draftsRef.current).some(([k, d]) => splitKey(k).seg === id && isDirty(d)),
    flushAllDirty: async () => {
      const failures: string[] = [];
      const ks = Object.keys(draftsRef.current).filter((k) => isDirty(draftsRef.current[k]));
      for (const k of ks) {
        const { ch: c } = splitKey(k);
        if (!enabledRef.current.includes(c)) { failures.push("Черновик " + CH_LABEL[c] + " не сохранён: канал выключен в модулях."); continue; }
        const r = await saveKeyRef.current(k);
        if (r) failures.push(r);
      }
      return failures;
    },
  }), []);

  // ---- variables
  const inputs = useRef<Partial<Record<Field, HTMLInputElement | HTMLTextAreaElement | null>>>({});
  const [lastFocus, setLastFocus] = useState<Field>("body");
  function insertVar(token: string) {
    const f = variableTarget(ch, lastFocus);
    const el = inputs.current[f];
    const inserted = insertMaterialVariable(fields, ch, lastFocus, token, el?.selectionStart, el?.selectionEnd);
    edit(inserted.target, inserted.value);
    requestAnimationFrame(() => { if (el) { el.focus(); el.setSelectionRange(inserted.caret, inserted.caret); } });
  }

  // ---- preview
  const [preview, setPreview] = useState<PreviewState | null>(null);
  useEffect(() => { setPreview(null); }, [useEmail, useSms, usePromo, useGame]);
  async function runPreview() {
    if (!seg || orphan) return;
    const sent = { ...fields };
    const k = curKey;
    setPreview({ key: k, sent, loading: true });
    try {
      // Persist explicitly chosen modules first; the preview endpoint itself is read-only.
      await props.preparePreview();
      const res = await previewMaterial(campaignId, { segment_id: seg, channel: ch, material: sent });
      setPreview((p) => (p && p.key === k && same(p.sent, sent) ? { ...p, loading: false, res } : p));
    } catch (x) {
      const p = problem(x);
      if (p.status === 422 && p.field && FIELDS.includes(p.field as Field)) setErrs(e => ({ ...e, [k]: { [p.field as Field]: p.message } }));
      setPreview((p) => (p && p.key === k && same(p.sent, sent) ? { ...p, loading: false, err: x instanceof SaveAbort ? describe(x).text : problem(x).message } : p));
    }
  }
  async function refreshKeepingDraft() {
    try {
      await q.refetch({ throwOnError: true });
      setMsgs(m => ({ ...m, [curKey]: undefined }));
      setFlash("Данные обновлены. Ваши несохранённые правки на месте.");
    } catch (x) { setMsgs(m => ({ ...m, [curKey]: describe(x) })); }
  }
  // ---- AI assistant: proposals are staged into the drafts map only; saving uses the normal guarded path.
  const assistKey = contextKey({ brief: props.assistContext, seg, ch, fields, enabled, usePromo, useGame });
  function applyProposal(sg: AssistantSuggestion): boolean {
    const m = sg.proposal.material;
    if (!m || !seg || orphan || locked) return false;
    if (sg.segment_id !== seg || sg.channel !== ch || !enabled.includes(ch)) return false;
    const k = curKey;
    const seedNow = seedFor(seg, ch);
    const cur = draftsRef.current[k] ?? { fields: seedNow, seed: seedNow };
    const next = stageMaterial(cur.fields, m, ch);
    const names: string[] = proposalFields(ch);
    const lost = overwrites(cur.fields as unknown as Record<string, string>, next as unknown as Record<string, string>, names);
    if (lost.length && !window.confirm("Заменить или очистить текущий текст (" + lost.map(f => LABEL[f as Field] + (next[f as Field] === "" ? " — будет очищено" : "")).join(", ") + ") предложением помощника? Изменится только черновик на экране, сохранение — обычной кнопкой. При отказе останутся обе версии.")) return false;
    const staged = { ...draftsRef.current, [k]: { seed: cur.seed, fields: next } };
    draftsRef.current = staged;
    setDrafts(staged);
    setErrs(e => ({ ...e, [k]: {} }));
    return true;
  }
  const assistant = (
    <AssistantPanel kind="content" contextKey={assistKey} revision={props.revision}
      segmentId={seg} segmentLabel={seg ? segName(seg) : undefined} channel={ch} material={fields}
      disabledReason={readOnly ? "Кампания уже не черновик." : orphan ? "Сегмент удалён — помощник для него недоступен." : props.assistBlocked}
      onSuggest={props.onSuggest} onApply={applyProposal} />
  );
  const previewFresh = !!preview && !orphan && preview.key === curKey && same(preview.sent, fields);

  // ---------------- render
  // The assistant stays mounted in every branch (same position) so in-flight requests and results survive.
  const showAssist = !hidden && enabled.length > 0 && !!seg && !(!data && q.isLoading);
  return <>{renderBody()}<div hidden={!showAssist}>{assistant}</div></>;
  function renderBody() {
  if (hidden) return <div hidden data-testid="section-content" />;
  if (enabled.length === 0) {
    return (
      <div className="locked" data-testid="empty-content-channels" style={{ animation: "rise .4s var(--ease) both" }}>
        <div className="eyebrow">Шаг 4 · Контент</div>
        <h3>Каналы не выбраны</h3>
        <p>Контент пишется для Email и SMS. Включите хотя бы один канал на шаге «Модули» — мы ничего не включаем за вас.</p>
        {dirtyKeys.length > 0 && <p role="alert">Неотправленные правки выключенных каналов остались на экране. Верните канал, чтобы сохранить их, или <button type="button" className="btn-link" onClick={discardDisabled}>отбросьте эти правки</button>.</p>}
        <button className="btn" onClick={onBack} data-testid="button-content-to-modules">Вернуться к модулям</button>
      </div>
    );
  }

  const fe = errs[curKey] ?? {};
  const msg = msgs[curKey];
  const heirs = seg === allId ? segments.filter((x) => x.id !== allId && !base[key(x.id, ch)]) : [];
  const smsChars = [...fields.body].length;
  const vars = [
    { token: "{{promo_code}}", ok: usePromo, why: "включите модуль «Промокод»" },
    { token: "{{game_url}}", ok: useGame, why: "включите модуль «Игра»" },
  ];

  const field = (f: Field, multiline = false, help?: string) => (
    <ExpandableTextField key={curKey + ":" + f} id={"material-" + f} label={LABEL[f]} value={fields[f]}
      count={(f === "body" && ch === "sms" ? smsChars : fields[f].length) + " / " + MAX[f]}
      multiline={multiline} mono={f === "cta_url"} help={help} error={fe[f]}
      inputRef={element => { inputs.current[f] = element; }}
      onFocus={() => setLastFocus(f)} onChange={value => edit(f, value)} />
  );

  return (
    <fieldset disabled={locked} className="ct" data-testid="section-content" style={{ border: 0, padding: 0, margin: 0, minWidth: 0, width: "100%", animation: "rise .4s var(--ease) both" }}>
      <div className="aud-head">
        <div>
          <div className="eyebrow">Шаг 4 · Контент</div>
          <p className="aud-lede">Тексты для каждого сегмента. Вариант «all» — резерв для всех, у кого нет своего. Рассылку CampoView не делает: вы получаете готовые материалы.</p>
        </div>
      </div>

      {readOnly && <div className="notice notice-info"><div><strong>Только просмотр</strong>Кампания уже не черновик — материалы зафиксированы.</div></div>}
      {flash && <div className="aud-flash" role="status" data-testid="status-content-flash">{flash}</div>}
      {dirtyKeys.some(k => !enabled.includes(splitKey(k).ch)) && <div className="notice notice-warn"><div>
        <strong>Есть правки выключенного канала</strong>Верните его в модулях, чтобы сохранить текст, или <button type="button" className="btn-link" onClick={discardDisabled}>отбросьте только эти правки</button>. Сохранённые материалы не удалятся.
      </div></div>}
      {q.isError && (
        <div className="notice notice-error" role="alert" data-testid="error-materials"><div>
          <strong>{data ? "Не удалось обновить материалы — показаны прежние" : "Материалы не загрузились"}</strong>{problem(q.error).message}
          <div className="actions"><button type="button" className="btn btn-sm" onClick={() => q.refetch()} data-testid="button-retry-materials">Повторить</button></div>
        </div></div>
      )}

      {!data && q.isLoading ? (
        <><div className="skel" style={{ height: 48 }} /><div className="skel" style={{ height: 320 }} /></>
      ) : seg && (
        <div className="ct-grid">
          <aside className="ct-side">
            {enabled.length > 1 && (
              <div className="tabs ct-tabs" role="tablist" aria-label="Канал">
                {enabled.map((c) => (
                  <button key={c} type="button" role="tab" aria-selected={ch === c} onClick={() => setSelCh(c)} data-testid={"tab-channel-" + c}>{CH_LABEL[c]}</button>
                ))}
              </div>
            )}
            {enabled.length === 1 && <div className="eyebrow" style={{ marginBottom: 8 }}>Канал: {CH_LABEL[ch]}</div>}
            <ul className="ct-segs">
              {segments.map((s) => {
                const st = statusOf(s.id, ch);
                const d = isDirty(drafts[key(s.id, ch)]);
                return (
                  <li key={s.id}>
                    <button type="button" className={"ct-seg" + (s.id === seg ? " on" : "")} onClick={() => setSelSeg(s.id)} data-testid={"button-content-segment-" + s.key}>
                      <code className="seg-key">{s.key}</code>
                      <span className="ct-seg-name">{s.name}</span>
                      <span className={"ct-st ct-st-" + st}>{st === "own" ? "свой" : st === "inherited" ? "из all" : "нет"}{d && <i className="ct-dirty" title="Есть несохранённые правки" />}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {enabled.length > 1 && dirtyKeys.some((k) => splitKey(k).ch !== ch) && (
              <p className="mute" style={{ marginTop: 10 }}>В другом канале есть несохранённые правки — они на месте.</p>
            )}
          </aside>

          <div className="ct-main">
            {orphan && <div className="notice notice-warn" role="alert" data-testid="notice-deleted-content-segment"><div>
              <strong>Сегмент удалён в другом окне</strong>Ручной текст остался доступен. Скопируйте его в нужный сегмент перед отменой этих правок. Сохранение в удалённый сегмент невозможно.
            </div></div>}
            {!orphan && <div className={"ct-status ct-status-" + status} data-testid="status-material-source">
              {status === "own" && <><strong>Собственный вариант</strong> «{segName(seg)}» · {CH_LABEL[ch]}.</>}
              {status === "inherited" && <><strong>Наследуется из «all»</strong> Сегмент получает резервный вариант. Если изменить текст и сохранить, появится собственный вариант этого сегмента — «all» не изменится.</>}
              {status === "missing" && <><strong>Материала нет</strong>{seg === allId ? " Резерв «all» пуст: сегменты без своего варианта останутся без материала." : " Ни своего варианта, ни резерва «all». Заполните и сохраните."}</>}
            </div>}
            {seg === allId && heirs.length > 0 && (
              <div className="notice notice-warn" data-testid="notice-all-heirs"><div><strong>Это резерв для {heirs.length} сегм.</strong>Изменения «all» увидят: {heirs.map((h) => h.name).join(", ")}.</div></div>
            )}
            {conflicts[curKey] && (
              <div className="notice notice-warn" role="alert" data-testid="notice-material-conflict"><div>
                <strong>Этот вариант изменился на сервере</strong>Ваш текст сохранён на экране. Сохранение запишет вашу версию; «Отменить правки» покажет серверную.
              </div></div>
            )}
            {msg && (
              <div className={"notice " + (msg.tone === "warn" ? "notice-warn" : "notice-error")} role="alert" data-testid="error-material"><div>
                <strong>{msg.title}</strong>{msg.text}
                {msg.tone === "warn" && <div className="actions"><button type="button" className="btn btn-ghost btn-sm" onClick={() => void refreshKeepingDraft()}>Обновить данные, оставив мой текст</button></div>}
                <div className="actions"><button type="button" className="btn btn-ghost btn-sm" onClick={() => setMsgs((m) => ({ ...m, [curKey]: undefined }))}>Понятно</button></div>
              </div></div>
            )}

            <div className="ct-vars" data-testid="panel-variables">
              <span className="eyebrow">Переменные</span>
              {vars.map((v) => (
                <button key={v.token} type="button" className="ct-var" disabled={!v.ok} title={v.ok ? "Вставить в позицию курсора" : v.why}
                  onClick={() => insertVar(v.token)} data-testid={"button-insert-" + v.token.replace(/[{}]/g, "")}>{v.token}</button>
              ))}
              <small>{vars.some((v) => !v.ok) ? "Недоступные: " + vars.filter((v) => !v.ok).map((v) => v.why).join(", ") + "." : "Вставляется туда, где стоит курсор в текстовом поле."}</small>
            </div>

            {ch === "email" ? (
              <>
                {field("subject", false, "Пустая тема допустима как черновик.")}
                <div className="two">{field("preheader")}{field("headline")}</div>
                {field("body", true)}
                <div className="two">
                  {field("cta_label")}
                  <div>
                    {field("cta_url", false, "https://… или точно {{game_url}}. Кнопка — вместе с текстом, либо обе пустые.")}
                    {useGame && fields.cta_url !== "{{game_url}}" && (
                      <button type="button" className="btn-link ct-small" onClick={() => edit("cta_url", "{{game_url}}")} data-testid="button-cta-game-url">Подставить {"{{game_url}}"}</button>
                    )}
                  </div>
                </div>
                <label className="fld ct-fld">
                  <span className="ct-fld-top">{LABEL.accent}</span>
                  <span className="ct-accent">
                    <input type="color" value={/^#[0-9a-fA-F]{6}$/.test(fields.accent) ? fields.accent : DEFAULT_ACCENT} onChange={(e) => edit("accent", e.target.value)} aria-label="Выбрать цвет" data-testid="input-material-accent-picker" />
                    <input className="input mono" value={fields.accent} maxLength={7} onChange={(e) => edit("accent", e.target.value)} aria-invalid={!!fe.accent} data-testid="input-material-accent" />
                  </span>
                  {fe.accent && <span className="err">{fe.accent}</span>}
                </label>
              </>
            ) : (
              <>
                {field("body", true, "Считаются символы Unicode. Число SMS-частей зависит от оператора — мы его не обещаем.")}
              </>
            )}

            <div className="ct-actions">
              <button type="button" className="btn btn-sm" onClick={() => void saveKey(curKey)} disabled={orphan || (!curDirty && status === "own")} data-testid="button-save-material">
                {savingKey === curKey ? "Сохраняем…" : status === "inherited" && !curDirty ? "Скопировать в свой вариант" : "Сохранить вариант"}
              </button>
              {curDirty && <button type="button" className="btn btn-ghost btn-sm" onClick={() => discardKey(curKey)} data-testid="button-discard-material">Отменить правки</button>}
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void runPreview()} disabled={orphan || preview?.loading} data-testid="button-preview-material">Тестовый предпросмотр</button>
              {status === "own" && (
                <button type="button" className="btn-link danger ct-del" onClick={() => void removeKey(seg, ch)} data-testid="button-delete-material">
                  {seg === allId ? "Удалить резерв «all»" : "Удалить свой вариант"}
                </button>
              )}
            </div>

            {preview && preview.key === curKey && (
              <div className="ct-preview" data-testid="panel-preview">
                <div className="ct-preview-head">
                  <span className="tag tag-guest">только тест</span>
                  <span className="mute">Тестовые значения: TEST-PROMO-CODE и https://example.invalid/test-game. Ссылки в предпросмотре отключены.</span>
                </div>
                {preview.loading ? <div className="skel" style={{ height: 200 }} /> : !previewFresh ? (
                  <div className="notice notice-info" data-testid="status-preview-outdated"><div><strong>Предпросмотр устарел</strong>Материал или сегмент изменился после запроса. {!orphan && <button type="button" className="btn-link" onClick={() => void runPreview()}>Обновить</button>}</div></div>
                ) : preview.err ? (
                  <div className="notice notice-error" role="alert"><div><strong>Предпросмотр не построен</strong>{preview.err}</div></div>
                ) : preview.res && (
                  <>
                    {preview.res.warnings.length > 0 && (
                      <ul className="ct-warn" data-testid="list-preview-warnings">{preview.res.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
                    )}
                    {preview.res.subject !== null && <div className="ct-subj" data-testid="text-preview-subject"><span className="eyebrow">Тема</span>{preview.res.subject || <em className="mute">пусто</em>}</div>}
                    {preview.res.html !== null && (
                      <iframe className="ct-frame" sandbox="" srcDoc={preview.res.html} title="Тестовый предпросмотр письма" referrerPolicy="no-referrer" data-testid="frame-preview" />
                    )}
                    {preview.res.sms !== null && <pre className="ct-sms" data-testid="text-preview-sms">{preview.res.sms}</pre>}
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <div style={{ marginTop: 24 }}>
        <button type="button" className="btn btn-ghost" onClick={onBack} data-testid="button-content-back">Назад к модулям</button>
      </div>
    </fieldset>
  );
  }
});
