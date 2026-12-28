import { createHash, randomBytes } from "node:crypto";
import type { ViewerFallbackCategory } from "@cardapio/contracts";
import type { ModelArtifactStorage } from "../../captures/index.js";
import { noopLogger, type Logger } from "../../../shared/logging/logger.js";
import {
  PUBLIC_TOKEN_PATTERN,
  type DiningTable,
  type PublicMenuCachePort,
  type PublicMenuModelAsset,
  type PublicMenuPayload,
  type PublicMenuResolution,
  type TableRepository,
} from "../domain/table.js";

const MAX_FALLBACK_COUNTER_KEYS = 10_000;

export class TableUseCases {
  private readonly fallbackCounts = new Map<string, number>();

  constructor(
    private readonly repository: TableRepository,
    private readonly menuCache: PublicMenuCachePort,
    private readonly modelStorage: ModelArtifactStorage,
    private readonly logger: Logger = noopLogger,
  ) {}

  private async resolveActiveTable(token: string): Promise<PublicMenuResolution | null> {
    if (!PUBLIC_TOKEN_PATTERN.test(token)) return null;
    const cached = this.menuCache.get(token);
    const result = cached ?? (await this.repository.resolve(token));
    if (!result) return null;
    if (!cached) {
      this.menuCache.set(token, result);
    }
    return result;
  }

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

  async resolvePublicTable(token: string): Promise<{ restaurantId: string } | null> {
    const result = await this.resolveActiveTable(token);
    return result ? { restaurantId: result.restaurantId } : null;
  }

  async resolvePublicAnalyticsContext(token: string): Promise<{
    tableId: string;
    restaurantId: string;
    dishIds: string[];
  } | null> {
    const result = await this.resolveActiveTable(token);
    return result
      ? {
          tableId: result.tableId,
          restaurantId: result.restaurantId,
          dishIds: result.dishes.map((dish) => dish.id),
        }
      : null;
  }

  recordViewerFallback(restaurantId: string, category: ViewerFallbackCategory): void {
    const counterKey = `${restaurantId}:${category}`;
    const previous = this.fallbackCounts.get(counterKey) ?? 0;
    const nextCount = previous + 1;
    if (previous > 0 || this.fallbackCounts.size < MAX_FALLBACK_COUNTER_KEYS) {
      this.fallbackCounts.set(counterKey, nextCount);
    }
    this.logger.info("public_menu.viewer_fallback", {
      restaurantId,
      category,
      count: nextCount,
    });
  }

  async resolvePublicMenu(token: string): Promise<{
    payload: PublicMenuPayload;
    etag: string;
  } | null> {
    const result = await this.resolveActiveTable(token);
    if (!result) return null;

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
