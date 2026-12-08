# Como operar a plataforma (runbook)

Runbook do módulo `platform`. O TECH-001 do `03` atribui ao runbook os timeouts, as tentativas e as cadências de
jobs: os valores abaixo são a fonte deles, e o código não tem default para nenhum (ausente → erro explícito com o
nome da chave). Segredos seguem o [ADR-0007](../adr/0007-ambientes-pre-lancamento-sem-staging.md): **só no ambiente
Production da Vercel**, nunca em Preview ou Development.

## Valores de operação (TECH-001)

| Chave | Valor | Onde | Efeito |
|---|---|---|---|
| `COMMAND_MAX_ATTEMPTS` | `3` | Vercel, Production | tentativas de um command em deadlock ou `lock_timeout` (TECH-053); esgotadas → `ERR_UNAVAILABLE`, nada gravado |
| `COMMAND_LOCK_TIMEOUT_MS` | `5000` | Vercel, Production | espera máxima por lock dentro da transação do command |
| `OUTBOX_BATCH_SIZE` | `100` | Vercel, Production | eventos por execução do job `outbox` (um por transação) |
| `DRAW_TRANSACTION_TIMEOUT_MS` | `15000` (proposto; **não criar antes da ativação das aquisições**) | Vercel, Production | `transaction_timeout` das transações de compromisso e revelação do sorteio e largura do prazo de commit (W9) |
| `DRAW_BEACON_TIMEOUT_MS` | `8000` (proposto; idem) | Vercel, Production | orçamento total para obter e verificar a rodada da drand, somando os relays; **menor** que o anterior, senão o sorteio fica pendente |
| `DRAW_BEACON_LEAD_SECONDS` | `120` (proposto; idem) | Vercel, Production | folga mínima entre o prazo de commit e a rodada alvo (latência final do commit e diferença de relógio) |
| Cadência do job `outbox` | `17 6 * * *` (06:17 UTC, 1×/dia) | `vercel.json` → `crons` | varredura de segurança; o caminho normal é o disparo logo após o commit. O plano Hobby limita o cron a 1×/dia (ADR-0002) |
| Cadência do job `open_exercise` | `23 4 * * *` (hora 04 UTC, 1×/dia) | `vercel.json` → `crons` | sela o exercício corrente e o seguinte de cada Second Home formalizada (W10); o caminho normal após uma formalização é o `after()`. No Hobby o disparo ocorre em qualquer minuto da hora, sem retry |
| Cadência do job `close_exercise` | `41 5 * * *` (hora 05 UTC, 1×/dia) | `vercel.json` → `crons` | registra a expiração exata do Direito de Uso vencido (W11); a validade não depende dele — o banco recusa uso depois do fim efetivo. No Hobby, em qualquer minuto da hora, sem retry |
| Cadência do job `advance_booking_states` | `11 17 * * *` (hora 17 UTC, 1×/dia) | `vercel.json` → `crons` | avança o estado informativo das reservas de uso próprio pelo instante do banco (W13); atraso só atrasa a exibição — nenhum command depende dele. No Brasil (UTC−3) a hora 17 UTC fica no check-in (14:00) e depois do check-out (10:00) do dia; em outros fusos o avanço pode sair no dia seguinte |
| Cadência do job `flag_no_show_candidates` | `29 5 * * *` e `29 17 * * *` (horas 05 e 17 UTC, 2×/dia) | `vercel.json` → `crons` | registra candidatos a no-show (W13). O Hobby dispara em qualquer minuto da hora marcada, 1×/dia por cron, sem nova tentativa e com entrega best effort: com dois disparos a 12 h, toda janela de no-show de 13 h ou mais (a de 1 noite tem 19–21 h) contém um disparo, salvo falha da plataforma. Registro não feito não se recupera depois do check-out; a lista "A verificar comparecimento" e o `declare_no_show` não dependem dele |
| `OPS_ALERT_SEND_TIMEOUT_MS` | `5000` (proposto; **não criar sem autorização do fundador**) | Vercel, Production | prazo do e-mail de alerta à staff (W10); ausente → alerta só no log |

## Segredos

