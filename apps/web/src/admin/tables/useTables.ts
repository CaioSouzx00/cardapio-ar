import React from "react";
import type { TableDto } from "@cardapio/contracts";
import { createTable, listTables, rotateTableToken, setTableActive } from "./table-client";

export function useTables(onError: (message: string) => void) {
  const [tables, setTables] = React.useState<TableDto[]>([]);
  const [tableName, setTableName] = React.useState("");

  const loadTables = React.useCallback(async () => {
    try {
      setTables(await listTables());
    } catch {
      // Preserve initial dashboard rendering if tables fail transiently.
    }
  }, []);

  const addTable = React.useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      try {
        await createTable(tableName);
        setTableName("");
        await loadTables();
      } catch {
        onError("Não foi possível cadastrar a mesa.");
      }
    },
    [loadTables, onError, tableName],
  );

  const toggleActive = React.useCallback(
    async (id: string, active: boolean) => {
      try {
        await setTableActive(id, active);
        await loadTables();
      } catch {
        onError("Não foi possível atualizar a mesa.");
      }
    },
    [loadTables, onError],
  );

  const rotateToken = React.useCallback(
    async (id: string) => {
      try {
        await rotateTableToken(id);
        await loadTables();
      } catch {
        onError("Não foi possível renovar o QR.");
      }
    },
    [loadTables, onError],
  );

  return {
    tables,
    tableName,
    setTableName,
    loadTables,
    addTable,
    toggleActive,
    rotateToken,
  };
}
