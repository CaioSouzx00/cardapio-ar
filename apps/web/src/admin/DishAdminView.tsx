import React from "react";
import {
  dishCategories,
  type DishCategory,
  type DishDto,
  type DishInput,
  type TableDto,
} from "@cardapio/contracts";
import { TableAdminSection } from "./TableAdminSection";

const categoryNames: Record<DishCategory, string> = {
  entrada: "Entrada",
  prato_principal: "Prato principal",
  sobremesa: "Sobremesa",
  bebida: "Bebida",
  acompanhamento: "Acompanhamento",
  outro: "Outro",
};

const money = (cents: number) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);

type DishAdminViewProps = {
  userEmail: string;
  dishes: DishDto[];
  tables: TableDto[];
  tableName: string;
  draft: DishInput;
  editing: string | null;
  error: string;
  busy: boolean;
  onChangeTableName: (name: string) => void;
  onAddTable: (event: React.FormEvent<HTMLFormElement>) => void;
  onToggleTableActive: (id: string, active: boolean) => void;
  onRotateTable: (id: string) => void;
  onChangeDraft: (next: DishInput) => void;
  onSaveDish: (event: React.FormEvent<HTMLFormElement>) => void;
  onEditDish: (dish: DishDto) => void;
  onCancelEdit: () => void;
  onDeactivateDish: (id: string) => void;
  onOpenCapture: (id: string) => void;
  onLogout: () => void;
};

export function DishAdminView({
  userEmail,
  dishes,
  tables,
  tableName,
  draft,
  editing,
  error,
  busy,
  onChangeTableName,
  onAddTable,
  onToggleTableActive,
  onRotateTable,
  onChangeDraft,
  onSaveDish,
  onEditDish,
  onCancelEdit,
  onDeactivateDish,
  onOpenCapture,
  onLogout,
}: DishAdminViewProps) {
  return (
    <main className="dashboard">
      <header>
        <div>
          <p className="eyebrow">Painel administrativo</p>
          <h1>Pratos e mesas</h1>
          <p>Gerencie o cardápio · {userEmail}</p>
        </div>
        <button type="button" className="secondary" onClick={onLogout} disabled={busy}>
          Sair
        </button>
      </header>
      <TableAdminSection
        tables={tables}
        tableName={tableName}
        onChangeTableName={onChangeTableName}
        onAddTable={onAddTable}
        onToggleActive={onToggleTableActive}
        onRotate={onRotateTable}
      />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <section className="dish-layout">
        <form onSubmit={onSaveDish}>
          <h2>{editing ? "Editar prato" : "Novo prato"}</h2>
          <label htmlFor="name">Nome</label>
          <input
            id="name"
            required
            maxLength={120}
            value={draft.name}
            onChange={(e) => onChangeDraft({ ...draft, name: e.target.value })}
          />
          <label htmlFor="description">Descrição</label>
          <textarea
            id="description"
            maxLength={2000}
            rows={4}
            value={draft.description}
            onChange={(e) => onChangeDraft({ ...draft, description: e.target.value })}
          />
          <label htmlFor="price">Preço (R$)</label>
          <input
            id="price"
            type="number"
            min="0"
            max="1000000"
            step="0.01"
            required
            value={(draft.priceCents / 100).toFixed(2)}
            onChange={(e) =>
              onChangeDraft({ ...draft, priceCents: Math.round(Number(e.target.value) * 100) })
            }
          />
          <label htmlFor="category">Categoria</label>
          <select
            id="category"
            value={draft.category}
            onChange={(e) => onChangeDraft({ ...draft, category: e.target.value as DishCategory })}
          >
            {dishCategories.map((category) => (
              <option key={category} value={category}>
                {categoryNames[category]}
              </option>
            ))}
          </select>
          <label htmlFor="image">URL da imagem de capa</label>
          <input
            id="image"
            type="url"
            maxLength={2048}
            value={draft.coverImageUrl ?? ""}
            onChange={(e) => onChangeDraft({ ...draft, coverImageUrl: e.target.value || null })}
          />
          <div className="actions">
            <button type="submit" disabled={busy}>
              {editing ? "Salvar alterações" : "Criar prato"}
            </button>
            {editing && (
              <button type="button" className="secondary" onClick={onCancelEdit}>
                Cancelar
              </button>
            )}
          </div>
        </form>
        <section>
          <h2>Todos os pratos</h2>
          {dishes.length === 0 ? (
            <p>Nenhum prato cadastrado.</p>
          ) : (
            <ul className="dish-list">
              {dishes.map((dish) => (
                <li key={dish.id}>
                  {dish.coverImageUrl && <img src={dish.coverImageUrl} alt="" />}
                  <div className="dish-info">
                    <strong>{dish.name}</strong>
                    <span>
                      {categoryNames[dish.category]} · {money(dish.priceCents)}
                      {!dish.active && " · Desativado"}
                    </span>
                    <small>{dish.description}</small>
                  </div>
                  <div className="dish-actions">
                    <button type="button" onClick={() => onOpenCapture(dish.id)}>
                      Capturar 3D
                    </button>
                    <button className="secondary" type="button" onClick={() => onEditDish(dish)}>
                      Editar
                    </button>
                    {dish.active && (
                      <button
                        className="danger"
                        type="button"
                        disabled={busy}
                        onClick={() => onDeactivateDish(dish.id)}
                      >
                        Desativar
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </section>
    </main>
  );
}
