import type { DishDto, DishInput } from "@cardapio/contracts";
import { api, jsonInit, requestJson, requestVoid } from "../../shared/api/client";

export function listDishes(): Promise<DishDto[]> {
  return requestJson(api.admin.dishes.$get(), {
    fallbackMessage: "Não foi possível carregar os pratos.",
  });
}

export function createDish(input: DishInput): Promise<DishDto> {
  return requestJson(api.admin.dishes.$post({ json: input }), {
    messages: {
      dish_conflict: "Este prato possui um conflito com dados existentes.",
    },
    fallbackMessage: "Não foi possível salvar o prato.",
  });
}

export function updateDish(id: string, input: DishInput): Promise<DishDto> {
  return requestJson(api.admin.dishes[":id"].$put({ param: { id } }, jsonInit(input)), {
    messages: {
      dish_conflict: "Este prato possui um conflito com dados existentes.",
    },
    fallbackMessage: "Não foi possível salvar o prato.",
  });
}

export function deactivateDish(id: string): Promise<void> {
  return requestVoid(api.admin.dishes[":id"].$delete({ param: { id } }), {
    fallbackMessage: "Não foi possível desativar o prato.",
  });
}
