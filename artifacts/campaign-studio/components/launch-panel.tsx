"use client";
import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { getCampaignResults, type CampaignWorkspace, type ExportCampaignFormat } from "@workspace/api-client-react";
import { campaignExportFile } from "@/lib/campaign-export";
import { downloadBlob, TZ, type ActRun } from "@/lib/workspace";
import { STATUS_LABEL, fmtDate, problem } from "@/lib/util";

const EXPORTS: { f: ExportCampaignFormat; label: string; ext: string; note: string }[] = [
  { f: "csv", label: "Данные для CRM · CSV", ext: "csv", note: "сгенерированные ID, сегменты, персональные коды и игровые ссылки" },
  { f: "html", label: "Письмо HTML", ext: "html", note: "общий или первый материал; все сегменты — в ZIP" },
  { f: "sms", label: "Тексты SMS", ext: "txt", note: "по сегментам" },
  { f: "json", label: "План и каскад JSON", ext: "json", note: "выбранный план" },
  { f: "zip", label: "Пакет ZIP", ext: "zip", note: "все сегменты, изображения, назначения и инструкция" },
];
const fullFmt = new Intl.DateTimeFormat("ru-RU", { dateStyle: "long", timeStyle: "short" });
const fd = (s: string | null) => (s ? fullFmt.format(new Date(s)) : "не задано");

