import React from "react";
import { createRoot } from "react-dom/client";
import { hc } from "hono/client";
import type { ApiType } from "@cardapio/api/client";
import { loginRequestSchema } from "@cardapio/contracts";
import "./style.css";

const api = hc<ApiType>("/api", { fetch: (input, init) => fetch(input, { ...init, credentials: "same-origin" }) });
type User = { email: string };
type ViewState = "checking" | "anonymous" | "authenticated";

function App() {
  const [view, setView] = React.useState<ViewState>("checking");
  const [user, setUser] = React.useState<User | null>(null);
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [totpCode, setTotpCode] = React.useState("");
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    void api.auth.session.$get()
      .then(async (response) => {
        if (!response.ok) throw new Error("anonymous");
        const body = await response.json() as { user: User };
        setUser(body.user);
        setView("authenticated");
        if (window.location.pathname === "/login") window.history.replaceState(null, "", "/admin");
      })
      .catch(() => {
        setView("anonymous");
        if (window.location.pathname.startsWith("/admin")) window.history.replaceState(null, "", "/login");
      });
  }, []);

  async function login(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError("");
    const parsed = loginRequestSchema.safeParse({ email, password, totpCode });
    if (!parsed.success) { setError("Informe e-mail, senha e o código de seis dígitos do autenticador."); return; }
    setBusy(true);
    try {
      const response = await api.auth.login.$post({ json: parsed.data });
      if (!response.ok) { setError(response.status === 429 ? "Muitas tentativas. Aguarde 15 minutos e tente novamente." : "E-mail ou senha inválidos."); return; }
      const body = await response.json() as { user: User };
      setUser(body.user); setView("authenticated"); setPassword(""); setTotpCode(""); window.history.replaceState(null, "", "/admin");
    } catch { setError("Não foi possível conectar. Tente novamente."); }
    finally { setBusy(false); }
  }

  async function logout() {
    setBusy(true);
    try {
      const response = await api.auth.logout.$post();
      if (response.status === 401) {
        setUser(null); setView("anonymous"); setError(""); window.history.replaceState(null, "", "/login"); return;
      }
      if (!response.ok) { setError("Não foi possível encerrar a sessão. Tente novamente."); return; }
      setUser(null); setView("anonymous"); setError(""); window.history.replaceState(null, "", "/login");
    } catch { setError("Não foi possível conectar para encerrar a sessão."); }
    finally { setBusy(false); }
  }

  if (view === "checking") return <main aria-live="polite"><p>Verificando sessão…</p></main>;
  if (view === "authenticated") return <main><p className="eyebrow">Painel administrativo</p><h1>Bem-vindo</h1><p>Sessão ativa para {user?.email}.</p>{error && <p className="error" role="alert">{error}</p>}<button type="button" onClick={() => void logout()} disabled={busy}>{busy ? "Saindo…" : "Sair"}</button></main>;
  return <main><p className="eyebrow">Cardápio AR</p><h1>Acessar painel</h1>
    <form onSubmit={(event) => void login(event)}>
      <label htmlFor="email">E-mail</label><input id="email" type="email" autoComplete="username" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} />
      <label htmlFor="password">Senha</label><input id="password" type="password" autoComplete="current-password" required maxLength={1024} value={password} onChange={(event) => setPassword(event.target.value)} />
      <label htmlFor="totpCode">Código do autenticador</label><input id="totpCode" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={totpCode} onChange={(event) => setTotpCode(event.target.value.replace(/\D/g, ""))} />
      {error && <p className="error" role="alert">{error}</p>}
      <button type="submit" disabled={busy}>{busy ? "Entrando…" : "Entrar"}</button>
    </form>
  </main>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
