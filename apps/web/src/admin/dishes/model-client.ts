import {
  rejectModelRequestSchema,
  type DishModelOverviewDto,
  type RejectModelRequest,
} from "@cardapio/contracts";
import { api, ApiError, jsonInit, requestJson } from "../../shared/api/client";

export function getDishModels(dishId: string): Promise<DishModelOverviewDto> {
  return requestJson(api.admin.dishes[":id"].models.$get({ param: { id: dishId } }), {
    fallbackMessage: "Não foi possível carregar as versões do modelo 3D.",
  });
}

export function publishDishModel(
  dishId: string,
  artifactId: string,
): Promise<DishModelOverviewDto> {
  return requestJson(
    api.admin.dishes[":id"].models[":artifactId"].publish.$post({
      param: { id: dishId, artifactId },
    }),
    { fallbackMessage: "Não foi possível publicar o modelo 3D." },
  );
}

export function unpublishDishModel(dishId: string): Promise<DishModelOverviewDto> {
  return requestJson(
    api.admin.dishes[":id"].models.unpublish.$post({
      param: { id: dishId },
    }),
    { fallbackMessage: "Não foi possível despublicar o modelo 3D." },
  );
}

export function rejectDishModel(
  dishId: string,
  artifactId: string,
  input: RejectModelRequest,
): Promise<DishModelOverviewDto> {
  const parsed = rejectModelRequestSchema.safeParse(input);
  if (!parsed.success) {
    return Promise.reject(
      new ApiError("invalid_request", "Informe o motivo da rejeição (mínimo de 3 caracteres)."),
    );
  }
  return requestJson(
    api.admin.dishes[":id"].models[":artifactId"].reject.$post(
      { param: { id: dishId, artifactId } },
      jsonInit(parsed.data),
    ),
    { fallbackMessage: "Não foi possível registrar a rejeição do modelo." },
  );
}
