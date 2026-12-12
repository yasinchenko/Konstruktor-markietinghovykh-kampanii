"use client";
import { useEffect, useRef, useState } from "react";
import type { CampaignMechanics, PromoSettings, WheelSector } from "@workspace/api-client-react";
import { defaultPromo, defaultWheel, drawSector, sectorColor, validateMechanics, weightTotal, type ActRun } from "@/lib/workspace";
import { problem } from "@/lib/util";
import { Wheel, landingTurn } from "@/components/wheel";

function PromoFields({ value, onChange, idp }: { value: PromoSettings; onChange: (p: PromoSettings) => void; idp: string }) {
  return (
    <div className="mx-promo">
      <div className="tabs mx-kind" role="radiogroup" aria-label="Тип кода">
        <button type="button" role="radio" aria-checked={value.kind === "individual"} aria-selected={value.kind === "individual"} onClick={() => onChange({ ...value, kind: "individual", common_value: "" })}>Персональный</button>
        <button type="button" role="radio" aria-checked={value.kind === "common"} aria-selected={value.kind === "common"} onClick={() => onChange({ ...value, kind: "common" })}>Общий</button>
      </div>
      {value.kind === "common" ? (
        <label className="fld">Общий код для всех<input className="input mono" maxLength={64} value={value.common_value} onChange={(e) => onChange({ ...value, common_value: e.target.value })} data-testid={idp + "-common"} /></label>
      ) : (
        <div className="two">
          <label className="fld">Префикс<input className="input mono" maxLength={12} value={value.prefix} onChange={(e) => onChange({ ...value, prefix: e.target.value })} data-testid={idp + "-prefix"} /><small>до 12 символов</small></label>
          <label className="fld">Длина случайной части<input type="number" min={6} max={24} className="input mono" value={value.suffix_len} onChange={(e) => onChange({ ...value, suffix_len: Math.trunc(Number(e.target.value)) })} data-testid={idp + "-suffix"} /><small>6–24 символа; пример: {(value.prefix || "") + "X".repeat(Math.max(0, Math.min(24, value.suffix_len || 0)))}</small></label>
        </div>
      )}
    </div>
  );
}

