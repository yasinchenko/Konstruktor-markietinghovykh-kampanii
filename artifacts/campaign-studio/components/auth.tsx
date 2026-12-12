"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetSessionQueryKey,
  loginAccount,
  logoutAccount,
  registerAccount,
  useGetSession,
  type Session,
} from "@workspace/api-client-react";
import { problem } from "@/lib/util";

type Mode = "login" | "register";
type Request = { reason: string; mode?: Mode; onSuccess?: (s: Session) => void | Promise<void> };

type Ctx = {
  session: Session | undefined;
  sessionLoading: boolean;
  sessionError: boolean;
  retrySession: () => void;
  openAuth: (r: Request) => void;
  logout: () => Promise<void>;
};
const AuthCtx = createContext<Ctx | null>(null);
export function useAuth() {
  const c = useContext(AuthCtx);
  if (!c) throw new Error("AuthProvider missing");
  return c;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const sessionQ = useGetSession();
  const [req, setReq] = useState<Request | null>(null);

  /** Session changed: drop every user-scoped cache entry, keep the new session. */
  const applySession = useCallback(
    (s: Session) => {
      const key = getGetSessionQueryKey();
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== key[0] });
      qc.setQueryData(key, s);
    },
    [qc],
  );

  const logout = useCallback(async () => {
    const s = await logoutAccount();
    applySession(s);
  }, [applySession]);

  return (
    <AuthCtx.Provider
      value={{
        session: sessionQ.data,
        sessionLoading: sessionQ.isLoading,
        sessionError: sessionQ.isError,
        retrySession: () => void sessionQ.refetch(),
        openAuth: setReq,
        logout,
      }}
    >
      {children}
      {req && (
        <AuthDialog
          request={req}
          onClose={() => setReq(null)}
          onAuthed={async (s) => {
            applySession(s);
            setReq(null);
            await req.onSuccess?.(s);
          }}
        />
      )}
    </AuthCtx.Provider>
  );
}

function AuthDialog({ request, onClose, onAuthed }: { request: Request; onClose: () => void; onAuthed: (s: Session) => Promise<void> }) {
  const [mode, setMode] = useState<Mode>(request.mode ?? "register");
  const [identity, setIdentity] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ field?: string; message: string } | null>(null);
  const firstRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    firstRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const idTrim = identity.trim();
  const idBad = idTrim.length > 0 && (idTrim.length < 3 || idTrim.length > 254);
  const pwBad = password.length > 0 && (password.length < 8 || password.length > 128);
  const canSubmit = idTrim.length >= 3 && idTrim.length <= 254 && password.length >= 8 && password.length <= 128 && !busy;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setErr(null);
    try {
      const creds = { identity: idTrim, password };
      const s = mode === "login" ? await loginAccount(creds) : await registerAccount(creds);
      await onAuthed(s);
    } catch (x) {
      const p = problem(x);
      let message = p.message;
      if (p.status === 401) message = "Неверный логин или пароль.";
      if (p.status === 409 && mode === "register") message = "Такой логин уже занят. Попробуйте войти.";
      if (p.status === 429) message = "Слишком много попыток. Подождите немного.";
      setErr({ field: p.field, message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <form className="dialog" role="dialog" aria-modal="true" aria-labelledby="auth-title" onSubmit={submit} data-testid="dialog-auth">
        <div className="eyebrow">Учётная запись</div>
        <h2 id="auth-title">{mode === "register" ? "Заведите аккаунт" : "С возвращением"}</h2>
        <p className="sub">{request.reason}</p>
        <div className="tabs" role="tablist">
          <button type="button" role="tab" aria-selected={mode === "register"} onClick={() => { setMode("register"); setErr(null); }} data-testid="tab-register">Регистрация</button>
          <button type="button" role="tab" aria-selected={mode === "login"} onClick={() => { setMode("login"); setErr(null); }} data-testid="tab-login">Вход</button>
        </div>
        <div className="field">
          <label htmlFor="identity">Логин или почта</label>
          <input ref={firstRef} id="identity" className="input" autoComplete="username" value={identity} maxLength={254}
            aria-invalid={idBad || err?.field === "identity"} onChange={(e) => setIdentity(e.target.value)} data-testid="input-identity" />
          {idBad && <div className="err">От 3 до 254 символов.</div>}
        </div>
        <div className="field">
          <label htmlFor="password">Пароль</label>
          <input id="password" type="password" className="input" value={password} maxLength={128}
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            aria-invalid={pwBad || err?.field === "password"} onChange={(e) => setPassword(e.target.value)} data-testid="input-password" />
          {pwBad ? <div className="err">От 8 до 128 символов.</div> : mode === "register" && <p className="hint" style={{ marginTop: 6 }}>Минимум 8 символов. Восстановления пароля пока нет — запишите его.</p>}
        </div>
        {err && <div className="notice notice-error" role="alert" data-testid="text-auth-error"><div>{err.message}</div></div>}
        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} disabled={busy} data-testid="button-auth-cancel">Не сейчас</button>
          <button type="submit" className="btn btn-signal" disabled={!canSubmit} data-testid="button-auth-submit">
            {busy ? "Проверяем…" : mode === "register" ? "Создать и продолжить" : "Войти и продолжить"}
          </button>
        </div>
      </form>
    </div>
  );
}
