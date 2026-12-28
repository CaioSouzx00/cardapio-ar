import React from "react";
import type { PublicDishDto } from "@cardapio/contracts";

const MAX_PREFETCHED_MODEL_BYTES = 3 * 1024 * 1024;

type NetworkInformation = {
  effectiveType?: string;
  saveData?: boolean;
};

function canPrefetch(): boolean {
  if (typeof navigator === "undefined" || navigator.onLine === false) return false;
  const network = (navigator as Navigator & { connection?: NetworkInformation }).connection;
  const deviceMemory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  if (network?.saveData || (deviceMemory !== undefined && deviceMemory < 2)) return false;
  if (network?.effectiveType && /(^|-)2g$/.test(network.effectiveType)) return false;
  return true;
}

export function usePublicDishPrefetch() {
  const candidateIdRef = React.useRef<string | null>(null);
  const linksRef = React.useRef<HTMLLinkElement[]>([]);

  const clearPrefetch = React.useCallback(() => {
    for (const link of linksRef.current) link.remove();
    linksRef.current = [];
    candidateIdRef.current = null;
  }, []);

  const prefetchDish = React.useCallback(
    (dish: PublicDishDto) => {
      const model = dish.publishedModel;
      if (!model || model.byteSize > MAX_PREFETCHED_MODEL_BYTES || !canPrefetch()) {
        clearPrefetch();
        return;
      }
      if (candidateIdRef.current === dish.id) return;

      clearPrefetch();
      candidateIdRef.current = dish.id;
      for (const resource of [model.url, dish.coverImageUrl]) {
        if (!resource) continue;
        const link = document.createElement("link");
        link.rel = "prefetch";
        link.dataset.dishPrefetch = "true";
        link.as = resource === model.url ? "fetch" : "image";
        link.href = new URL(resource, document.baseURI).href;
        if (resource === model.url) link.crossOrigin = "anonymous";
        link.fetchPriority = "low";
        link.referrerPolicy = "no-referrer";
        document.head.appendChild(link);
        linksRef.current.push(link);
      }
    },
    [clearPrefetch],
  );

  React.useEffect(() => clearPrefetch, [clearPrefetch]);
  return prefetchDish;
}
