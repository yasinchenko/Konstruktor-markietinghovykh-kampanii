"use client";
import { useState } from "react";
import type { CampaignPlan, CascadeStep, MaterialInput } from "@workspace/api-client-react";
import { EMPTY_MATERIAL } from "@/lib/workspace";
import { MechanicsForm } from "@/components/mechanics-editor";

function ListEditor({ label, hint, items, onChange, testid }: { label: string; hint: string; items: string[]; onChange: (v: string[]) => void; testid: string }) {
  return (
    <div className="pe-list">
      <div className="pe-list-head"><strong>{label}</strong><span className="count">{items.length} / 20</span></div>
      <p className="hint mute">{hint}</p>
      {items.map((t, i) => (
        <div key={i} className="pe-list-row">
          <textarea className="textarea" style={{ minHeight: 54 }} maxLength={1000} value={t} aria-label={label + " " + (i + 1)} onChange={(e) => onChange(items.map((x, j) => (j === i ? e.target.value : x)))} />
          <button type="button" className="btn-link danger" onClick={() => onChange(items.filter((_, j) => j !== i))}>Убрать</button>
        </div>
      ))}
      <button type="button" className="btn btn-ghost btn-sm" disabled={items.length >= 20} onClick={() => onChange([...items, ""])} data-testid={testid}>Добавить</button>
    </div>
  );
}

function MaterialFields({ ch, value, onChange }: { ch: "email" | "sms"; value: MaterialInput; onChange: (m: MaterialInput) => void }) {
  const f = (k: keyof MaterialInput, label: string, max: number, multi = false) => (
    <label className="fld" key={k}>{label}
      {multi ? <textarea className="textarea" maxLength={max} value={value[k]} onChange={(e) => onChange({ ...value, [k]: e.target.value })} />
        : <input className={"input" + (k === "cta_url" || k === "accent" ? " mono" : "")} maxLength={max} value={value[k]} onChange={(e) => onChange({ ...value, [k]: e.target.value })} />}
    </label>
  );
  if (ch === "sms") return <>{f("body", "Текст SMS", 10000, true)}</>;
  return (
    <>
      <div className="two">{f("subject", "Тема", 200)}{f("preheader", "Прехедер", 300)}</div>
      {f("headline", "Заголовок", 300)}
      {f("body", "Текст письма", 10000, true)}
      <div className="two">{f("cta_label", "Текст кнопки", 120)}{f("cta_url", "Ссылка кнопки (https:// или {{game_url}})", 2048)}</div>
      {f("accent", "Акцентный цвет #RRGGBB", 7)}
    </>
  );
}

