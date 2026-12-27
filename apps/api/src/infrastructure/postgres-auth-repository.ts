import type { Pool } from "pg";
import type { AuthenticatedSession, AuthRepository, AdminUser } from "../domain/auth.js";

export class PostgresAuthRepository implements AuthRepository {
  constructor(private readonly pool: Pool) {}

  async findUserByEmail(email: string): Promise<AdminUser | null> {
    const result = await this.pool.query<{
      id: string;
      email: string;
      password_hash: string;
      restaurant_id: string;
      active: boolean;
      totp_secret_ciphertext: Buffer;
      totp_secret_nonce: Buffer;
      totp_secret_tag: Buffer;
      mfa_enabled: boolean;
    }>(
      "SELECT id, email, password_hash, restaurant_id, active, totp_secret_ciphertext, totp_secret_nonce, totp_secret_tag, mfa_enabled FROM admin_users WHERE email = $1",
      [email],
    );
    const row = result.rows[0];
    return row &&
      row.mfa_enabled &&
      row.totp_secret_ciphertext &&
      row.totp_secret_nonce &&
      row.totp_secret_tag
      ? {
          id: row.id,
          email: row.email,
          passwordHash: row.password_hash,
          restaurantId: row.restaurant_id,
          active: row.active,
          totpSecretEncrypted: [
            row.totp_secret_nonce,
            row.totp_secret_tag,
            row.totp_secret_ciphertext,
          ]
            .map((part) => part.toString("base64url"))
            .join("."),
        }
      : null;
  }

  async createSession(input: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    idleExpiresAt: Date;
    totpStep: number;
  }): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const user = await client.query(
        "SELECT id FROM admin_users WHERE id = $1 AND active = TRUE FOR UPDATE",
        [input.userId],
      );
      if (user.rowCount !== 1) {
        await client.query("ROLLBACK");
        return false;
      }
      const consumed = await client.query(
        "UPDATE admin_users SET totp_last_used_step = $2 WHERE id = $1 AND mfa_enabled = TRUE AND totp_last_used_step < $2 RETURNING id",
        [input.userId, input.totpStep],
      );
      if (consumed.rowCount !== 1) {
        await client.query("ROLLBACK");
        return false;
      }
      await client.query(
        "UPDATE admin_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL",
        [input.userId],
      );
      await client.query(
        "INSERT INTO admin_sessions (user_id, token_hash, expires_at, idle_expires_at) VALUES ($1, $2, $3, $4)",
        [input.userId, input.tokenHash, input.expiresAt, input.idleExpiresAt],
      );
      await client.query("COMMIT");
      return true;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async findAndRenewSession(
    tokenHash: string,
    now: Date,
    nextIdleExpiry: Date,
  ): Promise<AuthenticatedSession | null> {
    const result = await this.pool.query<{
      id: string;
      user_id: string;
      email: string;
      restaurant_id: string;
      idle_expires_at: Date;
      expires_at: Date;
    }>(
      `UPDATE admin_sessions s
       SET idle_expires_at = LEAST($3, s.expires_at)
       FROM admin_users u
       WHERE s.user_id = u.id AND s.token_hash = $1 AND u.active = TRUE
         AND s.revoked_at IS NULL AND s.expires_at > $2 AND s.idle_expires_at > $2
       RETURNING s.id, s.user_id, u.email, u.restaurant_id, s.idle_expires_at, s.expires_at`,
      [tokenHash, now, nextIdleExpiry],
    );
    const row = result.rows[0];
    return row
      ? {
          id: row.id,
          userId: row.user_id,
          email: row.email,
          restaurantId: row.restaurant_id,
          idleExpiresAt: row.idle_expires_at,
          expiresAt: row.expires_at,
        }
      : null;
  }

  async revokeSession(tokenHash: string): Promise<void> {
    await this.pool.query(
      "UPDATE admin_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL",
      [tokenHash],
    );
  }
}
