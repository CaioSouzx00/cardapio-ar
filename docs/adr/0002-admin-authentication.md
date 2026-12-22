# ADR 0002: Sessões opacas para o painel administrativo

- Status: aceito para o piloto single-tenant
- Identidade: conta administrativa provisionada explicitamente; não há cadastro público.
- Autenticação: senha mais TOTP RFC 6238 de seis dígitos, intervalo de 30 segundos e tolerância de um intervalo. O mesmo intervalo TOTP é aceito uma única vez. O segredo TOTP tem pelo menos 160 bits e é cifrado no PostgreSQL com AES-256-GCM usando uma chave de 32 bytes fornecida pelo ambiente.
- Senha: scrypt (N=32768, r=8, p=1, salt aleatório de 128 bits), persistida apenas como hash codificado. O bootstrap exige 15 caracteres, rejeita termos do restaurante/conta e consulta a lista de senhas vazadas usando prefixo SHA-1 de cinco caracteres (k-anonymity).
- Sessão: token aleatório de 256 bits em cookie HttpOnly e SameSite=Lax; no PostgreSQL é armazenado somente SHA-256 do token. Cada usuário tem no máximo uma sessão ativa, e novo login revoga a anterior. Inatividade encerra em 30 minutos e o limite absoluto é 12 horas. Logout marca a sessão como revogada.
- CSRF: operações de autenticação que alteram estado exigem `Origin` igual à origem configurada do painel; cookie SameSite=Lax complementa a validação.
- Autorização e tenant: o backend resolve o restaurante pelo vínculo do usuário autenticado no banco; não há `restaurantId` em DTOs recebidos do cliente.
- Limite: o controle de tentativas é em memória e adequado apenas à instância única de piloto. Distribuir múltiplas instâncias exige rate limit compartilhado e configuração explícita de proxy confiável.
- Referência: OWASP ASVS 5.0, capítulos V6 Authentication, V7 Session Management e V8 Authorization.
