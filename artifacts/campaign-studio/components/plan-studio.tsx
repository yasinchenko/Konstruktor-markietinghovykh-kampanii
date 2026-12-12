"use client";
import { FindingMessage } from "./finding-message";
import { useEffect, useMemo, useState } from "react";
import type { CampaignPlan, CampaignProposal, CampaignWorkspace } from "@workspace/api-client-react";
import { ACTION_LABEL, PROPOSAL_STATUS, hasPending, isStale, proposalEvents, type ActRun } from "@/lib/workspace";
import { fmtDate, problem } from "@/lib/util";
import { PlanEditor } from "@/components/plan-editor";

type Brief = { organization_name: string; goal: string; offer: string; terms: string };

const LETTERS = ["А", "Б", "В", "Г", "Д", "Е"];
const chLabel = (c: string) => (c === "email" ? "Email" : "SMS");

function mechLine(plan: CampaignPlan) {
  const m = plan.mechanics;
  return [m.direct && (m.direct.kind === "common" ? "общий промокод" : "персональные промокоды"), m.wheel && "колесо подарков"].filter(Boolean).join(" + ") || "без механик";
}

function PlanView({ plan, brief }: { plan: CampaignPlan; brief: Brief }) {
  const changed = (a: string, b: string) => a.trim() !== b.trim();
  const m = plan.mechanics;
  const aud = plan.audience ?? [];
  return (
    <div className="pv">
      <div className="pv-concept"><div className="eyebrow">Идея</div><h4>{plan.concept || "—"}</h4>{plan.appeal && <p className="pv-appeal">Тон: {plan.appeal}</p>}{plan.rationale && <p>{plan.rationale}</p>}</div>
      <div className="pv-facts">
        <div className="pv-col">
          <div className="pv-col-head">Оффер и условия</div>
          <dl>
            <dt>Организация</dt><dd>{brief.organization_name || <span className="mute">не указана в брифе</span>}</dd>
            <dt>Цель</dt><dd>{brief.goal || <span className="mute">не указана в брифе</span>}</dd>
            <dt>Оффер</dt><dd>{plan.offer || "—"}{changed(plan.offer, brief.offer) && <span className="tag tag-guest pv-mark">{brief.offer ? "уточнено помощником" : "предложено помощником"}</span>}</dd>
            <dt>Условия</dt><dd className="pre">{plan.terms || "—"}{changed(plan.terms, brief.terms) && <span className="tag tag-guest pv-mark">{brief.terms ? "уточнено помощником" : "предложено помощником"}</span>}</dd>
          </dl>
        </div>
        <div className="pv-col pv-assume">
          <div className="pv-col-head">Что стоит перепроверить</div>
          {plan.assumptions.length ? <ol>{plan.assumptions.map((a, i) => <li key={i}>{a}</li>)}</ol> : <p className="mute">Отдельных предположений не выделено.</p>}
          {plan.questions.length > 0 && <><div className="pv-col-head" style={{ marginTop: 12 }}>Вопросы к вам</div><ol>{plan.questions.map((a, i) => <li key={i}>{a}</li>)}</ol></>}
        </div>
      </div>
      {aud.length > 0 && (
        <div className="pv-aud">
          <div className="eyebrow">Кому — сегменты</div>
          <ul>{aud.map((a) => <li key={a.key}><strong>{a.name}</strong><span>{a.criteria}</span></li>)}</ul>
          <small className="mute">Это описание групп. Участников вы загрузите сами на шаге «Аудитория» — помощник их не придумывает.</small>
        </div>
      )}
      <div className="pv-grid">
        <div><div className="eyebrow">Каналы и тексты</div><p>{plan.channels.map(chLabel).join(" + ")}</p>
          {plan.email && <div className="pv-mat"><strong>{plan.email.subject || "Без темы"}</strong><span>{plan.email.headline}</span><p className="pre">{plan.email.body}</p>{plan.email.cta_label && <em>Кнопка: {plan.email.cta_label}</em>}</div>}
          {plan.sms && <p className="ct-sms" style={{ marginTop: 8 }}>{plan.sms.body}</p>}
        </div>
        <div><div className="eyebrow">Последовательность</div>
          <ol className="pv-cascade">{plan.cascade.map((s) => <li key={s.id}>{chLabel(s.channel)} · {s.delay_hours ? "через " + s.delay_hours + " ч" : "сразу"}{s.condition && <small>если: {s.condition}</small>}{s.external_event && <small>событие CRM: {s.external_event}</small>}</li>)}</ol>
          <div className="eyebrow" style={{ marginTop: 14 }}>Механики</div>
          <p>{m.direct ? "Промокод: " + (m.direct.kind === "common" ? "общий " + m.direct.common_value : "персональный " + (m.direct.prefix || "") + "…") : "Без промокода"}</p>
          <p>{m.wheel ? "Колесо «" + m.wheel.title + "», " + m.wheel.sectors.length + " секторов, попыток: " + m.wheel.max_attempts : "Без колеса"}</p>
        </div>
      </div>
    </div>
  );
}