/** Pure editor for CampaignMechanics. */
export function MechanicsForm({ value, onChange, disabled }: { value: CampaignMechanics; onChange: (m: CampaignMechanics) => void; disabled?: boolean }) {
  const w = value.wheel;
  const setSector = (i: number, s: Partial<WheelSector>) => w && onChange({ ...value, wheel: { ...w, sectors: w.sectors.map((x, j) => (j === i ? { ...x, ...s } : x)) } });
  const total = w ? weightTotal(w.sectors) : 0;
  return (
    <fieldset disabled={disabled} className="mx">
      <section className="mx-block">
        <label className="mx-toggle">
          <input type="checkbox" checked={!!value.direct} onChange={(e) => onChange({ ...value, direct: e.target.checked ? defaultPromo() : null })} data-testid="toggle-direct" />
          <span><strong>Прямой промокод</strong><small>Код получает каждый участник, без игры. Необязательно.</small></span>
        </label>
        {value.direct && <PromoFields idp="input-direct" value={value.direct} onChange={(p) => onChange({ ...value, direct: p })} />}
      </section>
      <section className="mx-block">
        <label className="mx-toggle">
          <input type="checkbox" checked={!!w} onChange={(e) => onChange({ ...value, wheel: e.target.checked ? defaultWheel() : null })} data-testid="toggle-wheel" />
          <span><strong>Колесо фортуны</strong><small>Участник крутит колесо по своей ссылке. Необязательно.</small></span>
        </label>
        {w && (
          <div>
            <div className="two">
              <label className="fld">Название<input className="input" maxLength={200} value={w.title} onChange={(e) => onChange({ ...value, wheel: { ...w, title: e.target.value } })} data-testid="input-wheel-title" /></label>
              <label className="fld">Попыток на участника<input type="number" min={1} max={10} className="input mono" value={w.max_attempts} onChange={(e) => onChange({ ...value, wheel: { ...w, max_attempts: Math.trunc(Number(e.target.value)) } })} data-testid="input-wheel-attempts" /><small>от 1 до 10</small></label>
            </div>
            <label className="fld">Описание<textarea className="textarea" maxLength={2000} value={w.description} onChange={(e) => onChange({ ...value, wheel: { ...w, description: e.target.value } })} /></label>
            <div className="mx-sect-head">
              <strong>Секторы · {w.sectors.length} из 12</strong>
              <span className={"mx-total" + (total === 10000 ? " ok" : "")} data-testid="text-weight-total">Сумма весов: {total} / 10000 {total === 10000 ? "— верно" : "— " + (total > 10000 ? "лишнее " + (total - 10000) : "не хватает " + (10000 - total))}</span>
            </div>
            <ol className="mx-sectors">
              {w.sectors.map((s, i) => (
                <li key={i} className="mx-sector">
                  <div className="mx-sector-row">
                    <input type="color" aria-label={"Цвет сектора " + (i + 1)} value={s.color} onChange={(e) => setSector(i, { color: e.target.value })} />
                    <label className="fld">Подпись<input className="input" maxLength={200} value={s.label} onChange={(e) => setSector(i, { label: e.target.value })} data-testid={"input-sector-label-" + i} /></label>
                    <label className="fld">Вес<input type="number" min={0} max={10000} className="input mono" value={s.weight} onChange={(e) => setSector(i, { weight: Math.trunc(Number(e.target.value)) })} data-testid={"input-sector-weight-" + i} /><small>{(s.weight / 100).toFixed(2)}%</small></label>
                    <button type="button" className="btn-link danger" disabled={w.sectors.length <= 2} onClick={() => onChange({ ...value, wheel: { ...w, sectors: w.sectors.filter((_, j) => j !== i) } })}>Убрать</button>
                  </div>
                  <label className="fld">Приз<input className="input" maxLength={300} placeholder="Пусто — сектор без приза" value={s.prize ?? ""} onChange={(e) => setSector(i, { prize: e.target.value ? e.target.value : null, rule: e.target.value ? s.rule : null })} /></label>
                  {s.prize && (
                    <label className="mx-toggle mx-toggle-sm">
                      <input type="checkbox" checked={!!s.rule} onChange={(e) => setSector(i, { rule: e.target.checked ? defaultPromo() : null })} />
                      <span><strong>Выдавать промокод с этим призом</strong></span>
                    </label>
                  )}
                  {s.rule && <PromoFields idp={"input-sector-" + i} value={s.rule} onChange={(p) => setSector(i, { rule: p })} />}
                </li>
              ))}
            </ol>
            <button type="button" className="btn btn-ghost btn-sm" disabled={w.sectors.length >= 12}
              onClick={() => onChange({ ...value, wheel: { ...w, sectors: [...w.sectors, { label: "Сектор " + (w.sectors.length + 1), prize: null, weight: Math.max(0, 10000 - total), color: sectorColor(w.sectors.length), rule: null }] } })}>Добавить сектор</button>
          </div>
        )}
      </section>
    </fieldset>
  );
}

