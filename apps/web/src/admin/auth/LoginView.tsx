import React from "react";
import type { LoginRequest } from "@cardapio/contracts";

type LoginViewProps = {
  email?: string;
  password?: string;
  totpCode?: string;
  error: string;
  busy: boolean;
  onChangeEmail?: (value: string) => void;
  onChangePassword?: (value: string) => void;
  onChangeTotpCode?: (value: string) => void;
  onSubmit: (event: React.FormEvent<HTMLFormElement>, credentials: LoginRequest) => void;
};

export function LoginView({
  email,
  password,
  totpCode,
  error,
  busy,
  onChangeEmail,
  onChangePassword,
  onChangeTotpCode,
  onSubmit,
}: LoginViewProps) {
  const [internalEmail, setInternalEmail] = React.useState("");
  const [internalPassword, setInternalPassword] = React.useState("");
  const [internalTotpCode, setInternalTotpCode] = React.useState("");

  const emailValue = email ?? internalEmail;
  const passwordValue = password ?? internalPassword;
  const totpCodeValue = totpCode ?? internalTotpCode;

  return (
    <main>
      <p className="eyebrow">Cardápio AR</p>
      <h1>Acessar painel</h1>
      <form
        onSubmit={(event) =>
          onSubmit(event, {
            email: emailValue,
            password: passwordValue,
            totpCode: totpCodeValue,
          })
        }
      >
        <label htmlFor="email">E-mail</label>
        <input
          id="email"
          type="email"
          autoComplete="username"
          required
          maxLength={254}
          value={emailValue}
          onChange={(e) => (onChangeEmail ?? setInternalEmail)(e.target.value)}
        />
        <label htmlFor="password">Senha</label>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          required
          maxLength={1024}
          value={passwordValue}
          onChange={(e) => (onChangePassword ?? setInternalPassword)(e.target.value)}
        />
        <label htmlFor="totpCode">Código do autenticador (6 dígitos)</label>
        <input
          id="totpCode"
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="000000"
          pattern="[0-9]{6}"
          minLength={6}
          aria-describedby="totpCodeHint"
          required
          value={totpCodeValue}
          onChange={(e) =>
            (onChangeTotpCode ?? setInternalTotpCode)(e.target.value.replace(/\D/g, "").slice(0, 6))
          }
        />
        <small id="totpCodeHint">
          Digite ou cole os 6 dígitos gerados no app autenticador (não use a chave Base32).
        </small>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" disabled={busy}>
          {busy ? "Entrando…" : "Entrar"}
        </button>
      </form>
    </main>
  );
}
