"use client";
import { useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { getPublicGame, playPublicGame, recordGameVisit, type PublicGame, type ResultAttempt } from "@workspace/api-client-react";
import { Wheel, landingTurn } from "@/components/wheel";
import { fmtDate, problem } from "@/lib/util";
import { isUncertain, uuid } from "@/lib/workspace";

export default function GamePage() {
  const params = useParams<{ token: string }>();
  const token = String(params?.token ?? "");
  const [game, setGame] = useState<PublicGame | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const [sending, setSending] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null); // kept on uncertain failure
  const [err, setErr] = useState<string | null>(null);
  const [reveal, setReveal] = useState<string | null>(null);
  const inflight = useRef(false);

  async function load() {
    setLoadErr(null);
    try { setGame(await getPublicGame(token)); } catch (x) { setLoadErr(problem(x).status === 404 ? "Ссылка недействительна." : problem(x).message); }
  }
  const loadRef = useRef(load); loadRef.current = load;
  useEffect(() => { if (token) void loadRef.current(); }, [token]);

  // Count a visit only once the page is actually visible in a real browser, with one idempotent id.
  const visited = useRef(false);
  const hasGame = !!game;
  useEffect(() => {
    if (!token || !hasGame) return;
    const visitId = uuid();
    let tries = 0;
    const send = () => {
      if (visited.current || document.visibilityState !== "visible") return;
      visited.current = true;
      const go = () => recordGameVisit(token, { request_id: visitId }).catch((x) => { if (isUncertain(x) && tries++ < 2) setTimeout(go, 1500); });
      requestAnimationFrame(() => requestAnimationFrame(go));
    };
    send();
    document.addEventListener("visibilitychange", send);
    return () => document.removeEventListener("visibilitychange", send);
  }, [token, hasGame]);

  async function spin() {
    if (!game || inflight.current) return;
    inflight.current = true; setSending(true); setErr(null); setReveal(null);
    const rid = pendingId ?? uuid();
    setPendingId(rid);
    try {
      const next = await playPublicGame(token, { request_id: rid });
      setPendingId(null);
      // Animate the exact outcome of THIS request id (replays included), never the latest history entry.
      const last = (next as PublicGame & { request_result?: ResultAttempt | null }).request_result ?? null;
      const idx = last ? next.sectors.findIndex((s) => s.id === last.sector_id || (!last.sector_id && s.label === last.sector)) : -1;
      if (last && idx >= 0) {
        setSpinning(true);
        setTurn((t) => landingTurn(t, idx, next.sectors.length));
        setTimeout(() => { setSpinning(false); setGame(next); setReveal(last.prize ? "Ваш приз: " + last.prize : "В этот раз без приза."); }, 3300);
      } else { setGame(next); if (last) setReveal(last.prize ? "Ваш приз: " + last.prize : "Без приза."); }
    } catch (x) {
      if (isUncertain(x)) setErr("Связь прервалась — неизвестно, засчитан ли прокрут. Повторите: это тот же запрос, лишняя попытка не спишется.");
      else { setPendingId(null); setErr(problem(x).message); void load(); }
    } finally { inflight.current = false; setSending(false); }
  }

  if (loadErr) return <main className="game"><div className="empty"><h3>Игра недоступна</h3><p>{loadErr}</p><button className="btn" onClick={load}>Повторить</button></div></main>;
  if (!game) return <main className="game"><div className="skel" style={{ height: 80 }} /><div className="skel" style={{ height: 340, borderRadius: "50%", width: 340, maxWidth: "100%", margin: "20px auto" }} /></main>;
  const can = game.can_play && game.remaining > 0;
  return (
    <main className="game">
      <header className="game-head"><span className="brand-mark" aria-hidden="true" /><span className="brand-name">CampoView</span></header>
      <h1 className="game-title">{game.title}</h1>
      {game.description && <p className="game-desc">{game.description}</p>}
      <div className="game-stage">
        <Wheel sectors={game.sectors} turn={turn} size={360} label={"Колесо: " + game.sectors.map((s) => s.label).join(", ")} />
        <div className="game-side">
          <div className="game-left"><span>{game.remaining}</span><small>осталось попыток</small></div>
          {game.message && <p className="game-msg" role="status">{game.message}</p>}
          <div aria-live="polite">{reveal && <p className="game-reveal">{reveal}</p>}</div>
          {err && <div className="notice notice-warn" role="alert"><div>{err}</div></div>}
          <button className="btn btn-signal btn-next" disabled={(!can && !pendingId) || sending || spinning} onClick={spin} data-testid="button-spin">
            {sending ? "Отправляем…" : spinning ? "Крутится…" : pendingId ? "Повторить прокрут" : can ? "Крутить колесо" : game.remaining > 0 ? "Игра недоступна" : "Попыток нет"}
          </button>
        </div>
      </div>
      {game.attempts.length > 0 && (
        <section className="game-hist">
          <div className="eyebrow">Ваши результаты</div>
          <ol>{game.attempts.map((a) => (
            <li key={a.id}><span className="mono-sm">#{a.number}</span><span>{a.prize ?? "без приза"} <small className="mute">({a.sector})</small></span>
              {a.code && <code className="game-code">{a.code}</code>}<span className="mono-sm mute">{fmtDate(a.created_at)}</span></li>
          ))}</ol>
        </section>
      )}
    </main>
  );
}
