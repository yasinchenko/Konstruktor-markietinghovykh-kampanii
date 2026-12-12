"use client";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { EMOTIONS, type Emotion } from "@/lib/campaign-idea";

type Props = { value: Emotion | null; onChange: (v: Emotion | null) => void };

const CX = 240, CY = 240, R = 228, R0 = 58;
const rad = (deg: number) => ((deg - 90) * Math.PI) / 180;
const pt = (r: number, deg: number) => [CX + r * Math.cos(rad(deg)), CY + r * Math.sin(rad(deg))] as const;

function sectorPath(i: number) {
  const a0 = i * 60 - 30, a1 = i * 60 + 30;
  const [x0, y0] = pt(R, a0), [x1, y1] = pt(R, a1), [x2, y2] = pt(R0, a1), [x3, y3] = pt(R0, a0);
  return `M${x0} ${y0} A${R} ${R} 0 0 1 ${x1} ${y1} L${x2} ${y2} A${R0} ${R0} 0 0 0 ${x3} ${y3} Z`;
}
function wrap(text: string, max: number): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const w of text.split(" ")) {
    if (cur && (cur + " " + w).length > max) { lines.push(cur); cur = w; } else cur = cur ? cur + " " + w : w;
  }
  if (cur) lines.push(cur);
  return lines;
}

const Check = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden><path d="M2 6.5 5 9l5-6" stroke="currentColor" strokeWidth="2" fill="none" /></svg>
);

export function EmotionPicker({ value, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const restore = useRef(false);
  const headId = useId();
  const current = EMOTIONS.find((e) => e.id === value) ?? null;

  useEffect(() => {
    if (open) {
      const t = panel.current?.querySelector<HTMLElement>("[data-current='true']") ?? panel.current?.querySelector<HTMLElement>("[data-emotion-option]");
      // focus first visible option
      const visible = Array.from(panel.current?.querySelectorAll<HTMLElement>("[data-emotion-option]") ?? []).filter((n) => n.getClientRects().length > 0);
      (visible.find((n) => n.dataset.current === "true") ?? visible[0] ?? t)?.focus();
    } else if (restore.current) {
      restore.current = false;
      opener.current?.focus();
    }
  }, [open]);

  const close = () => { restore.current = true; setOpen(false); };
  const choose = (id: Emotion) => { onChange(id); close(); };
  const onPanelKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
  const keyActivate = (id: Emotion) => (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(id); }
  };

  return (
    <div className="field emo" data-testid="field-emotion">
      <div className="emo-label" id={headId}>Эмоция <span className="count">обязательно</span></div>
      <div className="emo-summary">
        {current ? (
          <>
            <div className="emo-current" data-testid="text-emotion-selected">
              <strong>{current.label}</strong> · <span>«{current.quote}»</span>
            </div>
            <span className="emo-actions">
              <button ref={opener} type="button" className="btn btn-ghost btn-sm" aria-expanded={open} onClick={() => (open ? close() : setOpen(true))} data-testid="button-emotion-change">Изменить</button>
              <button type="button" className="btn-link" onClick={() => { onChange(null); }} data-testid="button-emotion-clear" aria-label="Убрать эмоцию">Убрать</button>
            </span>
          </>
        ) : (
          <>
            <div className="emo-empty">Что должен почувствовать клиент?</div>
            <button ref={opener} type="button" className="btn btn-ghost btn-sm" aria-expanded={open} onClick={() => (open ? close() : setOpen(true))} data-testid="button-emotion-open">Выбрать эмоцию</button>
          </>
        )}
      </div>

      {open && (
        <div ref={panel} className="emo-panel" role="group" aria-labelledby={headId} onKeyDown={onPanelKey} data-testid="panel-emotion">
          <svg className="emo-wheel" viewBox="0 0 480 480" role="group" aria-label="Колесо эмоций" data-testid="wheel-emotion">
            {EMOTIONS.map((e, i) => {
              const on = e.id === value;
              const [tx, ty] = pt(150, i * 60);
              const q = wrap("«" + e.quote + "»", 17);
              return (
                <g key={e.id} className={"emo-sector" + (on ? " on" : "")} role="button" tabIndex={0}
                  aria-pressed={on} aria-label={`${e.label}: ${e.quote}`} data-emotion-option data-current={on ? "true" : undefined}
                  onClick={() => choose(e.id)} onKeyDown={keyActivate(e.id)} data-testid={"sector-emotion-" + e.id}>
                  <path d={sectorPath(i)} />
                  <text x={tx} y={ty - 10 - (q.length - 1) * 6} textAnchor="middle" aria-hidden>
                    <tspan className="emo-s-label" x={tx}>{e.label.length > 14 ? wrap(e.label, 12)[0] : e.label}</tspan>
                    {e.label.length > 14 && <tspan className="emo-s-label" x={tx} dy="16">{wrap(e.label, 12).slice(1).join(" ")}</tspan>}
                    {q.map((l, k) => <tspan key={k} className="emo-s-quote" x={tx} dy={k === 0 ? 18 : 13}>{l}</tspan>)}
                  </text>
                  {on && (() => { const [cx, cy] = pt(205, i * 60); return (
                    <g aria-hidden><circle cx={cx} cy={cy} r="11" className="emo-s-tick" /><path d={`M${cx - 5} ${cy} l3.5 3.5 6.5 -7`} stroke="currentColor" strokeWidth="2.2" fill="none" className="emo-s-tickmark" /></g>
                  ); })()}
                </g>
              );
            })}
            <circle cx={CX} cy={CY} r={R0 - 6} className="emo-hub" />
            <text x={CX} y={CY + 4} textAnchor="middle" className="emo-hub-t" aria-hidden>эмоция</text>
          </svg>

          <div className="emo-tiles">
            {EMOTIONS.map((e) => {
              const on = e.id === value;
              return (
                <button key={e.id} type="button" className="emo-tile" aria-pressed={on} data-emotion-option data-current={on ? "true" : undefined}
                  onClick={() => choose(e.id)} data-testid={"tile-emotion-" + e.id}>
                  <span className="check" aria-hidden>{on && <Check />}</span>
                  <strong>{e.label}</strong>
                  <span>«{e.quote}»</span>
                </button>
              );
            })}
          </div>
          <div className="emo-foot">
            <button type="button" className="btn btn-ghost btn-sm" onClick={close} data-testid="button-emotion-close">Закрыть</button>
          </div>
        </div>
      )}
    </div>
  );
}
