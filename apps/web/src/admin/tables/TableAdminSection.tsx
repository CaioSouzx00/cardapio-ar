import React from "react";
import type { TableDto } from "@cardapio/contracts";

type TableAdminSectionProps = {
  tables: TableDto[];
  tableName: string;
  onChangeTableName: (name: string) => void;
  onAddTable: (event: React.FormEvent<HTMLFormElement>) => void;
  onToggleActive: (id: string, active: boolean) => void;
  onRotate: (id: string) => void;
};

export function TableAdminSection({
  tables,
  tableName,
  onChangeTableName,
  onAddTable,
  onToggleActive,
  onRotate,
}: TableAdminSectionProps) {
  const [qrById, setQrById] = React.useState<Record<string, string>>({});

  async function generateQr(table: TableDto) {
    const { default: QRCode } = await import("qrcode");
    const value = await QRCode.toDataURL(table.publicUrl, {
      errorCorrectionLevel: "M",
      margin: 2,
      width: 320,
    });
    setQrById((prev) => ({ ...prev, [table.id]: value }));
  }

  return (
    <section>
      <h2>Mesas e QR Codes</h2>
      <form onSubmit={onAddTable}>
        <label htmlFor="tableName">Nome ou número</label>
        <input
          id="tableName"
          required
          maxLength={80}
          value={tableName}
          onChange={(e) => onChangeTableName(e.target.value)}
        />
        <button type="submit">Cadastrar mesa</button>
      </form>
      <ul className="dish-list">
        {tables.map((table) => (
          <li key={table.id}>
            <div className="dish-info">
              <strong>{table.name}</strong>
              <span>{table.active ? "Ativa" : "Desativada"}</span>
              <a href={table.publicUrl}>{table.publicUrl}</a>
            </div>
            <div className="dish-actions">
              <button type="button" className="secondary" onClick={() => void generateQr(table)}>
                Gerar QR
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => onToggleActive(table.id, !table.active)}
              >
                {table.active ? "Desativar" : "Ativar"}
              </button>
              <button type="button" className="secondary" onClick={() => onRotate(table.id)}>
                Renovar URL
              </button>
            </div>
            {qrById[table.id] && (
              <div className="dish-actions">
                <img width="180" src={qrById[table.id]} alt={`QR Code da mesa ${table.name}`} />
                <a download={`mesa-${table.name}.png`} href={qrById[table.id]}>
                  Baixar QR
                </a>
                <button type="button" onClick={() => window.print()}>
                  Imprimir
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
