"use client";
import { useLayoutEffect, useRef, useState } from "react";

/** Wrapped text stays readable; editing grows the field without changing its value. */
export function ExpandableTextField({ id, label, value, count, multiline = false, mono = false, error, help, inputRef, onFocus, onChange }: {
  id: string;
  label: string;
  value: string;
  count: string;
  multiline?: boolean;
  mono?: boolean;
  error?: string;
  help?: string;
  inputRef: (element: HTMLTextAreaElement | null) => void;
  onFocus: () => void;
  onChange: (value: string) => void;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const [focused, setFocused] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const resize = () => {
      const viewport = window.visualViewport?.height ?? window.innerHeight;
      const minimum = multiline ? 128 : 48;
      const maximum = expanded ? Infinity : focused ? Math.max(200, viewport * .55) : multiline ? 240 : 96;
      element.style.height = "auto";
      const content = element.scrollHeight + 3; // Include borders with border-box sizing.
      element.style.height = Math.max(minimum, Math.min(content, maximum)) + "px";
      element.style.overflowY = content > maximum ? "auto" : "hidden";
    };
    resize();
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === element.clientWidth) return;
      width = element.clientWidth;
      resize();
    });
    observer.observe(element);
    window.addEventListener("resize", resize);
    window.visualViewport?.addEventListener("resize", resize);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resize);
      window.visualViewport?.removeEventListener("resize", resize);
    };
  }, [value, focused, expanded, multiline]);

  return <div className="fld ct-fld">
    <div className="ct-fld-top">
      <label htmlFor={id}>{label}</label>
      <span className="ct-field-tools">
        <span className="count">{count}</span>
        <button type="button" className="ct-expand" aria-controls={id} aria-expanded={expanded}
          aria-label={(expanded ? "Свернуть" : "Развернуть") + " поле «" + label + "»"}
          title={expanded ? "Свернуть поле" : "Развернуть поле"}
          onClick={() => setExpanded(v => !v)} data-testid={"button-expand-" + id}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {expanded ? <path d="M9 3v6H3m12-6v6h6M3 15h6v6m12-6h-6v6" /> : <path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5" />}
          </svg>
        </button>
      </span>
    </div>
    <textarea id={id} ref={element => { ref.current = element; inputRef(element); }}
      className={"textarea ct-textarea" + (mono ? " mono" : "")} rows={multiline ? 5 : 1} value={value}
      onFocus={() => { setFocused(true); onFocus(); }} onBlur={() => setFocused(false)}
      onKeyDown={e => { if (!multiline && e.key === "Enter") e.preventDefault(); }}
      onChange={e => onChange(multiline ? e.target.value : e.target.value.replace(/[\r\n]/g, ""))}
      aria-invalid={!!error} aria-describedby={help || error ? id + "-hint" : undefined}
      data-testid={"input-" + id} />
    <div id={id + "-hint"}>
      {help && <small>{help}</small>}
      {error && <div className="err" data-testid={"error-" + id}>{error}</div>}
    </div>
  </div>;
}
