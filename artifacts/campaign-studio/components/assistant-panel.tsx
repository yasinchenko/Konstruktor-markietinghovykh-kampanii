"use client";
import { FindingMessage } from "./finding-message";
import { useRef, useState } from "react";
import type { AssistantInput, AssistantInputOperation, AssistantInputTone, AssistantSuggestion, MaterialInput } from "@workspace/api-client-react";
import { SaveAbort, problem } from "@/lib/util";
import {
  AssistantContextChanged, AssistantTimeout, buildInput, proposalFields, contentOps, describeAssistantError, isFresh, newRequestId,
  type AssistantKind, type ErrorView, type StoredResult,
} from "@/lib/assistant-state";

const OP_LABEL: Record<AssistantInputOperation, string> = { brief: "Уточнить цель", generate: "Написать текст", shorten: "Сократить SMS", tone: "Сменить тон", check: "Проверить условия" };
const TONE_LABEL: Record<AssistantInputTone, string> = { neutral: "Нейтральный", friendly: "Дружелюбный", formal: "Официальный" };
const M_LABEL: Record<keyof MaterialInput, string> = { subject: "Тема", preheader: "Прехедер", headline: "Заголовок", body: "Текст", cta_label: "Текст кнопки", cta_url: "Ссылка кнопки", accent: "Акцент" };
const B_LABEL = { goal: "Цель", offer: "Оффер", terms: "Условия" } as const;
const SEV_LABEL = { info: "заметка", warning: "внимание", error: "ошибка" } as const;

type Pending = { body: AssistantInput; contextKey: string; label: string };

export type AssistantPanelProps = {
  kind: AssistantKind;
  /** Serialized brief + modules + target; any change makes a proposal stale. */
  contextKey: string;
  revision: number;
  segmentId?: string | null;
  segmentLabel?: string;
  channel?: "email" | "sms" | null;
  material?: MaterialInput | null;
  disabledReason?: string | null;
  onSuggest: (body: AssistantInput) => Promise<AssistantSuggestion>;
  /** Stages the proposal into a local draft. Returns false if the user declined. */
  onApply: (s: AssistantSuggestion) => boolean;
};

