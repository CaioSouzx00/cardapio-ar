import React from "react";
import { createRoot } from "react-dom/client";
import { hc } from "hono/client";
import type { ApiType } from "@cardapio/api/client";
import { dishCategories, dishInputSchema, loginRequestSchema } from "@cardapio/contracts";
import type { DishCategory, DishDto } from "@cardapio/contracts";
import QRCode from "qrcode";
import "./style.css";

const api = hc<ApiType>("/api", { fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, credentials: "same-origin" }) });
type User = { email: string };
type ViewState = "checking" | "anonymous" | "authenticated";
const emptyDish: { name: string; description: string; priceCents: number; category: DishCategory; coverImageUrl: string | null } = { name: "", description: "", priceCents: 0, category: "prato_principal", coverImageUrl: null };
const categoryNames: Record<(typeof dishCategories)[number], string> = { entrada: "Entrada", prato_principal: "Prato principal", sobremesa: "Sobremesa", bebida: "Bebida", acompanhamento: "Acompanhamento", outro: "Outro" };
const money = (cents: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
type Table = { id:string; name:string; active:boolean; publicUrl:string; createdAt:string; updatedAt:string };

function App() {
  const [view, setView] = React.useState<ViewState>("checking");
  const [user, setUser] = React.useState<User | null>(null);
  const [email, setEmail] = React.useState(""); const [password, setPassword] = React.useState(""); const [totpCode, setTotpCode] = React.useState("");
  const [dishes, setDishes] = React.useState<DishDto[]>([]); const [draft, setDraft] = React.useState(emptyDish); const [editing, setEditing] = React.useState<string | null>(null);
  const [tables,setTables] = React.useState<Table[]>([]); const [tableName,setTableName] = React.useState(""); const [qr,setQr] = React.useState<Record<string,string>>({});
  const [error, setError] = React.useState(""); const [busy, setBusy] = React.useState(false);

  const loadDishes = React.useCallback(async () => {
    const response = await api.admin.dishes.$get();
    if (!response.ok) throw new Error("NÃ£o foi possÃ­vel carregar os pratos.");
    setDishes(await response.json());
  }, []);
  const loadTables = React.useCallback(async () => { const r=await api.admin.tables.$get(); if(r.ok) setTables(await r.json() as Table[]); },[]);
  React.useEffect(() => {
    if (window.location.pathname.startsWith("/menu/")) return;
    void api.auth.session.$get().then(async (response) => {
      if (!response.ok) throw new Error("anonymous");
      const body = await response.json() as { user: User }; setUser(body.user); setView("authenticated");
      if (window.location.pathname === "/login") window.history.replaceState(null, "", "/admin");
      await Promise.all([loadDishes(),loadTables()]);
    }).catch(() => { setView("anonymous"); if (window.location.pathname.startsWith("/admin")) window.history.replaceState(null, "", "/login"); });
  }, [loadDishes,loadTables]);

  async function login(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(""); const parsed = loginRequestSchema.safeParse({ email, password, totpCode });
    if (!parsed.success) { setError("Informe e-mail, senha e o cÃ³digo de seis dÃ­gitos do autenticador."); return; }
    setBusy(true); try { const response = await api.auth.login.$post({ json: parsed.data }); if (!response.ok) { setError(response.status === 429 ? "Muitas tentativas. Aguarde 15 minutos." : "E-mail ou senha invÃ¡lidos."); return; }
      const body = await response.json() as { user: User }; setUser(body.user); setView("authenticated"); setPassword(""); setTotpCode(""); window.history.replaceState(null, "", "/admin"); await Promise.all([loadDishes(),loadTables()]);
    } catch { setError("NÃ£o foi possÃ­vel conectar. Tente novamente."); } finally { setBusy(false); }
  }
  async function saveDish(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(""); const parsed = dishInputSchema.safeParse(draft);
    if (!parsed.success) { setError("Confira o nome, descriÃ§Ã£o, preÃ§o e imagem do prato."); return; }
    setBusy(true); try {
      const update = api.admin.dishes[":id"].$put as (input: { param: { id: string }; json: typeof parsed.data }) => Promise<Response>;
      const response = editing ? await update({ param: { id: editing }, json: parsed.data }) : await api.admin.dishes.$post({ json: parsed.data });
      if (!response.ok) throw new Error(response.status === 409 ? "Este prato possui um conflito com dados existentes." : "NÃ£o foi possÃ­vel salvar o prato.");
      setDraft(emptyDish); setEditing(null); await loadDishes();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "NÃ£o foi possÃ­vel salvar o prato."); } finally { setBusy(false); }
  }
  async function deactivate(id: string) {
    setBusy(true); setError(""); try { const response = await api.admin.dishes[":id"].$delete({ param: { id } }); if (!response.ok) throw new Error("NÃ£o foi possÃ­vel desativar o prato."); await loadDishes(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Falha ao desativar."); } finally { setBusy(false); }
  }
  async function addTable(event: React.FormEvent<HTMLFormElement>) { event.preventDefault(); const r=await api.admin.tables.$post({json:{name:tableName}}); if(r.ok){setTableName("");await loadTables();}else setError("NÃ£o foi possÃ­vel cadastrar a mesa."); }
  async function tableActive(id:string,active:boolean){const patchTable=api.admin.tables[":id"].active.$patch as (input:{param:{id:string};json:{active:boolean}})=>Promise<Response>;const r=await patchTable({param:{id},json:{active}});if(r.ok)await loadTables();else setError("NÃ£o foi possÃ­vel atualizar a mesa.");}
  async function rotate(id:string){const r=await api.admin.tables[":id"].rotate.$post({param:{id}});if(r.ok)await loadTables();else setError("NÃ£o foi possÃ­vel renovar o QR.");}
  async function makeQr(table:Table){const value=await QRCode.toDataURL(table.publicUrl,{errorCorrectionLevel:"M",margin:2,width:320});setQr({...qr,[table.id]:value});}
  async function logout() { setBusy(true); try { await api.auth.logout.$post(); setUser(null); setView("anonymous"); window.history.replaceState(null, "", "/login"); } catch { setError("NÃ£o foi possÃ­vel encerrar a sessÃ£o."); } finally { setBusy(false); } }

  if (view === "checking") return <main><p>Verificando sessÃ£oâ€¦</p></main>;
  if (window.location.pathname.startsWith("/menu/")) return <PublicMenu token={window.location.pathname.split("/")[2] ?? ""} />;
  if (view === "authenticated") return <main className="dashboard"><header><div><p className="eyebrow">Painel administrativo</p><h1>Pratos e mesas</h1><p>{user?.email}</p></div><button type="button" className="secondary" onClick={() => void logout()} disabled={busy}>Sair</button></header>
    <section><h2>Mesas e QR Codes</h2><form onSubmit={e=>void addTable(e)}><label htmlFor="tableName">Nome ou nÃºmero</label><input id="tableName" required maxLength={80} value={tableName} onChange={e=>setTableName(e.target.value)}/><button type="submit">Cadastrar mesa</button></form><ul className="dish-list">{tables.map(t=><li key={t.id}><div className="dish-info"><strong>{t.name}</strong><span>{t.active?"Ativa":"Desativada"}</span><a href={t.publicUrl}>{t.publicUrl}</a></div><button type="button" className="secondary" onClick={()=>void makeQr(t)}>Gerar QR</button><button type="button" className="secondary" onClick={()=>void tableActive(t.id,!t.active)}>{t.active?"Desativar":"Ativar"}</button><button type="button" className="secondary" onClick={()=>void rotate(t.id)}>Renovar URL</button>{qr[t.id]&&<><img width="180" src={qr[t.id]} alt={`QR Code da mesa ${t.name}`}/><a download={`mesa-${t.name}.png`} href={qr[t.id]}>Baixar QR</a><button type="button" onClick={()=>window.print()}>Imprimir</button></>}</li>)}</ul></section>
    {error && <p className="error" role="alert">{error}</p>}<section className="dish-layout"><form onSubmit={(event) => void saveDish(event)}><h2>{editing ? "Editar prato" : "Novo prato"}</h2>
      <label htmlFor="name">Nome</label><input id="name" required maxLength={120} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
      <label htmlFor="description">DescriÃ§Ã£o</label><textarea id="description" maxLength={2000} rows={4} value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} />
      <label htmlFor="price">PreÃ§o (R$)</label><input id="price" type="number" min="0" max="1000000" step="0.01" required value={(draft.priceCents / 100).toFixed(2)} onChange={(event) => setDraft({ ...draft, priceCents: Math.round(Number(event.target.value) * 100) })} />
      <label htmlFor="category">Categoria</label><select id="category" value={draft.category} onChange={(event) => setDraft({ ...draft, category: event.target.value as typeof draft.category })}>{dishCategories.map((category) => <option key={category} value={category}>{categoryNames[category]}</option>)}</select>
      <label htmlFor="image">URL da imagem de capa</label><input id="image" type="url" maxLength={2048} value={draft.coverImageUrl ?? ""} onChange={(event) => setDraft({ ...draft, coverImageUrl: event.target.value || null })} />
      <div className="actions"><button type="submit" disabled={busy}>{editing ? "Salvar alteraÃ§Ãµes" : "Criar prato"}</button>{editing && <button type="button" className="secondary" onClick={() => { setDraft(emptyDish); setEditing(null); }}>Cancelar</button>}</div>
    </form><section><h2>Todos os pratos</h2>{dishes.length === 0 ? <p>Nenhum prato cadastrado.</p> : <ul className="dish-list">{dishes.map((dish) => <li key={dish.id}>{dish.coverImageUrl && <img src={dish.coverImageUrl} alt="" />}
      <div className="dish-info"><strong>{dish.name}</strong><span>{categoryNames[dish.category]} Â· {money(dish.priceCents)}{!dish.active && " Â· Desativado"}</span><small>{dish.description}</small></div>
      <button className="secondary" type="button" onClick={() => { setDraft({ name: dish.name, description: dish.description, priceCents: dish.priceCents, category: dish.category, coverImageUrl: dish.coverImageUrl }); setEditing(dish.id); }}>Editar</button>
      {dish.active && <button className="danger" type="button" disabled={busy} onClick={() => void deactivate(dish.id)}>Desativar</button>}</li>)}</ul>}</section></section>
  </main>;
  return <main><p className="eyebrow">CardÃ¡pio AR</p><h1>Acessar painel</h1><form onSubmit={(event) => void login(event)}><label htmlFor="email">E-mail</label><input id="email" type="email" autoComplete="username" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} />
    <label htmlFor="password">Senha</label><input id="password" type="password" autoComplete="current-password" required maxLength={1024} value={password} onChange={(event) => setPassword(event.target.value)} /><label htmlFor="totpCode">CÃ³digo do autenticador</label><input id="totpCode" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={totpCode} onChange={(event) => setTotpCode(event.target.value.replace(/\D/g, ""))} />
    {error && <p className="error" role="alert">{error}</p>}<button type="submit" disabled={busy}>{busy ? "Entrandoâ€¦" : "Entrar"}</button></form></main>;
}
function PublicMenu({token}:{token:string}) {
  const [data,setData]=React.useState<{restaurantName:string;tableName:string;dishes:Array<Pick<DishDto,"id"|"name"|"description"|"priceCents"|"category"|"coverImageUrl">>}|null>(null);
  const [failed,setFailed]=React.useState(false);
  React.useEffect(()=>{const controller=new AbortController();const timeout=window.setTimeout(()=>controller.abort(),8000);void fetch(`/api/public/tables/${encodeURIComponent(token)}`,{signal:controller.signal,credentials:"omit"}).then(async response=>{if(!response.ok)throw new Error("menu_unavailable");setData(await response.json() as typeof data);}).catch(()=>setFailed(true)).finally(()=>window.clearTimeout(timeout));return()=>{controller.abort();window.clearTimeout(timeout);};},[token]);
  if(failed)return <main className="menu-page menu-state"><p className="eyebrow">Cardápio</p><h1>Não foi possível abrir este cardápio</h1><p>Confira sua conexão ou peça à equipe um QR Code atualizado.</p><button type="button" onClick={()=>window.location.reload()}>Tentar novamente</button></main>;
  if(!data)return <main className="menu-page menu-state" aria-live="polite" aria-busy="true"><p className="eyebrow">Cardápio</p><h1>Carregando menu…</h1><div className="menu-skeleton" aria-hidden="true"><i/><i/><i/></div></main>;
  const categories=[...new Set(data.dishes.map(d=>d.category))];
  return <main className="menu-page"><header className="menu-header"><p className="eyebrow">{data.restaurantName}</p><h1>{data.restaurantName}</h1>{data.tableName&&<p>Mesa {data.tableName}</p>}</header>
    {data.dishes.length===0?<section className="menu-empty"><h2>Cardápio em atualização</h2><p>Chame a equipe para conhecer as opções de hoje.</p></section>:<><nav className="category-nav" aria-label="Categorias">{categories.map(category=><a key={category} href={`#category-${category}`}>{categoryNames[category]}</a>)}</nav>{categories.map(category=><section className="menu-category" id={`category-${category}`} key={category}><h2>{categoryNames[category]}</h2>{data.dishes.filter(d=>d.category===category).map((d,index)=><article className="menu-item" key={d.id}>{d.coverImageUrl&&<DishCover src={d.coverImageUrl} name={d.name} eager={index===0}/>}<div><h3>{d.name}</h3>{d.description&&<p>{d.description}</p>}<strong>{money(d.priceCents)}</strong></div></article>)}</section>)}</>}
  </main>;
}
function DishCover({src,name,eager}:{src:string;name:string;eager:boolean}) { const [failed,setFailed]=React.useState(false); if(failed)return <div className="menu-cover-fallback" role="img" aria-label={`Foto indisponível: ${name}`}><span aria-hidden="true">🍽</span><small>Foto indisponível</small></div>; return <img src={src} alt={name} width="640" height="480" loading={eager?"eager":"lazy"} fetchPriority={eager?"high":"auto"} decoding="async" onError={()=>setFailed(true)} />; }
createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);