function Results({ id, campaignNumber }: { id: string; campaignNumber: number }) {
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const [search, setSearch] = useState("");
  const [applied, setApplied] = useState("");
  const cursor = cursors[cursors.length - 1];
  const q = useQuery({
    queryKey: ["/api/v1/campaigns/" + id + "/results", cursor ?? "", applied],
    queryFn: () => getCampaignResults(id, { cursor, limit: 25, external_id: applied || undefined }),
  });
  const page = cursors.length;
  return (
    <section className="ln-block" data-testid="section-results">
      <div className="aud-block-head"><h3>Результаты участников{q.data && <span className="count">{q.data.total}</span>}</h3>
        <form className="ln-search" onSubmit={(e) => { e.preventDefault(); setApplied(search.trim()); setCursors([undefined]); }}>
          <input className="input input-sm mono" placeholder="Сгенерированный ID" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Поиск по ID для CRM" data-testid="input-results-search" />
          <button className="btn btn-sm" type="submit">Найти</button>
          {applied && <button type="button" className="btn-link" onClick={() => { setSearch(""); setApplied(""); setCursors([undefined]); }}>Сбросить</button>}
        </form>
      </div>
      {(q.data as { common_code?: string | null } | undefined)?.common_code && <div className="ln-secret" style={{ borderColor: "hsl(var(--moss))" }}><strong>Общий промокод для всех</strong><code data-testid="text-common-code">{(q.data as { common_code?: string | null }).common_code}</code></div>}
      {q.isError ? <div className="notice notice-error"><div><strong>Не загрузилось</strong>{problem(q.error).message}<div className="actions"><button className="btn btn-sm" onClick={() => q.refetch()}>Повторить</button></div></div></div>
        : !q.data ? <div className="skel" style={{ height: 160 }} />
        : q.data.results.length === 0 ? <p className="mute" style={{ marginTop: 12 }}>{applied ? "Участник «" + applied + "» не найден." : "Участников нет. Для кампании с общим кодом это нормально."}</p>
        : (
          <div className={"tbl-wrap" + (q.isFetching ? " fetching" : "")}>
            <table className="tbl ln-tbl">
              <thead><tr><th>ID для CRM</th><th>Сегмент</th><th>Ссылка на игру</th><th>Прямой код</th><th>Прокруты колеса</th></tr></thead>
              <tbody>{q.data.results.map((r) => (
                <tr key={r.id}>
                  <td className="ext"><code>{r.external_id}</code></td>
                  <td>{r.segment}</td>
                  <td>{r.game_url ? <a className="btn-link mono-sm" href={r.game_url} target="_blank" rel="noopener noreferrer">открыть</a> : <span className="mute">—</span>}</td>
                  <td>{r.direct_code ? <code className="mono-sm">{r.direct_code}</code> : <span className="mute">—</span>}</td>
                  <td>{r.attempts.length === 0 ? <span className="mute">не играл</span> : <ol className="ln-att">{r.attempts.map((a) => <li key={a.id}>#{a.number} {a.sector}{a.prize ? " · " + a.prize : " · без приза"}{a.code && <code className="mono-sm"> {a.code}</code>}</li>)}</ol>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      <div className="pager">
        <button className="btn btn-ghost btn-sm" disabled={page <= 1} onClick={() => setCursors((c) => c.slice(0, -1))}>Назад</button>
        <span className="mono-sm">стр. {page} · кампания №{campaignNumber}</span>
        <button className="btn btn-ghost btn-sm" disabled={!q.data?.next_cursor} onClick={() => setCursors((c) => [...c, q.data?.next_cursor ?? undefined])}>Дальше</button>
      </div>
    </section>
  );
}

export function LaunchPanel({ id, ws, act, requireOwner, isOwner, dirtyReason, onDuplicate, onBack }: {
  id: string; ws: CampaignWorkspace | undefined; act: ActRun; requireOwner: (reason: string, cont: () => void) => void; isOwner: boolean;
  dirtyReason: string | null; onDuplicate: (newId: string) => void; onBack: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [secret, setSecret] = useState<string | null>(null);
  const [dl, setDl] = useState<string | null>(null);
  const [claimed, setClaimed] = useState(false);
  if (!ws) return <div className="skel" style={{ height: 240 }} />;
  const c = ws.campaign;
  const st = ws.stats;
  const errors = ws.validation.filter((v) => v.severity === "error");

  async function run(key: string, body: Parameters<ActRun>[1]) {
    if (body.action === "release" && dirtyReason) {
      setErr("Сначала сохраните или отмените правки на соответствующем шаге: " + dirtyReason);
      return null;
    }
    setBusy(key); setErr(null);
    try { return await act(key, body); } catch (x) { setErr(problem(x).message); return null; } finally { setBusy(null); }
  }
  const owned = (reason: string, fn: () => void) => (isOwner ? fn() : requireOwner(reason, fn));

  async function download(f: ExportCampaignFormat, ext: string) {
    setDl(f); setErr(null);
    try { downloadBlob(await campaignExportFile(id, f), "campaign-" + c.campaign_number + "." + ext); }
    catch (x) { setErr(problem(x).message); } finally { setDl(null); }
  }

  return (
    <div style={{ animation: "rise .4s var(--ease) both" }} data-testid="section-launch">
      <div className="aud-head"><div>
        <div className="eyebrow">Шаг 6 · Запуск</div>
        <p className="aud-lede">CampoView не рассылает сообщения: после запуска начинают работать ссылки на игру и коды, а материалы выгружаются для вашей CRM.</p>
      </div>
        <div className="aud-total"><span className="ln-status">{STATUS_LABEL[c.status]}</span><small>кампания №{c.campaign_number} · ред. {c.revision}</small></div>
      </div>

      <div className="ln-window">
        <div><small>Начало (включительно)</small><strong>{fd(c.starts_at)}</strong></div>
        <div><small>Окончание (не включительно)</small><strong>{fd(c.ends_at)}</strong></div>
        <div><small>Часовой пояс</small><strong className="mono-sm">{TZ}</strong></div>
      </div>

      {err && <div className="notice notice-error" role="alert"><div><strong>Не выполнено</strong>{err}</div></div>}

      {c.status === "draft" && (
        <section className="ln-block">
          <div className="aud-block-head"><h3>Проверка перед запуском</h3></div>
          {ws.validation.length === 0 ? <p className="ln-ok">Сохранённая конфигурация прошла проверку.</p> : (
            <ul className="ps-findings-list">{ws.validation.map((v, i) => <li key={i} className={"fd fd-" + v.severity}><b>{v.severity === "error" ? "Ошибка" : v.severity === "warning" ? "Внимание" : "Инфо"}</b>{v.field && <code>{v.field}</code>} {v.message}</li>)}</ul>
          )}
          {claimed && isOwner && <div className="aud-flash" role="status">Черновик теперь ваш. Проверьте актуальный список выше и нажмите «Запустить».</div>}
          {dirtyReason && <p className="err" data-testid="release-dirty-blocker">{dirtyReason} Запуск доступен только после сохранения или отмены правок и обновления проверки. Механики сохраняются отдельно на шаге 5.</p>}
          <div className="ct-actions">
            <button className="btn btn-ghost btn-sm" onClick={onBack}>Назад к механикам</button>
            <button className="btn btn-signal" disabled={!!busy || errors.length > 0 || !!dirtyReason} onClick={() => {
              // Guests: save + claim, then return here to re-check CURRENT validation; release needs a fresh click.
              if (!isOwner) { requireOwner("Запустить кампанию может только владелец. Войдите — черновик сохранится и перейдёт к вам, вы вернётесь на этот шаг.", () => setClaimed(true)); return; }
              if (window.confirm("Запустить кампанию №" + c.campaign_number + "? Сохранённые настройки будут зафиксированы и станут только для чтения.")) void run("release", { action: "release" });
            }} data-testid="button-release">{busy === "release" ? "Запускаем…" : "Запустить"}</button>
          </div>
        </section>
      )}

      {c.status !== "draft" && (
        <>
          <section className="ln-block">
            <div className="ln-stats">
              <div><span>{st.visits}</span><small>визитов на игру (не уникальные люди)</small></div>
              <div><span>{st.attempts}</span><small>прокрутов</small></div>
              <div><span>{st.prizes}</span><small>призов</small></div>
              <div><span>{st.personal_codes}</span><small>персональных кодов</small></div>
              <div><span>{st.participants}</span><small>участников</small></div>
            </div>
            {c.status === "released" && (
              <div className="ct-actions">
                <span className="mute">Остановка окончательна: новые попытки прекратятся, результаты останутся.</span>
                <button className="btn btn-ghost btn-sm ln-stop" style={{ marginLeft: "auto" }} disabled={!!busy} onClick={() => owned("Остановить кампанию может только владелец.", () => {
                  if (window.confirm("Остановить кампанию №" + c.campaign_number + " навсегда? Вернуть её в работу будет нельзя.")) void run("stop", { action: "stop" });
                })} data-testid="button-stop">{busy === "stop" ? "Останавливаем…" : "Остановить навсегда"}</button>
              </div>
            )}
          </section>
          <Results id={id} campaignNumber={c.campaign_number} />
        </>
      )}

      <section className="ln-block">
        <div className="aud-block-head"><h3>Выгрузка</h3></div>
        <div className="ln-exports">
          {!ws.mechanics.wheel && ws.mechanics.direct?.kind !== "individual" && <p className="mute">Персональных промокодов и игровых ссылок нет — выгрузка аудитории не нужна. Общий код доступен выше и подставлен в шаблоны.</p>}
          {EXPORTS.filter(e => e.f !== "csv" || !!ws.mechanics.wheel || ws.mechanics.direct?.kind === "individual").map((e) => (
            <button key={e.f} className="ln-export" disabled={!!dl} onClick={() => download(e.f, e.ext)} data-testid={"button-export-" + e.f}>
              <strong>{dl === e.f ? "Готовим…" : e.label}</strong><small>{e.note}</small>
            </button>
          ))}
        </div>
      </section>

      {c.status !== "draft" && (
        <section className="ln-block">
          <div className="aud-block-head"><h3>Ключи API — только чтение</h3></div>
          <p className="mute" style={{ marginTop: 8 }}>Ключ даёт CRM доступ к результатам этой кампании только на чтение. Передавайте его в заголовке <code className="mono-sm">X-API-Key: КЛЮЧ</code> к <code className="mono-sm">GET /api/v1/campaigns/{id}/results</code> (постранично, параметры cursor, limit, external_id). Ключ показывается один раз.</p>
          <p className="mute" style={{ marginTop: 6 }}>В API и JSON внешние ID отдаются как есть. Изображения в письмах ссылаются на <code className="mono-sm">cid:asset-UUID</code> — сами файлы лежат в ZIP-пакете.</p>
          {secret && (
            <div className="ln-secret" role="alert">
              <strong>Новый ключ — скопируйте сейчас, повторно он не покажется</strong>
              <code data-testid="text-api-secret">{secret}</code>
              <div className="actions"><button className="btn btn-sm" onClick={() => void navigator.clipboard?.writeText(secret)}>Копировать</button><button className="btn btn-ghost btn-sm" onClick={() => setSecret(null)}>Я сохранил(а)</button></div>
            </div>
          )}
          <ul className="ln-keys">{ws.keys.map((k) => (
            <li key={k.id}><strong>{k.label}</strong><span className="mono-sm">создан {fmtDate(k.created_at)}</span>
              {k.revoked_at ? <span className="tag tag-mute">отозван {fmtDate(k.revoked_at)}</span>
                : <button className="btn-link danger" disabled={!!busy} onClick={() => owned("Отзывать ключи может только владелец.", () => { if (window.confirm("Отозвать ключ «" + k.label + "»? CRM потеряет доступ.")) void run("revoke:" + k.id, { action: "revoke", key_id: k.id }); })}>Отозвать</button>}
            </li>))}
            {ws.keys.length === 0 && <li className="mute">Ключей нет.</li>}
          </ul>
          <form className="ln-search" onSubmit={(e) => { e.preventDefault(); const l = label.trim(); if (!l) return; owned("Создавать ключи может только владелец.", async () => { const r = await run("key:" + l, { action: "key", label: l }); if (r?.secret) { setSecret(r.secret); setLabel(""); } }); }}>
            <input className="input input-sm" maxLength={100} placeholder="Название, например «CRM прод»" value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Название ключа" data-testid="input-key-label" />
            <button className="btn btn-sm" type="submit" disabled={!label.trim() || !!busy} data-testid="button-create-key">Создать ключ</button>
          </form>
        </section>
      )}

      <section className="ln-block">
        <div className="aud-block-head"><h3>Копия кампании</h3></div>
        <p className="mute" style={{ marginTop: 8 }}>Новый черновик с той же настройкой, без участников и результатов.</p>
        <button className="btn btn-ghost btn-sm" style={{ marginTop: 10 }} disabled={!!busy} onClick={() => owned("Копировать кампанию может только владелец.", async () => {
          const r = await run("duplicate", { action: "duplicate" });
          if (r?.campaign_copy) onDuplicate(r.campaign_copy.id);
        })} data-testid="button-duplicate">{busy === "duplicate" ? "Копируем…" : "Создать копию"}</button>
        <Link href="/" className="btn-link" style={{ marginLeft: 16 }}>Все кампании</Link>
      </section>
    </div>
  );
}