export function AssistantPanel(p: AssistantPanelProps) {
  const [tone, setTone] = useState<AssistantInputTone>("neutral");
  const [pending, setPending] = useState<Pending | null>(null);
  const [inFlight, setInFlight] = useState(false);
  const flightRef = useRef(false);
  const [result, setResult] = useState<StoredResult | null>(null);
  const [err, setErr] = useState<ErrorView | null>(null);
  const [applied, setApplied] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);

  const ch = p.channel ?? null;
  const ops = p.kind === "brief" ? [{ op: "brief" as const, ok: true, why: undefined }] : contentOps(ch ?? "email", p.material ?? null);
  const blocked = !!p.disabledReason;

  async function send(pd: Pending) {
    if (flightRef.current) return;
    flightRef.current = true; setInFlight(true); setErr(null); setCopied(false);
    try {
      const s = await p.onSuggest(pd.body);
      setResult({ suggestion: s, contextKey: pd.contextKey, requestId: pd.body.request_id });
      setPending(null); setApplied(null);
    } catch (x) {
      if (x instanceof SaveAbort) setErr(describeAssistantError(0, "", "Бриф не сохранился — запрос к модели не отправлялся. " + problem(x.cause).message, "abort"));
      else if (x instanceof AssistantContextChanged) setErr(describeAssistantError(0, "", "Бриф изменился во время сохранения. Сделайте новый запрос.", "abort"));
      else if (x instanceof AssistantTimeout) setErr(describeAssistantError(0, "", "", "timeout"));
      else { const pr = problem(x); setErr(describeAssistantError(pr.status, pr.code, pr.message, "http")); }
    } finally {
      flightRef.current = false; setInFlight(false);
    }
  }

  function start(op: AssistantInputOperation) {
    if (flightRef.current || blocked) return;
    const body = buildInput({ id: newRequestId(), kind: p.kind, op, tone, segmentId: p.segmentId ?? null, channel: ch, material: p.material ?? null });
    const pd = { body, contextKey: p.contextKey, label: OP_LABEL[op] };
    setPending(pd);
    void send(pd);
  }

  const fresh = isFresh(result, p.contextKey, p.revision);
  const retryStale = !!pending && pending.contextKey !== p.contextKey;
  const sg = result?.suggestion;
  const pr = sg?.proposal;
  // Every applicable field is shown, empty ones as "Пусто": insert replaces them exactly.
  const matFields = pr?.material ? proposalFields(sg!.channel ?? "email") : [];
  const briefFields = pr?.brief ? (Object.keys(B_LABEL) as (keyof typeof B_LABEL)[]) : [];
  const canApply = fresh && !!pr && (p.kind === "brief" ? briefFields.length > 0 : matFields.length > 0) && !blocked;

  function copyText() {
    if (!pr) return;
    const lines = [pr.summary];
    for (const f of briefFields) lines.push(B_LABEL[f] + ":\n" + (pr.brief![f] || "(пусто)"));
    for (const f of matFields) lines.push(M_LABEL[f] + ":\n" + (pr.material![f] || "(пусто)"));
    for (const x of pr.findings) lines.push("[" + SEV_LABEL[x.severity] + "] " + x.field + ": " + x.message);
    void navigator.clipboard?.writeText(lines.filter(Boolean).join("\n\n")).then(() => setCopied(true), () => setCopied(false));
  }

  return (
    <section className={"ai" + (open ? " ai-open" : "")} aria-label="AI-помощник" data-testid={"panel-assistant-" + p.kind}>
      <button type="button" className="ai-head" onClick={() => setOpen((o) => !o)} aria-expanded={open} data-testid={"button-assistant-toggle-" + p.kind}>
        <span className="ai-mark" aria-hidden="true">AI</span>
        <span className="ai-title">
          <strong>{p.kind === "brief" ? "Помощник по брифу" : "Помощник по тексту"}</strong>
          <small>{p.kind === "brief" ? "Уточнит цель и задаст вопросы по офферу и условиям — их текст не переписывает" : "Черновик, сокращение, тон и проверка условий"}</small>
        </span>
        {inFlight && <span className="ai-pulse" data-testid="status-assistant-inflight">думает…</span>}
        <span className="ai-chev" aria-hidden="true">{open ? "−" : "+"}</span>
      </button>

      {open && (
        <div className="ai-body">
          <p className="ai-notice" data-testid="text-assistant-notice">
            Помощник работает по нажатию и видит сохранённый бриф{p.kind === "content" ? ", название и критерии сегмента и текущий текст" : " и выбранные модули"}. Участники ему не передаются. Не пишите в бриф и тексты персональные данные.
          </p>

          {p.kind === "content" && (
            <div className="ai-target" data-testid="text-assistant-target">
              <span className="eyebrow">Для</span> {p.segmentLabel ?? "сегмент"} · {ch === "sms" ? "SMS" : "Email"}
              <label className="ai-tone">
                <span>Тон</span>
                <select className="input" value={tone} onChange={(e) => setTone(e.target.value as AssistantInputTone)} disabled={inFlight} data-testid="select-assistant-tone">
                  {(Object.keys(TONE_LABEL) as AssistantInputTone[]).map((t) => <option key={t} value={t}>{TONE_LABEL[t]}</option>)}
                </select>
              </label>
            </div>
          )}

          {blocked && <div className="ai-line ai-line-warn" data-testid="text-assistant-blocked">{p.disabledReason}</div>}

          <div className="ai-ops">
            {ops.map((o) => (
              <button key={o.op} type="button" className="btn btn-sm ai-op" disabled={inFlight || blocked || !o.ok} title={!o.ok ? o.why : undefined}
                onClick={() => start(o.op)} data-testid={"button-assistant-" + o.op}>{OP_LABEL[o.op]}</button>
            ))}
          </div>
          {p.kind === "content" && ops.some((o) => !o.ok) && (
            <small className="mute">{[...new Set(ops.filter((o) => !o.ok).map((o) => o.why))].join(" ")}</small>
          )}

          {inFlight && (
            <div className="ai-wait" role="status">
              <div className="skel" style={{ height: 14, width: "70%" }} /><div className="skel" style={{ height: 14, width: "45%" }} />
              <small className="mute">{pending?.label}. Обычно несколько секунд. Редактор доступен — правки в это время сделают ответ устаревшим, но не пропадут.</small>
            </div>
          )}

          {err && pending && !inFlight && (
            <div className="notice notice-error" role="alert" data-testid="error-assistant"><div>
              <strong>{err.title}</strong>{err.text}
              <div className="actions">
                {err.sameIdCheck && (
                  <button type="button" className="btn btn-sm" disabled={inFlight || retryStale || blocked} onClick={() => void send(pending)} data-testid="button-assistant-retry"
                    title={retryStale ? "Контекст изменился — сделайте новый запрос" : "Тот же ID и тело запроса"}>
                    {err.title === "Ответ ещё готовится" ? "Проверить" : "Повторить"}
                  </button>
                )}
                <button type="button" className="btn btn-ghost btn-sm" disabled={inFlight || blocked} onClick={() => {
                  const op = pending.body.operation;
                  if (!ops.find((o) => o.op === op)?.ok) { setPending(null); setErr(null); return; }
                  start(op);
                }} data-testid="button-assistant-new">Новый запрос</button>
                <button type="button" className="btn-link" onClick={() => { setErr(null); setPending(null); }}>Скрыть</button>
              </div>
              {retryStale && <div className="ai-small">Бриф, модули или текст изменились после отправки — повтор с тем же ID отключён.</div>}
              <div className="ai-id mono">ID {pending.body.request_id}</div>
            </div></div>
          )}

          {sg && pr && (
            <article className={"ai-result" + (fresh ? "" : " ai-stale")} data-testid="card-assistant-result">
              <header className="ai-result-head">
                <span className="eyebrow">Предложение · {OP_LABEL[sg.operation]}</span>
                <span className="ai-model mono" data-testid="text-assistant-model">{sg.model} · {sg.prompt_version} · ред. {sg.basis_revision}</span>
              </header>
              {!fresh && (
                <div className="ai-line ai-line-warn" role="alert" data-testid="status-assistant-stale">
                  Устарело: бриф, модули, сегмент, канал, текст или версия кампании изменились. Вставить нельзя — текст можно скопировать.
                </div>
              )}
              {pr.summary && <p className="ai-summary" data-testid="text-assistant-summary">{pr.summary}</p>}
              {briefFields.map((f) => (
                <div className="ai-field" key={f}><span className="ai-field-label">{B_LABEL[f]}</span><div className="ai-text">{pr.brief![f] || <em className="mute">Пусто</em>}</div></div>
              ))}
              {matFields.map((f) => (
                <div className="ai-field" key={f}><span className="ai-field-label">{M_LABEL[f]}</span><div className={"ai-text" + (f === "cta_url" ? " mono" : "")}>{pr.material![f] || <em className="mute">Пусто — поле будет очищено</em>}</div></div>
              ))}
              {pr.findings.length > 0 && (
                <ul className="ai-findings" data-testid="list-assistant-findings">
                  {pr.findings.map((x, i) => (
                    <li key={i} className={"ai-f ai-f-" + x.severity}><span className="ai-sev">{SEV_LABEL[x.severity]}</span>{x.field && <code>{x.field}</code>}<span><FindingMessage field={x.field} message={x.message} /></span></li>
                  ))}
                </ul>
              )}
              {!briefFields.length && !matFields.length && <p className="mute ai-small">Текста для вставки нет — только замечания.</p>}
              <div className="actions ai-actions">
                {(briefFields.length > 0 || matFields.length > 0) && (
                  <button type="button" className="btn btn-signal btn-sm" disabled={!canApply || inFlight} onClick={() => {
                    if (p.onApply(sg)) setApplied(sg.request_id);
                  }} data-testid="button-assistant-apply">Вставить в редактор</button>
                )}
                <button type="button" className="btn btn-ghost btn-sm" onClick={copyText} data-testid="button-assistant-copy">{copied ? "Скопировано" : "Копировать"}</button>
                <button type="button" className="btn-link" onClick={() => setResult(null)} data-testid="button-assistant-dismiss">Закрыть</button>
              </div>
              {applied === sg.request_id && <div className="ai-line" role="status">Вставлено в черновик на экране. Проверьте и нажмите обычное «Сохранить».</div>}
            </article>
          )}
        </div>
      )}
    </section>
  );
}
