"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "./auth";
import { confirmLeave } from "@/lib/util";

export function Topbar({ onBeforeLogin }: { onBeforeLogin?: () => void }) {
  const { session, sessionLoading, openAuth, logout } = useAuth();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const user = session?.user ?? null;

  return (
    <header className="topbar">
      <button type="button" className="brand" aria-label="CampoView — на главную" onClick={() => { if (confirmLeave()) router.push("/"); }} data-testid="link-home">
        <span className="brand-mark" aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <path d="M17 9a9 9 0 1 0 0 14" />
            <path d="m18 12 5 11 5-11" />
          </svg>
        </span>
        <span className="brand-name">CampoView</span>
      </button>
      <div className="who">
        {sessionLoading ? (
          <span className="who-id">…</span>
        ) : user ? (
          <>
            <span className="who-id" data-testid="text-identity">{user.identity}</span>
            <button className="btn btn-ghost btn-sm" disabled={busy} data-testid="button-logout"
              onClick={async () => {
                if (!confirmLeave()) return;
                setBusy(true);
                try { await logout(); router.push("/"); } finally { setBusy(false); }
              }}>
              Выйти
            </button>
          </>
        ) : (
          <button className="btn btn-ghost btn-sm" data-testid="button-login"
            onClick={() => {
              if (onBeforeLogin) { onBeforeLogin(); return; }
              openAuth({ reason: "Войдите, чтобы видеть свои кампании на любом устройстве.", mode: "login" });
            }}>
            Войти
          </button>
        )}
      </div>
    </header>
  );
}
