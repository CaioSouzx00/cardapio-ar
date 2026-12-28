import { createHash } from "node:crypto";
import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { hashPassword } from "../src/modules/auth/application/password.js";
import { encryptTotpSecret, encryptionKeyFromEnv } from "../src/modules/auth/application/totp.js";

dotenv.config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const databaseUrl = process.env.DATABASE_URL;
const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
const totpSecret = process.env.BOOTSTRAP_ADMIN_TOTP_SECRET;
const encryptionKey = encryptionKeyFromEnv(process.env.AUTH_ENCRYPTION_KEY);
const restaurantId = process.env.PILOT_RESTAURANT_ID;
const restaurantName = process.env.PILOT_RESTAURANT_NAME?.trim();

if (!databaseUrl || !email || !password || !totpSecret || !restaurantId || !restaurantName) {
  throw new Error(
    "Set DATABASE_URL, AUTH_ENCRYPTION_KEY, BOOTSTRAP_ADMIN_EMAIL, BOOTSTRAP_ADMIN_PASSWORD, BOOTSTRAP_ADMIN_TOTP_SECRET, PILOT_RESTAURANT_ID and PILOT_RESTAURANT_NAME",
  );
}
if (password.length < 15 || password.length > 1024)
  throw new Error("Bootstrap password must contain between 15 and 1024 characters");
assertNoContextWords(password, [
  "cardapio",
  "cardapio ar",
  "restaurante piloto",
  restaurantName,
  email.split("@")[0] ?? "",
]);
await assertPasswordNotBreached(password);
const encryptedTotp = encryptTotpSecret(totpSecret, encryptionKey);

const pool = new Pool({
  connectionString: databaseUrl,
  max: 1,
  application_name: "cardapio-admin-bootstrap",
});
const client = await pool.connect();
try {
  const passwordHash = await hashPassword(password);
  await client.query("BEGIN");
  await client.query(
    "INSERT INTO restaurants (id, name) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name",
    [restaurantId, restaurantName],
  );
  await client.query(
    `INSERT INTO admin_users (email, password_hash, restaurant_id, totp_secret_ciphertext, totp_secret_nonce, totp_secret_tag, totp_last_used_step, mfa_enabled)
     VALUES ($1, $2, $3, $4, $5, $6, -1, TRUE)
     ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, restaurant_id = EXCLUDED.restaurant_id,
       totp_secret_ciphertext = EXCLUDED.totp_secret_ciphertext, totp_secret_nonce = EXCLUDED.totp_secret_nonce,
       totp_secret_tag = EXCLUDED.totp_secret_tag, totp_last_used_step = -1, mfa_enabled = TRUE, active = TRUE`,
    [
      email,
      passwordHash,
      restaurantId,
      encryptedTotp.ciphertext,
      encryptedTotp.nonce,
      encryptedTotp.tag,
    ],
  );
  await client.query("COMMIT");
  console.log("Pilot admin credentials provisioned");
} catch (error) {
  await client.query("ROLLBACK").catch(() => undefined);
  throw error;
} finally {
  client.release();
  await pool.end();
}

async function assertPasswordNotBreached(candidate: string): Promise<void> {
  const sha1 = createHash("sha1").update(candidate, "utf8").digest("hex").toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);
  const response = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
    headers: { "Add-Padding": "true", "User-Agent": "CardapioAR-AdminBootstrap/1.0" },
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok)
    throw new Error("Unable to validate the bootstrap password against the breached-password list");
  const matches = (await response.text()).split(/\r?\n/);
  const breached = matches.some((line) => {
    const [returnedSuffix, countText] = line.trim().split(":");
    return returnedSuffix === suffix && Number(countText) > 0;
  });
  if (breached)
    throw new Error("Choose a bootstrap password that has not appeared in known data breaches");
}

function assertNoContextWords(candidate: string, terms: string[]): void {
  const normalizedPassword = normalize(candidate);
  const containsContextWord = terms
    .map(normalize)
    .filter((term) => term.length >= 4)
    .some((term) => normalizedPassword.includes(term));
  if (containsContextWord)
    throw new Error(
      "Choose a bootstrap password that does not include restaurant or account details",
    );
}

function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}
