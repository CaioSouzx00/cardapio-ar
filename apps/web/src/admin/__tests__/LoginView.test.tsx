import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LoginView } from "../auth/LoginView";

afterEach(() => {
  cleanup();
});

describe("LoginView authenticator input", () => {
  it("normalizes pasted 6-digit codes containing spaces or dashes without truncating the last digit", () => {
    function Harness() {
      const [totpCode, setTotpCode] = React.useState("");
      return (
        <LoginView
          email="owner@piloto.local"
          password="test-only-passphrase-15"
          totpCode={totpCode}
          error=""
          busy={false}
          onChangeEmail={vi.fn()}
          onChangePassword={vi.fn()}
          onChangeTotpCode={setTotpCode}
          onSubmit={vi.fn()}
        />
      );
    }

    render(<Harness />);
    const input = screen.getByLabelText("Código do autenticador (6 dígitos)") as HTMLInputElement;

    fireEvent.change(input, { target: { value: "123 456" } });
    expect(input.value).toBe("123456");

    fireEvent.change(input, { target: { value: "12-34-56-78" } });
    expect(input.value).toBe("123456");
  });
});
