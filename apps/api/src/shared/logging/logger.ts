export interface Logger {
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
}

const SENSITIVE_FIELD_KEYS = new Set([
  "password",
  "passwordhash",
  "token",
  "tokenhash",
  "totpcode",
  "totpsecret",
  "totpsecretencrypted",
  "cookie",
  "authorization",
  "authencryptionkey",
]);

function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactValue);
  }
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return redactFields(value as Record<string, unknown>);
  }
  return value;
}

function redactFields(fields: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (key === "event") continue;
    safe[key] = SENSITIVE_FIELD_KEYS.has(key.toLowerCase()) ? "[REDACTED]" : redactValue(value);
  }
  return safe;
}

function formatJsonLog(event: string, fields?: Record<string, unknown>): string {
  if (!fields) {
    return JSON.stringify({ event });
  }
  return JSON.stringify({ event, ...redactFields(fields) });
}

export function createJsonLogger(): Logger {
  return {
    info(event, fields) {
      console.info(formatJsonLog(event, fields));
    },
    warn(event, fields) {
      console.warn(formatJsonLog(event, fields));
    },
    error(event, fields) {
      console.error(formatJsonLog(event, fields));
    },
  };
}

export const noopLogger: Logger = {
  info() {},
  warn() {},
  error() {},
};