function VariantCard({ p, letter, staged, active, onOpen }: { p: CampaignProposal; letter: string; staged: boolean; active: boolean; onOpen: () => void }) {
  const aud = p.plan.audience ?? [];
  return (
    <button type="button" className={"vc" + (active ? " on" : "") + (p.status === "approved" ? " vc-ok" : "")} onClick={onOpen} aria-pressed={active} data-testid={"card-variant-" + p.id}>
      <span className="vc-top"><span className="vc-letter">{letter}</span>
        <span className="ps-chip-tags">
          {p.status === "approved" && <i className="st st-approved">согласован</i>}
          {staged && p.status !== "approved" && <i className="st st-checked">в блоках</i>}
          {p.status === "rejected" && <i className="st st-rejected">отклонён</i>}
          {p.stale && <i className="st st-stale">бриф изменился</i>}
        </span>
      </span>
      <strong className="vc-title">{p.plan.concept || "Без названия"}</strong>
      {p.plan.appeal && <span className="vc-tone">{p.plan.appeal}</span>}
      <span className="vc-meta">
        <span>{p.plan.channels.map(chLabel).join(" + ")}</span>
        <span>{p.plan.cascade.length} шаг.</span>
        <span>{mechLine(p.plan)}</span>
        {aud.length > 0 && <span>{aud.length} сегм.</span>}
      </span>
    </button>
  );
}