/** Human editor for the entire plan; JSON is a secondary, advanced view. */
export function PlanEditor({ initial, saving, onSave, onCancel }: { initial: CampaignPlan; saving: boolean; onSave: (p: CampaignPlan) => void; onCancel: () => void }) {
  const [p, setP] = useState<CampaignPlan>(() => structuredClone(initial));
  const [json, setJson] = useState<string | null>(null);
  const [jsonErr, setJsonErr] = useState<string | null>(null);
  const set = <K extends keyof CampaignPlan>(k: K, v: CampaignPlan[K]) => setP((x) => ({ ...x, [k]: v }));
  const toggleCh = (c: "email" | "sms") => {
    const has = p.channels.includes(c);
    const channels = has ? p.channels.filter((x) => x !== c) : [...p.channels, c];
    setP((x) => ({ ...x, channels, [c]: has ? null : x[c] ?? { ...EMPTY_MATERIAL, accent: EMPTY_MATERIAL.accent } }));
  };
  const setStep = (i: number, s: Partial<CascadeStep>) => set("cascade", p.cascade.map((x, j) => (j === i ? { ...x, ...s } : x)));
  const problems: string[] = [];
  if (!p.concept.trim()) problems.push("Нужна концепция.");
  if (p.channels.length === 0) problems.push("Выберите хотя бы один канал.");
  if (p.cascade.length === 0) problems.push("В каскаде нужен хотя бы один шаг.");
  if (p.cascade.some((s) => !p.channels.includes(s.channel))) problems.push("Шаг каскада использует выключенный канал.");
  if (p.cascade.some((s) => !s.id.trim())) problems.push("У каждого шага каскада нужен ID.");
  if (new Set(p.cascade.map((s) => s.id)).size !== p.cascade.length) problems.push("ID шагов каскада должны быть разными.");

  return (
    <div className="pe" data-testid="plan-editor">
      <div className="pe-head">
        <div><div className="eyebrow">Ручная правка</div><h4>Сохранится как новая версия и потребует проверки и подтверждения</h4></div>
        <button type="button" className="btn-link" onClick={() => { if (json === null) { setJson(JSON.stringify(p, null, 2)); setJsonErr(null); } else setJson(null); }}>{json === null ? "Расширенно: JSON" : "Вернуться к форме"}</button>
      </div>
      {json !== null ? (
        <div>
          <textarea className="textarea mono-sm" style={{ minHeight: 360 }} value={json} onChange={(e) => setJson(e.target.value)} aria-label="План в JSON" />
          {jsonErr && <div className="err">{jsonErr}</div>}
          <button type="button" className="btn btn-sm" style={{ marginTop: 10 }} onClick={() => {
            try { const v = JSON.parse(json) as CampaignPlan; if (!v || typeof v !== "object" || !Array.isArray(v.channels)) throw new Error(); setP(v); setJson(null); }
            catch { setJsonErr("Не удалось разобрать JSON. Форма не изменена."); }
          }}>Перенести в форму</button>
        </div>
      ) : (
        <>
          <label className="fld">Концепция<input className="input" maxLength={500} value={p.concept} onChange={(e) => set("concept", e.target.value)} data-testid="input-plan-concept" /></label>
          <div className="two">
            <label className="fld">Обращение (тон)<input className="input" maxLength={300} value={p.appeal} onChange={(e) => set("appeal", e.target.value)} /></label>
            <div className="fld">Каналы
              <div className="pe-ch">{(["email", "sms"] as const).map((c) => <label key={c} className="mx-toggle mx-toggle-sm"><input type="checkbox" checked={p.channels.includes(c)} onChange={() => toggleCh(c)} /><span><strong>{c === "email" ? "Email" : "SMS"}</strong></span></label>)}</div>
            </div>
          </div>
          <label className="fld">Почему это сработает<textarea className="textarea" maxLength={2000} value={p.rationale} onChange={(e) => set("rationale", e.target.value)} /></label>
          <label className="fld">Оффер<textarea className="textarea" maxLength={5000} value={p.offer} onChange={(e) => set("offer", e.target.value)} /></label>
          <label className="fld">Условия<textarea className="textarea" maxLength={10000} value={p.terms} onChange={(e) => set("terms", e.target.value)} /></label>
          {p.channels.includes("email") && p.email && <div className="pe-sec"><h5>Письмо</h5><MaterialFields ch="email" value={p.email} onChange={(m) => set("email", m)} /></div>}
          {p.channels.includes("sms") && p.sms && <div className="pe-sec"><h5>SMS</h5><MaterialFields ch="sms" value={p.sms} onChange={(m) => set("sms", m)} /></div>}
          <div className="pe-sec">
            <h5>Каскад — только описание, CampoView ничего не отправляет</h5>
            <ol className="pe-cascade">
              {p.cascade.map((s, i) => (
                <li key={i}>
                  <div className="pe-cascade-row">
                    <label className="fld">ID<input className="input mono" maxLength={40} value={s.id} onChange={(e) => setStep(i, { id: e.target.value })} /></label>
                    <label className="fld">Канал<select className="input" value={s.channel} onChange={(e) => setStep(i, { channel: e.target.value as CascadeStep["channel"] })}><option value="email">Email</option><option value="sms">SMS</option></select></label>
                    <label className="fld">Через, часов<input type="number" min={0} max={8760} className="input mono" value={s.delay_hours} onChange={(e) => setStep(i, { delay_hours: Math.max(0, Math.trunc(Number(e.target.value))) })} /></label>
                    <button type="button" className="btn-link danger" disabled={p.cascade.length <= 1} onClick={() => set("cascade", p.cascade.filter((_, j) => j !== i))}>Убрать</button>
                  </div>
                  <div className="two">
                    <label className="fld">Условие<input className="input" maxLength={1000} value={s.condition} onChange={(e) => setStep(i, { condition: e.target.value })} placeholder="например: не открыл письмо" /></label>
                    <label className="fld">Внешнее событие CRM<input className="input" maxLength={300} value={s.external_event} onChange={(e) => setStep(i, { external_event: e.target.value })} /></label>
                  </div>
                </li>
              ))}
            </ol>
            <button type="button" className="btn btn-ghost btn-sm" disabled={p.cascade.length >= 8} onClick={() => set("cascade", [...p.cascade, { id: "s" + (p.cascade.length + 1), channel: p.channels[0] ?? "email", delay_hours: 24, condition: "", external_event: "" }])}>Добавить шаг</button>
          </div>
          <div className="pe-sec"><h5>Механики</h5><MechanicsForm value={p.mechanics} onChange={(m) => set("mechanics", m)} /></div>
          <div className="two pe-sec">
            <ListEditor label="Допущения" hint="То, чего нет в брифе и что агент предположил. Каждое нужно подтвердить." items={p.assumptions} onChange={(v) => set("assumptions", v)} testid="button-add-assumption" />
            <ListEditor label="Вопросы" hint="Что стоит уточнить до запуска." items={p.questions} onChange={(v) => set("questions", v)} testid="button-add-question" />
          </div>
        </>
      )}
      {problems.length > 0 && <ul className="mx-errs">{problems.map((x) => <li key={x}>{x}</li>)}</ul>}
      <div className="ct-actions">
        <button type="button" className="btn btn-ghost btn-sm" disabled={saving} onClick={onCancel}>Отмена</button>
        <button type="button" className="btn btn-signal btn-sm" disabled={saving || problems.length > 0 || json !== null} onClick={() => onSave({ ...p, assumptions: p.assumptions.filter((x) => x.trim()), questions: p.questions.filter((x) => x.trim()) })} data-testid="button-save-plan">{saving ? "Сохраняем…" : "Сохранить новую версию"}</button>
      </div>
    </div>
  );
}
