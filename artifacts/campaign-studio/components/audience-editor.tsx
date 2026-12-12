"use client";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  createSegment,
  deleteSegment,
  getAudience,
  getGetAudienceQueryKey,
  updateSegment,
  useGetAudience,
  type AudienceSegment,
  type Campaign,
  type SegmentInput,
} from "@workspace/api-client-react";
import { SaveAbort, isRevisionConflict, problem, problemCode } from "@/lib/util";
import { AudienceVolumes } from "./audience-volumes";

export type AudienceRun = <T>(fn: (headers: { "If-Match": string }) => Promise<T>) => Promise<T>;

const PAGE_SIZE = 25;
const KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;

type SegForm = { mode: "new" | string; key: string; name: string; criteria: string; orig: SegmentInput };
type Msg = { tone: "error" | "warn"; title: string; text: string; reload?: boolean } | null;

function describe(err: unknown): Msg {
  if (err instanceof SaveAbort) {
    return { tone: "error", title: "Операция не отправлена", text: "Не удалось сохранить бриф перед изменением аудитории: " + problem(err.cause).message + " Введённые данные остались на месте." };
  }
  if (isRevisionConflict(err)) {
    return { tone: "warn", title: "Кампанию изменили в другом окне", text: "Операция не выполнена, ваши данные в форме сохранены. Загрузите актуальную версию кампании (уведомление выше) и повторите.", reload: true };
  }
  const p = problem(err);
  const code = problemCode(err);
  const titles: Record<string, string> = {
    SEGMENT_IN_USE: "Сегмент используется",
    ALL_SEGMENT: "Сегмент «all» защищён",
    READ_ONLY: "Кампания только для чтения",
    IDEMPOTENCY_CONFLICT: "Повтор с другими данными",
  };
  return { tone: "error", title: titles[code] ?? "Сервер отклонил операцию", text: p.message };
}

