import React from "react";

export function parseCaptureDishIdFromPath(pathname: string): string | null {
  return /^\/admin\/dishes\/([0-9a-fA-F-]{36})\/capture\/?$/.exec(pathname)?.[1] ?? null;
}

export type AdminRoutePath = "/admin" | "/login" | `/admin/dishes/${string}/capture`;

export function replaceAdminRoute(path: AdminRoutePath): void {
  window.history.replaceState(null, "", path);
}

export function pushAdminRoute(path: Exclude<AdminRoutePath, "/login">): void {
  window.history.pushState(null, "", path);
}

export function useCaptureRoute() {
  const [capturingDishId, setCapturingDishId] = React.useState<string | null>(() =>
    parseCaptureDishIdFromPath(window.location.pathname),
  );

  React.useEffect(() => {
    const onPopState = () =>
      setCapturingDishId(parseCaptureDishIdFromPath(window.location.pathname));
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const openCapture = React.useCallback((dishId: string) => {
    setCapturingDishId(dishId);
    pushAdminRoute(`/admin/dishes/${dishId}/capture`);
  }, []);

  const closeCapture = React.useCallback(() => {
    setCapturingDishId(null);
    pushAdminRoute("/admin");
  }, []);

  const clearCapture = React.useCallback(() => {
    setCapturingDishId(null);
  }, []);

  return { capturingDishId, openCapture, closeCapture, clearCapture };
}
