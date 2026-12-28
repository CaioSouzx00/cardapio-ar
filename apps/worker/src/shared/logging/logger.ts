export interface Logger {
  info(event: string, fields?: Record<string, unknown> | undefined): void;
  warn(event: string, fields?: Record<string, unknown> | undefined): void;
  error(event: string, fields?: Record<string, unknown> | undefined): void;
}

function formatJsonLog(event: string, fields?: Record<string, unknown>): string {
  if (!fields) {
    return JSON.stringify({ event });
  }
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (key !== "event") {
      rest[key] = value;
    }
  }
  return JSON.stringify({ event, ...rest });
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
