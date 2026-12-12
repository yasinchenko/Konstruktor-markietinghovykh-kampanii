"use client";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  actCampaignWorkspace,
  claimCampaign,
  getGetCampaignWorkspaceQueryKey,
  useGetCampaignWorkspace,
  useGetMaterials,
  type WorkspaceResult,
  getGetCampaignQueryKey,
  getListCampaignsQueryKey,
  getGetMaterialsQueryKey,
  suggestCampaign,
  updateCampaign,
  useGetCampaign,
  type AssistantInput,
  type AssistantSuggestion,
  type Campaign,
  type CampaignUpdate,
} from "@workspace/api-client-react";
import { ASSISTANT_TIMEOUT_MS, AssistantContextChanged, AssistantTimeout, contextKey } from "@/lib/assistant-state";
import { briefBlockReason } from "@/lib/brief-readiness";
import { Topbar } from "@/components/topbar";
import { EmotionPicker } from "@/components/emotion-picker";
import { ModulePicker } from "@/components/module-picker";
import type { Emotion } from "@/lib/campaign-idea";
import { useAuth } from "@/components/auth";
import { STEPS, STATUS_LABEL, SaveAbort, fmtDate, isRevisionConflict, isoToLocal, localToIso, navGuard, problem, rememberRecent } from "@/lib/util";
import { AudienceEditor, fetchAudienceSnapshot, type AudienceRun } from "@/components/audience-editor";
import { protectEditorNavigation } from "@/lib/navigation-guard";
import { ContentEditor, type ContentEditorHandle } from "@/components/content-editor";
import { PlanStudio } from "@/components/plan-studio";
import { MechanicsStep } from "@/components/mechanics-editor";
import { LaunchPanel } from "@/components/launch-panel";
import { AssetPanel } from "@/components/asset-panel";
import { hasPending, isUncertain, uuid, type ActRun } from "@/lib/workspace";

type Form = {
  title: string; organization_name: string; goal: string; offer: string; terms: string; emotion: Emotion | null; step: number;
  use_email: boolean; use_sms: boolean; use_promo: boolean; use_game: boolean;
  starts_at: string; ends_at: string; // datetime-local strings
};
const KEYS = ["title", "organization_name", "goal", "offer", "terms", "emotion", "step", "use_email", "use_sms", "use_promo", "use_game", "starts_at", "ends_at"] as const;

function toForm(c: Campaign): Form {
  return {
    title: c.title, organization_name: c.organization_name ?? "", goal: c.goal, offer: c.offer, terms: c.terms, emotion: (c.emotion ?? null) as Emotion | null, step: c.step,
    use_email: c.use_email, use_sms: c.use_sms, use_promo: c.use_promo, use_game: c.use_game,
    starts_at: isoToLocal(c.starts_at), ends_at: isoToLocal(c.ends_at),
  };
}
function diff(a: Form, b: Form, includeStep = true): CampaignUpdate {
  const out: Record<string, unknown> = {};
  for (const k of KEYS) {
    if (k === "step" && !includeStep) continue;
    if (a[k] !== b[k]) out[k] = k === "starts_at" || k === "ends_at" ? localToIso(a[k] as string) : a[k];
  }
  return out as CampaignUpdate;
}

