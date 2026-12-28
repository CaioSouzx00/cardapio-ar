import React from "react";
import { dishInputSchema, type DishDto, type DishInput } from "@cardapio/contracts";
import { getErrorMessage } from "../../shared/api/client";
import { createDish, deactivateDish, listDishes, updateDish } from "./dish-client";

const emptyDish: DishInput = {
  name: "",
  description: "",
  priceCents: 0,
  category: "prato_principal",
  coverImageUrl: null,
};

export function useDishes(onError: (message: string) => void) {
  const [dishes, setDishes] = React.useState<DishDto[]>([]);
  const [draft, setDraft] = React.useState<DishInput>(emptyDish);
  const [editing, setEditing] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const loadDishes = React.useCallback(async () => {
    setDishes(await listDishes());
  }, []);

  const saveDish = React.useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      onError("");
      const parsed = dishInputSchema.safeParse(draft);
      if (!parsed.success) {
        onError("Confira o nome, descrição, preço e imagem do prato.");
        return;
      }
      setBusy(true);
      try {
        if (editing) {
          await updateDish(editing, parsed.data);
        } else {
          await createDish(parsed.data);
        }
        setDraft(emptyDish);
        setEditing(null);
        await loadDishes();
      } catch (cause) {
        onError(getErrorMessage(cause, "Não foi possível salvar o prato."));
      } finally {
        setBusy(false);
      }
    },
    [draft, editing, loadDishes, onError],
  );

  const startEdit = React.useCallback((dish: DishDto) => {
    setEditing(dish.id);
    setDraft({
      name: dish.name,
      description: dish.description,
      priceCents: dish.priceCents,
      category: dish.category,
      coverImageUrl: dish.coverImageUrl,
    });
  }, []);

  const cancelEdit = React.useCallback(() => {
    setEditing(null);
    setDraft(emptyDish);
  }, []);

  const deactivate = React.useCallback(
    async (id: string) => {
      setBusy(true);
      onError("");
      try {
        await deactivateDish(id);
        await loadDishes();
      } catch (cause) {
        onError(getErrorMessage(cause, "Não foi possível desativar o prato."));
      } finally {
        setBusy(false);
      }
    },
    [loadDishes, onError],
  );

  return {
    dishes,
    draft,
    setDraft,
    editing,
    busy,
    loadDishes,
    saveDish,
    startEdit,
    cancelEdit,
    deactivate,
  };
}
