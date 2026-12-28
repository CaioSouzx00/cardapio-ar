export interface MenuCacheInvalidator {
  invalidateRestaurantMenu(restaurantId: string): Promise<void>;
}
