import { createHash, randomBytes } from "node:crypto";
import type { ModelArtifactStorage } from "../../captures/index.js";
import type {
  DiningTable,
  PublicMenuCachePort,
  PublicMenuModelAsset,
  PublicMenuPayload,
  TableRepository,
} from "../domain/table.js";

const PUBLIC_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export class TableUseCases {
  constructor(
    private readonly repository: TableRepository,
    private readonly menuCache: PublicMenuCachePort,
    private readonly modelStorage: ModelArtifactStorage,
  ) {}

  list(restaurantId: string): Promise<DiningTable[]> {
    return this.repository.list(restaurantId);
  }

  create(restaurantId: string, rawName: string): Promise<DiningTable> {
    const normalizedName = rawName.normalize("NFC").trim();
    const token = randomBytes(32).toString("base64url");
    return this.repository.create(restaurantId, normalizedName, token);
  }

  async setActive(restaurantId: string, id: string, active: boolean): Promise<DiningTable | null> {
    const table = await this.repository.setActive(restaurantId, id, active);
    if (table) {
      await this.menuCache.invalidateRestaurantMenu(restaurantId);
    }
    return table;
  }

  async rotateToken(restaurantId: string, id: string): Promise<DiningTable | null> {
    const table = await this.repository.rotateToken(
      restaurantId,
      id,
      randomBytes(32).toString("base64url"),
    );
    if (table) {
      await this.menuCache.invalidateRestaurantMenu(restaurantId);
    }
    return table;
  }

  async resolvePublicMenu(token: string): Promise<{
    payload: PublicMenuPayload;
    etag: string;
  } | null> {
    if (!PUBLIC_TOKEN_PATTERN.test(token)) return null;
    const cached = this.menuCache.get(token);
    const result = cached ?? (await this.repository.resolve(token));
    if (!result) return null;
    if (!cached) {
      this.menuCache.set(token, result);
    }

    const payload: PublicMenuPayload = {
      restaurantName: result.restaurantName,
      tableName: result.tableName,
      dishes: result.dishes,
    };
    const etag = `"${createHash("sha256").update(result.version).update(JSON.stringify(payload)).digest("base64url")}"`;
    return { payload, etag };
  }

  async resolvePublicModel(
    token: string,
    artifactId: string,
  ): Promise<{ asset: PublicMenuModelAsset; content: Buffer; etag: string } | null> {
    if (!PUBLIC_TOKEN_PATTERN.test(token)) return null;
    const asset = await this.repository.resolveModel(token, artifactId);
    if (!asset) return null;
    const content = await this.modelStorage.read(asset.storageKey);
    if (!content) return null;
    return {
      asset,
      content,
      etag: `"${asset.sha256Hex}"`,
    };
  }
}