export function AudienceEditor({ campaignId, readOnly, hidden, busy, run, onGuard, onBack, onNext, onSnapshot, onBeforeDelete }: {
  campaignId: string;
  onBeforeDelete?: (segmentId: string) => boolean;
  readOnly: boolean;
  hidden: boolean;
  busy: boolean;
  run: AudienceRun;
  onGuard: (reason: string | null) => void;
  onBack: () => void;
  onNext?: () => void;
  onSnapshot: (campaign: Campaign) => void;
}) {
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState<string>("");
  const params = useMemo(() => ({ page, page_size: PAGE_SIZE, ...(filter ? { segment_id: filter } : {}) }), [page, filter]);
  const q = useGetAudience(campaignId, params, {
    query: { queryKey: getGetAudienceQueryKey(campaignId, params), enabled: !!campaignId, refetchOnMount: "always", refetchOnWindowFocus: true, staleTime: 5_000, placeholderData: (prev) => prev },
  });
  const data = q.data;
  useEffect(() => { if (data) onSnapshot(data.campaign); }, [data, onSnapshot]);
  const segments = data?.segments ?? [];
  const segById = useMemo(() => new Map(segments.map((s) => [s.id, s])), [segments]);

  // ---- segment form
  const [seg, setSeg] = useState<SegForm | null>(null);
  const [segBusy, setSegBusy] = useState(false);
  const [segMsg, setSegMsg] = useState<Msg>(null);
  const [segFieldErr, setSegFieldErr] = useState<string | null>(null);
  const [delBusy, setDelBusy] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [volumeGuard, setVolumeGuard] = useState<string | null>(null);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 3200);
    return () => clearTimeout(t);
  }, [flash]);

  const segDirty = !!seg && (seg.key !== seg.orig.key || seg.name !== seg.orig.name || seg.criteria !== seg.orig.criteria);
  const guard = segDirty ? "Форма сегмента не сохранена." : volumeGuard;
  const onGuardRef = useRef(onGuard);
  onGuardRef.current = onGuard;
  useEffect(() => { onGuardRef.current(guard); }, [guard]);
  useEffect(() => () => onGuardRef.current(null), []);

  // ---- segment actions
  function openNew() {
    if (segDirty && !window.confirm("Отбросить несохранённую форму сегмента?")) return;
    const orig = { key: "", name: "", criteria: "" };
    setSeg({ mode: "new", ...orig, orig }); setSegMsg(null); setSegFieldErr(null);
  }
  function openEdit(s: AudienceSegment) {
    if (segDirty && !window.confirm("Отбросить несохранённую форму сегмента?")) return;
    const orig = { key: s.key, name: s.name, criteria: s.criteria };
    setSeg({ mode: s.id, ...orig, orig }); setSegMsg(null); setSegFieldErr(null);
  }
  function validateSeg(s: SegForm): string | null {
    if (!KEY_RE.test(s.key)) return "Ключ: 1–64 символа, только латиница, цифры, «_» и «-».";
    const n = s.name.trim();
    if (n.length < 1 || n.length > 200) return "Название: от 1 до 200 символов.";
    if (s.criteria.length > 5000) return "Критерии: не больше 5000 символов.";
    return null;
  }
  async function submitSeg(e: FormEvent) {
    e.preventDefault();
    if (!seg || segBusy) return;
    const v = validateSeg(seg);
    setSegFieldErr(v);
    if (v) return;
    const input: SegmentInput = { key: seg.key, name: seg.name.trim(), criteria: seg.criteria };
    setSegBusy(true); setSegMsg(null);
    try {
      await run((headers) => seg.mode === "new" ? createSegment(campaignId, input, { headers }) : updateSegment(campaignId, seg.mode, input, { headers }));
      setFlash(seg.mode === "new" ? "Сегмент «" + input.name + "» создан." : "Сегмент «" + input.name + "» обновлён.");
      setSeg(null);
    } catch (x) {
      const p = problem(x);
      if (p.field && !(x instanceof SaveAbort)) setSegFieldErr(p.message);
      else setSegMsg(describe(x));
    } finally { setSegBusy(false); }
  }
  async function removeSeg(s: AudienceSegment) {
    if (onBeforeDelete && !onBeforeDelete(s.id)) return;
    if (!window.confirm("Удалить сегмент «" + s.name + "» (" + s.key + ")? Это действие нельзя отменить.")) return;
    setDelBusy(s.id); setSegMsg(null);
    try {
      await run((headers) => deleteSegment(campaignId, s.id, { headers }));
      if (filter === s.id) { setFilter(""); setPage(1); }
      if (seg?.mode === s.id) setSeg(null);
      setFlash("Сегмент «" + s.name + "» удалён.");
    } catch (x) { setSegMsg(describe(x)); } finally { setDelBusy(null); }
  }

  const total = data?.total ?? 0;
  const pages = data ? Math.max(1, Math.ceil(data.filtered_total / (data.page_size || PAGE_SIZE))) : 1;
  const locked = readOnly;

  return (
    <fieldset hidden={hidden} disabled={busy} className="aud" data-testid="section-audience" style={{ border: 0, padding: 0, margin: 0, minWidth: 0, width: "100%", animation: hidden ? undefined : "rise .4s var(--ease) both" }}>
      <div className="aud-head">
        <div>
          <div className="eyebrow">Шаг 3 · Аудитория</div>
          <p className="aud-lede">Помощник предлагает сегменты, а вы указываете объём каждого. CampoView создаёт по одной строке с уникальным ID на получателя — без загрузки базы клиентов.</p>
          <p className="aud-lede">ID служат для присоединения промокодов и игровых ссылок к получателям в вашей CRM. Контакты и соответствие ID конкретным людям остаются только у вас.</p>
        </div>
        <div className="aud-total" data-testid="text-audience-total">
          <span>{q.isLoading && !data ? "—" : total.toLocaleString("ru-RU")}</span>
          <small>участников из 10 000</small>
        </div>
      </div>

      {locked && <div className="notice notice-info" data-testid="notice-readonly"><div><strong>Только просмотр</strong>Кампания уже не черновик — сегменты и участники зафиксированы.</div></div>}
      {flash && <div className="aud-flash" role="status" data-testid="status-audience-flash">{flash}</div>}

      {q.isError && (
        <div className="notice notice-error" role="alert" data-testid="error-audience"><div>
          <strong>{data ? "Не удалось обновить аудиторию — показаны прежние данные" : "Аудитория не загрузилась"}</strong>{problem(q.error).message}
          <div className="actions"><button className="btn btn-sm" onClick={() => q.refetch()} data-testid="button-retry-audience">Повторить</button></div>
        </div></div>
      )}

      {/* ---------- segments */}
      <section className="aud-block" aria-labelledby="aud-seg-h">
        <div className="aud-block-head">
          <h3 id="aud-seg-h">Сегменты <span className="count">{segments.length}</span></h3>
          {!locked && <button className="btn btn-ghost btn-sm" onClick={openNew} disabled={segBusy} data-testid="button-new-segment">Новый сегмент</button>}
        </div>
        {segMsg && <MsgBox m={segMsg} testid="error-segment" onClose={() => setSegMsg(null)} />}
        {q.isLoading && !data ? <><div className="skel" style={{ height: 48 }} /><div className="skel" style={{ height: 48 }} /></> : (
          <ul className="seg-list">
            {segments.map((s) => {
              const isAll = s.key === "all";
              const delReason = isAll ? "Базовый сегмент «all» удалить нельзя" : s.in_use ? "Сегмент используется участниками или материалами" : null;
              return (
                <li key={s.id} className={"seg" + (seg?.mode === s.id ? " on" : "")} data-testid={"row-segment-" + s.key}>
                  <code className="seg-key">{s.key}</code>
                  <div className="seg-body">
                    <strong>{s.name}</strong>
                    {s.criteria ? <p>{s.criteria}</p> : <p className="mute">Критерии не описаны</p>}
                  </div>
                  <div className="seg-meta">
                    <span className="seg-count" data-testid={"text-segment-count-" + s.key}>{s.count.toLocaleString("ru-RU")}</span>
                    {s.in_use && <span className="tag tag-ok">используется</span>}
                  </div>
                  {!locked && (
                    <div className="seg-actions">
                      <button className="btn-link" onClick={() => openEdit(s)} disabled={segBusy} aria-label={"Изменить сегмент " + s.name} data-testid={"button-edit-segment-" + s.key}>Изменить</button>
                      <button className="btn-link danger" disabled={!!delReason || delBusy === s.id} title={delReason ?? undefined}
                        onClick={() => removeSeg(s)} aria-label={"Удалить сегмент " + s.name} data-testid={"button-delete-segment-" + s.key}>
                        {delBusy === s.id ? "Удаляем…" : "Удалить"}
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {seg && !locked && (
          <form className="seg-form" onSubmit={submitSeg} data-testid="form-segment" noValidate>
            <div className="eyebrow">{seg.mode === "new" ? "Новый сегмент" : "Изменение сегмента"}</div>
            <div className="seg-grid">
              <label className="fld">Ключ
                <input className="input mono" value={seg.key} maxLength={64} disabled={seg.orig.key === "all"}
                  onChange={(e) => setSeg({ ...seg, key: e.target.value })} placeholder="vip_spring" aria-label="Ключ сегмента" data-testid="input-segment-key" />
                <small>{seg.orig.key === "all" ? "Ключ «all» менять нельзя" : "латиница, цифры, _ и -; используется в CSV"}</small>
              </label>
              <label className="fld">Название
                <input className="input" value={seg.name} maxLength={200} onChange={(e) => setSeg({ ...seg, name: e.target.value })}
                  placeholder="Постоянные клиенты весны" aria-label="Название сегмента" data-testid="input-segment-name" />
              </label>
            </div>
            <label className="fld">Критерии <span className="count">{seg.criteria.length} / 5000</span>
              <textarea className="textarea" style={{ minHeight: 80 }} maxLength={5000} value={seg.criteria}
                onChange={(e) => setSeg({ ...seg, criteria: e.target.value })} placeholder="Как CRM отбирает этих клиентов — словами, без персональных данных." aria-label="Критерии сегмента" data-testid="input-segment-criteria" />
            </label>
            {segFieldErr && <div className="err" data-testid="error-segment-field">{segFieldErr}</div>}
            <div className="seg-form-actions">
              <button type="button" className="btn btn-ghost btn-sm" disabled={segBusy} onClick={() => {
                if (!segDirty || window.confirm("Отбросить изменения сегмента?")) { setSeg(null); setSegFieldErr(null); }
              }} data-testid="button-cancel-segment">Отмена</button>
              <button type="submit" className="btn btn-sm" disabled={segBusy} data-testid="button-save-segment">
                {segBusy ? "Сохраняем…" : seg.mode === "new" ? "Создать сегмент" : "Сохранить сегмент"}
              </button>
            </div>
          </form>
        )}
      </section>

      {data && <AudienceVolumes id={campaignId} segments={segments} readOnly={locked} run={run} onGuard={setVolumeGuard} />}

      {/* ---------- participants */}
      <section className="aud-block" aria-labelledby="aud-tab-h">
        <div className="aud-block-head">
          <h3 id="aud-tab-h">Участники <span className="count">{data ? data.filtered_total.toLocaleString("ru-RU") : ""}</span></h3>
          <select className="input input-sm" value={filter} onChange={(e) => { setFilter(e.target.value); setPage(1); }} aria-label="Фильтр по сегменту" data-testid="select-filter-segment">
            <option value="">Все сегменты</option>
            {segments.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
        {q.isLoading && !data ? (
          <>{[0, 1, 2, 3].map((i) => <div key={i} className="skel" style={{ height: 38, margin: "6px 0" }} />)}</>
        ) : data && data.participants.length === 0 ? (
          <div className="empty" data-testid="empty-participants">
            <h3>{filter ? "В этом сегменте пусто" : "Пока никого"}</h3>
            <p>{filter ? "Укажите объём этого сегмента выше." : "Укажите объёмы сегментов выше — система создаст ID без загрузки клиентской базы."}</p>
          </div>
        ) : data ? (
          <>
            <div className={"tbl-wrap" + (q.isFetching ? " fetching" : "")}>
              <table className="tbl" data-testid="table-participants">
                <thead><tr><th scope="col">ID для CRM</th><th scope="col">Сегмент</th><th scope="col">Источник</th></tr></thead>
                <tbody>
                  {data.participants.map((p) => (
                    <tr key={p.id} data-testid={"row-participant-" + p.id}>
                      <td className="ext"><code>{p.external_id}</code></td>
                      <td>{segById.get(p.segment_id)?.name ?? "—"} <span className="mute mono-sm">{segById.get(p.segment_id)?.key}</span></td>
                      <td><span className={"tag " + (p.origin === "csv" ? "tag-draft" : "tag-mute")}>{p.origin === "csv" ? "CSV" : "сгенерирован"}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="pager">
              <button className="btn btn-ghost btn-sm" disabled={page <= 1 || q.isFetching} onClick={() => setPage((p) => p - 1)} data-testid="button-prev-page">Назад</button>
              <span className="mono-sm" data-testid="text-page">стр. {data.page} из {pages}</span>
              <button className="btn btn-ghost btn-sm" disabled={page >= pages || q.isFetching} onClick={() => setPage((p) => p + 1)} data-testid="button-next-page">Дальше</button>
            </div>
          </>
        ) : null}
        {q.isError && data && (
          <div className="err">Не удалось обновить список: {problem(q.error).message} <button className="btn-link" onClick={() => q.refetch()}>Повторить</button></div>
        )}
      </section>

      {onNext ? (
        <div className="step-forward">
          <div>
            <div className="eyebrow">Следующий шаг</div>
            <p>Напишите письма и SMS для сегментов.</p>
          </div>
          <button type="button" className="btn btn-signal btn-next" onClick={onNext} data-testid="button-next-content">
            Перейти к контенту
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 12h16m-6-6 6 6-6 6" /></svg>
          </button>
        </div>
      ) : (
        <p className="mute" style={{ marginTop: 24 }} data-testid="text-content-skipped">Контент пропущен: в модулях не выбран ни Email, ни SMS.</p>
      )}
      <div style={{ marginTop: 24 }}>
        <button className="btn btn-ghost" onClick={onBack} data-testid="button-back-modules">Назад к модулям</button>
      </div>
    </fieldset>
  );
}

/** Coherent snapshot (campaign + revision) used by the parent after a receipt. */
export function fetchAudienceSnapshot(id: string) {
  return getAudience(id, { page: 1, page_size: PAGE_SIZE });
}

function MsgBox({ m, testid, onClose }: { m: NonNullable<Msg>; testid: string; onClose: () => void }) {
  return (
    <div className={"notice " + (m.tone === "warn" ? "notice-warn" : "notice-error")} role="alert" data-testid={testid}><div>
      <strong>{m.title}</strong>{m.text}
      <div className="actions"><button className="btn btn-ghost btn-sm" onClick={onClose}>Понятно</button></div>
    </div></div>
  );
}
