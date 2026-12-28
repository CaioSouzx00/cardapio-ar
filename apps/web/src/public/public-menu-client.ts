import {
  publicMenuResponseSchema,
  viewerFallbackEventInputSchema,
  type PublicMenuResponse,
  type ViewerFallbackCategory,
} from "@cardapio/contracts";
import { api, jsonInit, requestJson, requestVoid } from "../shared/api/client";

export async function fetchPublicMenu(
  token: string,
  signal: AbortSignal,
): Promise<PublicMenuResponse> {
  const payload = await requestJson<unknown>(
    api.public.tables[":token"].$get(
      { param: { token } },
      { init: { signal, credentials: "omit" } },
    ),
  );
  return publicMenuResponseSchema.parse(payload);
}

export async function reportPublicViewerFallback(
  token: string,
  category: ViewerFallbackCategory,
): Promise<void> {
  const body = viewerFallbackEventInputSchema.parse({ category });
  const encoded = jsonInit(body);
  await requestVoid(
    api.public.tables[":token"]["viewer-fallback"].$post(
      { param: { token } },
      {
        init: {
          ...encoded.init,
          credentials: "omit",
          keepalive: true,
        },
      },
    ),
  );
}
