import type { Pool, PoolClient } from "pg";

export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<{ commit: boolean; value: T }>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const outcome = await fn(client);
    await client.query(outcome.commit ? "COMMIT" : "ROLLBACK");
    return outcome.value;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