| Chave | Onde | Como gerar |
|---|---|---|
| `CRON_SECRET` | Vercel, Production, **Sensitive** | ao menos 32 caracteres aleatórios do gerenciador de senhas; a Vercel o envia como `Authorization: Bearer` ao chamar os crons |
| `DATABASE_URL` | Vercel, Production, **Sensitive** | passo 5 abaixo |
| `SUPABASE_SECRET_KEY` | Vercel, **só Production**, **Sensitive** — nunca `NEXT_PUBLIC_*` | Supabase → Settings → API Keys → chave secreta `sb_secret_…` (a `service_role` legada é recusada pela validação) |
| `PII_ENCRYPTION_KEYRING` · `PII_ENCRYPTION_ACTIVE_KEY_ID` | Vercel, **só Production**, **Sensitive** (W7) | anel `id:base64` com chave de 32 bytes aleatórios (ex.: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` numa máquina confiável, colado direto na Vercel; nunca em arquivo, chat ou commit); id curto e minúsculo (ex.: `e2026a`) |
| `PII_HMAC_KEYRING` · `PII_HMAC_ACTIVE_KEY_ID` | Vercel, **só Production**, **Sensitive** (W7) | mesmo formato, com chave **gerada à parte** (a validação recusa material igual ao do anel de cifra); id próprio (ex.: `h2026a`) |

## Preparar a W1 em produção

### Antes do merge da W1

1. No Supabase, em **Project Settings → Data API**, desligue a Data API (ADR-0006 §7). Nada na aplicação usa o
   PostgREST.
2. Na Vercel, em **Settings → Environment Variables**, crie `CRON_SECRET` (Sensitive) e os três valores de operação
   da tabela acima. Em cada uma, marque **somente Production** (o formulário vem com os três ambientes marcados).

### Depois do merge (job `migrate` ✅: o papel `luxtory_app` já existe, sem senha)

3. Gere no gerenciador de senhas uma senha de ao menos 32 caracteres, só com ASCII visível (sem espaço). Na raiz do
   repositório, rode `npm run db:password-verifier`, cole a senha (ela não aparece na tela) e copie a linha
   `ALTER ROLE luxtory_app WITH PASSWORD 'SCRAM-SHA-256$…';`. Execute essa linha no **SQL Editor** do Supabase. Só o
   verificador SCRAM chega ao servidor: a senha nunca aparece no editor nem nos logs do Supabase.
4. Confira a CA fixada no código: em **Project Settings → Database → SSL Configuration**, baixe o certificado e
   rode `openssl x509 -noout -fingerprint -sha256 -in <arquivo baixado>`. O resultado precisa ser
   `80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA`. Se for diferente,
   pare e abra um issue: a conexão não vai validar.
5. Na Vercel, crie `DATABASE_URL` (Sensitive, **somente Production**):
   `postgresql://luxtory_app.<project-ref>:<senha codificada para URL>@aws-0-sa-east-1.pooler.supabase.com:6543/postgres?sslmode=verify-full`
   (Supavisor em modo transação, ADR-0006 §5). Outro `sslmode` é recusado pelo código.
6. Refaça só o deploy pela CI, para o deployment de produção ler as variáveis novas:
   `gh run view <id do run do merge> --json jobs --jq '.jobs[] | select(.name=="deploy") | .databaseId'` e depois
   `gh run rerun <id do run> --job <id do job deploy>`. Deploy local de produção é proibido.
7. Confira o job sem deixar o segredo no histórico do shell: `read -rs CRON_SECRET` (cole o valor), depois
   `curl -s -H "Authorization: Bearer $CRON_SECRET" https://branded-second-home.vercel.app/api/jobs/outbox`. Esperado:
   `{"job":"outbox","result":{"delivered":0,"failed":0}}`. Um `503` traz nos logs da Vercel a chave ausente ou
   inválida (`job endpoint unavailable` ou `job unavailable`, campo `keys`) — por exemplo, `DATABASE_URL` sem
   `sslmode=verify-full` ou com a senha sem codificação para URL.

## Preparar a W2 em produção (acesso administrativo)

Auth real só em Production enquanto a D3 estiver adiada ([ADR-0007](../adr/0007-ambientes-pre-lancamento-sem-staging.md),
[ADR-0008](../adr/0008-autenticacao-e-autorizacao-administrativa.md)). Nenhuma variável de Auth em Preview ou
Development: lá as telas mostram "indisponível" (o build não depende delas).

### Antes do merge da W2

0. SMTP customizado do Supabase Auth com **Resend** (decisão D4): **feito em 2026-09-27** — remetente
   `acesso@luxtory.club` / "Luxtory", domínio `luxtory.club` com SPF/DKIM válidos no Resend, credencial exclusiva da
   plataforma inserida direto no Supabase. Rotação da credencial: gere outra no Resend e troque só no Supabase.
1. No Supabase, em **Authentication → Sign In / Providers**, desligue o cadastro público de usuários ("Allow new
   users to sign up"). Só entra quem a Luxtory criar; e-mail sem conta recebe a mesma resposta na tela, sem código.
2. Em **Authentication → Multi-Factor**, confira que o **TOTP (App Authenticator)** está habilitado.
3. Em **Authentication → Emails → Templates**, no template de **Magic Link**, mostre o código de uso único com
   `{{ .Token }}` (o login é por código, não por link). Texto sugerido: "Seu código de acesso à Luxtory é
   {{ .Token }}. Ele vale por poucos minutos. Se você não pediu, ignore este e-mail."
   Confira também, em **Sign In / Providers → Email**, que o tamanho do código (**Email OTP Length**) é **6**: a
   tela de login aceita exatamente seis dígitos.
4. Em **Authentication → URL Configuration**, `Site URL` = `https://branded-second-home.vercel.app`.
5. Na Vercel, em **Settings → Environment Variables**, marcando **somente Production** em cada uma:
   - `NEXT_PUBLIC_SUPABASE_URL` = `https://<project-ref>.supabase.co` (a variável já existe: tire Preview e
     Development);
   - `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` = a chave `sb_publishable_…` de **Project Settings → API Keys**;
   - apague `NEXT_PUBLIC_SUPABASE_ANON_KEY` (chave legada; o código só aceita o formato `sb_publishable_…`).
   São chaves públicas (não precisam ser Sensitive), mas ficam fora de Preview (ADR-0007). **Nunca** crie
   `AUTH_MODE` na Vercel: `test` é recusado com `VERCEL_ENV` presente.

### Depois do merge (`migrate` ✅ e `deploy` ✅)

6. Crie o usuário do primeiro Super Admin em **Authentication → Users → Add user → Create new user**, com o e-mail do
   responsável, **Auto Confirm User** marcado e uma senha longa aleatória do gerenciador de senhas (não é usada: o
   login é por código). Os e-mails de login saem pelo SMTP customizado com **Resend** (D4, configurado em
   2026-09-27 no Supabase Auth; a credencial fica só lá, nunca no repositório): qualquer e-mail da equipe recebe o
   código. Copie o **User UID**.
7. No **SQL Editor**, atribua o papel com a base registrada (sem hierarquia: quem também opera como Admin recebe os
   dois papéis, um por chamada):
   `SELECT app.assign_staff_role('<User UID>', 'super_admin', '<base registrada, ex.: Ata da diretoria de AAAA-MM-DD>');`
   A função recusa usuário inexistente e grava `operation` + `audit_log` (REQ-015).
8. Primeiro login em `https://branded-second-home.vercel.app/entrar`: e-mail → código → **Configurar aplicativo
   autenticador** (QR code) → código do aplicativo → `/admin` mostra o papel ativo.
9. Confira (só leitura): uma linha ativa em `app.staff_role`, a `operation` `assign_staff_role` com o `audit_log`; nos
   logs da Vercel, nenhum `auth unavailable` nem erro.

### Revogar papel de staff ou grant

- Papel: `SELECT app.revoke_staff_role('<id em app.staff_role>', '<base registrada>');`
- Grant: `SELECT app.revoke_authorization_grant('<id em app.authorization_grant>', '<base registrada>');`
- Vale no command ou na página seguinte (o guard relê o banco). Cada revogação grava `operation` + `audit_log` com
  antes/depois; nada é apagado.
- Aparelho do segundo fator perdido: remova o fator do usuário em **Authentication → Users** (MFA) e ele cadastra um
  novo no próximo login.

## Preparar a W3 em produção (catálogo)

Nenhuma variável nova e nenhuma ação antes do merge. Depois do `migrate` ✅ e do `deploy` ✅:

1. Conferir (só leitura) as 5 migrations do catálogo em `dbmate.schema_migrations` e as tabelas `app.brand_partner`,
   `app.concept`, `app.concept_version`, `app.investor_authorization`, `app.edition` e `app.residence` com RLS ligada,
   políticas só para `luxtory_app` e **zero linhas**.
2. Entrar no Admin com o papel Admin e abrir **Catálogo** (`/admin/catalogo`): lista vazia, sem erro.
3. **Não criar registros de teste em Production** (D-W3-5): o catálogo é só de inserção e não há staging
   (ADR-0007). Os primeiros registros entram com dados reais da Luxtory.

## Preparar a W4 em produção (Discovery público)

Nenhuma ação antes do merge. **Não crie `PUBLIC_SITE`**: sem ela, as páginas públicas respondem 404 em Production
(portão de publicação, ADR-0014). Depois do `migrate` ✅ e do `deploy` ✅:

1. Conferir (só leitura) a migration `catalog_public_read`: `anon` membro de `luxtory_app` só com `SET`; `USAGE` em
   `app` para `anon`; grants por coluna da spec `catalog` §13.2; políticas `FOR SELECT TO anon` nas 4 tabelas; os dois
   predicados com `EXECUTE` só para `anon`.
2. **Data API continua desligada** e `app` fora dos Exposed schemas: `GET /rest/v1/concept?select=id` com
   `Accept-Profile: app` e a chave publicável responde `PGRST002` (ou recusa), nunca dados. Religar a Data API ou incluir
   `app` nos Exposed schemas é **proibido** — publicaria o catálogo público fora do portão.
3. `/`, `/como-funciona`, `/colecao` e `/colecao/<id>` → 404; `/entrar` e `/admin` com `Content-Security-Policy`
   contendo `nonce-` e sem erro de console.

**Go-live do site público** (depois da revisão jurídica `P-LX-03`, de D1 e da D5c): criar `PUBLIC_SITE=open` só em
Production e fazer um novo deploy.

## Preparar a Wave 4.1 em produção (mídia da Coleção)

Antes do deploy que habilitar capas reais ([ADR-0015](../adr/0015-midia-do-catalogo-metadados-e-storage.md)). Nenhum
valor de segredo entra em código, migration, log, issue ou artifact.

1. Supabase → Storage → **New bucket**, nome `catalog-media` (ou outro), **Public bucket desligado**. Não criar
   políticas de Storage para `anon` nem `authenticated`: só o servidor lê e grava, com a chave secreta.
2. Vercel → Environment Variables, **só Production**: `SUPABASE_SECRET_KEY` (Sensitive) e `MEDIA_BUCKET` = o nome do
   bucket. Nunca em Preview/Development, nunca com prefixo `NEXT_PUBLIC_`. Não criar `MEDIA_STORAGE` nem
   `MEDIA_LOCAL_DIR` na Vercel (o adaptador local é recusado quando `VERCEL_ENV` existe).
3. Deploy (CI). Conferir:
   - o bucket continua **privado** (Storage → bucket → sem "Public"); `GET https://<projeto>.supabase.co/storage/v1/object/public/<bucket>/…`
     responde erro, nunca o arquivo;
   - a única superfície pública de entrega é `GET /media/concept-covers/{id}/{largura}` do próprio domínio, e só para a
     capa aprovada de Concept público (o resto é 404);
   - no Admin, enviar uma capa de teste, aprovar, ver no site e retirar — a rota passa a 404 na próxima requisição.
4. **Falha segura sem as variáveis:** sem `SUPABASE_SECRET_KEY` ou `MEDIA_BUCKET`, o envio de capa e a rota da imagem
   ficam indisponíveis (`ConfigurationMissingError` → 503), sem gravar nada; o código nunca cria bucket nem muda a
   visibilidade dele. O resto da Coleção (cards com o quadro tipográfico) continua no ar.

## Preparar a SHP1 (Second Home Partners público)

**Revisão de lançamento aprovada em 2026-11-17 (catalog §20.6, D-SHP-14–16):** a página agora acolhe incorporadoras,
imobiliárias e corretores no mesmo formulário. Testar os três perfis no Preview: empreendimento/fase só para
incorporadora; cidade/região para intermediadores; empresa opcional do corretor. Conferir o perfil no e-mail de teste.
Não há variáveis novas. Perfil ausente ou campos de outro perfil são recusados, inclusive em payloads antigos.
Esta versão usa copy no presente para lançamento quando o Club estiver pronto, conforme instrução do fundador;
a preparação editorial não comprova prontidão operacional. Essa condição substitui a liberação editorial antecipada
do registro D-SHP-11 abaixo. O portão já aberto não impede publicação automática em merge: manter a revisão em Preview
até o lançamento, sem alterar variáveis ou infraestrutura para contornar a condição.

Contrato: spec `catalog` §20 (TECH-057 estendida, ADR-0028). O contato reaproveita a configuração da BP1 abaixo
(Resend, Upstash, remetente, origens, segredo, limites e timeouts), com namespace próprio
(`luxtory:second-home-partner-contact:<VERCEL_ENV>`). Só duas chaves são novas:

1. `SECOND_HOME_PARTNERS_CONTACT_TO` — caixa de teste no Preview; caixa corporativa da jornada em Production (pode ser a
   mesma da BP1). Sem ela, só o contato Second Home Partners recusa (503); a página e a BP1 seguem funcionando.
2. `SECOND_HOME_PARTNERS_SITE` — `open` em Production só com autorização expressa do fundador, depois da aprovação no
   Preview. A página é de prospecção (`D-SHP-11`): a revisão jurídica do contrato (`P-SHP-01`) precede a assinatura com
   incorporadoras e a definição operacional (`P-SHP-02`) precede a prestação dos serviços, sem bloquear a publicação.

Merge e ativação são etapas separadas, cada uma com autorização própria do fundador. **Merge:** a CI de `main` roda
inteira, inclusive `migrate` e `deploy`; sem `SECOND_HOME_PARTNERS_SITE` em Production, página e endpoint seguem em 404.

**Refazer só o deploy.** Production recebe deploy prebuilt só pela CI (`vercel pull` → `vercel build` → `vercel deploy
--prebuilt`); o Redeploy do painel da Vercel não funciona neste projeto. Variável alterada só vale num deployment novo:

1. Conferir antes:
   - SHA de `main`: `git ls-remote origin refs/heads/main`;
   - última execução do workflow `ci` em `main`: `gh run list --workflow ci --branch main --event push --limit 1 --json
     databaseId,headSha,status,conclusion,createdAt` — mesmo SHA, `completed`/`success` e criada há menos de 30 dias
     (limite do GitHub para reexecutar). Sem `--workflow ci`, a lista traz também as execuções do Dependabot;
   - commit publicado: o deployment de produção atual na Vercel aponta para o mesmo SHA;
   - nenhuma execução em andamento ou na fila em `main` (`gh run list --branch main --status in_progress` e
     `--status queued` vazios): o grupo de concorrência `production` troca um job pendente por outro.
2. Reexecutar só o job `deploy` dessa execução:
   `gh run view <id> --json jobs --jq '.jobs[] | select(.name=="deploy") | .databaseId'` e depois
   `gh run rerun <id> --job <id do job deploy>` (ou "Re-run job" no `deploy`, na interface). O GitHub reexecuta o job
   escolhido e os que dependem dele; o `deploy` não tem dependentes e depende só do `migrate`, que mantém o resultado da
   execução original (assim foi nas reexecuções só do `deploy` das execuções #33, #35 e #101 do `ci`). A reexecução usa
   o mesmo commit, e o `vercel pull` lê as variáveis atuais.
3. Esperar o `deploy` ✅ (cerca de 2 min) e conferir, sem presumir, os jobs que rodaram de fato na nova tentativa
   (`<n>` = `gh api repos/Luxtory/Branded-Second-Home/actions/runs/<id> --jq .run_attempt`):
   `gh api repos/Luxtory/Branded-Second-Home/actions/runs/<id>/attempts/<n>/jobs --jq '.jobs[]|[.name,.started_at]|@tsv'`
   — só o `deploy` com início novo; os demais mantêm o horário da tentativa anterior. Se outro job tiver rodado, pare e
   avalie antes do smoke. Conferir também na Vercel um deployment de produção novo, do mesmo SHA.

Se a execução não for do SHA atual de `main` ou tiver falhado, não reexecute nada: o deploy de uma execução antiga
republicaria código desatualizado. Passados 30 dias, o GitHub não permite reexecutar. Nesses casos, com o workflow atual
(sem disparo manual), o deploy depende de um novo push em `main`, ou seja, um novo merge com a CI inteira. É uma
limitação deste workflow, não uma regra: um procedimento manual independente e seguro pode ser criado depois, se for
necessário.

**Ativação** (autorização específica do fundador):

1. Em Production: `SECOND_HOME_PARTNERS_CONTACT_TO` (caixa corporativa) e `SECOND_HOME_PARTNERS_SITE=open`.
2. Refazer só o deploy (acima).
3. Smoke em Production: `/second-home-partner` 200 com título, descrição, canonical e cabeçalhos de segurança;
   `POST /v1/second-home-partner-contacts` com JSON inválido e o `Origin` do site → 400 (passa pelo limitador sem
   enviar) e com origem alheia → 403; um envio sintético → 202 e o e-mail recebido na caixa; Brand Partners
   (`/brand-partner` 200, a mesma sonda inválida no contato dela → 400) e B2C (Home 200) inalterados; logs sem erro.

**Rollback:** `SECOND_HOME_PARTNERS_SITE=closed` e refazer só o deploy (acima); conferir 404 em `/second-home-partner` e
no endpoint, com Brand Partners e B2C inalterados. Não é instantâneo: vale a partir do deployment novo. As chaves
`BRAND_PARTNERS_*` compartilhadas não podem ser removidas enquanto a página existir.

## Preparar a BP1 (Brand Partners público)

Contrato: spec `catalog` §14 (TECH-057). Nenhum valor de segredo entra em código, issue, PR, log ou chat — o fundador
configura direto na Vercel. **Sem a configuração, o envio falha fechado (503) em qualquer ambiente**; nada é simulado.

**Preview (revisão antes do go-live)** — exceção da BP1 à regra "segredos só em Production" (spec `catalog` §14.6):
credenciais e caixa **de teste**, nunca as de Production.

1. Resend: domínio/remetente verificado e uma chave de API própria do Preview (permissão só de envio).
2. Upstash: um banco Redis próprio do Preview (não o de Production).
3. Vercel → Environment Variables, **só Preview**: `RESEND_API_KEY` (Sensitive), `BRAND_PARTNERS_CONTACT_FROM`,
   `BRAND_PARTNERS_CONTACT_TO` (caixa de teste), `UPSTASH_REDIS_REST_URL` e `UPSTASH_REDIS_REST_TOKEN` (Sensitive),
   `BRAND_PARTNERS_CONTACT_HMAC_SECRET` (Sensitive, ≥ 32 caracteres aleatórios), `BRAND_PARTNERS_ALLOWED_ORIGINS` (a URL
   estável do branch na Vercel, `https://…`, sem barra final) e os seis limites/prazos abaixo. Nunca criar
   `BRAND_PARTNERS_CONTACT_MODE` na Vercel (o adaptador determinístico é recusado lá).
4. Redeploy do Preview e smoke com dados sintéticos: o e-mail chega à caixa de teste; repetir o mesmo envio (retry)
   não duplica; origem estranha → 403.

**Valores de operação (TECH-001)** — definidos pela operação antes do go-live; o código não tem default:

| Chave | Valor | Efeito |
|---|---|---|
| `BRAND_PARTNERS_CONTACT_NETWORK_LIMIT` / `…_NETWORK_WINDOW_SECONDS` | a definir | tentativas por origem de rede na janela; excedido → 429 com `Retry-After` |
| `BRAND_PARTNERS_CONTACT_GLOBAL_LIMIT` / `…_GLOBAL_WINDOW_SECONDS` | a definir | tentativas totais da superfície na janela |
| `BRAND_PARTNERS_CONTACT_SEND_TIMEOUT_MS` | a definir | prazo do Resend; timeout → 503 "envio não confirmado" (pode ter sido aceito; o retry usa a mesma chave) |
| `BRAND_PARTNERS_CONTACT_LIMITER_TIMEOUT_MS` | a definir | prazo do Upstash; sem resposta → 503 (falha fechada) |
| TTL das chaves no Redis | derivado da janela | o script da janela deslizante expira cada chave (`PEXPIRE`) em ~2 × janela + 1 s |

**Janela de idempotência do Resend:** 24 h por chave (documentação do Resend). Dentro dela, o retry da mesma
tentativa (mesma `Idempotency-Key` e mesmo conteúdo) devolve o aceite original sem novo envio; a mesma chave com outro
conteúdo é recusada (`409 invalid_idempotent_request` → `ERR_IDEMPOTENCY_CONFLICT`); chave em uso por outro request
(`409 concurrent_idempotent_requests`), limitação (429) e erros do provedor → 503. Fora da janela não há retry
automático nem garantia de deduplicação; a chave no provedor é `luxtory:brand-partner-contact:<VERCEL_ENV>:<uuid>`.

**Go-live em Production** (depois de copy/visual aprovados, `P-LX-03`, acesso/retenção/privacidade validados):

1. Production: as mesmas variáveis com a caixa corporativa, chave e banco Upstash de Production e
   `BRAND_PARTNERS_ALLOWED_ORIGINS` com o(s) domínio(s) públicos.
2. `BRAND_PARTNERS_SITE=open` só em Production; deploy pela CI.
3. Smoke controlado com dados sintéticos recebidos na caixa corporativa; conferir `/brand-partner` e
   `/brand-partner/como-funciona` com `Content-Security-Policy` com `nonce-` e indexáveis (`robots` sem `noindex`).

### Checklist de go-live da BP1.1 (preparado em 2026-10-12, não aplicado)

Executado pelo fundador na Vercel, com orientação; nada aqui foi configurado. **Antes:** `P-LX-03` concluída (temas
A–D de [`revisao-juridica-brand-partners.md`](../specs/communication/revisao-juridica-brand-partners.md)), as
verificações de pré-go-live J-34 (direitos das fotografias provisórias ou substituição) e J-35 (aviso de privacidade
do formulário, se exigido), autorização de merge do PR da BP1.1 e, **separada**, autorização para abrir o portão.
Atendidos em 2026-10-13 por decisão do fundador (`D-BP-24`): `P-LX-03` com o risco residual aceito, J-34 e J-35;
acesso e retenção da caixa de `BRAND_PARTNERS_CONTACT_TO` (12 meses após o último contato para leads sem relação
comercial ativa) em [`revisao-juridica-brand-partners.md`](../specs/communication/revisao-juridica-brand-partners.md) §6. O
aceite visual final foi dado em 2026-10-12; o do refinamento pós-merge (`D-BP-20` a `D-BP-23`), em 2026-10-13, sobre
`10c2816`.
Nunca criar `BRAND_PARTNERS_CONTACT_MODE` na Vercel; não tocar em variáveis fora desta lista.

1. **Merge** (autorização própria): a CI publica em Production com o portão fechado — `/brand-partner` e
   `/brand-partner/como-funciona` seguem 404, assim como `POST /v1/brand-partner-contacts`.
2. **Variáveis de Production** (Vercel → Settings → Environment Variables, só o ambiente Production; o código valida o
   formato e, sem uma delas, o envio falha fechado com 503 `stage: configuration`):

   | Variável | Formato validado | Sensitive |
   |---|---|---|
   | `RESEND_API_KEY` | `re_…`; chave própria de Production, só permissão de envio | sim |
   | `BRAND_PARTNERS_CONTACT_FROM` | `e-mail` ou `Nome <e-mail>`, num domínio verificado no Resend (SPF/DKIM, como `luxtory.club`) | não |
   | `BRAND_PARTNERS_CONTACT_TO` | um e-mail: a caixa corporativa que recebe as mensagens | não |
   | `UPSTASH_REDIS_REST_URL` | `https://…` do banco de Production (não o do Preview) | não |
   | `UPSTASH_REDIS_REST_TOKEN` | ≥ 20 caracteres sem espaço | sim |
   | `BRAND_PARTNERS_CONTACT_HMAC_SECRET` | ≥ 32 caracteres aleatórios (ex.: `openssl rand -base64 48`), exclusivo | sim |
   | `BRAND_PARTNERS_ALLOWED_ORIGINS` | origens exatas separadas por vírgula, `https://host` sem barra final: cada domínio público que serve o site (Vercel → Domains) | não |
   | os seis limites e prazos abaixo | inteiros positivos | não |

   **Limites e prazos — proposta para decisão da operação (TECH-001: o código não tem default):**

   | Chave | Proposta | Racional |
   |---|---|---|
   | `BRAND_PARTNERS_CONTACT_NETWORK_LIMIT` / `…_NETWORK_WINDOW_SECONDS` | 5 / 600 | um envio legítimo + retries por origem em 10 min |
   | `BRAND_PARTNERS_CONTACT_GLOBAL_LIMIT` / `…_GLOBAL_WINDOW_SECONDS` | 60 / 3600 | volume B2B baixo; protege a cota do Resend |
   | `BRAND_PARTNERS_CONTACT_SEND_TIMEOUT_MS` | 8000 | folga sobre a latência do Resend, abaixo do limite da função |
   | `BRAND_PARTNERS_CONTACT_LIMITER_TIMEOUT_MS` | 1500 | Upstash REST na mesma região; sem resposta → 503 |

3. **Abrir o portão** (autorização própria): `BRAND_PARTNERS_SITE=open` só em Production e redeploy pela CI.
4. **Smoke em Production, logo depois:**
   - `/brand-partner` e `/brand-partner/como-funciona` → 200, `Content-Security-Policy` com `nonce-`, `robots` sem
     `noindex`, `canonical` próprio; M1–M5 carregam e o header leva só a destinos Brand Partners;
   - um envio com dados sintéticos (nome e marca de teste, e-mail da própria operação) → 202, "Envio confirmado" e a
     mensagem "Brand Partners — mensagem pelo site" chega à caixa corporativa;
   - o mesmo envio repetido (retry) não duplica a mensagem; `POST` com `Origin` de outro domínio → 403;
   - logs: uma linha `brand partner contact` por request, sem campos do formulário, IP ou chave;
   - o B2C (`/`, `/como-funciona`) continua igual, sem link para Brand Partners.
5. **Rollback:** `BRAND_PARTNERS_SITE=closed` (ou remover a variável) e redeploy — páginas e endpoint voltam a 404 sem
   mudar código; as credenciais podem ficar.

**Logs:** uma linha `brand partner contact` por request com `stage`, `status`, `duration_ms` e `reason` (chaves de
configuração ausentes, motivo do provedor ou do limitador) — nunca campos, corpo, IP, chave ou resposta do provedor.
503 com `stage: configuration` nomeia as chaves a corrigir.

## Preparar a W5 em produção (interesse)

Registro público de interesse (`POST /v1/interests`, spec [`ownership`](../specs/ownership.md) §5, ADR-0017) e visão
agrupada em `/admin/interesses`. **Nada aqui foi configurado**: cada passo é decisão e ação do fundador, depois do
checkpoint final da W5. O merge publica o endpoint **fechado** em Production (`INTEREST_WRITES` ausente → `404`); as
migrations `public_idempotency_key` e `interest` são aplicadas pelo job `migrate`.

**Pré-requisitos antes de abrir a coleta produtiva:**

1. **D2** (plano do Supabase com backup diário e sem pausa) resolvida — interesse é dado real de demanda. Enquanto
   isso, a coleta produtiva fica fechada (decisão do fundador de 2026-10-19).
2. **Variáveis de Production** (Vercel → Settings → Environment Variables, só Production; o código valida o formato e,
   sem uma delas, a escrita falha fechada com `503`, nomeando só a chave no log):

   | Variável | Formato validado | Sensitive |
   |---|---|---|
   | `INTEREST_NETWORK_LIMIT` / `INTEREST_NETWORK_WINDOW_SECONDS` | inteiros positivos (tentativas por origem de rede por janela, em segundos) | não |
   | `INTEREST_GLOBAL_LIMIT` / `INTEREST_GLOBAL_WINDOW_SECONDS` | inteiros positivos (tentativas totais por janela) | não |
   | `INTEREST_LIMITER_TIMEOUT_MS` | inteiro positivo (prazo do Upstash; sem resposta → `503`) | não |

   Reaproveitadas, já existentes desde a BP1: `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` (banco de
   Production) e `BRAND_PARTNERS_CONTACT_HMAC_SECRET` (o interesse usa domínio próprio no HMAC; nenhum segredo novo).
   Os valores dos limites são decisão da operação (TECH-001: o código não tem default). Nunca criar
   `INTEREST_LIMITER_MODE` na Vercel.
3. **Abrir** (autorização própria do fundador): `INTEREST_WRITES=open` só em Production e redeploy pela CI. Exige o site
   público aberto (`PUBLIC_SITE=open`).
4. **Smoke em Production, logo depois** (dados sintéticos identificáveis, depois tratados como teste): `POST
   /v1/interests` numa Home Edition publicada → `201`; a mesma chave → `201` com `idempotency-replayed: true`; Home
   Edition em preparação ou fora do público → `404`; `/admin/interesses` mostra o agrupamento; logs sem campos, IP ou
   chave. (Desde a W4.2, o interesse parte da Home Edition — spec `ownership` §13.)

**Fechar de novo**: `INTEREST_WRITES=closed` e redeploy — o endpoint volta a `404` sem perder registros.

## Preparar a W6 em produção (solicitação de conversa na Home Edition)

Formulário "Solicitar uma conversa" na página da Home Edition, contato e pré-qualificação (spec
[`ownership`](../specs/ownership.md) §14, ADR-0018) e drill-down em `/admin/interesses`. **Nada aqui foi
configurado**: cada passo é decisão e ação do fundador, depois do checkpoint final da W6. O merge publica tudo
**fechado** em Production (`INTEREST_WRITES` ausente e Aviso de Privacidade `pending` → `404` e nenhuma seção de
formulário); as migrations de esquema do hash, contato e pré-qualificação são aplicadas pelo job `migrate`.

**Gates antes de abrir a coleta (spec `ownership` §14.12), todos obrigatórios:**

1. Validação jurídica da base legal proposta e Aviso de Privacidade final entregue pela Luxtory, marcado `approved`
   por commit revisado (o software verifica só a estrutura).
2. Canal de direitos do titular e procedimento operacional de retenção e eliminação (quem executa, fundamento,
   verificação de identidade, auditoria, backups, conservação legal). Nunca `DELETE` manual não auditado.
3. D2 resolvida e reavaliação formal da D3 ([ADR-0007](../adr/0007-ambientes-pre-lancamento-sem-staging.md)).
4. Os pré-requisitos da W5 (seção acima) e, além deles, os segredos próprios da W6 (Vercel → só Production,
   **Sensitive**; valores gerados por um gerador de segredos, ≥ 32 caracteres, nunca reaproveitados):

   | Variável | Uso |
   |---|---|
   | `INTEREST_REQUEST_HMAC_SECRET` | HMAC do hash de idempotência (`hash_key_id = v1`) — não trocar sem rotação planejada |
   | `INTEREST_CONTEXT_HMAC_SECRET` | assinatura do contexto de apresentação da Home Edition |

5. **Abrir** (autorização própria do fundador): `INTEREST_WRITES=open` só em Production e redeploy pela CI.
6. **Smoke em Production, logo depois** (dados sintéticos identificáveis, depois tratados pelo procedimento do item 2):
   a seção aparece numa Home Edition publicada; envio Owner com média apresentada e Co-Owner → sucesso "Recebemos sua
   solicitação de conversa."; a mesma tentativa → replay; `/admin/interesses` → Home Edition → interesse → contato e
   pré-qualificação; logs sem contato, pré-qualificação, IP ou chave.

**Fechar de novo**: `INTEREST_WRITES=closed` e redeploy — a seção some e o endpoint volta a `404` sem perder
registros.

## Preparar a W7 em produção (Titulares: party cifrada, delegação e Área do Titular)

Spec [`identity`](../specs/identity.md) §13, [ADR-0020](../adr/0020-party-cifrada-e-delegacao.md), STRIDE
[`titular-pii`](../security/threats/titular-pii.md). **Nada aqui foi configurado**: nenhuma party real, nenhum convite
real e nenhum segredo novo antes do checkpoint final do fundador. Sem os anéis `PII_*`, as telas de "Pessoas e empresas"
e da Área do Titular respondem "indisponível" e o cadastro de autorização de Investor responde `503` (fechado para
falhas). Na interface, a `party` é sempre "pessoa ou empresa" (nunca "parte") e não é sinônimo de Titular.

1. **Antes do merge (só leitura):** `SELECT count(*) FROM app.authorization_grant` e
   `SELECT count(*) FROM app.investor_authorization` devem ser **0** (auditados em 2026-10-21). A FK do grant é criada
   validada e `investor_authorization.party_id` nasce `NOT NULL`: com linha antiga, o job `migrate` falha fechado sem
   reescrever nada. Confirme também, só por leitura, que a **Data API continua desligada e `app` fora dos Exposed
   schemas**: `GET /rest/v1/staff_role?select=id` com `Accept-Profile: app` e a chave publicável responde `PGRST002`
   (ou recusa), nunca dados (conferido em 2026-10-22). Se `app` estiver exposto: **NO-GO** — `authenticated` lê a cifra
   por coluna para a decifragem no servidor, e o navegador nunca pode recebê-la.
2. **Merge → `migrate` → `deploy`** pela CI. Migrations `20261021220001`…`20261021220006` (a 0002 instala a extensão
   `btree_gist` no schema `extensions`).
3. **Depois (só leitura):** 36 versões em `dbmate.schema_migrations`; `app.party`, `app.party_document_digest` e
   `app.party_delegation` vazias, com RLS; constraint `conflict_party_delegation_overlap`; `idempotency_record` com
   `request_hash_key_id`; `authenticated` com `SELECT` só nas colunas previstas (sem digests nem bases); constraint
   `authorization_grant_grantee_party_fk` com `convalidated = true` e sem o gatilho `authorization_grant_require_party`;
   `app.auth_account_by_email` e `app.auth_account_labels` executáveis só por `luxtory_app`. **Smoke da Data API depois
   do deploy:** `GET /rest/v1/party?select=id,document_ciphertext` e `GET /rest/v1/party_delegation?select=id` com
   `Accept-Profile: app` e a chave publicável → `PGRST002` ou recusa, nunca linhas nem `document_ciphertext`.
4. **Gates antes da primeira party real ou do primeiro convite real** (todos obrigatórios, decisão do fundador):
   - os quatro segredos `PII_*` criados conforme a tabela de [Segredos](#segredos) (registre só os **ids** das chaves;
     o valor não sai da Vercel);
   - template **Invite user** do Supabase Auth (Authentication → Emails → Templates) com o código `{{ .Token }}` e o
     link para `/titular/ativar` do site — sem documento, party ou outro dado; o prazo do código é o "Email OTP
     Expiration" do projeto;
   - reavaliação formal da D3 ([ADR-0007](../adr/0007-ambientes-pre-lancamento-sem-staging.md)) e base legal/aviso
     aplicáveis aos dados de Titulares;
   - autorização explícita do fundador para a primeira party e o primeiro convite.
5. **Primeiro uso real** (não há party de teste em Production): Admin → Pessoas e empresas → Cadastrar pessoa ou
   empresa → Convidar
   representante (o resumo mostra o e-mail completo e o documento mascarado) → o representante faz o primeiro acesso em
   `/titular/ativar` (conta nova) ou entra em `/titular/entrar` (conta existente) e ativa; confira na lista de
   representantes "Ativa" e, nos logs, nenhum documento, e-mail ou código.
6. **Revogar** uma delegação: Admin → Pessoas e empresas → a pessoa ou empresa → o representante → Revogar (com a base).
   Vale na próxima tela. Convite expirado: revogue a pendente e convide de novo (o Supabase reenvia o convite para conta
   não confirmada). Delegação com fim (`valid_until`) já passado não precisa de revogação: um novo convite para o mesmo
   representante entra direto, e a anterior fica no histórico.

## Preparar a W4.2 em produção (ontologia Home Concept → Home Edition → Second Home)

Spec [`catalog`](../specs/catalog.md) §17, [`ownership`](../specs/ownership.md) §13, ADR-0019; dependency map e
estratégia por objeto em [`w4-2-ontologia.md`](../plan/w4-2-ontologia.md). **Nada aqui foi aplicado**: Production
continua fechada para a W4.2 até a aprovação explícita do fundador depois do PR, da CI e da revisão. Nenhuma variável
nova.

1. **Antes do merge (só leitura):** contar as linhas de `app.concept_version` com atributo físico, `app.edition`,
   `app.edition_reference_value`, `app.concept_media_file` e `app.interest` sem Edition. As migrations da W4.2 têm
   precondições fail-closed: com dado inesperado, o job `migrate` aborta sem aplicar a migration (nada é descartado em
   silêncio).
2. **Merge → `migrate` → `deploy`** pela CI (nunca localmente). As 7 migrations `20261019210001`…`20261019210007`
   renomeiam por `ALTER … RENAME` e só recriam o que foi substituído (média projetada, mídia da Home Edition).
3. **Depois (só leitura):** as 7 versões em `dbmate.schema_migrations`; `app.home_concept`, `app.home_concept_version`,
   `app.home_edition`, `app.home_edition_projected_investment`, `app.home_edition_media`, `app.second_home` com RLS
   ligada e as mesmas contagens de antes; `/admin/catalogo` abre sem erro; o site público continua no estado do portão
   (`PUBLIC_SITE`).
4. **Não publicar Home Edition de teste em Production.** A primeira Home Edition real segue o ciclo do Admin:
   preparação → finalização → publicação.

## Preparar a W8 em produção (formalização e calendário civil)

Spec [`ownership`](../specs/ownership.md) §15, [`calendar`](../specs/calendar.md),
[ADR-0021](../adr/0021-formalizacao-calendario-civil-e-outbox.md). O PR funcional permanece em draft durante o
desenvolvimento. Merge só depois do checkpoint do fundador; nenhuma configuração ou formalização produtiva está
autorizada pela entrega da Wave.

1. **Manter fechado:** não criar `ACQUISITION_WRITES`, `PII_*`, party, convite ou identidade institucional real e não
   criar dados sintéticos em Production. Os gates da W7 e da coleta de interesse continuam independentes e fechados.
2. Depois de eventual merge autorizado, somente o pipeline aplica as seis migrations W8 (36 → 42) e publica o app.
   Conferir em leitura as versões, as quatro linhas imutáveis de `second_home_configuration`, RLS/privilégios e zero
   fatos nas novas relações. A carga das configurações é o único catálogo inserido pelas migrations.
3. `ACQUISITION_WRITES` ausente/`closed`/inválido mantém as quatro mutations novas indisponíveis. Request válido e
   autorizado recebe `503 ERR_UNAVAILABLE`; sessão/papel/MFA recusados conservam os erros de autenticação/autorização.
   O gate precede lookup/reserva da idempotência: inclusive uma chave antiga não devolve replay enquanto fechado.
   REST e Server Actions usam a mesma regra. Leituras e o cadastro anterior de Second Home permanecem independentes.
4. **Identidade institucional é um gate posterior**, sem variável de ambiente, busca por nome ou leitura do CNPJ.
   Após autorização específica do fundador e conclusão dos gates de identidade/dados reais da W7, o operador poderá
   referenciar uma `party` CNPJ existente pelo procedimento versionado e auditado:
   `SELECT app.register_luxtory_legal_identity('<party_id CNPJ>', '<referência da base>');`.
   A função é invoker e não tem execução para `luxtory_app`, `authenticated` ou `anon`. Não cria a party, não copia
   seu documento e não admite CPF. A referência singleton é imutável. Ausência na formalização Co-Owner resulta em
   `ERR_PARAMETER_MISSING`, sem efeito patrimonial.
5. Primeira formalização real exige autorização posterior, reavaliação D3 e os pré-requisitos operacionais aplicáveis.
   A data-base civil é definitiva no ato; alocação parcial e capacidade Luxtory são explícitas, sem proporcionalidade.
   Administração Co-Owner deve cobrir continuamente o período operacional, com extremo final realmente aberto; não
   presumir renovação. Registro posterior de início declara a mesma base e não abre reservas ou calendário.
6. `ownership.initial_draw_scheduled` sem consumer fica pendente, sem tentativa, recibo ou erro. Isso é esperado até a
   W9 registrar seu consumer. Não marcar entregue manualmente nem executar sorteio, selagem, custódia ou rotações.
7. **Rollback:** fechar o gate interrompe novas mutations sem desfazer fatos. Os `down` recusam descartar identidade,
   aquisição, alocação ou administração registradas e bloqueiam escritores antes da verificação. Com fatos, preservar
   o banco e preparar correção por migration nova; nunca desabilitar triggers ou apagar histórico. Retorno da aplicação
   e migrations seguem o pipeline, com decisão explícita do fundador.
   Com eventos pendentes, o retorno da aplicação precisa preservar o dispatcher consumer-aware do ADR-0021: a versão
   anterior da W1 marcava eventos sem consumidor como entregues. Fechar mutations não protege esses eventos de um
   dispatcher antigo; não reintroduzir essa política nem descartar o agendamento da W9.

### Operar a formalização no Admin depois de ativação autorizada

Este procedimento descreve o uso futuro. Não autoriza abrir o gate ou criar dados em Production nesta Wave.

1. No catálogo, abrir a Second Home e sua formalização. Conferir Home Edition, versão aprovada de Home Concept de
   origem e timezone. A localização concreta, a modalidade e a data-base civil são registradas na formalização.
2. Selecionar pessoas ou empresas já cadastradas em "Pessoas e empresas", pelo identificador e documento mascarado.
   Owner exige um adquirente; Co-Owner exige uma das quatro configurações, N adquirentes distintos e uma SPE CNPJ.
   A identidade institucional da Luxtory precisa estar previamente registrada; não é criada por esta tela.
3. Para primeiro exercício parcial Co-Owner, registrar as quantidades equivalentes por Ação e categoria e a
   capacidade Luxtory explicitamente definidas na estruturação. Selecionar essa versão de alocação na formalização.
   O servidor revalida as noites futuras; o registro não reserva datas, não cria Ação e não presume proporcionalidade.
4. Registrar a referência da base do ato e confirmar a formalização. Depois do sucesso, modalidade, configuração e
   data-base ficam somente leitura. Ação, titularidade e grants surgem juntos; uma recusa não deixa estrutura parcial.
5. Registrar as coberturas de administração com prestador, escopo, vigência civil e base explícitos. Um contrato sem
   termo precisa ser declarado como tal. Co-Owner exige cadeia profissional contínua com extremo aberto para iniciar
   a operação; cobertura apenas finita ou com lacuna é insuficiente. Substituições preservam o histórico e a cobertura.
6. Quando a Second Home tiver efetivamente iniciado, registrar esse fato com a mesma data-base formalizada. Se a data
   efetiva divergir, interromper e obter decisão de domínio; não recalcular ou corrigir grants. O ato não abre reservas
   nem calendário. Em erro transitório, conservar a chave e os dados da tentativa para verificar/repetir o mesmo ato.

## Preparar a W9 em produção (sorteio auditável)

Spec [`ownership`](../specs/ownership.md) §16, [ADR-0022](../adr/0022-sorteio-auditavel-e-elegibilidade-temporal-do-outbox.md),
[referência de verificação](../reference/sorteio-inicial.md). Merge só depois do checkpoint do fundador; a entrega não
autoriza sorteio, formalização ou configuração produtiva.

1. **Antes do merge (D4):** conferência agregada e somente leitura no Production, com igualdade exata dos tipos:
   `SELECT event_type, count(*) FILTER (WHERE delivered_at IS NULL) AS pending, count(*) AS total FROM app.outbox
   WHERE event_type IN ('ownership.initial_draw_scheduled', 'ownership.initial_draw_committed',
   'ownership.initial_draw_completed') GROUP BY event_type;` e `SELECT count(*) FROM app.acquisition;`. Esperado: sem
   linhas e `0`. Qualquer outro resultado: parar antes do merge.
2. **Manter fechado:** não criar `DRAW_*`, `ACQUISITION_WRITES`, `PII_*`, identidade institucional ou dados. Sem
   aquisição não há evento de sorteio; o consumidor registrado não executa nada. Se um evento de sorteio surgir sem os
   `DRAW_*`, ele fica pendente com `ConfigurationMissingError` (log por varredura), sem compromisso nem efeito.
3. Depois de eventual merge autorizado, somente o pipeline aplica as duas migrations W9 (42 → 44). Conferir em leitura
   `app.outbox.available_at` (nulo nas linhas anteriores), as cinco tabelas `initial_draw*` vazias, RLS e privilégios
   por coluna, e o log do job `outbox` (`delivered 0`, `failed 0`).
4. **Pré-requisito bloqueante da ativação** (spec `ownership` §16.3, T-910 HIGH): mitigação aprovada mergeada e testada
   (carimbo de COMMIT do servidor conferido na revelação) e `track_commit_timestamp` habilitado e conferido no Supabase
   (`supabase --experimental --project-ref <ref> postgres-config update --config track_commit_timestamp=true`; reinicia o
   banco; só com autorização e janela do fundador). Sem isso, não criar `DRAW_*`. Depois do reinício, conferir
   `SHOW track_commit_timestamp` = `on` com o papel da aplicação; desligado, o banco recusa compromissos e evidências do
   sorteio (ADR-0023). Restauração lógica ou migração de servidor não preserva os carimbos: com sorteio pendente sem
   evidência, não restaurar sem decisão do fundador.
   **Ativação futura** (junto com a das aquisições, por autorização do fundador): criar os três `DRAW_*` com os valores
   da tabela de operação. A primeira formalização Co-Owner agenda o sorteio; o compromisso é gravado no `after()` do
   command ou na varredura seguinte; a revelação é elegível depois de `t(R)` + 3 s e ocorre no próximo disparo do
   outbox (cron diário ou outro command). A evidência aparece no Admin (formalização) e na Área do Titular.
5. **Beacon fora do ar ou rodada inválida:** o evento de revelação fica pendente com `InitialDrawBeaconUnavailableError`
   ou `InitialDrawBeaconInvalidError`, um log por varredura, sem resultado parcial. Não marcar entregue, não refazer o
   sorteio e não trocar de beacon: compromisso e rodada são definitivos. Quicknet descontinuado exige decisão do
   fundador (sem caminho técnico previsto).
6. **Falha no COMMIT** (prazo de commit excedido, conexão encerrada por `transaction_timeout`) aparece como
   `outbox delivery failed` com `phase: commit`; a tentativa é registrada e a varredura segue. O compromisso perdido
   não deixa rastro além do log e é refeito com outra seed e outra rodada futura.
7. **Rollback:** os `down` recusam descartar sorteios ou eventos agendados. Com fatos, preservar o banco e corrigir por
   migration nova; nunca desabilitar gatilhos (`session_replication_role` é só do fixture do E2E descartável).

## Preparar a W10 em produção (custódia e selagem)

Spec [`calendar`](../specs/calendar.md) §5 e [`inventory`](../specs/inventory.md),
[ADR-0024](../adr/0024-custodia-selagem-e-fronteira-de-confianca.md). Merge só depois do checkpoint do fundador; a
entrega não abre gates nem cria configuração produtiva.

1. **Antes do merge:** conferência agregada e somente leitura no Production: `SELECT count(*) FROM app.acquisition;`.
   Esperado `0` (com `ACQUISITION_WRITES` fechado, não há o que selar).
2. Depois do merge autorizado, só o pipeline aplica as quatro migrations W10 (45 → 49). Conferir em leitura as três
   tabelas vazias, RLS habilitada, privilégios de `luxtory_app` (SELECT; INSERT só em `second_home_date` e
   `date_custody`) e nenhum privilégio de `authenticated`/`anon`. O cron `open_exercise` passa a rodar 1×/dia: sem
   aquisição, o log mostra `job completed` com `formalized 0`, `sealed 0`, `failed 0`. Não exige variável nova.
3. **Disparo manual** (recuperação depois de uma correção, sem esperar o cron): `read -rs CRON_SECRET` e
   `curl -s -H "Authorization: Bearer $CRON_SECRET" https://branded-second-home.vercel.app/api/jobs/open_exercise`.
   Idempotente: o que já está selado conta como `already_sealed`.
4. **Alerta `open_exercise_failure`.** O log estruturado `operational alert` traz o escopo (`item`: a execução terminou
   com itens falhos; `run`: a execução inteira falhou), o `correlation_id` e, por item, a Second Home, o exercício e o
   código. Corrigir a causa e disparar o job (passo 3) ou aguardar o cron. Item `ERR_UNAVAILABLE` = timeout de lock
   (transitório); `second_home_date_checkin_local` = regras de fuso divergentes entre Node e PostgreSQL (não selar à
   força; investigar o fuso da Second Home).
5. **Notificação de staff por e-mail — ativação só com autorização do fundador** (caixa de destino, remetente e se a
   chave do Resend é dedicada ou reaproveitada). Criar na Vercel (Production) `OPS_ALERT_RESEND_API_KEY` (Sensitive),
   `OPS_ALERT_EMAIL_FROM`, `OPS_ALERT_EMAIL_TO` e `OPS_ALERT_SEND_TIMEOUT_MS`, e refazer o deploy. Até lá, o alerta fica só
   no log, com `staff notification configuration unavailable` nomeando as chaves — recusa segura, nunca envio simulado.
6. **Ausência do cron** não gera alerta (o job não roda). Conferir periodicamente os logs do cron na Vercel até a
   reconciliação da W30 ou o Vercel Pro (D1).
7. **Rollback:** os `down` recusam descartar noites, custódias ou ocupações. Com fatos, preservar o banco e corrigir por
   migration nova; nunca desabilitar gatilhos.

## Rotacionar segredos

- `CRON_SECRET`: gere outro valor, atualize na Vercel (Production) e refaça o deploy (passo 6).
- Senha do `luxtory_app`: repita os passos 3, 5 e 6. A senha antiga deixa de valer quando o `ALTER ROLE` roda; até o
  novo deploy, o job `outbox` responde erro e os eventos esperam pendentes (nada se perde).

- `SUPABASE_SECRET_KEY`: crie uma chave secreta nova no Supabase, troque na Vercel (Production), refaça o deploy e só
  então revogue a antiga.
- `PII_ENCRYPTION_KEYRING` (W7, ADR-0020): **acrescente** a chave nova ao anel (`idAntigo:…,idNovo:…`), troque
  `PII_ENCRYPTION_ACTIVE_KEY_ID` para o id novo e refaça o deploy. Valores antigos continuam legíveis. **Nunca remova**
  uma chave enquanto `SELECT document_key_id, count(*) FROM app.party GROUP BY 1` mostrar linhas com ela (a
  recifragem auditada que permite retirá-la ainda não existe).
- `PII_HMAC_KEYRING` (W7, ADR-0020 §2) — **protocolo em fases**, um deploy por fase: (1) **acrescente** a chave nova ao
  anel mantendo `PII_HMAC_ACTIVE_KEY_ID`; (2) troque `PII_HMAC_ACTIVE_KEY_ID` para a nova; (3) só retire a antiga
  **depois** que toda party tiver digest na chave que fica (`SELECT count(DISTINCT party_id) FROM app.party` igual a
  `SELECT count(*) FROM app.party_document_digest WHERE hmac_key_id = '<nova>'`) — a reindexação auditada que preenche
  os digests antigos ainda não existe, então, por ora, a chave antiga **fica** no anel. Pular fase (ex.: trocar `h1` por
  `h2` de uma vez) quebra o invariante "um CPF/CNPJ → uma party" entre versões que rodam juntas e invalida replays de
  idempotência gravados com a chave antiga (falham fechados).
- `RESEND_API_KEY` e `UPSTASH_REDIS_REST_TOKEN` (BP1): crie a credencial nova, troque na Vercel (no ambiente certo),
  refaça o deploy e só então revogue a antiga. `BRAND_PARTNERS_CONTACT_HMAC_SECRET`: trocar só reinicia as contagens
  do limitador (chaves novas no Redis; as antigas expiram sozinhas).

## Quando algo falha

- `migrate` vermelho em `main`: o `deploy` não roda e produção continua na versão anterior. Corrija a causa com uma
  nova migration ou um novo commit; nunca aplique SQL de schema pelo console, MCP ou máquina local (ADR-0006).
- Eventos com `attempts` crescendo em `app.outbox`: um consumidor falha; `last_error` guarda só o nome do erro, e o
  log `outbox delivery failed` identifica evento e consumidor. O domínio não é desfeito (TECH-091).
- `/entrar` ou `/admin` em Production dizem "O acesso não está disponível neste ambiente": o log `auth unavailable`
  traz as chaves (`keys`) — variável de Auth ausente ou fora do formato (ex.: a chave `anon` legada no lugar da
  `sb_publishable_…`). Corrija na Vercel (Production) e refaça o deploy pela CI (passo 6 da W1).
- Contato Brand Partners ou Second Home Partners com 503 e log `stage=limiter`, `reason=backend`: o cliente Upstash
  falhou — por exemplo, a base foi excluída por inatividade (no plano gratuito, 14 dias sem uso segundo o painel da
  conta, em 2026-11-13) ou as credenciais não conferem. O limitador continua recusando (nunca deixa passar). Recrie ou
  restaure a base, troque `UPSTASH_REDIS_REST_URL` e `UPSTASH_REDIS_REST_TOKEN` em Production, refaça só o deploy (SHP1)
  e sonde: JSON inválido com o `Origin` do site → 400. O plano pago por uso reduz o risco de exclusão por inatividade,
  mas não é garantia absoluta contra desativação ou indisponibilidade; cadastrar um meio de pagamento converte os
  recursos gratuitos da conta para planos pagos.
- `command retries exhausted` nos logs: contenção de locks acima do `COMMAND_LOCK_TIMEOUT_MS` em
  `COMMAND_MAX_ATTEMPTS` tentativas; o cliente pode repetir com a mesma `Idempotency-Key`.

## Preparar a W11 em produção (Direito de Uso, janelas e rotações)

Spec [`calendar`](../specs/calendar.md) §6, [ADR-0025](../adr/0025-direito-de-uso-ledger-rotacao-derivada-e-fronteira.md).
Merge só depois do checkpoint do fundador; a entrega não abre gates nem cria configuração produtiva.

1. **Antes do merge:** conferência agregada e somente leitura no Production: `SELECT count(*) FROM app.acquisition;` e
   `SELECT count(*) FROM app.second_home_date;`. Esperado `0` e `0` — a migration de saldo falha fechada se houver
   exercício Co-Owner posterior ao primeiro selado sem concessões.
2. Depois do merge autorizado, só o pipeline aplica as três migrations W11 (49 → 52). Conferir em leitura: ledger só com
   concessões da formalização (nenhuma), `use_right_balance` vazia com RLS, `luxtory_app` só com SELECT nela, sem
   EXECUTE em `app.use_right_balance_apply()`, e nenhum privilégio novo de `authenticated`/`anon`. O cron
   `close_exercise` passa a rodar 1×/dia: sem saldo, o log mostra `job completed` com `candidates 0`.
3. **Disparo manual** (recuperação, sem esperar o cron): `read -rs CRON_SECRET` e
   `curl -s -H "Authorization: Bearer $CRON_SECRET" https://branded-second-home.vercel.app/api/jobs/close_exercise`
   (ou `open_exercise`). Idempotentes: expiração já registrada não se repete; passo já feito conta como não aplicável.
4. **Leitura dos resultados.** `open_exercise`: `leap_day_granted` (29/02 concedido) e `leap_day_lapsed` (29/02 vencido
   antes de o sorteio terminar — sem concessão retroativa nem compensação; o log `open_exercise leap day lapsed` traz a
   Second Home e o exercício; tratar como sinal operacional de atraso do sorteio). O log só cobre o horizonte do job
   (exercício corrente e seguinte); para qualquer exercício, a fonte é a consulta somente leitura abaixo, derivada dos
   fatos. `close_exercise`: `closed`, `not_due`, `failed` e `deferred`; falha de item vai ao log
   `close_exercise item rejected|failed` com o código — não há alerta deste job no TECH-101. Falha geral (banco
   indisponível na consulta inicial) não grava nada: a rota responde 500 `ERR_INTERNAL` e o log
   `unhandled route error` traz o `correlation_id`; configuração ausente responde 503 com `job unavailable` e as chaves.
   Corrigir a causa e disparar o job (passo 3).

   29/02 da operação já vencido e nunca concedido, em qualquer exercício (somente leitura; mesma consulta do teste
   `tests/migrations/use-right.db.test.ts`):

   ```sql
   SELECT a.second_home_id, y.exercise_year,
          app.leap_day_beneficiary(a.second_home_id, y.exercise_year) AS stake_id
     FROM app.acquisition a
     JOIN app.second_home h ON h.id = a.second_home_id
    CROSS JOIN LATERAL generate_series(a.exercise_year,
            extract(year FROM now() AT TIME ZONE h.timezone)::int) AS y(exercise_year)
    WHERE a.modality = 'co_owner'
      AND app.is_leap_year(y.exercise_year)
      AND y.exercise_year >= app.first_leap_exercise(a.operation_start_date)
      AND now() >= app.use_right_effective_end('leap', y.exercise_year, h.timezone)
      AND NOT EXISTS (SELECT 1 FROM app.use_right_ledger l
                       WHERE l.second_home_id = a.second_home_id AND l.exercise_year = y.exercise_year
                         AND l.movement = 'grant' AND l.bucket = 'leap')
    ORDER BY y.exercise_year, a.second_home_id;
   ```

   `stake_id` nulo = sorteio ainda não revelado: o exercício venceu sem concessão, mas a consulta não identifica Ação
   alguma até a revelação.
5. **Pendências preservadas:** comprovar ao menos uma execução autenticada bem-sucedida do `open_exercise` antes da
   primeira aquisição real (W10); nenhuma ativação de `ACQUISITION_WRITES`, `DRAW_*`, `OPS_ALERT_*` ou reservas reais
   sem autorização do fundador — reservas reais só depois dos mecanismos da W13 (restrição operacional temporária de
   ativação, não regra canônica).
6. **Rollback:** os `down` recusam descartar movimentos além das concessões da formalização. Com fatos, preservar o banco
   e corrigir por migration nova; nunca desabilitar gatilhos.

## Preparar a W12 em produção (reserva de uso próprio)

Spec [`booking`](../specs/booking.md), [ADR-0026](../adr/0026-reserva-de-uso-proprio-autorizacao-no-banco-e-ativacao.md),
ameaças [`booking`](../security/threats/booking.md). Merge só depois do checkpoint do fundador; a W12 **não ativa**
reservas: a tabela `app.capability_activation` nasce vazia e, sem a linha `own_use_booking`, toda escrita de reserva é
recusada no banco (inclusive por SQL direto do papel da aplicação).

1. **Antes do merge:** conferência agregada e somente leitura no Production: `SELECT count(*) FROM app.date_occupancy;`.
   Esperado `0` — a migration falha fechada se houver ocupação anterior à reserva.
2. Depois do merge autorizado, só o pipeline aplica as três migrations W12 (52 → 55). Falha parcial: cada migration é
   uma transação do `dbmate`, então a que falhou não deixa nada; as anteriores ficam aplicadas, o `deploy` não roda e a
   aplicação anterior segue no ar (não usa objetos W12). Sem rollback automático, DDL manual nem break-glass: conferir
   em leitura (log do `migrate`, versões aplicadas) e corrigir por PR — migration nova ou correção das ainda não
   aplicadas — com autorização do fundador. Conferir em leitura:
   `SELECT count(*) FROM app.capability_activation;` = `0`; `luxtory_app` com SELECT (sem escrita) na ativação, SELECT e
   INSERT em `app.booking`, UPDATE só em `closed_at`/`closed_by_operation` de `app.date_custody` e INSERT em
   `app.date_occupancy`; `authenticated` só com SELECT por coluna nas leituras do Titular.
3. **Ativação (não autorizada na W12).** Só depois de a W13 estar em Production e de autorização específica do fundador:
   PR com **uma** migration que confere a pré-condição da W13 (falha fechada) e insere
   `INSERT INTO app.capability_activation VALUES ('own_use_booking', now(), '<referência da autorização>')`, com `down`
   que desativa (passo 4). Aplicada só pela CI (ADR-0006 item 4).
4. **Desativação (padrão).** PR com migration de desativação, aplicada pela CI depois de autorização do fundador:

   ```sql
   SET lock_timeout = '10s';
   LOCK TABLE app.capability_activation IN ACCESS EXCLUSIVE MODE;
   DELETE FROM app.capability_activation WHERE capability = 'own_use_booking';
   ```

   O `LOCK` espera as reservas em curso (que seguram a tabela em modo compartilhado) e barra as novas; depois do COMMIT,
   toda escrita de reserva é recusada. A leitura do Titular continua (RLS): calendário e prévia passam a mostrar o aviso
   de reservas fechadas, sem confirmação; o reenvio com a chave de uma reserva já confirmada segue devolvendo o replay
   (idempotência do executor). Se o
   `lock_timeout` vencer por sessão pendurada, encerrar as sessões do papel da aplicação (passo 5) e repetir.
5. **Break-glass — documentado, NÃO autorizado previamente.** Usar só com decisão expressa do fundador, específica do
   incidente, quando o caminho da CI não servir. O dono do schema executa no editor SQL do Supabase o bloco do passo 4
   (e, se preciso, `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = 'luxtory_app' AND state <> 'idle'`).
   Registro obrigatório: a exceção ao ADR-0006 item 4, o motivo, a linha do tempo, quem executou (papel), o SQL exato e
   as evidências (estado da tabela antes e depois, sessões encerradas, `dbmate status`). Reconciliação: migration espelho
   com o mesmo `DELETE` (idempotente) pela CI, e conferência de que banco e repositório batem (versões aplicadas e
   conteúdo da tabela). Credencial comprometida: desativar não basta — trocar a senha do `luxtory_app` (também sob
   decisão expressa).
6. **Leitura dos resultados.** A Server Action registra `own use booking not activated` (info) quando a ativação falta —
   funcionalidade fechada, não falha. Recusas funcionais seguem os códigos do TECH-056 (spec booking §3). Erros de
   vínculo (`booking_*`) só aparecem por bug ou escrita forjada: investigar.
7. **Rollback:** os `down` recusam descartar reservas ou uma decisão de ativação. Com fatos, preservar o banco e corrigir
   por migration nova; nunca desabilitar gatilhos.

## Preparar a W13 E4b em produção (telas do ciclo da reserva e solicitação de autorização)

Nada a ativar nesta etapa: as telas existem, mas os commands continuam fechados pela K2 (`own_use_lifecycle`) e pela
K1 (`own_use_booking`), e a tabela de ativação segue vazia (ADR-0027 §5). A solicitação de autorização independente
(`request_booking_authorization`) só fica disponível com os limites do G-E4-1 configurados; sem eles, é recusada com
`ERR_PARAMETER_MISSING` (falha fechada, só os nomes das chaves no log):

| Variável | Formato validado | Sensitive |
|---|---|---|
| `BOOKING_AUTHORIZATION_REQUEST_LIMIT` / `BOOKING_AUTHORIZATION_REQUEST_WINDOW_SECONDS` | inteiros positivos (solicitações por papel de staff por janela, em segundos) | não |
| `BOOKING_AUTHORIZATION_GLOBAL_LIMIT` / `BOOKING_AUTHORIZATION_GLOBAL_WINDOW_SECONDS` | inteiros positivos (solicitações totais por janela) | não |
| `BOOKING_AUTHORIZATION_LIMITER_TIMEOUT_MS` | inteiro positivo (prazo do Upstash; sem resposta → recusa) | não |

Reaproveitadas: `UPSTASH_REDIS_REST_URL` e `UPSTASH_REDIS_REST_TOKEN` (namespace próprio
`luxtory:booking-authorization-request:<ambiente>`; chave = SHA-256 do id do papel de staff, sem segredo novo). Os
valores são decisão da operação (TECH-001: o código não tem default). Nunca criar `BOOKING_AUTHORIZATION_LIMITER_MODE`
na Vercel. Configurar essas variáveis, o Environment do autorizador (E5) e a ativação são decisões futuras do fundador.
Workflow, programa e roteiro do aprovador (E5): [`autorizador-de-reservas.md`](autorizador-de-reservas.md).

## Preparar a W16 em produção (PRL e parâmetros econômicos)

Nada a ativar: a W16 não cria capability, e K1/K2/K3 continuam fechadas (ADR-0032 §10). As migrations
`admin_parameter_economic_keys` e `pricing_prl` só criam estrutura; o deploy não publica PRL nem parâmetro.

**Autorização (D4).** Nenhum PRL ou parâmetro econômico real é publicado em Production sem autorização operacional
específica do fundador, registrada fora do repositório. Os valores iniciais vêm das fontes canônicas citadas por ID —
multiplicador (`01` §20), validade dos Créditos (BR-191), percentual e mínimo do Luxchange Fee (`01` §24), prazo da
Request (PD-005), valor-base anual do Membership (BR-141) — e o PRL de cada noite, da tabela aprovada pela Luxtory
(P-5). Nunca copiar valores para o código, seed, migration, teste, PR ou commit (repositório público).

1. **Pré-condições (só leitura, SQL Editor):** quantidade de migrations e a última aplicada; `app.capability_activation`
   vazia; papéis ativos em `app.staff_role` (`admin` para publicar; `super_admin` para alterar PRL publicado — atribuição
   pelo procedimento de staff acima, com base registrada); noites seladas da Second Home em `app.second_home_date`.
2. **Parâmetros econômicos:** Admin com MFA, tela `/admin/parametros`, uma versão por chave, com a base (ex.: referência
   da ata) e o início (vazio = imediato). Conferir em seguida a versão vigente e o histórico na própria tela.
3. **PRL inicial:** Admin ou Super Admin com MFA, tela `/admin/prl/<Second Home>` (ou `POST /v1/admin/prl` com
   `Idempotency-Key`): período de noites seladas sem PRL + valor + base. Até 366 noites por publicação; noite fora do
   calendário selado ou já publicada recusa a publicação inteira.
4. **Alteração do PRL publicado:** só Super Admin (tela ou `POST /v1/admin/prl/changes`), com início presente ou futuro
   posterior ao último início de cada noite. Operações já formadas preservam a versão que as formou (BR-182).
5. **Correções:** nada é editado nem apagado. Parâmetro errado → nova versão; PRL errado → alteração pelo Super Admin
   (inclusive para um PRL inicial ainda não vigente).
6. **Rollback:** as migrations recusam o `down` quando já há histórico (PRL ou parâmetro econômico); reverter só o
   código, nunca o histórico.

## Preparar a W17 em produção (Créditos e Carteira)

Nada a ativar: a K4 `credits` entra só no CHECK de `app.capability_activation`, sem linha (ADR-0033 §8). Sem a linha,
o banco recusa toda escrita de lote ou movimento pelo papel da aplicação — nenhum Crédito é originado, reservado,
consumido ou expirado. As migrations `pricing_economic_snapshot` e `credits_ledger` só criam estrutura (68 no total).

1. **Pré-condições (só leitura, SQL Editor):** 68 migrations, a última `20261122120003`; `app.credit_lot` e
   `app.credit_entry` vazias; nenhuma linha `credits` em `app.capability_activation`;
   `SELECT * FROM app.credit_invariant_breaches()` sem linhas.
2. **Job `expire_credit_lots`:** cron diário (`vercel.json`, 03:07 UTC) com o mesmo segredo dos demais jobs. Sem lote
   vencido com saldo, conta zero itens; com a K4 fechada, nunca há lote.
3. **Carteira (`/titular/carteira`):** só leitura por RLS; a seção "Créditos Luxchange" da Área do Titular só aparece
   com lote visível — nenhuma Área muda enquanto a K4 estiver fechada.
4. **Ativação (fora desta wave):** migration própria com autorização expressa do fundador, junto com a W20 (primeira
   originadora), depois da política de backup (D2). Nunca inserir a linha pelo console.
5. **Correções:** o ledger é append-only; consumo indevido corrige-se por `reverse_credit` (Admin + base registrada),
   nunca por edição. **Rollback:** o `down` recusa com qualquer lote, movimento ou ativação; reverter só o código.

## Preparar a W18 em produção (políticas comerciais)

Nada a ativar: a migration `pricing_commercial_policy` só cria estrutura (69 no total) e nenhuma política é gravada
(ADR-0034 §8). Sem política vigente, todo compromisso de Luxchange Request, Luxchange Direct, Luxplus e locação externa
recusa com `ERR_POLICY_MISSING` — e esses mecanismos ainda não existem (W21–W25).

1. **Pré-condições (só leitura, SQL Editor):** 69 migrations, a última `20261122180001`; `app.commercial_policy` vazia;
   nenhuma capability nova em `app.capability_activation`.
2. **Publicar uma política (quando a Luxtory definir os valores — PD-009, `03` §16):** só com autorização expressa do
   fundador, pela tela `/admin/politicas` (Admin com MFA) ou por `POST /v1/admin/policies`, com a base registrada (ata
   ou deliberação). Nunca por console, migration ou seed. O formulário só aceita o esquema fechado v1: faixas de
   cancelamento terminando em 0 hora, no-show e exceção explícitos, percentuais de 0 a 100; a capacidade sempre volta à
   origem (BR-163). Revisar a prévia "como o Titular verá" antes de confirmar.
3. **Mudança:** nova versão com início presente ou futuro, nunca retroativa nem antes de um término explícito; versões
   não se alteram nem se apagam. Operações já formadas mantêm a política aceita (vínculo gravado a partir da W21).
4. **Rollback:** o `down` recusa com qualquer versão gravada; reverter só o código.

## Preparar a W20 em produção (depósito Luxchange)

Nada a ativar: a migration `luxchange_deposit` (71 no total) cria o snapshot por noite e as regras do depósito, e as
chaves K6 `luxchange_deposit` e K7 `luxchange_exchange` entram só no CHECK de `app.capability_activation`, sem linha
(ADR-0036 §7). Sem K6 e K4, o banco recusa toda cessão e todo lote; a rota `POST /v1/luxchange/deposits` responde 503 e
a tela mostra o depósito como ainda indisponível (consulta sem confirmação). Sem K7, o banco recusa originação por
aceite e Garantia/consumo/liberação de Request e Direct, mesmo com a K4 ligada.

1. **Pré-condições (só leitura, SQL Editor):** 71 migrations, a última `20261123211619`; `app.economic_snapshot_night`
   vazia; nenhuma custódia `luxchange_cession`; nenhuma linha `luxchange_deposit` nem `credits` em
   `app.capability_activation` (nem `luxchange_exchange`); `SELECT count(*) FROM app.luxchange_invariant_breaches()` = 0 e
   `app.credit_invariant_breaches()` = 0.
2. **Valores econômicos:** multiplicador de referência PRL × 10 (`01` §20) e validade de 24 meses (BR-191) só por
   `set_parameter` com autorização operacional do fundador; PRL das noites pelo procedimento da W16. Sem eles, o
   depósito recusa com `ERR_PARAMETER_MISSING`/`ERR_PRL_MISSING` (TECH-001).
3. **Ativação futura (fora da W20):** D2 (backup e restauração testados), PRL e parâmetros publicados, migration que
   insere `credits` e `luxchange_deposit` e autorização expressa do fundador. **Nunca inserir `luxchange_exchange` (K7)
   junto:** ela abre Request/Direct, cujo lastro no banco chega nas W21–W23 (STRIDE T-2012). Antes de qualquer ativação
   futura da K7, conferir que a migration da W21 já tirou retirada e recusa da trava (contrato no ADR-0036): desligar a
   K7 nunca pode prender Créditos em Garantia (`SELECT count(*) FROM app.credit_lot WHERE held > 0` deve poder chegar a
   zero só com encerramentos).
4. **Rollback:** o `down` recusa com snapshot por noite, transição `cession`, cessão de depósito ou a K6/K7 presente;
   reverter só o código.

## Preparar a W19 em produção (pagamentos, Fee e settlement)

Nada a ativar: a migration `billing_payments` só cria estrutura (70 no total) e a K5 `payments` entra só no CHECK de
`app.capability_activation`, sem linha (ADR-0035 §8). Sem a linha, o banco recusa todo pagamento, Fee, estorno,
settlement ou registro de webhook. Em Production não existe `PAYMENT_GATEWAY`: o webhook responde 404, `/admin/financeiro`
mostra "Cobrança: Desativada" e o job `reconciliation` (cron `53 3 * * *`) é no-op (`unconfigured`).

1. **Pré-condições (só leitura, SQL Editor):** 70 migrations, a última `20261123032330`; `app.payment`,
   `app.fee_charge`, `app.refund`, `app.settlement` e `app.webhook_inbox` vazias; nenhuma linha `payments` em
   `app.capability_activation`; `SELECT count(*) FROM app.billing_invariant_breaches()` = 0.
2. **Nunca em Production:** `PAYMENT_GATEWAY=fake` (invalida o ambiente) nem `PAYMENT_WEBHOOK_SECRET` de teste.
3. **Luxchange Fee:** referência comercial atual 12% do PRL total do período, mínimo R$ 120 por operação (`01` v10.8
   §24). Publicar `luxchange_fee_rate` (fração canônica) e `luxchange_fee_minimum` só pelo procedimento da W16, com
   autorização operacional específica do fundador.
4. **Ativação futura (fora da W19):** PSP contratado com adaptador próprio (TECH-081), política de backup (D2),
   `PAYMENT_OUTCOME_GRACE_SECONDS` definido, migration da K5 e autorização expressa do fundador. **Condição obrigatória para ativar a K5 (fundador, 2026-11-23):** validação confiável da aprovação pelo PSP real. Como o banco não fala com o PSP, um servidor comprometido com a credencial do `luxtory_app` poderia gravar `approved` sem aprovação real; antes da ativação, o adaptador do PSP contratado precisa confirmar cada aprovação na fonte do provedor (webhook autenticado pelo protocolo dele e/ou consulta servidor-a-servidor) e a conciliação precisa comparar todo `approved` com o provedor, alertando divergência. Nada disso é implementado na W19 (sem integração fictícia); é critério de aceite da wave que integrar o PSP.
5. **Alerta `payment_without_outcome`:** pagamento aprovado sem desfecho ou estorno falho; a conciliação já registra o
   estorno e tenta de novo a cada execução. Conferir no PSP antes de qualquer ação manual; nunca editar linhas.
6. **Rollback:** o `down` recusa com qualquer fato financeiro ou com a K5 presente; reverter só o código.

## Preparar a W21 em produção (Request Luxchange: envio)

Nada a ativar: a migration `luxchange_request` (72 no total) cria a Request, as noites, o complemento por datas, o
consentimento e as regras de encerramento; K4 `credits`, K5 `payments`, K6 `luxchange_deposit` e K7
`luxchange_exchange` seguem sem linha (ADR-0037 §10). Sem elas, a prévia e o envio respondem 503 e as telas mostram as
solicitações como ainda indisponíveis; retirada e encerramento nunca dependem de chave. O cron diário
`/api/jobs/expire_requests` (`37 3 * * *`) é a recuperação dos encerramentos; sem Request, não faz nada.

**Limite de taxa (TECH-100; STRIDE T-2111, T-2113).** A leitura da capacidade alheia (catálogo, calendário e prévia) e o
pagamento da Taxa e o envio (`send_request`, também chamado direto) só funcionam com os limites configurados; sem eles,
são recusados com `ERR_PARAMETER_MISSING` (falha fechada, só os nomes das chaves no log). A retirada nunca é limitada.

| Variável | Formato validado | Sensitive |
|---|---|---|
| `LUXCHANGE_REQUEST_READ_LIMIT` | inteiro positivo (leituras e prévias por usuário por janela) | não |
| `LUXCHANGE_REQUEST_SEND_LIMIT` | inteiro positivo (pagamentos da Taxa por usuário e envios por representação, por janela) | não |
| `LUXCHANGE_REQUEST_GLOBAL_LIMIT` / `LUXCHANGE_REQUEST_WINDOW_SECONDS` | inteiros positivos (total por janela em cada superfície; janela comum, em segundos) | não |
| `LUXCHANGE_REQUEST_LIMITER_TIMEOUT_MS` | inteiro positivo (prazo do Upstash; sem resposta → recusa) | não |

Reaproveitadas, sem alteração: `UPSTASH_REDIS_REST_URL` e `UPSTASH_REDIS_REST_TOKEN` (namespaces próprios
`luxtory:luxchange-request-read:<ambiente>` e `luxtory:luxchange-request-send:<ambiente>`; chave = SHA-256 de
`luxtory:<superfície>:<user_id>`, sem segredo novo). **Proposta para decisão do fundador** (TECH-001: o código não tem
default; nada configurado na W21): janela de 600 s; leitura 120 por usuário; envio 10 (cada tentativa de envio pela
tela consome dois: o pagamento e o envio); global 5.000 por superfície; timeout 1.500 ms — perfil de um membro
explorando algumas Second Homes e ajustando datas, bem abaixo dos limites das páginas públicas. Nunca criar `LUXCHANGE_REQUEST_LIMITER_MODE` na Vercel. Configurar essas variáveis é
pré-requisito da ativação, junto de D2, PSP validado, parâmetros (`luxchange_fee_rate`, `luxchange_fee_minimum`,
`request_deadline_hours`), política `luxchange_request` publicada e a W22.

**Taxa de intermediação (Luxchange Fee).** O cálculo é o do `01` §24: o maior entre `luxchange_fee_rate` × PRL total
das noites solicitadas (arredondado ao centavo, meio para cima) e `luxchange_fee_minimum` (centavos de real), lidos dos
parâmetros versionados no instante do envio — nada fixo no código (`luxchangeFee` no pricing; testes em
`tests/features/pricing/values.test.ts` e `tests/features/billing/fee.test.ts`). Não há mecanismo de benefício ou
desconto na W21. Para o Go-to-Market, a decisão comercial vigente corresponde a `luxchange_fee_rate` = `0.12` e
`luxchange_fee_minimum` = `12000` (R$ 120), publicados por `set_parameter` com autorização operacional do fundador
(TECH-030). Os testes usam de propósito valores fictícios — percentual 0,12 e mínimo de 9876 centavos (R$ 98,76, um
valor não redondo que expõe erros de arredondamento e formatação); por isso as capturas do E2E mostram R$ 98,76: com
PRL total de R$ 100,00, 12% (R$ 12,00) fica abaixo do mínimo de teste, e o mínimo prevalece.

1. **Pré-condições depois do merge (só leitura, SQL Editor):** 72 migrations, a última `20261125012516`;
   `app.luxchange_request` vazia; nenhuma linha `credits`, `payments`, `luxchange_deposit` nem `luxchange_exchange` em
   `app.capability_activation`; `SELECT count(*) FROM app.luxchange_invariant_breaches()` = 0 e
   `app.credit_invariant_breaches()` = 0.
2. **Latência dos encerramentos:** com evento relevante (Membership, reserva, cancelamento, exceção, depósito, novo
   envio), a Request que não pode mais ser aceita encerra logo depois da varredura do outbox; a expiração puramente
   temporal, sem nenhum evento, espera o cron diário — até cerca de 24 h para liberar a Garantia e iniciar o estorno. A
   tela nunca diz "devolvida" antes do PSP confirmar. Decisão do fundador antes do Go-to-Market (sem infraestrutura nova
   na W21).
3. **Gates de ativação (todos com autorização expressa do fundador; nenhum na W21):** variáveis do limitador acima;
   parâmetros versionados da Taxa e do prazo (`luxchange_fee_rate`, `luxchange_fee_minimum`, `request_deadline_hours`),
   com multiplicador e validade; política `luxchange_request` publicada; PSP real contratado e validado; D2 (backup e
   restauração testados); W22 (aceite e recusa); migration de ativação de K4–K7; decisão sobre a latência do item 2;
   resolução da dívida de acessibilidade do título (spec luxchange §13.11) antes de declarar conformidade plena.
4. **Rollback:** o `down` da migration 72 recusa com Request, política no snapshot ou a K7 presente; sem linhas, restaura
   exatamente a W20. Reverter só o código nos demais casos.

## Preparar a W22 em produção (Request Luxchange: aceite e recusa)

O checkpoint C4 valida a entrega técnica com as capabilities fechadas. O merge em `main` pode iniciar os jobs
`migrate` e `deploy` da CI. A decisão de publicar e a decisão de ativar a operação real exigem autorizações
expressas do fundador.

1. **Antes de uma publicação autorizada (só leitura).** Conferir o SHA aprovado do PR e os gates do C4. Na base da
   W21, conferir 72 migrations, última `20261125012516`, ausência de linhas K4–K7 em `app.capability_activation` e
   zero ocorrências em `app.luxchange_invariant_breaches()`, `app.credit_invariant_breaches()`,
   `app.booking_invariant_breaches()` e `app.billing_invariant_breaches()`. Registrar as contagens de Requests,
   reservas, lotes, cobranças e estornos para a comparação após a publicação fechada. Confirmar o procedimento
   de backup e recuperação previsto em D2 e registrar seu estado na decisão do fundador.
2. **Após a publicação fechada (só leitura).** Conferir o SHA em Production, 74 migrations, última
   `20261128024452`, K4–K7 ausentes e as mesmas contagens e invariantes. A migration 73
   (`20261126164050`) introduz os desfechos da W22, a reserva por canal e as conferências de completude. A 74
   decide a validade da Garantia no instante registrado no ledger. Com as chaves fechadas, o aceite permanece
   indisponível e o detentor autorizado pode recusar uma Request existente mesmo sem Membership ativa.
3. **Diagnóstico de desfecho.** Para aceite, correlacionar a operação, a reserva `luxchange_request`, os lotes das
   parties beneficiárias, o consumo e a apuração da Taxa. A aceitação encerra as concorrentes no mesmo commit.
   Para recusa ou encerramento pré-aceite, conferir liberação dos compromissos e da Garantia vigente, expiração do
   saldo liberado quando aplicável, reversão da Taxa e estado do estorno. `pending` significa devolução em
   processamento. Conferir `pending` e `failed` pelo procedimento de conciliação da W19. Usar a mesma
   `Idempotency-Key` se o resultado de um comando estiver incerto. Preservar o ledger no diagnóstico.
4. **Antes de ativar.** Cumprir os gates da W21: D2 com restauração testada, PSP real contratado com aprovação
   validada na fonte e conciliação W19, PRL e parâmetros versionados, política de Request publicada, limites
   Upstash verificados, latência de expiração decidida e migration de ativação autorizada. Registrar a decisão
   do fundador sobre operação enquanto o cancelamento pós-aceite depender da P-11. A ativação pertence a uma
   decisão operacional separada.
5. **Reversão.** Planejar e autorizar qualquer rollback separadamente. Observar a ordem 74 → 73. O `down` da 73
   bloqueia a reversão na presença de desfechos W22, reservas `luxchange_request`, transições de aceite ou recusa,
   ou K7 ativa. Se o banco bloquear o `down`, preservar os registros e tratar o incidente a partir do schema
   vigente.

## Preparar a W23 em produção (Luxchange Direct)

O checkpoint C4 valida a entrega técnica com as capabilities fechadas. O merge em `main` inicia os jobs `migrate` e
`deploy` da CI. A publicação fechada e a ativação da operação real exigem autorizações expressas e separadas do
fundador. Nada a ativar: a migration 75 (`20261129175502_luxchange_direct_integrity`) acrescenta o vínculo
`direct_intent` ao pagamento, o canal de reserva `luxchange_direct` com leitura RLS pela party, a completude do
`create_direct` e as invariantes do Direct. K4 `credits`, K5 `payments` e K7 `luxchange_exchange` seguem sem linha.

1. **Antes de uma publicação autorizada (só leitura).** Conferir o SHA aprovado do PR #114 e os cinco gates da CI
   nesse SHA. Na base da W22, conferir 74 migrations, última `20261128024452`, nenhuma linha em
   `app.capability_activation` e zero ocorrências em `app.luxchange_invariant_breaches()`,
   `app.credit_invariant_breaches()`, `app.booking_invariant_breaches()` e `app.billing_invariant_breaches()`.
   Registrar as contagens de pagamentos, reservas, Requests, lotes, lançamentos, snapshots, Fees e estornos para a
   comparação posterior. Registrar o estado de D2 na decisão do fundador.
2. **Após a publicação fechada (só leitura).** Conferir o SHA em Production e em `/v1/version`, `/v1/health`, 75
   migrations com a última `20261129175502`, nenhuma linha de capability, as mesmas contagens e as quatro invariantes
   em zero. Conferir também `SELECT count(*) FROM app.payment WHERE direct_intent IS NOT NULL` = 0 e nenhuma reserva
   com `channel = 'luxchange_direct'`. As rotas `POST /v1/luxchange/direct/preview`, `…/direct/fee-payment` e
   `/v1/luxchange/direct` recusam sem efeito: 403 de outra origem e 401 sem sessão. Com sessão, prévia e pagamento
   recusam antes do PSP, com 422 `ERR_PARAMETER_MISSING` enquanto os limites `LUXCHANGE_REQUEST_*` não existirem, ou
   503 `ERR_UNAVAILABLE` pelas chaves fechadas. A confirmação sem tentativa responde 404. A revisão em
   `/titular/luxchange/direct/revisao` mostra o aviso de indisponibilidade.
3. **Limites de taxa.** O Direct reutiliza a cota da Request (W21): superfície de leitura na prévia e de envio no
   pagamento da Taxa, com as mesmas variáveis `LUXCHANGE_REQUEST_*` e namespaces. Não há variável nova.
4. **Diagnóstico de desfecho.** Correlacionar a operação `create_direct`, a reserva `luxchange_direct` da party, as
   ocupações por noite, o snapshot, o consumo FEFO, a Fee, o settlement e o pagamento com `direct_intent`. Uma
   Request concorrente encerrada pelo Direct mostra, no mesmo commit, liberação da Garantia, reversão da Fee e a
   obrigação de estorno, executado no PSP depois do commit. Pagamento aprovado sem desfecho segue a conciliação da W19 após `PAYMENT_OUTCOME_GRACE_SECONDS`. Uma tentativa sem
   registro no PSP permanece `pending`, sem nova cobrança: a conciliação consulta a chave original. `pending` no
   estorno significa devolução em processamento. Usar a mesma `Idempotency-Key` se o resultado estiver incerto.
5. **Antes de ativar.** Cumprir os gates das W21 e W22, com D2 de restauração testada, PSP real contratado com
   aprovação validada na fonte e distinção entre ausência definitiva da cobrança e resposta atrasada. Exigir também
   PRL e parâmetros versionados, política `luxchange_direct` publicada, limites Upstash verificados, a decisão sobre
   a P-11 (cancelamento comercial) e uma migration de ativação autorizada.
6. **Reversão.** Planejar e autorizar qualquer rollback separadamente, na ordem 75 → 74. O `down` da 75 recusa com
   pagamento que tenha `direct_intent` (inclusive `pending` ou `failed`) ou com reserva `luxchange_direct`. Se o
   banco bloquear o `down`, preservar os registros e tratar o incidente a partir do schema vigente.

## Preparar a W24 em produção (Luxplus)

O checkpoint C4 valida a entrega técnica com as capabilities fechadas. O merge em `main` inicia os jobs `migrate` e
`deploy` da CI. A publicação fechada e a ativação da operação real exigem autorizações expressas e separadas do
fundador. Nada a ativar: a migration 76 (`20261203182031_luxplus_integrity`) acrescenta a capability K8 `luxplus` (sem
linha), a chave `luxplus_discount_rate` (sem valor publicado), a finalidade de pagamento `luxplus` com
`payment.luxplus_intent`, o vínculo `settlement.payment_id`, o canal de reserva `luxplus` com leitura RLS pela party, a
completude de `buy_luxplus` e as invariantes do Luxplus em `booking` e `billing`. K5 `payments` e K8 `luxplus` seguem
sem linha.

1. **Antes de uma publicação autorizada (só leitura).** Conferir o SHA aprovado do PR #116 e os cinco gates da CI
   nesse SHA. Na base da W23, conferir 75 migrations, última `20261129175502`, ausência da coluna
   `payment.luxplus_intent`, nenhuma linha em `app.capability_activation` e zero ocorrências em
   `app.luxchange_invariant_breaches()`, `app.credit_invariant_breaches()`, `app.booking_invariant_breaches()` e
   `app.billing_invariant_breaches()`. Registrar as contagens de pagamentos, estornos, settlements, reservas,
   ocupações, snapshots, parâmetros, Fees, Requests, lotes e lançamentos para a comparação posterior. Registrar o
   estado de D2 na decisão do fundador.
2. **Após a publicação fechada (só leitura).** Conferir o SHA em Production e em `/v1/version`, `/v1/health`, 76
   migrations com a última `20261203182031`, nenhuma linha de capability, nenhuma linha `luxplus_discount_rate` em
   `app.parameter`, as mesmas contagens e as quatro invariantes em zero. Conferir também
   `SELECT count(*) FROM app.payment WHERE luxplus_intent IS NOT NULL` = 0, nenhum settlement com `payment_id` e
   nenhuma reserva com `channel = 'luxplus'`. As rotas `POST /v1/luxplus/purchases/preview`, `…/payment` e
   `/v1/luxplus/purchases` recusam sem efeito: 403 de outra origem e 401 sem sessão. Com sessão, prévia e pagamento
   recusam antes do PSP, com 422 `ERR_PARAMETER_MISSING` enquanto os limites `LUXCHANGE_REQUEST_*` não existirem, ou
   503 `ERR_UNAVAILABLE` pelas chaves fechadas. A confirmação sem tentativa responde 404. A Área do Titular não mostra
   a seção Luxplus e `/titular/luxplus` mostra o aviso de indisponibilidade.
3. **Limites de taxa.** O Luxplus reutiliza os limites de requisição da Request (W21): superfície de leitura na prévia e de envio no
   pagamento, com as mesmas variáveis `LUXCHANGE_REQUEST_*` e namespaces, divididas entre Request, Direct e Luxplus.
   Não há variável nova.
4. **Diagnóstico de desfecho.** Correlacionar a operação `buy_luxplus`, a reserva `luxplus` da party, as ocupações por
   noite sobre a custódia `luxtory/inventory`, o snapshot (PRL por noite, versão do desconto e política), o settlement
   `luxplus` e o pagamento vinculado por `settlement.payment_id`. A compra não toca Créditos, Fee, custódia nem
   cedente. Pagamento `luxplus` aprovado sem settlement segue a conciliação da W19 após
   `PAYMENT_OUTCOME_GRACE_SECONDS`; pagamento com settlement nunca é estornado. Uma tentativa sem registro no PSP
   permanece `pending`, sem nova cobrança. `pending` no estorno significa devolução em processamento. Usar a mesma
   `Idempotency-Key` se o resultado estiver incerto.
5. **Antes de ativar.** Cumprir os gates das W21 a W23, com D2 de restauração testada, PSP real contratado com
   aprovação validada na fonte e distinção entre ausência definitiva da cobrança e resposta atrasada. Exigir também
   PRL e `luxplus_discount_rate` publicados por `set_parameter` (o `0` publicado deixa o preço igual ao PRL, ato
   comercial), política `luxplus` publicada, limites Upstash verificados para a divisão entre os três mecanismos, a decisão sobre a P-11
   (compra Luxplus confirmada sem cancelamento nem estorno no software) e uma migration de ativação autorizada.
6. **Reversão.** Planejar e autorizar qualquer rollback separadamente, na ordem 76 → 75. O `down` da 76 recusa com
   pagamento `luxplus` ou com `luxplus_intent` (inclusive `pending` ou `failed`), settlement `luxplus` ou com
   `payment_id`, reserva `luxplus`, versão publicada de `luxplus_discount_rate` (também no snapshot) ou K8 ativa. Se o
   banco bloquear o `down`, preservar os registros e tratar o incidente a partir do schema vigente.

## Preparar a W25 em produção (locação externa)

O checkpoint C4 valida a entrega técnica com as capabilities fechadas ([plano W25 §14](../plan/w25-locacao-externa.md)).
Cada etapa abaixo exige autorização expressa e separada do fundador; nenhuma decorre da anterior. As migrations 77
(`20261205010546_rental_offer`) e 78 (`20261205175833_rental_confirmation`) acrescentam a K9 `rental_external` (sem
linha), a chave global `rental_commission_rate` (sem valor publicado), `rental_offer` com estado derivado, `rental_contract`
sem dado do locatário, os settlements `rental`/`titular_net` sob a K9, o encerramento das Requests concorrentes pela
confirmação e as invariantes. A 78 também cria a guarda que só aceita `advance` nas reservas `rental_external` (a de
`luxplus` existe desde a 76). O avanço efetivo dessas reservas não vem das migrations: o job
`/api/jobs/advance_booking_states` só passa a incluir `luxplus` (correção da lacuna da W24) e `rental_external` com o
deploy do código (`BOOKING_ADVANCE_CHANNELS`).

As seis invariantes conferidas em todos os itens abaixo são `app.booking_invariant_breaches()`,
`app.billing_invariant_breaches()`, `app.credit_invariant_breaches()`, `app.luxchange_invariant_breaches()`,
`app.inventory_invariant_breaches()` e `app.use_right_invariant_breaches()`.

1. **Merge e instalação técnica desativada.** Antes, só leitura: SHA aprovado do PR #117 com os cinco gates da CI nesse
   SHA, e a `main` igual à base do PR (se a `main` mudou, nova CI no SHA final); na base da W24, 76 migrations com a
   última `20261203182031`, nenhuma linha em `app.capability_activation`, nenhuma relação ou função `app.rental*` e as
   seis invariantes em zero. Registrar as contagens de reservas (por canal), ocupações, settlements, snapshots,
   parâmetros, políticas, Requests, lotes, lançamentos, Fees, pagamentos, estornos, operações e `audit_log` para a
   comparação posterior. Registrar o estado de D2 (backup e restauração testada) na decisão do fundador: a publicação
   fechada não cria dado econômico, mas publicar sem backup restaurado recente é decisão dele. Conferir a proteção do
   Environment `production-ci` no GitHub (Settings → Environments): revisor obrigatório, administradores sem bypass e
   só a branch `main` permitida. A linha `environment: production-ci` do workflow, sozinha, não garante aprovação
   manual. Conferir também que a Vercel não publica a `main` sozinha (`git.deploymentEnabled.main = false` em
   `vercel.json`). O merge dispara `migrate` → `deploy` na CI; nenhuma publicação local.
2. **Migrations em Production (só pela CI).** Depois de `migrate` ✅ e `deploy` ✅, só leitura: SHA em Production, em
   `/v1/version` e `/v1/health`; 78 migrations com a última `20261205175833`; nenhuma linha de capability; nenhuma linha
   em `app.rental_offer`, `app.rental_contract` e em `app.parameter` com `key = 'rental_commission_rate'`; nenhuma reserva
   `rental_external`; nenhum settlement `rental`/`titular_net`; as mesmas contagens e as seis invariantes em zero. As
   rotas `POST /v1/rental-offers` e `POST /v1/admin/rental-offers/{offerId}/confirm` recusam sem efeito: 403 de outra
   origem, 401 sem sessão e, com sessão, 503 `ERR_UNAVAILABLE` pela K9 fechada. A retirada
   `POST /v1/rental-offers/{offerId}/withdraw` **não** depende da K9 (spec `booking` §13: a chave fechada só impede
   oferta nova). Ela recusa com 403 de outra origem e 401 sem sessão. Com sessão e sem oferta existente, responde 404
   `ERR_NOT_FOUND`, ou 403 `ERR_PERMISSION` sem representação vigente da party; nunca 503. Nenhuma sonda grava. As
   sondas com sessão só valem com conta de teste autorizada em Production; sem ela, valem as provas da CI. A Área do
   Titular não mostra a seção da locação, `/titular/locacao` mostra o aviso de indisponibilidade e `/admin/locacoes`
   mostra o aviso da K9 fechada. A execução seguinte de `/api/jobs/advance_booking_states` termina sem erro (nenhuma
   reserva `luxplus` ou `rental_external`).
3. **Publicação de política e comissão (P-4, P-5).** Ato comercial próprio: a política `rental_external` pelo Admin
   (`publish_policy`, base registrada) e a taxa global `rental_commission_rate` por `set_parameter`
   (`second_home_id = null`, faixa `[0, 1)`; `0` só se a Luxtory decidir e publicar). O runbook nunca fixa o valor. Sem
   uma das duas, a oferta recusa com `ERR_POLICY_MISSING` ou `ERR_PARAMETER_MISSING`. Publicar com a K9 fechada não
   abre a operação. Conferir depois a versão vigente em `app.parameter_at('rental_commission_rate', NULL, now())` e a
   política vigente do mecanismo. Uma versão nova invalida as ofertas abertas quando entra em vigor
   (`ERR_RENTAL_TERMS_CHANGED`, D3): avisar os Titulares antes de trocar.
4. **Ativação da capability K9.** Só por migration de ativação autorizada (linha `rental_external` em
   `app.capability_activation` com a base registrada), nunca pelo console, depois dos itens 5 e 6. A K9 não depende
   da K5: a locação não cobra o locatário pelo PSP. Os estornos de Fee das Requests encerradas por uma confirmação usam
   o adapter de pagamentos e a conciliação da W19 (sem PSP real, continuam `pending` e são reprocessados).
5. **P-4, P-5 e P-11 ou procedimento operacional aprovado.** A P-11 é lacuna normativa: locação confirmada não tem
   cancelamento, no-show nem correção no software, e o `titular_net` é obrigação apurada antes do recebimento do canal.
   Sem a P-11, a ativação exige um procedimento operacional aprovado pelo fundador que defina, no mínimo:
   - conferência do extrato do canal antes de confirmar (bruto, retido, referência única);
   - tratamento de cancelamento ou no-show no canal, fora do software, sem editar registros;
   - quem responde pela divergência entre o devido e o recebido;
   - como o Titular é informado.
   O Admin informa só o código do canal, a referência opaca da reserva externa (sem nome, e-mail ou documento do
   locatário, P-6), a base registrada, o bruto e o retido; a apuração (`HALF_UP` sobre o repasse) é do servidor.
6. **Backup, recuperação e invariantes antes da ativação real.** D2 com restauração testada (backup diário; PITR no
   go-live econômico, ADR-0002); invariantes `booking`, `billing`, `credit`, `luxchange`, `inventory` e `use_right` em
   zero imediatamente antes da migration de ativação; contagens registradas para a comparação seguinte; limites de
   requisição do Titular e do Admin conferidos (a W25 usa os limitadores existentes, sem variável nova).
7. **Diagnóstico de desfecho.** Correlacionar a operação `confirm_rental` com a transição `confirmed` da oferta, a
   reserva `rental_external`, as ocupações por noite sobre a custódia registrada na oferta (Owner: `owner`; Co-Owner: a
   mesma `reserved_right`, com a reserva de uso próprio cedida), o `rental_contract`, o snapshot (política e versão da
   comissão), os settlements (`titular_net` sempre; `rental` só com comissão ≥ 1) e, se houver, as Requests encerradas
   com Garantia liberada, Fee revertida e estorno `pending`. A action do Admin dispara os estornos depois da resposta;
   pela rota REST, ou se o disparo falhar, a conciliação (`/api/jobs/reconciliation`) os processa com a chave do PSP
   igual ao id do estorno, sem duplicar. Resultado incerto: repetir com a mesma `Idempotency-Key`. A mesma referência
   externa nunca é confirmada duas vezes (`UNIQUE (channel, external_reference)`).
8. **Reversão.** Planejar e autorizar qualquer rollback separadamente, na ordem 78 → 77. O `down` da 78 recusa com
   `rental_contract`, oferta `confirmed`, comissão no snapshot, reserva `rental_external` ou settlement
   `rental`/`titular_net`; o da 77 recusa com oferta, versão de `rental_commission_rate` ou K9 ativa. Se o banco
   bloquear o `down`, preservar os registros e tratar o incidente a partir do schema vigente.
9. **Falha ou interrupção durante a publicação.** O `migrate` aplica `dbmate up --strict`, com uma transação por
   arquivo, então a 77 pode ficar aplicada mesmo que a 78 falhe. Antes de qualquer decisão, só leitura: a última versão
   em `dbmate.schema_migrations` (76, 77 ou 78), o erro concreto do job e o SHA em Production (`/v1/version`).
   - **`migrate` vermelho:** o `deploy` não roda e o **código** continua o da W24. O **schema** pode estar em 76 (nada
     aplicado) ou em 77 (só a oferta, inerte: K9 sem linha e nenhuma rota que a use no código da W24). Reexecutar o job
     só se o erro for transitório (conexão, tempo). Se a causa estiver no SQL, corrigir por novo PR e nova CI. A 77
     aplicada é imutável; a 78 não aplicada pode ser corrigida. Nunca aplicar SQL pelo console, MCP ou máquina local
     (ADR-0006).
   - **`deploy` vermelho com `migrate` verde:** o código da W24 segue no ar sobre o schema 78. Reexecutar o `deploy` no
     mesmo SHA, com novo portão.
   - **Janela de compatibilidade:** entre `migrate` e `deploy`, inclusive durante a espera do portão do `deploy` ou
     depois de uma falha, o código da W24 opera sobre o schema 77 ou 78, e os crons da W24 rodam sobre o schema novo. A
     77 só cria objetos e amplia checks. A 78 redefine 17 funções existentes com as mesmas assinaturas e acrescenta
     ramos só alcançados por `confirm_rental`. O risco é baixo, mas não nulo: nenhum teste automatizado executa o código
     da W24 sobre o schema 78. As capabilities fechadas e a ausência de dados econômicos mitigam. Aprovar o portão do
     `deploy` logo depois de `migrate` ✅ e conferir os erros de runtime da Vercel na janela.
   - **Regressão depois do deploy:** rollback da Vercel para o deploy anterior só com autorização. O schema 78
     permanece, pelo mesmo argumento de compatibilidade. A reversão de schema segue o item 8.
