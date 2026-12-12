"use client";

type Sector = { id?: string; label: string; color: string };

/** Equal-slice wheel. `turn` is the absolute rotation in degrees (animated by CSS). */
export function Wheel({ sectors, turn, size = 320, label }: { sectors: Sector[]; turn: number; size?: number; label: string }) {
  const n = Math.max(sectors.length, 1);
  const r = 150, c = 160, step = 360 / n;
  const pt = (deg: number, rad = r) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return [c + rad * Math.cos(a), c + rad * Math.sin(a)];
  };
  return (
    <div className="wheel" style={{ width: size, maxWidth: "100%" }}>
      <svg viewBox="0 0 320 320" role="img" aria-label={label}>
        <g className="wheel-rot" style={{ transform: "rotate(" + turn + "deg)" }}>
          {sectors.map((s, i) => {
            const [x1, y1] = pt(i * step), [x2, y2] = pt((i + 1) * step);
            const [tx, ty] = pt(i * step + step / 2, r * 0.62);
            const text = s.label.length > 14 ? s.label.slice(0, 13) + "…" : s.label;
            return (
              <g key={(s.id ?? "") + i}>
                <path d={n === 1 ? `M${c} ${c - r}A${r} ${r} 0 1 1 ${c - 0.01} ${c - r}Z` : `M${c} ${c}L${x1} ${y1}A${r} ${r} 0 ${step > 180 ? 1 : 0} 1 ${x2} ${y2}Z`}
                  fill={s.color} stroke="hsl(232 38% 16%)" strokeWidth="2" />
                <text x={tx} y={ty} fill="#FBF7EE" fontSize="12" fontWeight="700" textAnchor="middle" dominantBaseline="middle"
                  transform={`rotate(${i * step + step / 2 - 90} ${tx} ${ty})`} style={{ fontFamily: "var(--body)" }}>{text}</text>
              </g>
            );
          })}
        </g>
        <circle cx={c} cy={c} r="22" fill="hsl(232 38% 16%)" />
        <circle cx={c} cy={c} r="153" fill="none" stroke="hsl(232 38% 16%)" strokeWidth="4" />
        <path d="M160 2 L172 26 L148 26 Z" fill="hsl(9 80% 52%)" stroke="hsl(232 38% 16%)" strokeWidth="2" transform="rotate(180 160 14)" />
      </svg>
    </div>
  );
}

/** Rotation that lands sector `idx` under the top pointer, always spinning forward. */
export function landingTurn(prev: number, idx: number, n: number, spins = 5): number {
  const step = 360 / Math.max(n, 1);
  const target = 360 - (idx * step + step / 2);
  const base = prev - (prev % 360) + spins * 360;
  return base + target;
}
