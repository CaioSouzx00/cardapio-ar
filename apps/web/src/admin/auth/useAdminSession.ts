import React from "react";
import { loginRequestSchema, type LoginRequest } from "@cardapio/contracts";
import { api, ApiError, requestJson, requestVoid } from "../../shared/api/client";
import { replaceAdminRoute } from "../routes";

export type AdminUser = { email: string };
export type SessionViewState = "checking" | "anonymous" | "authenticated";

type UseAdminSessionOptions = {
  capturingDishId: string | null;
  onAuthenticated: () => Promise<void>;
  onLoggedOut: () => void;
  onError: (message: string) => void;
};

export function useAdminSession({
  capturingDishId,
  onAuthenticated,
  onLoggedOut,
  onError,
}: UseAdminSessionOptions) {
  const [view, setView] = React.useState<SessionViewState>("checking");
  const [user, setUser] = React.useState<AdminUser | null>(null);
  const [loginError, setLoginError] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  const onAuthenticatedRef = React.useRef(onAuthenticated);
  onAuthenticatedRef.current = onAuthenticated;

  React.useEffect(() => {
    let active = true;
    void requestJson<{ user: AdminUser }>(api.auth.session.$get())
      .then(async (body) => {
        if (!active) return;
        setUser(body.user);
        setView("authenticated");
        if (window.location.pathname === "/login") replaceAdminRoute("/admin");
        await onAuthenticatedRef.current();
      })
      .catch(() => {
        if (!active) return;
        setView("anonymous");
        if (window.location.pathname.startsWith("/admin")) replaceAdminRoute("/login");
      });
    return () => {
      active = false;
    };
  }, []);

  const login = React.useCallback(
    async (event: React.FormEvent<HTMLFormElement>, credentials: LoginRequest) => {
      event.preventDefault();
      setLoginError("");
      const parsed = loginRequestSchema.safeParse(credentials);
      if (!parsed.success) {
        setLoginError("Informe e-mail, senha e o código de seis dígitos do autenticador.");
        return;
      }
      setBusy(true);
      try {
        const body = await requestJson<{ user: AdminUser }>(
          api.auth.login.$post({ json: parsed.data }),
          {
            messages: {
              try_again_later: "Muitas tentativas. Aguarde 15 minutos.",
              invalid_credentials: "E-mail, senha ou código do autenticador inválidos.",
            },
            fallbackMessage: "E-mail, senha ou código do autenticador inválidos.",
          },
        );
        setUser(body.user);
        setView("authenticated");
        replaceAdminRoute(capturingDishId ? `/admin/dishes/${capturingDishId}/capture` : "/admin");
        await onAuthenticated();
      } catch (cause) {
        setLoginError(
          cause instanceof ApiError ? cause.message : "Não foi possível conectar. Tente novamente.",
        );
      } finally {
        setBusy(false);
      }
    },
    [capturingDishId, onAuthenticated],
  );

  const logout = React.useCallback(async () => {
    setBusy(true);
    try {
      await requestVoid(api.auth.logout.$post(), {
        fallbackMessage: "Não foi possível encerrar a sessão.",
      });
      setUser(null);
      setView("anonymous");
      replaceAdminRoute("/login");
      onLoggedOut();
    } catch {
      onError("Não foi possível encerrar a sessão.");
    } finally {
      setBusy(false);
    }
  }, [onError, onLoggedOut]);

  return {
    view,
    user,
    loginError,
    busy,
    login,
    logout,
  };
}
