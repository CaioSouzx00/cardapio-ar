import type { PublicDishDto } from "@cardapio/contracts";
export type DiningTable = {
  id: string;
  restaurantId: string;
  name: string;
  token: string;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
};
export interface TableRepository {
  list(restaurantId: string): Promise<DiningTable[]>;
  create(restaurantId: string, name: string, token: string): Promise<DiningTable>;
  setActive(restaurantId: string, id: string, active: boolean): Promise<DiningTable | null>;
  rotateToken(restaurantId: string, id: string, token: string): Promise<DiningTable | null>;
  resolve(token: string): Promise<{
    restaurantName: string;
    tableName: string;
    version: string;
    dishes: PublicDishDto[];
  } | null>;
}