export function PlanStudio({ ws, act, brief, readOnly, blocked, error, onManual, mechDirty, onGoStep }: {
  ws: CampaignWorkspace | undefined; act: ActRun; brief: Brief; readOnly: boolean; blocked: string | null; error: unknown;
  onManual: () => void; mechDirty?: string | null; onGoStep?: (n: number) => void;
}) {
  const [sel, setSel] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [instr, setInstr] = useState("");
  const [count, setCount] = useState<2 | 3>(3);

  const proposals = useMemo(() => ws?.proposals ?? [], [ws?.proposals]);
  const rev = ws?.campaign.revision ?? 0;
  const pending = hasPending(ws);
  const stagedId = ws?.selected_proposal_id ?? null;

  // Latest batch = newest root and its siblings. Older batches stay in history.
  const roots = useMemo(() => proposals.filter((p) => !p.parent_id).sort((a, b) => b.created_at.localeCompare(a.created_at)), [proposals]);
  const rootOf = (id: string) => {
    let p = proposals.find(p => p.id === id);
    const seen = new Set<string>();
    while (p?.parent_id && !seen.has(p.id)) {
      seen.add(p.id);
      const parent = proposals.find(candidate => candidate.id === p!.parent_id);
      if (!parent) break;
      p = parent;
    }
    return p?.id;
  };
  const familyOf = (rootId: string) => {
    const root = proposals.find((p) => p.id === rootId);
    return root ? [root, ...proposals.filter((p) => p.id !== rootId && rootOf(p.id) === rootId).sort((a, b) => a.created_at.localeCompare(b.created_at))] : [];
  };
  const staged = proposals.find((p) => p.id === stagedId);
  // A newly prepared batch must remain visible even when concurrent edits or
  // review findings prevented its automatic staging over the previous draft.
  const fallback = staged && rootOf(staged.id) === roots[0]?.id ? staged : roots[0];
  const selected = proposals.find((p) => p.id === sel) ?? fallback;
  const currentRootId = selected ? rootOf(selected.id) : roots[0]?.id;
  const batch = currentRootId ? familyOf(currentRootId) : [];
  const older = roots.filter((r) => r.id !== currentRootId);
  useEffect(() => { setEditing(false); }, [selected?.id]);

  async function run(key: string, body: Parameters<ActRun>[1]) {
    setBusy(key); setErr(null);
    try { await act(key, body); if (key === "prepare") setSel(null); return true; }
    catch (x) { setErr(problem(x).message); return false; }
    finally { setBusy(null); }
  }
  const guardMech = () => !mechDirty || window.confirm("На шаге «Механики» есть несохранённые правки. Они будут отменены. Продолжить с подготовленной кампанией?");

  const dis = readOnly || !!blocked || !!busy;
  const jobs = ws?.jobs ?? [];
  const lastFailed = [...jobs].sort((a, b) => b.created_at.localeCompare(a.created_at))[0];

  if (!ws) {
    return <div className="ps">{error ? <div className="notice notice-error"><div><strong>Варианты не загрузились</strong>{problem(error).message}</div></div> : <div className="skel" style={{ height: 120 }} />}</div>;
  }
  const s = selected;
  const stale = s ? isStale(s, rev) : false;
  const approved = proposals.find((p) => p.status === "approved" && p.id === stagedId);

  return (
    <section className="ps" data-testid="section-plan-studio">
      <div className="ps-hero">
        <div>
          <div className="eyebrow">Помощник CampoView</div>
          <h3>{proposals.length ? "Варианты кампании" : "Из брифа — готовая кампания"}</h3>
          <p className="aud-lede">Помощник подготовит три полных варианта: модули, сегменты, тексты и механики. Первый сразу появится в блоках черновика — переключайтесь между вариантами и согласуйте один. Запуск остаётся за вами, на шаге 6.</p>
        </div>
        <button className="btn btn-signal ps-go" disabled={dis || pending} onClick={() => { if (guardMech()) void run("prepare", { action: "prepare" }); }} data-testid="button-prepare">
          {pending ? "Готовим…" : busy === "prepare" ? "Отправляем…" : proposals.length ? "Подготовить заново" : "Подготовить кампанию"}
        </button>
      </div>
      {blocked && <p className="mute">{blocked}</p>}
      {err && <div className="notice notice-error" role="alert"><div><strong>Не получилось</strong>{err}<div className="mute-line">Повторное нажатие безопасно — дубликата не будет.</div></div></div>}
      {!pending && lastFailed?.status === "failed" && <div className="notice notice-warn" role="status"><div><strong>{ACTION_LABEL[lastFailed.action] ?? "Действие"} не завершилось</strong>{lastFailed.message || "Попробуйте ещё раз."}</div></div>}

      {pending && (
        <div className="vc-row" aria-live="polite" data-testid="status-preparing">
          {[0, 1, 2].map((i) => <div key={i} className="vc vc-skel" style={{ animationDelay: i * 0.12 + "s" }}><span className="vc-letter">{LETTERS[i]}</span><div className="skel" style={{ height: 16, width: "80%" }} /><div className="skel" style={{ height: 12, width: "55%" }} /><div className="skel" style={{ height: 12, width: "65%" }} /></div>)}
          <p className="mute vc-wait">Помощник собирает варианты. Можно продолжать работу — страница обновится сама.</p>
        </div>
      )}

      {proposals.length === 0 && !pending ? (
        <div className="empty ps-empty"><h3>Вариантов пока нет</h3><p>Опишите идею в брифе — даже одной фразой — и нажмите «Подготовить кампанию». Или соберите всё сами по шагам.</p></div>
      ) : batch.length > 0 && (
        <>
          <div className="vc-row" role="tablist" aria-label="Варианты">
            {batch.map((p, i) => <VariantCard key={p.id} p={p} letter={LETTERS[i] ?? String(i + 1)} staged={p.id === stagedId} active={p.id === s?.id} onOpen={() => setSel(p.id)} />)}
          </div>

          {s && (
            <article className="ps-detail" data-testid={"proposal-" + s.id}>
              <div className="ps-detail-head">
                <div className="mono-sm">Вариант {LETTERS[batch.findIndex((p) => p.id === s.id)] ?? ""} · {fmtDate(s.created_at)}</div>
                <div className="ps-chip-tags"><i className={"st st-" + s.status}>{PROPOSAL_STATUS[s.status]}</i></div>
              </div>
              {stale && <div className="notice notice-warn"><div><strong>Бриф изменился</strong>Вариант подготовлен по прежнему брифу. Подготовьте варианты заново или доработайте этот.</div></div>}

              {!readOnly && s.status !== "rejected" && (
                <div className={"ps-agree" + (s.status === "approved" ? " ps-approved" : "")}>
                  {s.status === "approved" ? (
                    <div><strong>Вариант согласован.</strong> Он уже в блоках черновика. Проверьте шаги 2–5 и запустите на шаге 6.
                      {onGoStep && <div className="ps-row" style={{ marginTop: 8 }}><button className="btn btn-sm" onClick={() => onGoStep(6)} data-testid="button-go-launch">К запуску</button><button className="btn btn-ghost btn-sm" onClick={() => onGoStep(4)}>Посмотреть тексты</button></div>}
                    </div>
                  ) : (
                    <>
                      <div>
                        <strong>{s.id === stagedId ? "Этот вариант сейчас в блоках черновика" : "Посмотрите вариант в блоках или сразу согласуйте"}</strong>
                        <small>{approved ? "Согласование заменит ранее согласованный вариант. " : ""}Согласуя, вы принимаете оффер, условия и пункты «перепроверить». Кампания не запускается.</small>
                      </div>
                      <div className="ps-row">
                        {s.id !== stagedId && <button className="btn btn-ghost btn-sm" disabled={dis || pending || stale} onClick={() => { if (guardMech()) void run("choose", { action: "choose", proposal_id: s.id }); }} data-testid="button-choose">{busy === "choose" ? "Переносим…" : "Перенести в блоки"}</button>}
                        <button className="btn btn-signal" disabled={dis || pending || stale} onClick={() => { if (guardMech()) void run("confirm", { action: "confirm", proposal_id: s.id, acknowledged: true }); }} data-testid="button-confirm">{busy === "confirm" ? "Согласуем…" : "Согласовать этот вариант"}</button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {editing ? (
                <PlanEditor initial={s.plan} saving={busy === "edit"} onCancel={() => setEditing(false)}
                  onSave={async (plan) => { if (await run("edit", { action: "edit", proposal_id: s.id, plan })) setEditing(false); }} />
              ) : <PlanView plan={s.plan} brief={brief} />}

              {s.findings.length > 0 && (
                <div className="ps-findings"><div className="eyebrow">Заметки</div>
                  <ul>{s.findings.map((f, i) => <li key={i} className={"fd fd-" + f.severity}><b>{f.severity === "error" ? "Исправить" : f.severity === "warning" ? "Обратите внимание" : "Заметка"}</b> <FindingMessage field={f.field} message={f.message} /></li>)}</ul>
                </div>
              )}

              {!editing && !readOnly && s.status !== "rejected" && (
                <details className="ps-more">
                  <summary>Доработать вариант</summary>
                  <div className="ps-actions">
                    <div className="ps-row ps-refine">
                      <label className="fld" style={{ flex: 1, marginTop: 0 }}>Что поменять
                        <textarea className="textarea" style={{ minHeight: 60 }} maxLength={5000} value={instr} onChange={(e) => setInstr(e.target.value)} placeholder="Например: тон теплее, без SMS, колесо на 6 секторов" data-testid="input-refine" />
                        <small>Чтобы поменять оффер или условия, поправьте их в брифе.</small>
                      </label>
                      <button className="btn btn-sm" disabled={dis || pending || !instr.trim()} onClick={async () => { if (await run("refine", { action: "refine", proposal_id: s.id, instruction: instr.trim() })) setInstr(""); }} data-testid="button-refine">Доработать</button>
                    </div>
                    <div className="ps-row">
                      <button className="btn btn-ghost btn-sm" disabled={dis || s.status === "approved"} onClick={() => setEditing(true)} data-testid="button-edit-plan">Править вручную</button>
                      <button className="btn btn-ghost btn-sm" disabled={dis || pending || s.reviewed} onClick={() => void run("review", { action: "review", proposal_id: s.id })} data-testid="button-review-plan">{s.reviewed ? "Проверен" : "Проверить ещё раз"}</button>
                      <span className="ps-alt">
                        <select className="input input-sm" value={count} onChange={(e) => setCount(Number(e.target.value) as 2 | 3)} aria-label="Сколько вариантов">
                          <option value={2}>2 похожих</option><option value={3}>3 похожих</option>
                        </select>
                        <button className="btn btn-ghost btn-sm" disabled={dis || pending} onClick={() => void run("alternatives", { action: "alternatives", proposal_id: s.id, count })} data-testid="button-alternatives">Ещё варианты</button>
                      </span>
                      <button className="btn-link danger" disabled={dis} onClick={() => { if (window.confirm("Отклонить этот вариант? Он останется в истории.")) void run("reject", { action: "reject", proposal_id: s.id }); }} data-testid="button-reject">Отклонить</button>
                    </div>
                    {proposalEvents(s).length > 0 && <ol className="ps-events" aria-label="История">{proposalEvents(s).map((e, i) => <li key={i}><span className="mono-sm">{fmtDate(e.created_at)}</span> {ACTION_LABEL[e.action] ?? e.action}</li>)}</ol>}
                  </div>
                </details>
              )}
            </article>
          )}

          {older.length > 0 && (
            <details className="ps-more">
              <summary>Прежние подборки ({older.length})</summary>
              <div className="ps-list">
                {older.map((r) => (
                  <button key={r.id} className="ps-chip" onClick={() => setSel(r.id)} data-testid={"button-history-" + r.id}>
                    <span className="mono-sm">{fmtDate(r.created_at)} · {familyOf(r.id).length} вар.</span>
                    <span>{r.plan.concept.slice(0, 60) || "Без названия"}</span>
                  </button>
                ))}
              </div>
            </details>
          )}
        </>
      )}

      {!readOnly && (
        <div className="ps-manual">
          <button className="btn-link" disabled={dis} onClick={async () => {
            if (!stagedId || window.confirm("Перейти к ручной настройке? Тексты, настройки и история сохранятся, связь с вариантом помощника снимется.")) {
              if (await run("manual", { action: "manual" })) onManual();
            }
          }} data-testid="button-manual-mode">Настроить всё вручную</button>
        </div>
      )}
    </section>
  );
}
