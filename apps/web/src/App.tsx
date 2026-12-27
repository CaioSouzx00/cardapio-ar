import React, { Suspense } from "react";

const PublicMenuView = React.lazy(() =>
  import("./public/PublicMenuView").then((module) => ({ default: module.PublicMenuView })),
);
const AdminApp = React.lazy(() =>
  import("./admin/AdminApp").then((module) => ({ default: module.AdminApp })),
);

function RouteLoadingFallback() {
  return (
    <main className="menu-page menu-state" aria-live="polite" aria-busy="true">
      <p className="eyebrow">Cardápio</p>
      <p>Carregando…</p>
    </main>
  );
}

export function App() {
  const pathname = window.location.pathname;
  if (pathname.startsWith("/menu/")) {
    const token = pathname.split("/")[2] ?? "";
    return (
      <Suspense fallback={<RouteLoadingFallback />}>
        <PublicMenuView token={token} />
      </Suspense>
    );
  }

  return (
    <Suspense fallback={<RouteLoadingFallback />}>
      <AdminApp />
    </Suspense>
  );
}
