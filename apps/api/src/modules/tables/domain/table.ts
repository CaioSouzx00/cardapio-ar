import type { PublicDishDto, PublicMenuResponse } from "@cardapio/contracts";

export const PUBLIC_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type DiningTable = {
  id: string;
  restaurantId: string;
  name: string;
  token: string;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type PublicMenuResolution = {
  tableId: string;
  restaurantId: string;
  restaurantName: string;
  tableName: string;
  version: string;
  dishes: PublicDishDto[];
};

export type PublicMenuModelAsset = {
  artifactId: string;
  artifactVersion: number;
  storageKey: string;
  sha256Hex: string;
  byteSize: number;
};

export type PublicMenuPayload = PublicMenuResponse;

export interface PublicMenuCachePort {
  get(token: string): PublicMenuResolution | null;
  set(token: string, resolution: PublicMenuResolution): void;
  invalidateRestaurantMenu(restaurantId: string): Promise<void>;
}

export interface TableRepository {
  list(restaurantId: string): Promise<DiningTable[]>;
  create(restaurantId: string, name: string, token: string): Promise<DiningTable>;
  setActive(restaurantId: string, id: string, active: boolean): Promise<DiningTable | null>;
  rotateToken(restaurantId: string, id: string, token: string): Promise<DiningTable | null>;
  resolve(token: string): Promise<PublicMenuResolution | null>;
  resolveModel(token: string, artifactId: string): Promise<PublicMenuModelAsset | null>;
}