export default function CampaignPage() {
  const params = useParams<{ id: string }>();
  const id = String(params?.id ?? "");
  const qc = useQueryClient();
  const { session, openAuth } = useAuth();
  const q = useGetCampaign(id, { query: { enabled: !!id, queryKey: getGetCampaignQueryKey(id) } });
  const router = useRouter();
  // Workspace snapshot: polled every 2 s ONLY while a job is pending. GET never triggers model calls.
  const wsQ = useGetCampaignWorkspace(id, { query: { enabled: !!id, queryKey: getGetCampaignWorkspaceQueryKey(id), refetchInterval: (query) => (hasPending(query.state.data) ? 2000 : false) } });
  const matQ = useGetMaterials(id, { query: { enabled: !!id, queryKey: getGetMaterialsQueryKey(id) } });

  const [form, setForm] = useState<Form | null>(null);
  const baseline = useRef<Form | null>(null);
  const revision = useRef(0);
  const initFor = useRef<string | null>(null);
  const [baseVer, setBaseVer] = useState(0); // re-render when baseline moves
  const [conflict, setConflict] = useState<number | null>(null);
  const [fieldErr, setFieldErr] = useState<{ field?: string; message: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const formRef = useRef<Form | null>(null);
  formRef.current = form;

  const adopt = useCallback((c: Campaign, replaceForm: boolean, preserveStep = false) => {
    const f = toForm(c);
    baseline.current = f;
    revision.current = c.revision;
    if (replaceForm) setForm(old => preserveStep && old ? { ...f, step: old.step } : f);
    setBaseVer((v) => v + 1);
  }, []);

  // Init once per id; later refetches only adopt when there are no local edits.
  useEffect(() => {
    const c = q.data;
    if (!c) return;
    if (initFor.current !== id) {
      initFor.current = id;
      rememberRecent(id);
      adopt(c, true);
      return;
    }
    const cur = formRef.current;
    const clean = cur && baseline.current && Object.keys(diff(cur, baseline.current, false)).length === 0;
    if (c.revision > revision.current && clean && conflict === null) adopt(c, true, true);
  }, [q.data, id, adopt, conflict]);

  const dirty = !!form && !!baseline.current && Object.keys(diff(form, baseline.current, false)).length > 0;
  void baseVer;
  // Every saved revision can change release checks, including material/audience
  // mutations outside workspace actions. Invalidate once, without polling or edits.
  useEffect(() => {
    const key = getGetCampaignWorkspaceQueryKey(id);
    const snapshot = qc.getQueryData<WorkspaceResult["workspace"]>(key);
    if (snapshot && snapshot.campaign.revision < revision.current) void qc.invalidateQueries({ queryKey: key });
  }, [baseVer, id, qc, wsQ.data?.campaign.revision]);
  const [audGuard, setAudGuard] = useState<string | null>(null);
  const [audBusy, setAudBusy] = useState(0);
  const busy = audBusy > 0;
  const [contentGuard, setContentGuard] = useState<string | null>(null);
  const [mechGuard, setMechGuard] = useState<string | null>(null);
  const [mechanicsReset, setMechanicsReset] = useState(0);
  const [wsBusy, setWsBusy] = useState(0);
  const [contentSaving, setContentSaving] = useState(false);
  const [contentEpoch, setContentEpoch] = useState(0);
  const contentRef = useRef<ContentEditorHandle>(null);
  /** Saves dirty manual content (after the brief). Returns failures; empty = all good. */
  const flushContent = useCallback(async (): Promise<string[]> => (contentRef.current ? contentRef.current.flushAllDirty() : []), []);

  useEffect(() => {
    navGuard.dirty = dirty || !!audGuard || !!contentGuard || !!mechGuard || busy;
    navGuard.busy = busy;
  }, [dirty, audGuard, contentGuard, mechGuard, busy]);
  useEffect(() => protectEditorNavigation(), []);
  useEffect(() => () => { navGuard.dirty = false; navGuard.busy = false; }, []);

  // Serialized save queue: every save (and every audience mutation) waits for the previous one.
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const enqueue = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const p = chain.current.then(fn, fn);
    chain.current = p.catch(() => undefined);
    return p;
  }, []);
  const doSaveRef = useRef<() => Promise<Campaign | null>>(async () => null);
  const saveNow = useCallback((): Promise<Campaign | null> => enqueue(() => doSaveRef.current()), [enqueue]);
  {
    const run = async (): Promise<Campaign | null> => {
      const cur = formRef.current, base = baseline.current;
      if (!cur || !base) return null;
      const cached = qc.getQueryData<Campaign>(getGetCampaignQueryKey(id));
      if (cached && cached.status !== "draft") return cached;
      const patch = diff(cur, base);
      if (Object.keys(patch).length === 0) return qc.getQueryData<Campaign>(getGetCampaignQueryKey(id)) ?? null;
      const c = await updateCampaign(id, patch, { headers: { "If-Match": String(revision.current) } });
      baseline.current = { ...base, ...pick(cur, patch) };
      revision.current = c.revision;
      setBaseVer((v) => v + 1);
      qc.setQueryData(getGetCampaignQueryKey(id), c);
      return c;
    };
    doSaveRef.current = run;
  }

  /** Accept a server campaign without ever overwriting local brief edits. */
  const absorb = useCallback((c: Campaign) => {
    if (c.revision <= revision.current || !baseline.current) return;
    const sameBrief = Object.keys(diff(toForm(c), baseline.current, false)).length === 0;
    const cur = formRef.current;
    const clean = !!cur && Object.keys(diff(cur, baseline.current, false)).length === 0;
    if (sameBrief) {
      revision.current = c.revision;
      setConflict(null);
      qc.setQueryData(getGetCampaignQueryKey(id), c);
      setBaseVer((v) => v + 1);
    } else if (clean) {
      adopt(c, true, true);
      setConflict(null);
      qc.setQueryData(getGetCampaignQueryKey(id), c);
    } else {
      setConflict(c.revision);
    }
  }, [adopt, id, qc]);

  const handleErr = useCallback((x: unknown) => {
    const p = problem(x);
    if (isRevisionConflict(x)) {
      setConflict(p.revision ?? -1);
      return;
    }
    setFieldErr({ field: p.field, message: p.message });
  }, []);

  const finishClaim = useCallback(async () => {
    const claimed = await claimCampaign(id);
    revision.current = claimed.revision;
    setBaseVer(v => v + 1);
    qc.setQueryData(getGetCampaignQueryKey(id), claimed);
    void qc.invalidateQueries({ queryKey: getListCampaignsQueryKey() });
    setNotice("Кампания сохранена в вашем аккаунте.");
    return claimed;
  }, [id, qc]);

  const save = useMutation<void, unknown, boolean>({
    mutationFn: async (keepMine) => {
      setFieldErr(null); setNotice(null);
      if (audGuard) {
        if (!window.confirm("В аудитории есть неотправленное: " + audGuard + " Бриф сохранится, а эти данные останутся только на экране. Продолжить?")) {
          set("step", 3);
          return;
        }
      }
      const c0 = await saveNow();
      if (!c0) return;
      const failures = await flushContent();
      if (failures.length) {
        set("step", 4);
        setFieldErr({ message: "Бриф сохранён, но контент — нет. " + failures.join(" ") });
        return;
      }
      const c = qc.getQueryData<Campaign>(getGetCampaignQueryKey(id)) ?? c0;
      if (c.is_guest && !keepMine) { setNotice("Черновик сохранён. Для постоянного хранения сохраните его в аккаунт."); return; }
      if (c.is_guest) {
        if (session?.user) {
          await finishClaim();
        } else {
          // Guest edits are already persisted; ask to authenticate, then claim and resume here.
          openAuth({
            reason: "Изменения уже записаны в черновик. Войдите или зарегистрируйтесь — и он останется за вами, на этом же шаге.",
            onSuccess: async () => {
              try {
                await saveNow();
                const f = await flushContent();
                if (f.length) { setFieldErr({ message: "Контент не сохранён, черновик не перенесён: " + f.join(" ") }); return; }
                await finishClaim();
              } catch (x) { handleErr(x); }
            },
          });
        }
      } else {
        setNotice("Сохранено.");
      }
    },
    onError: handleErr,
  });

  // Audience mutations: flush brief first (same queue), then send with the fresh revision.
  const runAudience: AudienceRun = useCallback(async <T,>(fn: (h: { "If-Match": string }) => Promise<T>): Promise<T> => {
    setAudBusy((n) => n + 1);
    try {
      return await enqueue(async () => {
        try { await doSaveRef.current(); } catch (x) { handleErr(x); throw new SaveAbort(x); }
        setFieldErr(null);
        setNotice(null);
        let r: T;
        try {
          r = await fn({ "If-Match": String(revision.current) });
        } catch (x) {
          if (isRevisionConflict(x)) setConflict(problem(x).revision ?? -1);
          throw x;
        }
        const asCampaign = r as unknown as Campaign;
        if (asCampaign && typeof asCampaign === "object" && "campaign_number" in asCampaign) {
          absorb(asCampaign);
        } else {
          // Receipts may be replays carrying an old revision: read a coherent snapshot instead.
          try { absorb((await fetchAudienceSnapshot(id)).campaign); } catch { /* list refresh below retries */ }
        }
        void qc.invalidateQueries({ queryKey: ["/api/v1/campaigns/" + id + "/audience"] });
        void qc.invalidateQueries({ queryKey: getGetMaterialsQueryKey(id) });
        void qc.invalidateQueries({ queryKey: getListCampaignsQueryKey() });
        return r;
      });
    } finally {
      setAudBusy((n) => n - 1);
    }
  }, [enqueue, handleErr, absorb, id, qc]) as AudienceRun;

  // Workspace actions: save brief + dirty content first, then send through the same queue
  // with the current revision. Uncertain failures keep the request id for an identical retry.
  const retryIds = useRef(new Map<string, { sig: string; id: string }>());
  const act: ActRun = useCallback(async (key, body): Promise<WorkspaceResult> => {
    if (["prepare", "generate", "refine", "alternatives", "review"].includes(body.action) && formRef.current) {
      const reason = briefBlockReason(formRef.current);
      if (reason) throw { status: 422, data: { code: "BRIEF_INCOMPLETE", message: reason } };
    }
    if (body.action === "release" && mechGuard) throw {
      status: 422, data: { code: "UNSAVED_MECHANICS", message: "Сначала сохраните или отмените механики на шаге 5. Запуск не выполнен." },
    };
    try { await saveNow(); } catch (x) { handleErr(x); throw x; }
    const failures = await flushContent();
    if (failures.length) throw { status: 422, data: { message: "Сначала сохраните контент: " + failures.join(" ") } };
    setAudBusy((n) => n + 1); setWsBusy((n) => n + 1);
    try {
      return await enqueue(async () => {
        const sig = JSON.stringify(body);
        const prev = retryIds.current.get(key);
        const rid = prev && prev.sig === sig ? prev.id : uuid();
        retryIds.current.set(key, { sig, id: rid });
        try {
          const r = await actCampaignWorkspace(id, { ...body, request_id: rid }, { headers: { "If-Match": String(revision.current) } });
          retryIds.current.delete(key);
          qc.setQueryData(getGetCampaignWorkspaceQueryKey(id), r.workspace);
          if (mechGuard && ["prepare", "choose", "confirm"].includes(body.action)) setMechanicsReset(n => n + 1);
          absorb(r.workspace.campaign);
          void qc.invalidateQueries({ queryKey: getGetMaterialsQueryKey(id) });
          void qc.invalidateQueries({ queryKey: ["/api/v1/campaigns/" + id + "/audience"] });
          void qc.invalidateQueries({ queryKey: ["/api/v1/campaigns/" + id + "/results"] });
          void qc.invalidateQueries({ queryKey: getListCampaignsQueryKey() });
          return r;
        } catch (x) {
          if (!isUncertain(x)) retryIds.current.delete(key);
          if (isRevisionConflict(x)) setConflict(problem(x).revision ?? -1);
          throw x;
        }
      });
    } finally { setAudBusy((n) => n - 1); setWsBusy((n) => n - 1); }
  }, [enqueue, saveNow, flushContent, handleErr, absorb, id, qc, mechGuard]);

  // Background workspace refreshes never overwrite local edits (absorb guards that).
  // When an assistant job finishes (prepare/choose auto-staging), materials and audience changed
  // on the server: refresh them once. Local unsaved edits stay guarded by each editor.
  const pendingJobs = useRef<string>("");
  useEffect(() => {
    const ws = wsQ.data;
    if (!ws) return;
    absorb(ws.campaign);
    const now = ws.jobs.filter((j) => j.status === "pending").map((j) => j.id).sort().join(",");
    const before = pendingJobs.current;
    pendingJobs.current = now;
    if (before && before !== now) {
      void qc.invalidateQueries({ queryKey: getGetMaterialsQueryKey(id) });
      void qc.invalidateQueries({ queryKey: ["/api/v1/campaigns/" + id + "/audience"] });
      void qc.invalidateQueries({ queryKey: getGetCampaignQueryKey(id) });
      void qc.invalidateQueries({ queryKey: getListCampaignsQueryKey() });
    }
  }, [wsQ.data, absorb, id, qc]);

  // AI helper: save ONLY the brief through the queue, then call the model outside the
  // queue (no global busy) with the fresh revision. Explicit clicks only.
  const briefCtx = (f: Form | null) => (f ? contextKey({ title: f.title, organization_name: f.organization_name, goal: f.goal, offer: f.offer, terms: f.terms, emotion: f.emotion, use_email: f.use_email, use_sms: f.use_sms, use_promo: f.use_promo, use_game: f.use_game, starts_at: f.starts_at, ends_at: f.ends_at }) : "");
  const onSuggest = useCallback(async (body: AssistantInput): Promise<AssistantSuggestion> => {
    const reason = formRef.current ? briefBlockReason(formRef.current) : "Сначала заполните бриф.";
    if (reason) throw { status: 422, data: { code: "BRIEF_INCOMPLETE", message: reason } };
    const before = briefCtx(formRef.current);
    try { await saveNow(); } catch (x) { handleErr(x); throw new SaveAbort(x); }
    if (briefCtx(formRef.current) !== before) throw new AssistantContextChanged();
    const ctrl = new AbortController();
    let timedOut = false;
    const t = setTimeout(() => { timedOut = true; ctrl.abort(); }, ASSISTANT_TIMEOUT_MS);
    try {
      return await suggestCampaign(id, body, { headers: { "If-Match": String(revision.current) }, signal: ctrl.signal });
    } catch (x) {
      if (timedOut) throw new AssistantTimeout();
      if (problem(x).code.toUpperCase() !== "AI_PENDING" && isRevisionConflict(x)) setConflict(problem(x).revision ?? -1);
      throw x;
    } finally { clearTimeout(t); }
  }, [id, saveNow, handleErr]);

  const reload = useMutation({
    mutationFn: async () => {
      const r = await q.refetch({ throwOnError: true });
      if (r.data) { adopt(r.data, true); setConflict(null); setFieldErr(null); setContentEpoch((e) => e + 1); }
      void qc.invalidateQueries({ queryKey: ["/api/v1/campaigns/" + id + "/audience"] });
    },
  });

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  /** Owner-only continuation: claim a guest draft (auth if needed), then continue. */
  function requireOwner(reason: string, cont: () => void) {
    const cur = qc.getQueryData<Campaign>(getGetCampaignQueryKey(id));
    if (session?.user && cur && !cur.is_guest) { cont(); return; }
    const finish = async () => {
      await saveNow();
      const f = await flushContent();
      if (f.length) { setFieldErr({ message: "Контент не сохранён, действие отложено: " + f.join(" ") }); return; }
      await finishClaim();
      cont();
    };
    if (session?.user) { finish().catch(handleErr); return; }
    openAuth({ reason, onSuccess: async () => { try { await finish(); } catch (x) { handleErr(x); } } });
  }

  async function loginFromEditor() {
    if (busy) { window.alert("Дождитесь завершения операции."); return; }
    try {
      await saveNow();
      const failures = await flushContent();
      if (failures.length) {
        set("step", 4);
        setFieldErr({ message: "Вход отложен: контент не сохранён. " + failures.join(" ") });
        return;
      }
      openAuth({
        mode: "login",
        reason: "Черновик записан. После входа сохраним его в вашем аккаунте и вернёмся к этому шагу.",
        onSuccess: async () => {
          try {
            await saveNow();
            const f = await flushContent();
            if (f.length) { setFieldErr({ message: "Контент не сохранён, черновик не перенесён: " + f.join(" ") }); return; }
            await finishClaim();
          } catch (error) { handleErr(error); }
        },
      });
    } catch (error) { handleErr(error); }
  }

  // Authentication clears query caches. Keep this editor (including unsubmitted
  // audience forms/files and retry keys) mounted while the SAME campaign reloads.
  if ((q.isLoading && initFor.current !== id) || (!form && !q.isError)) {
    return <main className="shell"><Topbar /><div className="skel" style={{ height: 60 }} /><div className="skel" style={{ height: 300 }} /></main>;
  }
  if (q.isError && !form) {
    const p = problem(q.error);
    const gone = p.status === 404 || p.status === 403 || p.status === 410;
    return (
      <main className="shell"><Topbar />
        <div className="empty">
          <h3>{gone ? "Кампания недоступна" : "Не удалось открыть кампанию"}</h3>
          <p>{gone ? "Её нет, срок гостевого черновика истёк, или она принадлежит другому аккаунту. Если это ваша кампания — войдите." : p.message}</p>
          <div style={{ display: "flex", gap: 10, justifyContent: "center" }}>
            {!gone && <button className="btn" onClick={() => q.refetch()}>Повторить</button>}
            <Link href="/" className="btn btn-ghost">На главную</Link>
          </div>
        </div>
      </main>
    );
  }
  if (!form) return null;
  const c = q.data;
  const err = (f: string) => (fieldErr?.field === f ? fieldErr.message : null);
  const range = form.starts_at && form.ends_at && form.ends_at <= form.starts_at;
  const assistCtx = briefCtx(form);
  const readOnlyCampaign = !!c && c.status !== "draft";
  const briefBlocked = briefBlockReason(form);
  const saving = save.isPending;

  return (
    <main className="shell">
      <Topbar onBeforeLogin={() => { void loginFromEditor(); }} />
      <div className="editor">
        <nav className="rail" aria-label="Шаги">
          <div className="eyebrow">Шаг {form.step} из 6</div>
          <ol>
            {STEPS.map((s) => (
              <li key={s.n}>
                <button className="rail-step" disabled={!s.ready || busy || (s.n === 4 && !form.use_email && !form.use_sms && form.step !== 4)} aria-current={form.step === s.n ? "step" : undefined}
                  onClick={() => set("step", s.n)} data-testid={"button-step-" + s.n}
                  title={!s.ready ? "Этот шаг появится в следующей итерации" : s.n === 4 && !form.use_email && !form.use_sms ? "Сначала выберите Email или SMS в модулях" : undefined}>
                  <span className="rail-num">{s.n}</span>
                  <span className="rail-label">{s.label}<small>{s.note}</small></span>
                </button>
              </li>
            ))}
          </ol>
          {c && (
            <div style={{ marginTop: 20, display: "flex", gap: 6, flexWrap: "wrap" }}>
              {c.is_guest && <span className="tag tag-guest" data-testid="status-guest">гостевой{c.guest_until ? " до " + fmtDate(c.guest_until) : ""}</span>}
              <span className="tag tag-draft">{STATUS_LABEL[c.status]}</span>
              <span className="tag tag-mute">ред. {revision.current}</span>
            </div>
          )}
        </nav>

        <section>
          {c && <div className="campaign-number" data-testid="text-campaign-number">Кампания №{c.campaign_number}</div>}
          <input className="title-input" disabled={busy || readOnlyCampaign} placeholder="Название кампании" value={form.title} maxLength={200}
            onChange={(e) => set("title", e.target.value)} aria-label="Название" aria-invalid={!!err("title")} data-testid="input-title" />
          {err("title") && <div className="err">{err("title")}</div>}

          {conflict !== null && (
            <div className="notice notice-warn" role="alert" data-testid="notice-conflict"><div>
              <strong>Кампанию изменили в другом окне</strong>
              Ваши правки на экране сохранены локально и не потеряны. Загрузите актуальную версию — но тогда несохранённые правки будут отброшены.
              <div className="actions">
                <button className="btn btn-sm" disabled={reload.isPending} onClick={() => {
                  if (window.confirm("Загрузить версию с сервера и отбросить ВСЕ несохранённые правки — бриф и черновики контента?")) reload.mutate();
                }} data-testid="button-reload">{reload.isPending ? "Загружаем…" : "Загрузить и отбросить правки"}</button>
                <button className="btn btn-ghost btn-sm" onClick={() => setConflict(null)}>Скрыть</button>
              </div>
              {reload.isError && <div className="err">{problem(reload.error).message}</div>}
            </div></div>
          )}
          {fieldErr && !fieldErr.field && (
            <div className="notice notice-error" role="alert"><div><strong>Не сохранилось</strong>{fieldErr.message}
              <div className="actions"><button className="btn btn-sm" onClick={() => save.mutate(save.variables ?? false)}>Повторить</button></div></div></div>
          )}

          {form.step === 1 && (
            <div key="s1" style={{ animation: "rise .4s var(--ease) both" }}>
              <fieldset disabled={readOnlyCampaign || busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
               <p className="mute">Все поля брифа, включая название организации, название кампании и эмоцию, обязательны для запуска помощника. Незавершённый черновик можно сохранить.</p>
               <Field id="organization-name" label="Название организации" hint="Название вашей компании или бренда, от имени которого готовится кампания. Позиционирование и сведения о компании можно указать в цели и условиях." max={200} value={form.organization_name} error={err("organization_name")}>
                 <input id="organization-name" className="input" maxLength={200} value={form.organization_name}
                   onChange={e => set("organization_name", e.target.value)} aria-invalid={!!err("organization_name")} data-testid="input-organization-name" />
               </Field>
              <Field id="goal" label="Цель" hint="Что должно измениться после кампании? Например: вернуть клиентов, не покупавших полгода." max={5000} value={form.goal} error={err("goal")}>
                <textarea id="goal" className="textarea" maxLength={5000} value={form.goal} onChange={(e) => set("goal", e.target.value)} aria-invalid={!!err("goal")} data-testid="input-goal" />
              </Field>
              <EmotionPicker value={form.emotion} onChange={(v) => set("emotion", v)} />
              {err("emotion") && <div className="err">{err("emotion")}</div>}
              <Field id="offer" label="Оффер" hint="Что получает участник: скидка, подарок, бонусы." max={5000} value={form.offer} error={err("offer")}>
                <textarea id="offer" className="textarea" maxLength={5000} value={form.offer} onChange={(e) => set("offer", e.target.value)} aria-invalid={!!err("offer")} data-testid="input-offer" />
              </Field>
              <Field id="terms" label="Условия" hint="Ограничения, исключения, правила участия." max={10000} value={form.terms} error={err("terms")}>
                <textarea id="terms" className="textarea" style={{ minHeight: 150 }} maxLength={10000} value={form.terms} onChange={(e) => set("terms", e.target.value)} aria-invalid={!!err("terms")} data-testid="input-terms" />
              </Field>
              <div className="two">
                <Field id="starts" label="Начало" error={err("starts_at")}>
                  <input id="starts" type="datetime-local" className="input" value={form.starts_at} onChange={(e) => set("starts_at", e.target.value)} data-testid="input-starts" />
                </Field>
                <Field id="ends" label="Окончание" error={err("ends_at") ?? (range ? "Окончание должно быть позже начала." : null)}>
                  <input id="ends" type="datetime-local" className="input" value={form.ends_at} onChange={(e) => set("ends_at", e.target.value)} aria-invalid={!!range} data-testid="input-ends" />
                </Field>
              </div>
              </fieldset>
            </div>
          )}

          <div hidden={form.step !== 1}>
            <PlanStudio ws={wsQ.data} error={wsQ.error} act={act} brief={{ organization_name: form.organization_name, goal: form.goal, offer: form.offer, terms: form.terms }} readOnly={readOnlyCampaign} mechDirty={mechGuard}
              onGoStep={(n) => set("step", n)}
              onManual={() => { set("step", 2); setNotice("Продолжайте вручную. Тексты, настройки и история ИИ сохранены."); }}
              blocked={conflict !== null ? "Сначала разрешите конфликт версий." : briefBlocked} />
            <div className="step-forward">
              <div>
                <div className="eyebrow">Просмотр блоков</div>
                <p>После подготовки можно проверить и при желании изменить предложенные каналы и механики.</p>
              </div>
              <button type="button" className="btn btn-signal btn-next" onClick={() => set("step", 2)} data-testid="button-next">
                Перейти к модулям
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 12h16m-6-6 6 6-6 6" />
                </svg>
              </button>
            </div>
          </div>

          {form.step === 2 && (
            <div key="s2" style={{ animation: "rise .4s var(--ease) both" }}>
              <fieldset disabled={readOnlyCampaign || busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
              <ModulePicker use_email={form.use_email} use_sms={form.use_sms} use_promo={form.use_promo} use_game={form.use_game}
                emotion={form.emotion} goal={form.goal} offer={form.offer} terms={form.terms} ends_at={form.ends_at}
                onToggle={(k) => set(k, !form[k])} />
              </fieldset>
              <div className="step-forward">
                <div>
                  <div className="eyebrow">Следующий шаг</div>
                  <p>Задайте сегменты и добавьте обезличенные ID участников.</p>
                </div>
                <button type="button" className="btn btn-signal btn-next" onClick={() => set("step", 3)} data-testid="button-next-audience">
                  Перейти к аудитории
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M4 12h16m-6-6 6 6-6 6" />
                  </svg>
                </button>
              </div>
              <div style={{ marginTop: 24, display: "flex", gap: 10 }}>
                <button className="btn btn-ghost" onClick={() => set("step", 1)} data-testid="button-back-brief">Назад к брифу</button>
              </div>
            </div>
          )}

          {/* Kept mounted while hidden so receipts and retry state survive step switches. */}
          <AudienceEditor campaignId={id} readOnly={!!c && c.status !== "draft"} hidden={form.step !== 3} busy={busy}
            run={runAudience} onGuard={setAudGuard} onSnapshot={absorb} onBack={() => set("step", 2)}
            onBeforeDelete={(segmentId) => {
              if (!contentRef.current?.hasDirtyForSegment(segmentId)) return true;
              window.alert("В контенте этого сегмента есть неотправленный текст. Сохраните или явно отмените его перед удалением сегмента.");
              return false;
            }}
            onNext={form.use_email || form.use_sms ? () => set("step", 4) : undefined} />

          {/* Kept mounted while hidden so unsaved drafts survive step switches and auth cache resets. */}
          <ContentEditor key={contentEpoch} ref={contentRef} campaignId={id} hidden={form.step !== 4} busy={busy} readOnly={!!c && c.status !== "draft"}
            useEmail={form.use_email} useSms={form.use_sms} usePromo={form.use_promo} useGame={form.use_game}
            assistContext={assistCtx} revision={revision.current} onSuggest={onSuggest}
            assistBlocked={conflict !== null ? "Сначала разрешите конфликт версий." : briefBlocked}
            run={runAudience} onGuard={setContentGuard} onSaving={setContentSaving} onSnapshot={absorb} onBack={() => set("step", 2)}
            preparePreview={async () => {
              setAudBusy(n => n + 1);
              try { await saveNow(); } catch (x) { handleErr(x); throw new SaveAbort(x); } finally { setAudBusy(n => n - 1); }
            }} />

          {form.step === 4 && form.use_email && (
            <AssetPanel campaignId={id} assets={wsQ.data?.assets ?? []} segments={matQ.data?.segments ?? []} readOnly={readOnlyCampaign} run={runAudience}
              onChanged={() => void qc.invalidateQueries({ queryKey: getGetCampaignWorkspaceQueryKey(id) })} />
          )}

          {form.step === 4 && (
            <div className="step-forward" data-testid="content-next-step">
              <div>
                <div className="eyebrow">Следующий шаг</div>
                <p>Проверьте настройки промокодов и игры. Изображение не обязательно для перехода; введённые тексты останутся на месте.</p>
              </div>
              <button type="button" className="btn btn-signal btn-next" disabled={busy || saving || contentSaving}
                onClick={() => set("step", 5)} data-testid="button-next-mechanics">
                Перейти к механикам
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 12h16m-6-6 6 6-6 6" />
                </svg>
              </button>
            </div>
          )}

          {/* Kept mounted so unsaved mechanics survive step switches. */}
          <div hidden={form.step !== 5}>
            <MechanicsStep resetKey={mechanicsReset} server={wsQ.data?.mechanics} revision={revision.current} readOnly={readOnlyCampaign} act={act}
              onDirty={setMechGuard} onBack={() => set("step", 4)} onNext={() => set("step", 6)} />
          </div>

          {form.step === 6 && (
            wsQ.isError ? <div className="notice notice-error" role="alert"><div><strong>Не удалось обновить проверку выпуска</strong>{problem(wsQ.error).message}<div className="actions"><button className="btn btn-sm" onClick={() => void wsQ.refetch()}>Повторить проверку</button></div></div></div> :
            <LaunchPanel id={id} ws={wsQ.data} act={act} requireOwner={requireOwner} isOwner={!!session?.user && !!c && !c.is_guest}
              dirtyReason={dirty || contentGuard ? "Есть несохранённые изменения брифа или контента." : mechGuard || (wsQ.data && wsQ.data.campaign.revision < revision.current ? "Обновляем проверку после сохранения…" : null)}
              onDuplicate={(nid) => router.push("/campaigns/" + nid)} onBack={() => set("step", 5)} />
          )}

          <div className="savebar" data-testid="bar-save">
            <span className="state" data-testid="text-save-state">
              <span className={"dot" + (fieldErr || conflict !== null ? " err" : dirty || audGuard || contentGuard || mechGuard ? " dirty" : "")} />
              {readOnlyCampaign ? "Только просмотр · конфигурация зафиксирована" : contentSaving ? "Сохраняем контент…" : wsBusy > 0 ? "Сохраняем кампанию…" : busy ? "Обновляем аудиторию…" : saving ? "Сохраняем…" : conflict !== null ? "Конфликт версий" : dirty ? "Есть несохранённые изменения" : mechGuard ? mechGuard : audGuard ? "Данные аудитории не отправлены" : contentGuard ? "Контент не сохранён" : notice ?? (c?.updated_at ? "Сохранено " + fmtDate(c.updated_at) : "Сохранено")}
            </span>
            {!readOnlyCampaign && <span style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end", maxWidth: "100%" }}>
              {dirty && <button className="btn btn-ghost btn-sm" disabled={saving || busy} onClick={() => {
                if (baseline.current && window.confirm("Отменить несохранённые правки?")) setForm(baseline.current);
              }} data-testid="button-discard">Отменить</button>}
              {c?.is_guest && <button className="btn btn-ghost btn-sm" disabled={saving || busy || conflict !== null || !!range} onClick={() => save.mutate(false)} data-testid="button-save-draft">Сохранить черновик</button>}
              <button className="btn btn-signal btn-sm" disabled={saving || busy || conflict !== null || !!range} onClick={() => save.mutate(true)} data-testid="button-save">
                {c?.is_guest ? "Сохранить в аккаунт" : "Сохранить"}
              </button>
            </span>}
          </div>
        </section>
      </div>
    </main>
  );
}

function pick(f: Form, patch: CampaignUpdate): Partial<Form> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(patch) as (keyof Form)[]) out[k] = f[k];
  return out as Partial<Form>;
}

function Field({ id, label, hint, max, value, error, children }: { id: string; label: string; hint?: string; max?: number; value?: string; error?: string | null; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}{max && <span className="count">{value?.length ?? 0} / {max}</span>}</label>
      {hint && <p className="hint">{hint}</p>}
      {children}
      {error && <div className="err">{error}</div>}
    </div>
  );
}
