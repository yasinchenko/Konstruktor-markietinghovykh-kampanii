"use client";
import { useEffect, useRef, useState } from "react";
import { saveAudienceVolumes, type AudienceSegment, type AudienceReceipt } from "@workspace/api-client-react";
import { problem, SaveAbort } from "@/lib/util";
import type { AudienceRun } from "./audience-editor";

type Pending = { request_id: string; segments: { segment_id: string; count: number }[] };

/** Explicit desired sizes, not additive click counts. Retrying keeps the same request. */
export function AudienceVolumes({ id, segments, readOnly, run, onGuard }: {
  id: string; segments: AudienceSegment[]; readOnly: boolean; run: AudienceRun;
  onGuard: (reason: string | null) => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<Pending | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<AudienceReceipt | null>(null);
  const current = segments.map(s => ({ segment_id: s.id, raw: values[s.id] ?? (s.planned_count === null ? "" : String(s.planned_count)), segment: s }));
  const invalid = current.some(s => s.raw.trim() === "" || !Number.isSafeInteger(Number(s.raw)) || Number(s.raw) < s.segment.count || Number(s.raw) > 10000);
  const dirty = current.some(s => s.raw !== (s.segment.planned_count === null ? "" : String(s.segment.planned_count)));
  const total = current.reduce((n, s) => n + (Number(s.raw) || 0), 0);
  const reason = readOnly ? null : (uncertain ? "Повторите сохранение объёмов: результат прошлого запроса неизвестен."
    : dirty ? "Сохраните объёмы сегментов и создайте ID."
    : null);
  const guardRef = useRef(onGuard);
  guardRef.current = onGuard;
  useEffect(() => { guardRef.current(reason); }, [reason]);
  useEffect(() => () => guardRef.current(null), []);

  async function save(retry = false) {
    if (saving || (!retry && (invalid || total > 10000))) return;
    const input = retry && pending ? pending : {
      request_id: crypto.randomUUID(), segments: current.map(s => ({ segment_id: s.segment_id, count: Number(s.raw) })),
    };
    setPending(input); setSaving(true); setError(null);
    try {
      const result = await run(headers => saveAudienceVolumes(id, input, { headers }));
      setReceipt(result); setValues({}); setPending(null); setUncertain(false);
    } catch (e) {
      const p = problem(e);
      const unknown = uncertain || (!(e instanceof SaveAbort) && (p.status === 0 || p.status >= 500));
      setUncertain(unknown);
      setError(unknown ? "Ответ не получен. Повторите тот же запрос: созданные ID сохранятся, дубликатов не будет." : p.message);
    } finally { setSaving(false); }
  }

  return <section className="aud-block" aria-labelledby="aud-volumes-heading" data-testid="audience-volumes">
    <div className="aud-block-head"><h3 id="aud-volumes-heading">Объёмы сегментов</h3></div>
    <p className="mute">Укажите количество получателей в каждом сегменте. Это отдельные группы, а не вложенные выборки: один получатель должен учитываться только в одной строке. Если общий сегмент «all» используется только как шаблон письма, укажите для него 0.</p>
    {current.map(({ segment: s, raw }) => <label key={s.id} className="fld" style={{ marginTop: 16 }}>
      {s.name} · количество получателей
      <input className="input mono" required type="number" min={s.count} max={10000} step={1} value={raw}
        disabled={readOnly || saving || uncertain} aria-label={"Объём сегмента " + s.name}
        data-testid={"input-volume-" + s.key}
        onChange={e => { setValues(v => ({ ...v, [s.id]: e.target.value })); setReceipt(null); setError(null); }}
        aria-invalid={raw !== "" && (!Number.isSafeInteger(Number(raw)) || Number(raw) < s.count || Number(raw) > 10000)} />
      <small>Уже создано ID: {s.count}. {s.count ? "Они сохранятся; увеличение добавит только недостающие строки." : "Обязательное поле. 0 — не включать сегмент в рассылку."}</small>
      {raw !== "" && Number(raw) < s.count && <span className="err">Укажите не меньше {s.count}. Ранее созданные ID не удаляются, чтобы не нарушить связи с CRM.</span>}
    </label>)}
    <p style={{ marginTop: 16 }}>Всего получателей: <strong>{total.toLocaleString("ru-RU")}</strong></p>
    {total > 10000 && <p className="err">Суммарно допускается до 10 000 получателей в кампании.</p>}
    {error && <div className="notice notice-error" role="alert"><div>{error}</div></div>}
    {receipt && <div className="aud-flash" role="status">Объёмы сохранены. Новых ID: {receipt.added}; всего строк: {receipt.total}.</div>}
    {!readOnly && <div className="actions" style={{ marginTop: 16 }}>
      {uncertain ? <button className="btn btn-signal" disabled={saving} onClick={() => void save(true)} data-testid="button-retry-volumes">{saving ? "Проверяем…" : "Повторить тот же запрос"}</button>
        : <button className="btn btn-signal" disabled={saving || invalid || total > 10000 || !dirty} onClick={() => void save()} data-testid="button-save-volumes">{saving ? "Создаём ID…" : "Сохранить объёмы и создать ID"}</button>}
    </div>}
    <p className="mute" style={{ marginTop: 16 }}>Клиентскую базу загружать не нужно. После запуска персональные промокоды и игровые ссылки будут доступны вместе с ID в CSV. Присоедините строки к получателям самостоятельно в своей CRM. Если персональных данных кампании нет, выгрузка аудитории не требуется.</p>
  </section>;
}
