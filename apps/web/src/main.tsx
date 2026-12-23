import React from "react";
import { createRoot } from "react-dom/client";
import { hc } from "hono/client";
import type { ApiType } from "@cardapio/api/client";
import { dishCategories, dishInputSchema, loginRequestSchema } from "@cardapio/contracts";
import type { DishCategory, DishDto } from "@cardapio/contracts";
import "./style.css";

const api = hc<ApiType>("/api", { fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, credentials: "same-origin" }) });
type User = { email: string };
type ViewState = "checking" | "anonymous" | "authenticated";
const emptyDish: { name: string; description: string; priceCents: number; category: DishCategory; coverImageUrl: string | null } = { name: "", description: "", priceCents: 0, category: "prato_principal", coverImageUrl: null };
const categoryNames: Record<(typeof dishCategories)[number], string> = { entrada: "Entrada", prato_principal: "Prato principal", sobremesa: "Sobremesa", bebida: "Bebida", acompanhamento: "Acompanhamento", outro: "Outro" };
const money = (cents: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);

function App() {
  const [view, setView] = React.useState<ViewState>("checking");
  const [user, setUser] = React.useState<User | null>(null);
  const [email, setEmail] = React.useState(""); const [password, setPassword] = React.useState(""); const [totpCode, setTotpCode] = React.useState("");
  const [dishes, setDishes] = React.useState<DishDto[]>([]); const [draft, setDraft] = React.useState(emptyDish); const [editing, setEditing] = React.useState<string | null>(null);
  const [error, setError] = React.useState(""); const [busy, setBusy] = React.useState(false);

  const loadDishes = React.useCallback(async () => {
    const response = await api.admin.dishes.$get();
    if (!response.ok) throw new Error("Não foi possível carregar os pratos.");
    setDishes(await response.json());
  }, []);
  React.useEffect(() => {
    void api.auth.session.$get().then(async (response) => {
      if (!response.ok) throw new Error("anonymous");
      const body = await response.json() as { user: User }; setUser(body.user); setView("authenticated");
      if (window.location.pathname === "/login") window.history.replaceState(null, "", "/admin");
      await loadDishes();
    }).catch(() => { setView("anonymous"); if (window.location.pathname.startsWith("/admin")) window.history.replaceState(null, "", "/login"); });
  }, [loadDishes]);

  async function login(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(""); const parsed = loginRequestSchema.safeParse({ email, password, totpCode });
    if (!parsed.success) { setError("Informe e-mail, senha e o código de seis dígitos do autenticador."); return; }
    setBusy(true); try { const response = await api.auth.login.$post({ json: parsed.data }); if (!response.ok) { setError(response.status === 429 ? "Muitas tentativas. Aguarde 15 minutos." : "E-mail ou senha inválidos."); return; }
      const body = await response.json() as { user: User }; setUser(body.user); setView("authenticated"); setPassword(""); setTotpCode(""); window.history.replaceState(null, "", "/admin"); await loadDishes();
    } catch { setError("Não foi possível conectar. Tente novamente."); } finally { setBusy(false); }
  }
  async function saveDish(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(""); const parsed = dishInputSchema.safeParse(draft);
    if (!parsed.success) { setError("Confira o nome, descrição, preço e imagem do prato."); return; }
    setBusy(true); try {
      const update = api.admin.dishes[":id"].$put as (input: { param: { id: string }; json: typeof parsed.data }) => Promise<Response>;
      const response = editing ? await update({ param: { id: editing }, json: parsed.data }) : await api.admin.dishes.$post({ json: parsed.data });
      if (!response.ok) throw new Error(response.status === 409 ? "Este prato possui um conflito com dados existentes." : "Não foi possível salvar o prato.");
      setDraft(emptyDish); setEditing(null); await loadDishes();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Não foi possível salvar o prato."); } finally { setBusy(false); }
  }
  async function deactivate(id: string) {
    setBusy(true); setError(""); try { const response = await api.admin.dishes[":id"].$delete({ param: { id } }); if (!response.ok) throw new Error("Não foi possível desativar o prato."); await loadDishes(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Falha ao desativar."); } finally { setBusy(false); }
  }
  async function logout() { setBusy(true); try { await api.auth.logout.$post(); setUser(null); setView("anonymous"); window.history.replaceState(null, "", "/login"); } catch { setError("Não foi possível encerrar a sessão."); } finally { setBusy(false); } }

  if (view === "checking") return <main><p>Verificando sessão…</p></main>;
  if (view === "authenticated") return <main className="dashboard"><header><div><p className="eyebrow">Painel administrativo</p><h1>Pratos</h1><p>Gerencie os itens do cardápio · {user?.email}</p></div><button type="button" className="secondary" onClick={() => void logout()} disabled={busy}>Sair</button></header>
    {error && <p className="error" role="alert">{error}</p>}<section className="dish-layout"><form onSubmit={(event) => void saveDish(event)}><h2>{editing ? "Editar prato" : "Novo prato"}</h2>
      <label htmlFor="name">Nome</label><input id="name" required maxLength={120} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
      <label htmlFor="description">Descrição</label><textarea id="description" maxLength={2000} rows={4} value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} />
      <label htmlFor="price">Preço (R$)</label><input id="price" type="number" min="0" max="1000000" step="0.01" required value={(draft.priceCents / 100).toFixed(2)} onChange={(event) => setDraft({ ...draft, priceCents: Math.round(Number(event.target.value) * 100) })} />
      <label htmlFor="category">Categoria</label><select id="category" value={draft.category} onChange={(event) => setDraft({ ...draft, category: event.target.value as typeof draft.category })}>{dishCategories.map((category) => <option key={category} value={category}>{categoryNames[category]}</option>)}</select>
      <label htmlFor="image">URL da imagem de capa</label><input id="image" type="url" maxLength={2048} value={draft.coverImageUrl ?? ""} onChange={(event) => setDraft({ ...draft, coverImageUrl: event.target.value || null })} />
      <div className="actions"><button type="submit" disabled={busy}>{editing ? "Salvar alterações" : "Criar prato"}</button>{editing && <button type="button" className="secondary" onClick={() => { setDraft(emptyDish); setEditing(null); }}>Cancelar</button>}</div>
    </form><section><h2>Todos os pratos</h2>{dishes.length === 0 ? <p>Nenhum prato cadastrado.</p> : <ul className="dish-list">{dishes.map((dish) => <li key={dish.id}>{dish.coverImageUrl && <img src={dish.coverImageUrl} alt="" />}
      <div className="dish-info"><strong>{dish.name}</strong><span>{categoryNames[dish.category]} · {money(dish.priceCents)}{!dish.active && " · Desativado"}</span><small>{dish.description}</small></div>
      <button className="secondary" type="button" onClick={() => { setDraft({ name: dish.name, description: dish.description, priceCents: dish.priceCents, category: dish.category, coverImageUrl: dish.coverImageUrl }); setEditing(dish.id); }}>Editar</button>
      {dish.active && <button className="danger" type="button" disabled={busy} onClick={() => void deactivate(dish.id)}>Desativar</button>}</li>)}</ul>}</section></section>
  </main>;
  return <main><p className="eyebrow">Cardápio AR</p><h1>Acessar painel</h1><form onSubmit={(event) => void login(event)}><label htmlFor="email">E-mail</label><input id="email" type="email" autoComplete="username" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} />
    <label htmlFor="password">Senha</label><input id="password" type="password" autoComplete="current-password" required maxLength={1024} value={password} onChange={(event) => setPassword(event.target.value)} /><label htmlFor="totpCode">Código do autenticador</label><input id="totpCode" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={totpCode} onChange={(event) => setTotpCode(event.target.value.replace(/\D/g, ""))} />
    {error && <p className="error" role="alert">{error}</p>}<button type="submit" disabled={busy}>{busy ? "Entrando…" : "Entrar"}</button></form></main>;
}
createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
