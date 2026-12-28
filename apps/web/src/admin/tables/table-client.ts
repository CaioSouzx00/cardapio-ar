import type { TableDto } from "@cardapio/contracts";
import { api, jsonInit, requestJson } from "../../shared/api/client";

export function listTables(): Promise<TableDto[]> {
  return requestJson(api.admin.tables.$get());
}

export function createTable(name: string): Promise<TableDto> {
  return requestJson(api.admin.tables.$post({ json: { name } }), {
    fallbackMessage: "Não foi possível cadastrar a mesa.",
  });
}

export function setTableActive(id: string, active: boolean): Promise<TableDto> {
  return requestJson(
    api.admin.tables[":id"].active.$patch({ param: { id } }, jsonInit({ active })),
    {
      fallbackMessage: "Não foi possível atualizar a mesa.",
    },
  );
}

export function rotateTableToken(id: string): Promise<TableDto> {
  return requestJson(api.admin.tables[":id"].rotate.$post({ param: { id } }), {
    fallbackMessage: "Não foi possível renovar o QR.",
  });
}
