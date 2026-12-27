export type AdminUser = {
  id: string;
  email: string;
  passwordHash: string;
  restaurantId: string;
  active: boolean;
  totpSecretEncrypted: string;
};

export type AuthenticatedSession = {
  id: string;
  userId: string;
  email: string;
  restaurantId: string;
  idleExpiresAt: Date;
  expiresAt: Date;
};

export interface AuthRepository {
  findUserByEmail(email: string): Promise<AdminUser | null>;
  createSession(input: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    idleExpiresAt: Date;
    totpStep: number;
  }): Promise<boolean>;
  findAndRenewSession(
    tokenHash: string,
    now: Date,
    nextIdleExpiry: Date,
  ): Promise<AuthenticatedSession | null>;
  revokeSession(tokenHash: string): Promise<void>;
}
