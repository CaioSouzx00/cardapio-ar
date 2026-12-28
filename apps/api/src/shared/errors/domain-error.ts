import type { ApiErrorCode } from "@cardapio/contracts";

export class DomainError extends Error {
  constructor(
    public readonly code: ApiErrorCode,
    message: string,
    public readonly details?: Record<string, unknown> | undefined,
  ) {
    super(message);
    this.name = new.target.name;
  }
}