/** Step 5: edit + save shared mechanics, with a local TEST simulation. */
export function MechanicsStep({ server, revision, readOnly, act, onDirty, onBack, onNext, resetKey = 0 }: {
  server: CampaignMechanics | undefined; revision: number; readOnly: boolean; act: ActRun;
  onDirty: (reason: string | null) => void; onBack: () => void; onNext: () => void;
  resetKey?: number;
}) {
  const [draft, setDraft] = useState<CampaignMechanics | null>(null);
  const seen = useRef<string>("");
  const serverKey = JSON.stringify(server ?? null);
  const dirty = !!draft && JSON.stringify(draft) !== seen.current;
  // Adopt server value only while there are no local edits.
  useEffect(() => {
    if (!server) return;
    if (!draft || !dirty || JSON.stringify(draft) === serverKey || readOnly) {
      seen.current = serverKey;
      setDraft(server);
    }
  }, [serverKey]);
  const serverChanged = dirty && seen.current !== "" && seen.current !== serverKey;
  const onDirtyRef = useRef(onDirty); onDirtyRef.current = onDirty;
  useEffect(() => { onDirtyRef.current(dirty ? "Механики не сохранены." : null); }, [dirty]);
  useEffect(() => () => onDirtyRef.current(null), []);

  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const resetSeen = useRef(resetKey);
  useEffect(() => {
    if (resetSeen.current === resetKey) return;
    resetSeen.current = resetKey;
    if (!server) return;
    seen.current = serverKey;
    setDraft(server);
    setErr(null); setOk(null);
  }, [resetKey, serverKey]);
  const errors = draft ? validateMechanics(draft) : [];

  async function save() {
    if (!draft || errors.length) return;
    setSaving(true); setErr(null); setOk(null);
    try {
      const saved = await act("mechanics", { action: "mechanics", mechanics: draft });
      seen.current = JSON.stringify(saved.workspace.mechanics);
      setDraft(saved.workspace.mechanics);
      setOk("Механики сохранены в ред. кампании.");
    }
    catch (x) {
      const findings = (x as { data?: { findings?: { field: string; message: string; severity: string }[] } })?.data?.findings;
      const details = findings?.filter(f => f.severity === "error").map(f => f.message);
      setErr(details?.length ? [...new Set(details)].join(" ") : problem(x).message);
    }
    finally { setSaving(false); }
  }

  // TEST simulation (local only)
  const [turn, setTurn] = useState(0);
  const [sim, setSim] = useState<{ idx: number; n: number }[]>([]);
  const [spinning, setSpinning] = useState(false);
  const w = draft?.wheel;
  function testSpin() {
    if (!w || spinning) return;
    const idx = drawSector(w.sectors);
    setSpinning(true);
    setTurn((t) => landingTurn(t, idx, w.sectors.length));
    setTimeout(() => { setSpinning(false); setSim((s) => [{ idx, n: s.length + 1 }, ...s].slice(0, 8)); }, 3300);
  }

  if (!draft) return <div><div className="skel" style={{ height: 200 }} /></div>;
  return (
    <div style={{ animation: "rise .4s var(--ease) both" }} data-testid="section-mechanics">
      <div className="aud-head"><div>
        <div className="eyebrow">Шаг 5 · Механики</div>
        <p className="aud-lede">Прямой промокод и колесо — оба необязательны. Сохранение создаёт новую редакцию кампании. Коды и попытки появляются только после запуска.</p>
      </div><span className="tag tag-mute">ред. {revision}</span></div>
      {readOnly && <div className="notice notice-info"><div><strong>Только просмотр</strong>Кампания уже не черновик — механики зафиксированы.</div></div>}
      {serverChanged && seen.current !== JSON.stringify(draft) && <p className="mute" style={{ marginTop: 10 }}>Ваши правки механик на месте и не перезаписываются фоновым обновлением.</p>}
      <div className="mx-layout">
        <MechanicsForm value={draft} onChange={setDraft} disabled={readOnly || saving} />
        <aside className="mx-test">
          <div className="test-badge">ТЕСТ · локально</div>
          <h4>Пробный запуск колеса</h4>
          <p className="mute">Выпадение по целочисленным весам черновика (вес/10000), а не поровну: сектор с весом 0 не выпадает никогда. Секторы нарисованы одинаковыми только для наглядности. Не тратит попытки участников, не выдаёт коды, ничего не отправляет на сервер.</p>
          {w && w.sectors.length >= 2 ? (
            <>
              <Wheel sectors={w.sectors} turn={turn} size={260} label="Тестовое колесо" />
              <button type="button" className="btn btn-sm" disabled={spinning || weightTotal(w.sectors) <= 0} onClick={testSpin} data-testid="button-test-spin">{spinning ? "Крутится…" : "Тестовый прокрут"}</button>
              <ul className="mx-sim" aria-label="Вероятности">{w.sectors.map((s, i) => <li key={"p" + i}>{s.label}: {(s.weight / 100).toFixed(2)}%{s.weight === 0 ? " — никогда" : ""}</li>)}</ul>
              {sim.length > 0 && <ol className="mx-sim" aria-live="polite">{sim.map((s) => <li key={s.n}><span className="mono-sm">ТЕСТ #{s.n}</span> {w.sectors[s.idx]?.label ?? "—"}{w.sectors[s.idx]?.prize ? " · " + w.sectors[s.idx].prize : " · без приза"}</li>)}</ol>}
            </>
          ) : <p className="mute">Включите колесо, чтобы попробовать.</p>}
        </aside>
      </div>
      {errors.length > 0 && !readOnly && <ul className="mx-errs" role="alert">{errors.map((e) => <li key={e}>{e}</li>)}</ul>}
      {err && <div className="notice notice-error" role="alert"><div><strong>Не сохранилось</strong>{err}</div></div>}
      {ok && !dirty && <div className="aud-flash" role="status">{ok}</div>}
      <div className="ct-actions">
        <button className="btn btn-ghost btn-sm" onClick={onBack}>Назад</button>
        {!readOnly && dirty && <button className="btn btn-ghost btn-sm" disabled={saving} onClick={() => {
          if (window.confirm("Отбросить правки механик?")) { seen.current = serverKey; setDraft(server ?? null); }
        }}>Отменить правки</button>}
        {!readOnly && <button className="btn btn-signal btn-sm" disabled={!dirty || saving || errors.length > 0} onClick={save} data-testid="button-save-mechanics">{saving ? "Сохраняем…" : "Сохранить механики"}</button>}
        <button className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={onNext}>К запуску</button>
      </div>
    </div>
  );
}
