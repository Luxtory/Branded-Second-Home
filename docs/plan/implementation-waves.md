# Implementation waves — Luxtory Branded Second Home

> Fonte de verdade do roadmap de implementação; a tabela de `NOTES.md` espelha a coluna Status.
> Derivado com `/waves`. O plano original do template foi preservado verbatim no
> [Anexo A](#anexo-a--plano-do-template-concluído).
>
> Specs-fonte do plano Luxtory: canônicos `01` v10.1 → `02` v4.2 → `03` v3.14 (`docs/specs/canonical/`,
> congelados). Plano W0–W30 aprovado em 2026-09-25 e revisado com evidência no mesmo dia (achados F1–F20, ver
> "Registro da revisão"). As seções **Design System (DS)** (concluída) e **Anexo A** abaixo permanecem inalteradas.
> Repriorização aprovada pelo fundador em BP0 (2026-10-09): [catalog §14](../specs/catalog.md#14-discovery-público-b2b-brand-partners-bp1).
> Retomada do B2C autorizada pelo fundador em 2026-10-19, a partir da W5 (ver "Regras de execução"); a decisão BP0
> permanece registrada como histórico.
> **Correção ontológica (W4.2, 2026-10-19):** specs-fonte vigentes `01` v10.2 → `02` v4.3 → `03` v3.15 — ontologia
> Home Concept → Home Edition → Second Home. Seções de waves concluídas preservam a nomenclatura da época como
> registro; as waves futuras usam os nomes vigentes.

## Página institucional Sobre — solicitação aprovada em 2026-10-15

| Wave | Entrega | Dependência | Execução | Estado |
|---|---|---|---|---|
| SOBRE-1 | Corpo/i18n únicos, foto, duas rotas, navegação e metadados | shells B2C/B2B atuais | sequencial | implementada na branch; revisão pendente → ✅ merged no PR #51 (`a9e6c07`, 2026-10-16) |
| SOBRE-2 | Gates, documentação, revisão e PR/Preview | SOBRE-1 | sequencial | pendente → ✅ PR #51 com CI de `main` verde (run 38853317489, inclusive migrate e deploy); `/sobre` e `/brand-partner/sobre` em Production |

Spec: [catalog §15](../specs/catalog.md#15-sobre-a-luxtory). Plano detalhado:
[Sobre a Luxtory](sobre-luxtory.md). Copy e estrutura já aprovadas pelo fundador no pedido; nenhum merge automático.
Não reabre as waves pausadas e não altera os Frameworks ou canônicos.

## Home pública do Luxtory Club

Spec: [catalog §21](../specs/catalog.md#21-home-pública-do-luxtory-club). A entrega para revisão segue três etapas
sequenciais: auditoria e definição editorial, composição isolada e troca do ponto de entrada, QA técnico e visual.
A afiliação de imóveis existentes, as novas páginas do Club e a publicação têm etapas próprias.

## Plano Luxtory — W0…W30

### Premissas verificadas (2026-09-25)

- Canônicos: 63 REQ · 11 PD · 6 INV · 49 TECH · ADR-001…ADR-008 do `03`. Escopo = `02` (inclui §15); fora de
  escopo = `03` §15; guardrails = `03` §13; terminologia = `02` §1.
- Repo: Design System completo (DS-0…DS-7); sem `package.json`; CI stub (`echo` + gitleaks); OpenAPI e AsyncAPI
  com placeholders.
- Máquina: Node 22.22.1, npm 9.2.0; sem Docker, Podman, `psql` nem sudo não interativo. Os binários do
  `embedded-postgres` (PostgreSQL 17.10) e o `dbmate` 2.36.0 executam nativamente no WSL. `/mnt/c` é drvfs sem
  `metadata`: a pasta de dados do PG fica no disco Linux (ext4).
- Plataforma: Supabase PG 17.6 `sa-east-1` Free (sem backup gerenciado; pausa após 7 dias de baixa atividade);
  Vercel Hobby (uso comercial vedado; cron 1×/dia, ±59 min); GitHub privado Free (sem branch protection).
- Versões no npm em 2026-09-25: Next 16.3.6, React 19.3.0, TypeScript 6.0.3 (o 7.x não é aceito pelo
  typescript-eslint, que exige `<6.1`).

### Regras de execução

- **Prioridade vigente (BP0, 2026-10-09):** W4.1 concluída; restante do B2C deliberadamente pausado, incluindo
  W5–W30 e migrações de UI CP3–CP5. BP0 → BP1 é o caminho até prospecção. BP2 é capacidade planejada com critérios
  de entrada, sem antecipar W7/W8. A pausa não remove requisitos nem altera as dependências históricas abaixo.
  REQ-028 pertence à BP1; REQ-029 à BP2. Total atual: 65 REQ · 11 PD · 6 INV · 51 TECH. **Pausa encerrada em
  2026-10-19** (item seguinte); este registro permanece como histórico da decisão BP0.
- **Retomada do B2C (fundador, 2026-10-19):** a sequência B2C volta a executar a partir da primeira wave funcional
  executável, a **W5**. Uma wave por vez: 1 wave = 1 escopo = 1 branch = 1 PR = 1 ciclo completo de verificação, com
  parada e apresentação do resultado ao fundador antes da wave seguinte; merge e ativação em Production só no checkpoint
  final do fundador. A W6 continua ⛔ P-3 (decisão de produto a resolver com o fundador antes do formulário público) —
  **histórico / posteriormente superado** pela decisão do fundador de 2026-10-19 (noite) e pelo `02` v4.3 (REQ-022);
  estado vigente no Roadmap e no Status B2C (2026-10-20). CP3–CP5 seguem ⬜ e não são dependência da W5. BP2 segue ⛔
  pelos critérios de entrada. A retomada não altera `01`/`02`/`03` nem os Frameworks.
- **Exceção documental BP0 autorizada:** contratos em `02`/`03`, `catalog` §14, aplicação de comunicação e
  roadmap; sincronização mínima da governança/índice e dos ponteiros vigentes. Sem alterar `01`/Frameworks ou
  código. Gates documentais e, no checkpoint final solicitado pelo fundador, uma execução de `npm run verify`,
  sem E2E. Parar **antes de commit/push**; a regra de PR/CI/merge abaixo vale quando a entrega prosseguir.
  BP0 não declara REQ-028/029 implementados.
- Ordem de releases (`CLAUDE.md`): R1 → R2 → R3 → R4. Uma wave só começa depois da última wave do release
  anterior, salvo paralelismo marcado e a prioridade BP aprovada acima. W0–W2 são a base do R1, com a W2B
  (fundação de UI de produto) antes da W3.
- 1 wave = 1 branch `feat/w<n>-<slug>` = 1 PR (draft → CI verde → squash, Conventional Commits).
- **Dona** de um ID = a wave que entrega o comportamento decisivo e o teste nomeado. Waves posteriores só
  acrescentam casos à mesma suíte.
- Tags de teste lidas pelo `npm run trace`: IDs canônicos sempre por extenso (`[REQ-034]`, `[TECH-044]`);
  `[EC-n]` = item n da lista do `02` §15; `[CONC-n]` = par n da lista de concorrência do TECH-110, na ordem do
  `03`: 1 reserva×reserva · 2 bucket×bucket · 3 adjacência · 4 aceite×aceite · 5 aceite×retirada/expiração ·
  6 confirmação×rental_offer · 7 Direct×Luxplus · 8 mesmos Créditos · 9 Request×Direct · 10 depósito×cancelamento ·
  11 seleção Luxtory×reserva · 12 retries/jobs paralelos.
- Aceite comum a toda wave: `npm run verify` (lint, typecheck, testes unit/db/contrato com cobertura ≥ 80% em
  `domain/` e `application/`, testes do DS, migrations up → down → up, build) + `npm run test:e2e` +
  `npm run trace -- --expect <IDs>` (conta só testes **aprovados** cujo título traz a tag).
- Paralelismo só entre waves sem nenhum arquivo em comum (migrations, contratos, registros, `package.json`,
  `vercel.json`, `CHANGELOG.md`). O Status deste plano e a tabela do `NOTES.md` são atualizados pela sessão
  principal depois do merge, nunca dentro do PR da wave.
- Specs por módulo em `docs/specs/<módulo>.md`, criadas ou estendidas pela wave: citam IDs, não parafraseiam os
  canônicos. STRIDE em `docs/security/threats/` quando a superfície de ataque muda. Rollback testado em toda
  migration.
- Nada é presumido (TECH-001): valor ausente → erro explícito (`ERR_PARAMETER_MISSING`, `ERR_POLICY_MISSING`,
  `ERR_PRL_MISSING`) ou wave bloqueada (⛔).

### Roadmap

| Wave | Deliverable | Slice(s) | IDs (dona) | Depends on | Parallel with | Release | Status |
|------|-------------|----------|------------|------------|---------------|---------|--------|
| 0 | Fundação: scaffold, harness TECH-110, CI/CD, ADRs 0004–0006, `## Commands` | platform | — | — | — | R1·base | ✅ |
| 1 | Núcleo de commands: operação, idempotência, auditoria, outbox, jobs, erros | platform | REQ-015, REQ-098 | 0 | — | R1·base | ✅ |
| 2 | Acesso administrativo: Auth, MFA, staff, guard, grants, RLS | identity, admin | REQ-014 | 1 | — | R1·base | ✅ |
| 2B | Fundação de UI de produto (mobile-first): app shell, layout focado, padrão de página e estados | design-system, admin, identity (presentation) | — | 2 | — | R1·base | ✅ |
| 3 | Catálogo + Admin | catalog, admin | REQ-020, REQ-027 | 2B | — | R1 | ✅ |
| 3B | Camada de comunicação: Framework Mestre + preenchimentos B2C e Brand Partners (ADR-0011) | docs (sem slice) | — | 3 | — | R1 | ✅ |
| 3C | Framework B2C como fonte canônica da comunicação B2C (ADR-0012) | docs + catalog (domain) | — | 3B | — | R1 | ✅ |
| 3D | Framework Brand Partners como fonte canônica da comunicação Brand Partners (ADR-0013) | docs + catalog (domain) | — | 3C | — | R1 | ✅ |
| 4 | Discovery público + componentes React do DS | catalog | REQ-100, REQ-101 | 3, 3C | — | R1 | ✅ (CP2, #32, `ba1dc8d`) |
| 4.1 | Coleção: discovery curatorial (dados, Admin, mídia, filtros, página final) | catalog | complementa REQ-020, REQ-022 | 4 | — | R1 | ✅ (#36, `3c26d60`; Production confirmada pelo fundador) |
| BP0 | Product Gate, contratos públicos e portal planejado | docs | — (especifica REQ-028/029) | 4.1 | — | B2B | ✅ (#39) |
| BP1 | Home + Como funciona + formulário Resend, QA e publicação | catalog, platform (Core DS) | REQ-028 | BP0 | — | B2B | ✅ implementada (#40, #41); Production fechada até o go-live → go-live autorizado em 2026-10-13 (`D-BP-24`, #44 `0a9356a`); `/brand-partner*` em Production |
| BP1.1 | Brand Partners Communication Upgrade: copy e composição do Decision & Approval Pack, Framework de 2026-10-12 | catalog (presentation), Core DS, docs | — (complementa REQ-028) | BP1 | — | B2B | ✅ implementação concluída em 2026-10-12 (PR #42, portão fechado); merged em `0f33dcf` (2026-10-13); refinamento pós-merge `D-BP-20` em revisão; publicação depende de P-LX-03 e das verificações externas de pré-go-live → refinamento `D-BP-20`–`D-BP-23` merged (#43 `7a864fa`); go-live por `D-BP-24` (#44, 2026-10-13); ajustes #45, #49 e #50 |
| BP2 | Portal autenticado read-only com dados reais da própria parceria | identity, catalog, ownership | REQ-029 | BP0, critérios de entrada; representação/fatos canônicos de W7/W8 | — | B2B | ⛔ critérios de entrada ainda não satisfeitos |
| SHP1 | Second Home Partners público: página `/second-home-partner`, Framework e formulário de incorporadoras (três benefícios, com participação nos resultados sem percentuais) | catalog, platform (Core DS), docs | REQ-105 | BP1 | — | B2B | ✅ publicada em 2026-11-14 (#91, `1c147e6`), com imagens por estágio; Escopo B (operação de imóveis parceiros no Club) fora. Revisão dos três perfis → SHP2 abaixo |
| 5 | Interesse — núcleo | ownership | REQ-023 | 3 | — | R1 | ⬜ próxima executável (retomada de 2026-10-19) → ✅ (#54, `1fa6f01`, 2026-10-19; escrita fechada em Production) |
| 4.2 | Ontologia Home Concept → Home Edition → Second Home + correção estrutural do catálogo e do interest | catalog, ownership, admin, design-system, docs | REQ-020, REQ-021, REQ-022, REQ-100 | 4.1, 5 | — | R1 | ✅ concluída (#56, squash `7ac1af8`, 2026-10-20; 7 migrations aplicadas; Production validada) |
| 6 | Interesse — formulário público | ownership | — | 4, 5, 4.2 | — | R1 | ⬜ próxima executável — P-3 resolvida pelo `02` v4.3 (REQ-022); W4.2 ✅; reconstruída a partir da nova `main` (ver Wave 6 → Status) → ✅ concluída (#59, squash `1d538cc`, 2026-10-21; 3 migrations aplicadas; em Production com a coleta fechada por gates operacionais) |
| 7 | Titulares: party cifrada, delegação, Área do Titular | identity | — | 2 | — | R2 | ⬜ próxima executável (W6 ✅ em 2026-10-21) → ✅ concluída (#61, squash `ef15bbb`, 2026-10-22; 6 migrations aplicadas; estrutura em Production sem dados reais e sem `PII_*`) |
| 8 | Formalização e calendário civil | ownership, calendar | REQ-010, REQ-022, REQ-024, REQ-025, REQ-026, PD-003 | 3, 7 | — | R2 | ⬜ próxima executável (W7 ✅ em 2026-10-22) → ✅ concluída (#67, squash `266a0ae`, 2026-10-27; 6 migrations aplicadas, 42 no total; Production sincronizada com os gates operacionais fechados) |
| 9 | Sorteio auditável | ownership | PD-011 | 8 | 10 | R2 | ⬜ próxima executável (W8 ✅ em 2026-10-27); ainda não iniciada → ✅ concluída (#71, squash `a6a1f6b`, 2026-10-29; 2 migrations aplicadas, 44 no total; Production sincronizada com os gates operacionais fechados; executada em sequência, sem paralelismo com a W10 — D3) |
| 10 | Custódia e selagem | calendar, inventory | REQ-040, INV-2, INV-3 | 8 | 9 | R2 | ⬜ → próxima executável (W9 ✅ em 2026-10-29), em sequência (D3); ainda não iniciada → 🔄 em execução (plano aprovado em 2026-10-29; [`w10-custodia-e-selagem.md`](w10-custodia-e-selagem.md), PR draft) → ✅ concluída (#74, squash `25f668c`, 2026-10-30; 4 migrations aplicadas, 49 no total; Production sincronizada, sem aquisição, custódia ou ocupação, gates operacionais fechados; REQ-040 e INV-2 na parte estrutural, INV-3 completo) |
| 11 | Direito de Uso, janelas e rotações | calendar | REQ-030, REQ-031, REQ-032, REQ-033, REQ-039, PD-004, INV-4, INV-5 | 9, 10 | — | R2 | ⬜ → próxima executável (W9 e W10 ✅); ainda não iniciada → ✅ concluída (#76, squash `3a989e6`, 2026-10-30; 3 migrations aplicadas, 52 no total; Production sincronizada, sem aquisição nem movimento de Direito de Uso, gates operacionais fechados; risco residual ratificado, exclusivo da W11; `correct_use_right` para a W13 pela emenda D2) |
| 12 | Reserva de uso próprio | booking | REQ-034, REQ-035, REQ-037, PD-002, INV-1 | 11 | — | R2 | ⬜ → próxima executável (W11 ✅ em 2026-10-30); ainda não iniciada → ✅ concluída como infraestrutura implantada com as reservas desativadas (#78, squash `57015e1`, 2026-11-02; 3 migrations aplicadas, 55 no total; `app.capability_activation` vazia; nenhuma reserva real autorizada) |
| 13 | Cancelamento, no-show, recuperação e exceção | booking, inventory | REQ-080, REQ-081, REQ-083, REQ-084, PD-010 | 12 | — | R2 | ⬜ → próxima executável (W12 ✅ em 2026-11-02, reservas desativadas); ainda não iniciada · E0 documental em PR draft (2026-11-03); E1 não autorizada → em andamento: E0 concluída (#80, squash `5d9b636`, 2026-11-03; `02` v4.4 e `03` v3.16 emitidos); E1 autorizada pelo fundador em 2026-11-03 só em ambiente isolado (PR draft, sem merge, sem Production) → E1 concluída (#82, squash `26dd58d`, 2026-11-04; 4 migrations em Production, 59/0; ativação 0 linhas); E2 autorizada pelo fundador em 2026-11-05 (plano v2 auditado; PR draft, sem merge, sem Production, sem ativação) → E2 concluída (#83, squash `65223a9`, 2026-11-05; sem migration; K1/K2 fechadas) · **bloqueio B-A3** (2026-11-05): nenhuma ativação de reserva (K1, K2), recuperação (`recover_future_capacity`) ou autorização independente (senha, Environment ou uso do papel `luxtory_booking_authorizer`) antes de a correção da origem P-A na recuperação estar integrada na `main`, aplicada pela CI e validada (correção em PR draft) → B-A3 resolvido tecnicamente (#84, squash `afa2d12`, 2026-11-05; Production 60/0, validada somente leitura; ativação segue não autorizada) · E3 autorizada em 2026-11-05 só em branch isolada e PR draft → E3 concluída (#88, squash `dbb4ac6`, 2026-11-05; crons em Production, ativação 0) · E4a aprovada como referência visual (2026-11-06) · E4b autorizada em 2026-11-06 só em branch isolada e PR draft → E4b concluída (#92, squash `caa699c`, 2026-11-18; Production, nada ativado) · E5 autorizada em 2026-11-18 só em branch isolada, sandbox de teste e PR draft → ✅ implementação concluída (#96, squash `01ca51b`, 2026-11-18; E0–E7 cumpridas; nada ativado: K1/K2 fechadas; ativação depende de T-1320, T-1323, configuração real do autorizador, M1/T-1314 e decisão do fundador) |
| 14 | Seleção Luxtory, parâmetros e convidados | calendar, admin, booking | REQ-016, REQ-036, REQ-092, REQ-095 | 12 | — | R2 | ⬜ → ✅ concluída (#99, squash `c681727`, 2026-11-19; Production; K3 sem linha) |
| 15 | Membership | identity | REQ-011, REQ-050, PD-001 | 7 | — | R3 | ⬜ → 🔄 em execução (plano aprovado em 2026-11-19, D1–D4; [`w15-membership.md`](w15-membership.md)): E0–E2 aprovadas no C1 (2026-11-19); E3 + E4 no mesmo PR draft #100, parada no C2 (merge só com autorização expressa) → ✅ concluída (#100, squash `108d6f5`, 2026-11-20; Production; nenhum Membership real) |
| 16 | PRL, parâmetros econômicos e snapshot | pricing | REQ-013, REQ-052 | 10, 14 | — | R3 | ⬜ → ✅ concluída (#101, squash `f1fd297`, 2026-11-22; 66 migrations em Production; nenhum PRL ou parâmetro econômico real) |
| 17 | Créditos e Carteira | credits | REQ-053, REQ-054, PD-008, INV-6 | 15 | — | R3 | ⬜ → 🔄 em execução (iniciada pelo fundador em 2026-11-22; [`w17-creditos-e-carteira.md`](w17-creditos-e-carteira.md), PR draft #106: E0–E4 entregues, trace REQ-053, REQ-054, PD-008, INV-6 4/4; aguardando autorização de merge) → ✅ concluída (#106, squash `00f0a5e`, 2026-11-22; 68 migrations em Production; K4 fechada; nenhum Crédito real) |
| 18 | Políticas comerciais | pricing | REQ-082, REQ-104, PD-009 | 16 | — | R3 | ⬜ → 🔄 em execução (iniciada pelo fundador em 2026-11-22; [`w18-politicas-comerciais.md`](w18-politicas-comerciais.md), PR draft) → ✅ concluída (#107, squash `1e974bc`, 2026-11-22; 69 migrations em Production; nenhuma política real) |
| 19 | Pagamentos, Fee e settlement | billing | REQ-094 | 16 | — | R3 | ⬜ → 🔄 em execução (iniciada pelo fundador em 2026-11-22; [`w19-pagamentos-fee-e-settlement.md`](w19-pagamentos-fee-e-settlement.md), PR draft; Fee de referência 12% pelo `01` v10.8) → ✅ concluída (#108, squash `2fa37e8`, 2026-11-23; 70 migrations em Production; K5 fechada; nenhum pagamento real) |
| 20 | Luxchange — depósito | luxchange | REQ-051, REQ-060 | 13, 16, 17 | — | R3 | ⬜ → 🔄 em execução (iniciada pelo fundador em 2026-11-23; [`w20-luxchange-deposito.md`](w20-luxchange-deposito.md), branch isolada: E0–E4 entregues, trace REQ-051, REQ-060 2/2; auditoria independente de 2026-11-24 aplicada — K7 `luxchange_exchange` e fatos do depósito só na transação do snapshot; PR draft a abrir pelo fundador; merge só com autorização) → ✅ concluída (#109, squash `5b8a047`, 2026-11-24; CI da `main` 45467480372; 71 migrations em Production; K6 e K7 fechadas; nenhum depósito real; D2 pendente) |
| 21 | Request — envio | luxchange | REQ-062, PD-005, PD-007, PD-012 (envio) | 18, 19, 20 | — | R3 | ⬜ → 🔄 E0 documental em revisão (2026-11-24; [`w21-luxchange-request-envio.md`](w21-luxchange-request-envio.md); `01` v10.9, `02` v4.7, `03` v3.20 e ADR-0037 **propostos, não vigentes** até aprovação expressa do fundador no C0; E1 não autorizada) → C0 aprovado pelo fundador (2026-11-24): `01` v10.9, `02` v4.7, `03` v3.20 e ADR-0037 vigentes; E0b e PR draft de auditoria; E1 não autorizada) → ✅ concluída (#112, squash `e7454dd`, 2026-11-26; CI da `main` 45751611052; 72 migrations em Production; infraestrutura desativada: K4–K7 sem linha, nenhuma Request, pagamento ou Crédito real; D2 pendente) |
| 22 | Request — aceite e recusa | luxchange | REQ-061, REQ-063, REQ-064, REQ-096, PD-006 | 21 | — | R3 | ⬜ → 🔄 E0 documental em revisão (2026-11-26; [`w22-luxchange-request-aceite-recusa.md`](w22-luxchange-request-aceite-recusa.md); C0 com GO condicionado em 2026-11-26: Q1–Q5 incorporadas ao plano; E1 em HOLD até a aprovação expressa do plano revisto) → plano revisto aprovado e E0b documental em revisão (2026-11-26; ADR-0037 §14, spec `luxchange` §14, STRIDE `luxchange` §8); E1 em HOLD → ✅ concluída (#113, squash `772adcf`, 2026-11-29; CI da `main` 46281015743; Production verificada com 74 migrations e capabilities fechadas) |
| 23 | Luxchange Direct | luxchange | REQ-065 | 22 | — | R3 | ⬜ → 🔄 C0b documental consolidado ([plano W23](w23-luxchange-direct.md), E1 aguarda autorização expressa) → E1–E3 aprovadas (C1 `21d377f`, C2 `bbff763`, C3 `db837ad`); E4 no PR #114 draft (2026-12-02; plano §9); Production na W22 com capabilities fechadas; publicação fechada só com autorização expressa → ✅ concluída (#114, squash `d3039f3`, 2026-12-03; CI da `main` 47137058181; 75 migrations em Production; capabilities fechadas) |
| 24 | Luxplus | booking, billing | REQ-066, REQ-070 | 23 | — | R3 | ⬜ → 🔄 C0b documental consolidado (2026-12-03; [`w24-luxplus.md`](w24-luxplus.md); D1–D3 aguardam ratificação do fundador; E1 em HOLD até autorização expressa) → 🔄 E1/C1 em branch (2026-12-03; D1–D3 ratificados; migration 76; E2 aguarda autorização) → 🔄 E2/C2 no PR #116 draft (`25803f0`, CI `47247344102`) → 🔄 E3/C3 no PR #116 draft (2026-12-04; jornada, Booking e notificação; E4 aguarda autorização) → 🔄 E4/C4 no PR #116 draft (2026-12-04; C1 `9dc5b4b`, C2 `25803f0`, C3 `00dc33e`; prova das capabilities fechadas, runbook e registros, [plano §10](w24-luxplus.md#10-e4-e-checkpoint-c4)); Production na W23 com capabilities fechadas; publicação fechada só com autorização expressa → ✅ concluída (#116, squash `492099a`, 2026-12-04; CI da `main` 47375905575; 76 migrations em Production; capabilities fechadas) |
| 25 | Locação externa | booking, billing | REQ-012, REQ-041, REQ-042, REQ-043, REQ-071, REQ-072 | 22 | — | R3 | ⬜ → 🔄 E1 em branch, checkpoint C1 (2026-12-04; [`w25-locacao-externa.md`](w25-locacao-externa.md) §11; D1–D5 ratificadas, `03` v3.21; migration 77 sem Production; E2 não autorizada) → 🔄 E2 em branch, checkpoint C2 (2026-12-05; plano §12; C1 aprovado `306c22c`; migration 78 sem Production; avanço Luxplus corrigido; E3 não autorizada) → 🔄 E3 em branch, checkpoint C3 (2026-12-05; plano §13; C2 aprovado `9c3bc2c`; telas, notificação e estornos pós-COMMIT sem migration nova; E4 não autorizada) → 🔄 E4 em branch, checkpoint C4 (2026-12-07; plano §14; auditoria final: 1 defeito corrigido — rota REST Admin com K9 fechada 500 → 503; GO técnico condicionado à CI do SHA final; merge, migrations em Production e K9 só com autorização expressa) → ✅ concluída (#117, squash `618b3ca`, 2026-12-08; CI da `main` 47968173173; 78 migrations em Production; capabilities fechadas) |
| 26 | Fechamento do R3: testes transversais | transversal | REQ-073, REQ-102, REQ-103 | 24, 25 | — | R3 | ⬜ → ✅ concluída (#119, squash `cbbeb96`, 2026-12-09; CI da `main` 48397599151 7/7; 78 migrations em Production, sem migration nova; capabilities fechadas) |
| 27 | Inadimplência | billing, booking | REQ-090 | 26 | — | R4 | ⬜ → 🔄 E0 documental, C0 em revisão (2026-12-10; [`w27-inadimplencia.md`](w27-inadimplencia.md); HOLD da E1 até a D1 — quitação fora da comercialização, `03` v3.22 — e a ratificação de D2–D9) → revisão crítica focalizada (2026-12-10; plano §11: D1 = `register_debt` + `register_debt_payment`, apuração ≠ quitação, categoria `delinquency_debt`, sem comissão W25; GO para a E0b após ratificação; E1 em HOLD até o `03` v3.22 vigente) → E0b documental, C0 consolidado (2026-12-10; plano §12: venda só até a margem do débito, settlement no recebimento, quitação atestada sem SHA-256; ADR-0038 Proposed; ratificação R1–R4 pendente; E1 em HOLD até o `03` v3.22 vigente e o C0b; K10 só com procedimento para repasse parcial, canal inadimplente e cancelamento) → C0b documental (2026-12-10; R1–R4 ratificadas; plano §13; `03` v3.22 preparado, vigente com o merge da E0b; ADR-0038 Accepted; versionamento depende de registrar `register_debt_payment` sem handler — teste do registro lê a TECH-051; E1 em HOLD; K10 fechada) → opção A autorizada e aplicada; PR draft da E0b autorizado (2026-12-10; plano §13.7; merge, E1 e K10 não autorizados) → branch `feat/w27-inadimplencia` publicada, PR draft pendente de abertura (2026-12-11; auditoria remota; correções documentais pontuais) |
| 28 | Transferência | ownership | REQ-093 | 26 | — | R4 | ⬜ |
| 29 | Conformidade e parceiros | catalog | REQ-021, REQ-038, REQ-091 | 27 | — | R4 | ⬜ |
| 30 | Hardening e gate final | platform | REQ-097 | 28, 29 | — | R4 | ⬜ |

**Status B2C:** todas as linhas W5–W30 estão pausadas por decisão de prioridade; seus símbolos anteriores
registram a prontidão técnica, não autorização para executar. CP3–CP5 também aguardam retomada explícita.
Referências históricas em W3B/W3D/W4 a `P-BP-01` bloqueada descrevem aquelas entregas; a resolução vigente é BP0.
**Atualização 2026-10-19:** pausa encerrada pelo fundador; o B2C retoma em sequência a partir da W5. Os símbolos das
linhas W5–W30 voltam a indicar o estado de execução conforme as dependências (W6 ⛔ P-3 — **histórico / posteriormente
superado** pela atualização seguinte e pelo `02` v4.3); CP3–CP5 seguem aguardando e não bloqueiam a W5.
**Atualização 2026-10-19 (noite):** correção ontológica aprovada pelo fundador — a W4.2 entra antes da W6, que deixa
de depender da P-3 (definida pelo `02` v4.3) e passa a depender da W4.2.
**Atualização 2026-10-20:** W4.2 ✅ (PR #56, `7ac1af8`); a dependência da W6 está satisfeita e a W6 passa a ser a
próxima wave funcional executável, reconstruída a partir da `main` corrigida.
**Atualização 2026-10-21:** W6 ✅ (PR #59, `1d538cc`); a implementação está em Production, mas a coleta de interesse
continua fechada por gates operacionais (`INTEREST_WRITES` ausente, Aviso de Privacidade `pending`, segredos
`INTEREST_*` não criados). A W7 passa a ser a próxima wave funcional executável.
**Atualização 2026-10-22:** W7 ✅ (PR #61, `ef15bbb`); a estrutura de pessoas e empresas (`party`), representação
(`party_delegation`) e Área do Titular está em Production, sem dados reais e sem os segredos `PII_*` (fail-closed até os
gates operacionais). A W8 passa a ser a próxima wave funcional executável.
**Atualização 2026-10-27:** W8 ✅ (PR #67, `266a0ae`); formalização e calendário civil em Production, com 42
migrations aplicadas / 0 pendentes e `ACQUISITION_WRITES` ainda fechado. A W9 passa a ser a próxima wave funcional
executável, ainda não iniciada; W10 e W11 também não foram iniciadas, com dependências e paralelismo inalterados.
**Atualização 2026-10-29:** W9 ✅ (PR #71, `a6a1f6b`); sorteio auditável da ordem inicial em Production, com 44
migrations aplicadas / 0 pendentes, sem `DRAW_*`, aquisição ou sorteio real e com os gates operacionais fechados. A W10
passa a ser a próxima wave funcional executável, ainda não iniciada, **em sequência** (D3; ver correção do paralelismo
abaixo); a W11 também não foi iniciada.
**Atualização 2026-10-30:** W10 ✅ (PR #74, `25f668c`); noite selada, custódia, ocupação e matriz da TECH-023 em
Production, com 49 migrations aplicadas / 0 pendentes, cron `open_exercise` registrado (`23 4 * * *`), 0 aquisições,
custódias ou ocupações e os gates operacionais fechados. INV-3 completo; REQ-040 e INV-2 com as garantias estruturais,
e as provas econômicas nas waves W13, W14, W17, W19 e W20. Risco residual ratificado pelo fundador, exclusivo da W10 e
limitado à selagem estrutural (ADR-0024). A W11 passa a ser a próxima wave funcional executável, ainda não iniciada.
**Atualização 2026-10-30 (W11):** W11 ✅ (PR #76, `3a989e6`); ledger do Direito de Uso com os cinco movimentos, saldo
projetado, rotação e janelas derivadas, lista do 29/02 e expiração em Production, com 52 migrations aplicadas / 0
pendentes, cron `close_exercise` registrado (`41 5 * * *`), 0 aquisições e 0 movimentos de Direito de Uso, e os gates
operacionais fechados. Risco residual ratificado pelo fundador, exclusivo da W11 e condicionado às barreiras verificadas
(ADR-0025). Emenda D2: `correct_use_right` passa para a W13. A W12 passa a ser a próxima wave funcional executável,
ainda não iniciada.
**Atualização 2026-11-02 (W12):** W12 ✅ como infraestrutura implantada, **não como reservas reais ativadas** (PR #78,
`57015e1`): reserva de uso próprio com autorização no banco presa à reserva, telas de consulta do Titular e
`app.capability_activation` vazia — sem a ativação, o banco recusa toda escrita de reserva. Production com 55 migrations
aplicadas / 0 pendentes, 0 reservas, ocupações e aquisições, e os gates operacionais fechados. R1–R5 seguem pendentes de
ratificação; T-1207 aceito provisoriamente só neste estado. A W13 passa a ser a próxima wave funcional executável, ainda
não iniciada.
**Atualização 2026-11-03 (W13, E0):** plano revisto em quatro rodadas de auditoria do fundador; E0 documental em PR
draft, sem merge: `02` v4.4 (REQ-084, EC-16), `03` v3.16 (TECH-022, TECH-026, TECH-051, §7), ADR-0027, specs, plano e
STRIDE. Total normativo passa a 66 REQ no merge. E1 não autorizada; nenhuma reserva ativada.
**Atualização 2026-11-03 (W13, E0 mergeada; E1 iniciada):** a E0 foi mergeada pelo #80 (squash `5d9b636`, CI da main
verde, Production 55/0 sem migration nova): `02` v4.4 e `03` v3.16 emitidos (66 REQ), ADR-0027 aceito; as menções "em
auditoria no PR documental" acima referem-se a esse PR. A E1 (migrations e segurança no banco) começou só depois da
autorização expressa do fundador (2026-11-03), em ambiente isolado, sem merge, deploy, Production ou ativação.
**Atualização 2026-11-04 (W13, E1 mergeada):** o #82 foi mergeado (squash `26dd58d`; CI da main com `migrate` e `deploy` verdes): as 4 migrations da E1 estão em Production (59/0), a tabela de ativação continua com 0 linhas e as reservas seguem desativadas. Em 2026-11-05 o fundador aprovou o plano v2 da E2 (commands, AsyncAPI, mapeamento de recusas, travas determinísticas) e autorizou a implementação em PR draft, sem merge, deploy, Production ou ativação; E3, E4 e E5 continuam não autorizadas.

**Atualização 2026-11-05 (W13, E2 mergeada; bloqueio B-A3):** o #83 foi mergeado (squash `65223a9`, sem migration; K1 e K2 com 0 linhas, conferido somente por leitura). A auditoria independente achou na E1 um defeito na origem P-A da recuperação (spec `booking` §10.13): por decisão do fundador, nenhuma ativação de reserva (K1, K2), recuperação (`recover_future_capacity`) ou autorização independente (senha, Environment ou uso do papel `luxtory_booking_authorizer`) antes de a correção da origem P-A na recuperação estar integrada na `main`, aplicada pela CI e validada. A correção (migration incremental) segue em PR draft separado, sem merge nem Production.

**Atualização 2026-11-05 (W13, E2b mergeada; B-A3 resolvido tecnicamente):** a correção foi mergeada pelo #84 (squash `afa2d12`); a CI da `main` (42091427441) aplicou só a migration `20261105174225_booking_recovery_operational_exception_origin` (60/0) e a validação somente leitura em Production confirmou o critério novo em `app.authorize_booking_action` (md5 do corpo igual ao do repositório), `SECURITY DEFINER`, `search_path = pg_catalog, pg_temp`, dono e ACL preservados e `app.assert_own_use_activation_ready()` sem erro, com ativação 0 e nenhuma reserva, solicitação ou autorização. Isso não autoriza ativação. A E3 (jobs e consumidores) foi autorizada só em branch isolada e PR draft.

**Atualização 2026-11-06 (W13, E3 mergeada; E4a aprovada; E4b em PR draft):** o #88 foi mergeado (squash `dbb4ac6`; CI da main 42123528640 verde, crons `advance_booking_states` e `flag_no_show_candidates` em Production, ativação 0). A revisão renderizada E4a (v2.1) foi aprovada pelo fundador como referência visual; a E4b (telas, Server Actions, G-E4-1, correções do Design System e E2E) segue em branch isolada e PR draft, sem merge, deploy, migration nova ou ativação.

**Atualização 2026-11-18 (W13, E4b mergeada; E5 em PR draft):** o #92 foi mergeado (squash `caa699c`; CI da main 44204312585 verde, sem migration nova; K1 e K2 com 0 linhas). A E5 (workflow do autorizador independente) foi autorizada só em branch isolada, num repositório sandbox público e descartável e em PR draft (spec `booking` §10.16; runbook `docs/how-to/autorizador-de-reservas.md`); Environment real, senha do autorizador, proteção da `main` e ativação seguem decisões futuras do fundador.

**Atualização 2026-11-18 (W13 encerrada na implementação):** o #96 foi mergeado (squash `01ca51b`; CI da main 44358051930 verde, sem migration nova). E6 e E7 foram cumpridas por etapa: gates locais, CI completa e PR draft parado no checkpoint em cada etapa, e CI completa na `main` integrada. Nada foi ativado (K1 e K2 com 0 linhas, autorizador sem Environment, secret ou senha). A ativação segue bloqueada por T-1320 e T-1323 (roteiro de governança, ADR-0029), pela configuração real do autorizador, por M1/T-1314 e pela decisão do fundador. A W14 só começa com instrução expressa, depois da governança.

**Atualização 2026-11-19 (W14 iniciada):** governança encerrada (#98 → `001ef0d`). Plano corrigido da W14 aprovado pelo fundador e pela auditoria independente (D1–D5, [emenda W14](#wave-14--seleção-luxtory-parâmetros-e-convidados), [ADR-0030](../adr/0030-selecao-luxtory-parametros-e-convidados.md)). GO só para E1 + E2 (docs, 3 migrations e testes SQL) num PR draft, com checkpoint C1 antes de handlers e telas. Nada em Production; K1, K2 e K3 sem linha.

Paralelismo na retomada do B2C: só **W9 ∥ W10**. A W9 toca a migration `draw`, o módulo `ownership`, o pacote `drand-client`, um
canal do AsyncAPI, telas e `CHANGELOG.md`, e o STRIDE do beacon. A W10 toca migrations de `calendar`/`inventory`,
a entrada `open_exercise` em `vercel.json` e no registro de jobs, e o port de alerta; não tem tela, endpoint,
pacote novo nem entrada de CHANGELOG. Nenhum arquivo em comum. Todas as outras waves são sequenciais porque
compartilham `openapi.yaml`, o registro de commands, `vercel.json`, `package.json` ou `CHANGELOG.md`.
**Correção (2026-10-28, decisão D3 do fundador):** a premissa "nenhum arquivo em comum" não se confirmou no código da
`main` em `75cb0ca`: W9 e W10 tocam ambas `src/features/platform/infrastructure/database/schema.ts` (tipos gerados
pelo kysely-codegen) e `src/features/platform/infrastructure/jobs/job-registry.ts` (consumidores do outbox e mapa de
jobs), além de, provavelmente, `env.ts`, `docs/reference/environment.md` e `docs/how-to/operacao.md`. Pela regra de
paralelismo acima, W9 e W10 executam em sequência; a W9 foi entregue isoladamente (#71). O parágrafo anterior fica
como **histórico / posteriormente superado**; não resta wave paralelizável na retomada do B2C.

> **2026-10-06:** a W4 é executada como **CP2** do [Core Design System Luxtory](#core-design-system-luxtory--cp1cp5-2026-10-06)
> (CP1 Core + Lab → GATE-COPY-W4 → CP2 = W4); Auth e Admin migram depois (CP3, CP4) e não bloqueiam a W4.

### Wave 0 — Fundação

- **Goal**: base executável e verificável, sem nenhuma regra de negócio.
- **IDs**: TECH-010 · TECH-011 · TECH-100 (SAST, dependências, segredos) · TECH-110 (camadas de teste) · ADR-001 ·
  ADR-0002 · ADR-0003.
- **Scope (slices/files)**:
  - Scaffold com versões exatas (`save-exact`), lockfile commitado e `engines.node: "22.x"`: `next` 16.3.6 ·
    `react`/`react-dom` 19.3.0 · `typescript` 6.0.3 · `@types/node` 22.20.4 · `@types/react`/`@types/react-dom`
    19.3.0 · `eslint` 10.11.0 + `eslint-config-next` 16.3.6 · `prettier` 3.9.9 · `vitest` e
    `@vitest/coverage-v8` 5.0.2 · `@playwright/test` 1.63.0 + `@axe-core/playwright` 4.13.0 · `zod` 4.6.5 ·
    `dbmate` 2.36.0 · `embedded-postgres` 17.10.0-beta.17 (só testes) · `pg` 8.23.0 · `yaml` 2.9.1 + `ajv` 8.20.0 +
    `ajv-formats` 3.0.1.
  - `src/app/` (rotas só delegam a `src/features/<módulo>/presentation`): layout com o CSS do DS e fontes via
    `next/font/local`; `GET /v1/health` e `GET /v1/version` (já no OpenAPI); rota interna `/lab` com `noindex`, 404
    com `VERCEL_ENV=production`, servindo só arquivos permitidos de `src/design-system/` (ADR-0003).
  - `src/features/platform/`: validação de env (Zod, lê só chaves conhecidas), logger JSON com `correlation_id`,
    relógio injetável (`Clock`). Os módulos do TECH-011 nascem como slices em `src/features/` na wave que os usa.
  - `tests/` espelhando `src/`; `scripts/trace.mjs` (tags REQ/PD/INV/TECH/EC/CONC, relatórios JSON do Vitest e do
    Playwright); `migrations/` vazia.
  - Contratos: placeholders de `docs/api/openapi.yaml` e `docs/api/asyncapi.yaml` preenchidos — um arquivo de
    contrato cada (`CLAUDE.md`).
  - `## Commands` preenchido em `CLAUDE.md` e `AGENTS.md`; `[CUSTOMIZE]` preenchidos em
    `.github/workflows/ci.yml`, `.claude/rules/testing.md`, na tabela do `/verify` e no `/deploy`.
  - `docs/reference/environment.md`; `docs/security/threats/platform.md` (STRIDE de `/v1/*`, `/lab` e pipeline);
    ADRs 0004–0006 e índice `docs/adr/README.md`.
  - CI/CD, ignores e camadas de teste descritos nas subseções abaixo.
- **Depends on / parallel with**: — (fundação, sempre sequencial).
- **Acceptance criteria**:
  - `[TECH-110] PG embutido sobe, desce e sobe migrations de fixture`;
    `[CONC-12] duas conexões: índice único parcial serializa inserções concorrentes`;
    `[TECH-056] /v1/health e /v1/version conformes ao OpenAPI`;
    `[ADR-0003] /lab com axe 0, sem overflow de 320 a 1920 px e 404 em produção`;
    `[REQ-100] varredura de terminologia cobre src/ e docs/api`.
  - `npm ci && npm run verify && npm run test:e2e` verdes localmente e na CI do PR.
  - `## Commands` do `CLAUDE.md` sem `<placeholder>`;
    `git diff --stat origin/main -- docs/specs/canonical activate-ultronpx.mjs` vazio.
- **Goal command**: `/goal npm ci && npm run verify && npm run test:e2e exit 0, gh pr checks for the W0 PR are all green, CLAUDE.md ## Commands has no <placeholder>, and git diff --stat origin/main -- docs/specs/canonical activate-ultronpx.mjs is empty, stop after 5 tries`
- **Desvios da execução (2026-09-25, com evidência — ADR-0004)**: ESLint **9.39.5** em vez de 10.11.0 (os plugins do
  `eslint-config-next` 16.3.6 só aceitam ESLint ≤ 9; o `create-next-app` 16.3.6 instala `^9`); fontes pelo
  `fonts.css` do Design System, sem `next/font/local` (evita família duplicada; preload na W4); jobs da CI com os
  nomes do esqueleto (`lint`, `typecheck`, `test`, `security`) + `e2e`, `migrate`, `deploy`, em vez de `quality`
  (conteúdo existente só é estendido).
- **Status**: ✅ concluída em 2026-09-26 — PR #3, squash `d4cbc87` em `main`; pipeline de `main` verde (`migrate` com
  preflight, `deploy` em Production `gru1`); smoke tests em https://branded-second-home.vercel.app: `/v1/health` 200,
  `/v1/version` = `d4cbc87`, `/lab` 404, `/favicon.ico` 200.

#### W0 — `## Commands` (CLAUDE.md e AGENTS.md)

| Comando | Script |
|---|---|
| Dev | `npm run dev` (PG local com `npm run db:start`) |
| Test | `npm test` — unit + db (PG real) + contratos + DS |
| E2E | `npm run test:e2e` |
| Lint | `npm run lint` — ESLint + `prettier --check` |
| Typecheck | `npm run typecheck` |
| Coverage | `npm run coverage` — falha abaixo de 80% em `src/features/**/{domain,application}/**` |
| Migrations | `npm run db:new -- <nome>` · `npm run db:check` (sobe, desce tudo, sobe de novo) |
| Trace | `npm run trace -- --expect <IDs>` · `npm run trace -- --gate` |
| Verify | `npm run verify` = lint + typecheck + coverage + DS + db:check + build |
| Deploy staging | push de branch → Preview da Vercel |
| Deploy prod | **só pela CI**: `.github/workflows/ci.yml`, jobs `migrate` → `deploy` em `main` |

#### W0 — CI/CD

- `quality` (PR e `main`): `npm ci` → `npm run verify`.
- `e2e` (PR e `main`): `npm run test:e2e` com `channel: 'chrome'` (Chrome já vem no `ubuntu-latest` e está no
  WSL: sem download de browser).
- `security` (PR e `main`): gitleaks (mantido) + `npm audit --omit=dev --audit-level=high` + Semgrep CE (SAST
  gratuito em repo privado; CodeQL exige GitHub Advanced Security).
- `migrate` (push em `main`, depois dos três): `dbmate up` com o secret `DATABASE_URL_MIGRATIONS` (pooler em modo
  sessão, IPv4). Secret ausente → falha explícita.
- `deploy` (depois do `migrate`): `vercel pull` / `vercel build --prod` / `vercel deploy --prebuilt --prod` com o
  secret `VERCEL_TOKEN` (org e project IDs como variáveis não secretas).
- `vercel.json`: `git.deploymentEnabled.main = false` (produção só pela CI, sem corrida migração × deploy e sem
  depender de branch protection) e `regions: ["gru1"]`.
- Orçamento de minutos (repo privado Free: 2.000 min/mês): 3 jobs por push, cache do npm, `cancel-in-progress`.

#### W0 — Ignores do `activate-ultronpx.mjs`

- Entra em `.prettierignore`, `ignores` do `eslint.config.mjs`, `exclude` do `tsconfig.json`, `test.exclude` e
  `coverage.exclude` do `vitest.config.ts`, `testIgnore` do `playwright.config.ts`, `.semgrepignore`,
  `.gitleaks.toml` (regras padrão + exceção do caminho), `.vercelignore` e na varredura de terminologia
  (`CLAUDE.md`: "any other tool"). Nenhum script o importa ou executa.
- A validação de env não exige nem remove `ULTRONPX_PURCHASE_EMAIL`.
- O `.prettierignore` também cobre `*.md`, `docs/`, `src/design-system/` e `migrations/`: o hook de formatação ao
  salvar não reformata canônicos, `CLAUDE.md`, `NOTES.md` nem o Anexo A.

#### W0 — Catálogo de variáveis de ambiente (só nomes; `docs/reference/environment.md`)

| Nome | Onde | Wave |
|---|---|---|
| `DATABASE_URL_MIGRATIONS`, `VERCEL_TOKEN` | secrets do GitHub (+ `DATABASE_URL_MIGRATIONS_STAGING` se D3) | W0 |
| `VERCEL_ENV`, `VERCEL_GIT_COMMIT_SHA` | Vercel, só leitura | W0 |
| `DATABASE_URL`, `CRON_SECRET` | Vercel (Production, Preview, Development) → **só Production** desde a decisão D3 (2026-09-26, [ADR-0007](../adr/0007-ambientes-pre-lancamento-sem-staging.md)) | W1 |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Vercel | W2 |
| `AUTH_MODE` (`supabase` ou `test`; `test` é recusado se `VERCEL_ENV` existir) | local e CI | W2 |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Vercel (sensitive) | W5 |
| `SUPABASE_SECRET_KEY`, `PII_ENCRYPTION_KEYRING`, `PII_ENCRYPTION_ACTIVE_KEY_ID`, `PII_HMAC_KEY` | Vercel (sensitive, só servidor) | W7 |
| `PII_HMAC_KEYRING`, `PII_HMAC_ACTIVE_KEY_ID` — substituem `PII_HMAC_KEY` (anel com rotação online, [ADR-0020](../adr/0020-party-cifrada-e-delegacao.md)) | Vercel (sensitive, só servidor) | W7 |
| `NEXT_PUBLIC_SITE_URL` | Vercel | W7 |
| `PAYMENT_GATEWAY` (`fake`, recusado em produção) | Preview, Development, CI | W19 |
| `ULTRONPX_PURCHASE_EMAIL` | fora do catálogo: nem exigida nem removida | — |

`.env.example` está ignorado pelo `.gitignore` (regra `.env*`), por isso o catálogo versionado vive em
`docs/reference/environment.md`.

#### W0 — Camadas de teste (TECH-110)

| Camada | Como | Estreia |
|---|---|---|
| Unit | Vitest (projeto `unit`) | W0 |
| PostgreSQL real | Vitest (projeto `db`) + `embedded-postgres` 17.10: pasta de dados em ext4; banco-modelo migrado e clonado por arquivo de teste; script de compatibilidade Supabase (papéis `anon`/`authenticated`, `auth.uid()`) | W0 |
| Contratos API/PSP/webhook | Ajv contra `docs/api/openapi.yaml`; PSP e webhook contra o port e o fake | W0 / W19 |
| E2E | Playwright + axe sobre `next build && next start` com PG embutido; login por emissor de JWT de teste a partir da W2 | W0 |
| Concorrência | N conexões reais com barreira determinística | W0 / W1 |
| Autorização/RLS | `SET LOCAL ROLE` + claims em PG real | W2 |
| Falhas | fakes com falha injetada (outbox, beacon, PSP, queda entre etapas) | W1 / W9 / W19 |
| Tempo | `Clock` injetável + casos do TECH-110 | W8 |
| INV transversais | consultas SQL de INV-1…INV-6 após todo teste `db`; reusadas pela conciliação da W30 | W10 |

#### W0 — ADRs

- **0004 — Toolchain, bibliotecas e pipeline**: tabela decisão · versão · justificativa de 1 linha. Cobre Node 22.x;
  UI (classes `lx-*` + componentes React finos, sem biblioteca de componentes); validação (Zod); e-mail (só o do
  Supabase Auth; e-mail transacional aguarda D4; notificações dentro do app); observabilidade (logs JSON com
  `correlation_id` + Observability nativa da Vercel para métricas e erros não tratados, sem fornecedor extra —
  ADR-0002); Storage (não usado enquanto nenhum requisito armazenar arquivo; quando usado, privado — TECH-100);
  contrato único OpenAPI/AsyncAPI; i18n por dicionário tipado por slice; outbox disparado após o commit via
  `after()` + varredura por cron; jobs em `/api/jobs/*` fora de `/v1` (o Vercel Cron só faz GET); deploy só pela
  CI; Semgrep.
- **0005 — Testes com PostgreSQL real sem Docker**: PG embutido, banco-modelo clonado, compatibilidade Supabase,
  autenticação de teste, `channel: 'chrome'`. Limite assumido: GoTrue e Supavisor só em staging/preview.
- **0006 — Acesso a dados**: schema `app`; papel de aplicação sem UPDATE/DELETE em ledgers, snapshots, versões e
  auditoria (TECH-052); migrations como owner só pela CI; aplicação via Supavisor em modo transação (IPv4);
  leituras no servidor sob RLS (`SET LOCAL ROLE` + claims verificados); Data API do Supabase desligada (ADR-002 do
  `03`).

#### W0 — Bibliotecas das waves seguintes (fixadas no ADR-0004, instaladas só na wave que as usa)

- W1: `kysely` 0.29.6, `kysely-codegen` 0.20.0 (tipos gerados do banco migrado, nunca o contrário),
  `@vercel/functions` 3.9.9.
- W2: `@supabase/ssr` 0.12.7 e `@supabase/supabase-js` 2.117.2, só para Auth.
- W5: `@upstash/ratelimit` 2.2.0 e `@upstash/redis` 1.39.0.
- W8: `temporal-polyfill` 1.0.5 · W9: `drand-client` 1.4.2 · W16: `decimal.js` 10.6.0 · W30: `canonicalize` 5.1.0.
- OpenTimestamps chamado direto por HTTP (o pacote npm está sem manutenção desde 2022).

### Wave 1 — Núcleo de commands

- **Goal**: todo command passa por um único pipeline, idempotente e auditável (TECH-054).
- **IDs (dona)**: REQ-015, REQ-098. **TECH**: TECH-002, TECH-011, TECH-051, TECH-053, TECH-054, TECH-056, TECH-090,
  TECH-091, TECH-092, ADR-005, ADR-006.
- **Scope (slices/files)**: `platform`.
  - Migrations: schema `app` e papéis (ADR-0006); `operation` (TECH-002), `idempotency_record` (ADR-006),
    `audit_log` só-inserção sem dado pessoal bruto (TECH-092; o selo fica na W30), `outbox` (TECH-091),
    `notification` (notificação dentro do app).
  - `executeCommand` segue o TECH-054 em READ COMMITTED (ADR-005), trava na ordem do TECH-053 e refaz com a mesma
    chave em deadlock/timeout.
  - Registro fechado de commands (TECH-051) organizado pelos módulos do TECH-011; códigos TECH-056 com causas
    funcionais em pt-BR (REQ-098) pela camada i18n por slice; mapeamento constraint → código (TECH-056).
  - Jobs em `/api/jobs/*` protegidos por `CRON_SECRET`, com registro de jobs separado do registro de consumidores
    do outbox; job `outbox` (disparo pós-commit + varredura).
  - AsyncAPI do outbox; runbook `docs/how-to/operacao.md` (cadências e segredos, TECH-001). Sem telas.
- **Depends on / parallel with**: W0; sequencial (base de todos os commands).
- **Acceptance criteria**: `[REQ-015][PD-011] todo command registrado grava operation e audit_log com ator, parte
  representada, papel, instante, objeto, operation, base e antes/depois, sem dado pessoal bruto` (cobre
  automaticamente os commands futuros) · `[TECH-052] UPDATE/DELETE em audit_log falha` · `[ADR-006] mesma chave e
  payload repetem a resposta; payload diferente → ERR_IDEMPOTENCY_CONFLICT` · `[ADR-005] a transação do command
  roda em READ COMMITTED com locks explícitos` · `[TECH-053] lock fora da ordem é rejeitado` · `[CONC-12] jobs e
  retentativas em paralelo produzem um único efeito` · `[TECH-091] outbox entrega ao menos uma vez, o consumidor
  ignora duplicatas e falha de entrega não desfaz o domínio` · `[REQ-098] cada causa listada no REQ-098 tem código
  TECH-056 e mensagem pt-BR`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-015,REQ-098 exits 0, stop after 5 tries`
- **Status**: ✅ concluída em 2026-09-26 — PR #11, squash `d29bca7` em `main`, com as correções #12 (`7313248`,
  `db:password-verifier`) e #13 (`14d869d`, `DATABASE_URL` malformada → 503 nos jobs); `migrate` aplicou as 4
  migrations no Supabase; runbook pós-merge validado em Production (`dpl_GuKNeteuk3vd5FHdrBTKAmoHmY8n`, commit
  `14d869d`): cron `/api/jobs/outbox` 200 `job completed` (delivered 0, failed 0), sem erros nos logs, login do
  `luxtory_app` por SCRAM com TLS `verify-full`, zero grants para `anon`/`authenticated`/`service_role`.

### Wave 2 — Acesso administrativo

- **Goal**: staff entra com MFA e nada roda fora do guard.
- **IDs (dona)**: REQ-014. **TECH**: TECH-050, TECH-051, TECH-052, TECH-092, TECH-100, ADR-002.
- **Scope (slices/files)**: `identity`, `admin`.
  - Supabase Auth via `@supabase/ssr`, login por código enviado por e-mail (`proxy.ts` renova a sessão); MFA TOTP
    obrigatório (AAL2) para Admin e Super Admin (TECH-050).
  - `staff_role` criado por script de operação auditado, sem tela (BR-181).
  - Guard que nega por padrão (`user → party_delegation → party → holding | authorization_grant`, TECH-050/051);
    `authorization_grant` + `POST /v1/admin/authorization-grants` (REQ-014).
  - Leituras no servidor sob RLS; leitura administrativa auditada (TECH-052/092); CSRF por origem (TECH-100);
    emissor de JWT de teste (ADR-0005), recusado quando `VERCEL_ENV` existe.
  - Telas: login, MFA e estrutura do Admin. STRIDE `identity-admin`.
- **Depends on / parallel with**: W1; sequencial.
- **Acceptance criteria**: `[REQ-014] quem não tem grant válido (escopo e vigência) é negado` · `[TECH-050] Admin
  sem MFA (AAL1) é negado` · `[TECH-052] anon/authenticated não leem staff e grants` · `[TECH-100] POST com origem
  inválida → 403` · E2E de login com autenticação de teste e axe 0. Login real verificado em preview/staging (D3).
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-014 exits 0, stop after 4 tries`
- **Decisões de execução (aprovadas em 2026-09-26)**:
  - D-W2-1 — `authorization_grant.grantee_party_id` nasce `uuid` **sem FK**, como dívida transitória deliberada e
    fail-closed (não é o modelo definitivo): nenhum grant produtivo pode ser criado enquanto `party` não existir; a
    **W7 adiciona e valida a FK**. O grant nasce revogável, com revogação operacional auditada; revogação por API
    fica fora da W2.
  - D-W2-2 — sem hierarquia presumida entre Admin e Super Admin: um usuário pode ter os dois papéis e o guard registra
    o papel exercido.
  - D-W2-3 — Auth real só em Production enquanto a D3 estiver adiada; Previews sem variáveis do Supabase canônico. A
    ausência delas não quebra o build: a recusa ocorre quando o Auth real é usado. Autenticação de teste só local e na
    CI (ADR-0005 §7).
  - D-W2-4 — e-mail de staff em `auth.users` é PII: a W2 aciona a reavaliação da D3; decisão da Luxtory: continuar sem
    staging (registrada no [ADR-0007](../adr/0007-ambientes-pre-lancamento-sem-staging.md)).
  - `CRITICAL_COMMANDS` permanece exatamente a tabela fechada do TECH-051; operações não críticas (REQ-095) ficam em
    registro separado.
  - `@supabase/supabase-js` **2.116.0** em vez de 2.117.2 (cooldown de 7 dias do `.npmrc`; ADR-0004).
- **Status**: ✅ concluída em 2026-09-27 — PR #14 (squash `3d9b6b2`) e PR #15 (`13befad`: cadastro do TOTP guiado em
  três passos e "Reenviar código"); `migrate` aplicou `staff_role`, `authorization_grant` e `rls_reader_membership`;
  1º login real em Production (código por e-mail + TOTP → `/admin` com Admin e Super Admin) validado pela Luxtory;
  conferência só leitura: 1 fator TOTP verificado criado depois do deploy e nenhum não verificado, sessão AAL2,
  2 `assign_staff_role` com `audit_log` correspondente, logs sem e-mail, código ou token.

### Wave 2B — Fundação de UI de produto (mobile-first)

- **Goal**: toda superfície de produto nasce mobile-first, com paridade funcional, sobre um shell e padrões únicos —
  o Admin é o primeiro consumidor, não o limite ([ADR-0009](../adr/0009-superficies-de-produto-mobile-first.md)).
- **IDs (dona)**: nenhum (sem REQ novo, migration, API ou regra de negócio). **TECH**: TECH-100 (sem mudança de
  superfície de ataque), ADR-0003, ADR-0009.
- **Scope (slices/files)**: `src/design-system/` (CSS `lx-app-*`, `lx-page-header`, wrappers React finos só para o
  que tem comportamento ou estrutura repetida), `admin` e `identity` (só `presentation`), docs e testes.
  - Regra global: mobile-first com paridade funcional (toda função alcançável e concluível a partir de 320 px);
    exceção só como decisão explícita de produto registrada na spec. `check-hardcodes` recusa `@media (max-width…)`
    de largura; helper de E2E responsivo compartilhado.
  - Shell das áreas logadas (`lx-app-*`): abaixo de `lg`, barra superior (logo oficial e botão de menu; o título fica
    no cabeçalho da página) e gaveta (`lx-mobile-nav`); a partir de `lg`, navegação lateral. O shell recebe `navItems` por composição na camada de
    apresentação, não conhece regra de negócio, e nenhum slice importa internals de outro.
  - Layout focado para `/entrar` e `/entrar/mfa` (só visual); padrão de página; estados vazio, erro, acesso negado,
    indisponível e carregando.
  - **Consumer-driven**: painel, selo, estado ou token novo só entra se `/admin`, o Auth ou a demonstração necessária
    no Lab o consumirem. Tabela, filtros, formulários de produto, barras de ação, stepper, calendário, gráficos,
    toasts e navegação inferior ficam para a wave que os usar (tabela e formulários: W3).
- **Depends on / parallel with**: W2; sequencial. A W3 depende da W2B.
- **Checkpoints**: (1) regra global, documentação, shell e início do Admin → capturas 390/1440 px com a navegação em
  `night` e em `paper` → aprovação visual da Luxtory antes de seguir; (2) layout focado, estados, smoke Playwright
  WebKit e gates → PR com CI verde, parado antes do merge.
- **Acceptance criteria**: toda tela da W2B com axe 0 a 390 e 1440 px, sem overflow horizontal não intencional do
  documento de 320 a 1920 px, zero erro de console e fluxo principal executado a 390 px com toque · shell correto a
  1023 e 1024 px; gaveta aberta fecha ao cruzar o `lg` e o foco volta a um lugar válido · teclado (skip link, foco
  visível, foco preso e devolvido pela gaveta, `aria-current`), alvos ≥ 44 px, movimento reduzido · smoke
  Playwright WebKit do shell e do login · testes do DS verdes e nenhum `max-width` em media query · E2E de login, MFA
  e acesso ao Admin sem regressão.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and the W2B acceptance criteria in docs/plan/implementation-waves.md pass, stop after 4 tries`
- **Status**: ✅ concluída em 2026-09-27 — PR #16 (squash `9d6e3c7`): ADR-0009, App Shell (`lx-app`), cabeçalho e
  seção de página, layout focado (`lx-focused`) para login, segundo fator e estados, navegação `night` aprovada no
  checkpoint 1, smoke Playwright WebKit na CI; `migrate` sem pendência (`Applied: 7 / Pending: 0`); Production
  verificada (`/entrar`, `/entrar/mfa`, `/admin` e os 6 logos por chave do manifest), sem mudança no banco.

### Wave 3 — Catálogo + Admin

- **Goal**: vincular corretamente Brand Partner, Concept (com versões), Edition e Residence, com Investor só sob
  autorização.
- **IDs (dona)**: REQ-020, REQ-027. **TECH**: TECH-051.
- **Scope (slices/files)**: `catalog`, `admin`.
  - Migrations: `brand_partner`; `concept_version` (elementos essenciais, especificação para apresentação comercial
    — BR-013, `approval_refs`, estados do REQ-096); `edition` (região, modalidade, condições comerciais registradas
    — BR-031, trava de estrutura); `residence` (versão do Concept imutável, fuso IANA, Investor com autorização
    registrada — BR-310).
  - Commands Admin sob guard e auditoria (REQ-095); encerramento de Brand Partner bloqueia Concepts e Editions
    novos (BR-021); exposição pública só com autorização registrada (BR-015, P-8); textos registrados passam pela
    checagem de terminologia (REQ-100/101).
  - API `POST /v1/admin/{brand-partners,concept-versions,editions,residences}` + `approve` e `terminate`; telas
    Admin; componente de tabela entra no DS (spec + Lab + teste).
- **Depends on / parallel with**: W2B (shell e padrões de página); sequencial.
- **Acceptance criteria**: `[REQ-020] Residence sem Concept aprovado é recusada; oferta só existe via Edition` ·
  `[REQ-027] Residence de Investor sem autorização registrada é recusada; com autorização, existe sem adquirente e
  a Edition aceita Owner, Co-Owner ou ambas enquanto aberta` · `[BR-025] nova versão do Concept não altera
  Residence existente` · `[BR-021] Brand Partner encerrada bloqueia Concept e Edition novos` · `[REQ-100] texto com
  termo vedado é recusado` · contratos OpenAPI.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-020,REQ-027 exits 0, stop after 4 tries`
- **Decisões de execução (aprovadas em 2026-09-27;
  [ADR-0010](../adr/0010-catalogo-versoes-e-mutacoes-do-admin.md), spec [`catalog`](../specs/catalog.md))**:
  - BR-025: `register_residence` é o evento de aprovação comercial — grava o instante e fixa a versão vigente do
    Concept; a versão fixada nunca muda.
  - D-W3-1 — `investor_authorization` próprio, sem dado pessoal: Concept, referência estável do instrumento,
    vigência e revogação; a Residence referencia `investor_authorization_id`; a **W7** acrescenta o vínculo com a
    `party` sem reescrever registros.
  - D-W3-2 — lista de registros (`lx-record-list`) em vez de tabela; sem filtros (nenhum consumidor na W3).
  - D-W3-3 — autorização de exposição da marca (BR-015, P-8) registrada por Brand Partner, uma vez; o encerramento não
    a apaga (histórico preservado); a W4 a consome.
  - D-W3-4 — depois de `terminated_effective_at`, novos usos da marca são recusados (Concept, versão, aprovação,
    Edition, autorização de Investor, Residence, exposição). Direitos sobreviventes não modelados → fechado para
    falhas como **limitação temporária**, não regra nova; BR-022/023 não são redefinidas.
  - D-W3-5 — fechamento em Production sem dados fictícios (catálogo append-only, sem staging).
  - Checagem de terminologia lexical = defesa complementar; o gate editorial é a aprovação humana da versão.
  - Entrada única dos commands do Admin (API e Server Actions) com papel exercido explícito e auditado, sem hierarquia
    entre Admin e Super Admin (ADR-0008).
  - Alteração de modalidade e trava da estrutura da Edition ficam na W8 (dona do REQ-022); a W3 cria a Edition com a
    modalidade.
- **Status**: ✅ concluída — PR #17 (squash `e221082`) e PR #18 (`b1cf06a`, correção do teste de `lock_timeout`).

### Wave 3B — Camada de comunicação

- **Goal**: toda página pública nasce de uma estratégia de comunicação aprovada — Framework Mestre e preenchimentos por
  Protagonista —, sem inventar fatos nem reinterpretar a estratégia a cada página
  ([ADR-0011](../adr/0011-camada-de-comunicacao-publica.md), spec [`communication`](../specs/communication.md)).
- **IDs**: nenhum dono (sem REQ novo, migration, API ou tela). Guardrails citados: BR-373, BR-374, REQ-100…REQ-104,
  `03` §13; nos preenchimentos, fatos só por ID.
- **Scope (slices/files)**: `docs/specs/communication.md` (contrato); `docs/specs/communication/` (`framework-mestre.md`,
  `luxtory.md`, `b2c.md`, `brand-partners.md`); ADR-0011; `tests/communication.test.ts`; ponteiros em `CLAUDE.md`,
  `AGENTS.md`, índices de `docs/`, `docs/reference/design-system.md` §2/§11 e skill `frontend-design`.
  - Jornadas B2C e Brand Partners separadas, sem links entre si; B2C é um único Protagonista (Owner e Co-Owner como
    modalidades).
  - Páginas e CTA de Brand Partners não existem no `02` §2: entram no `02` antes de qualquer código B2B (`P-BP-01` em
    `docs/specs/communication/brand-partners.md`).
- **Depends on / parallel with**: W3; sequencial (fecha antes da W4).
- **Checkpoint**: decisões estratégicas propostas com recomendação e aprovadas pela Luxtory antes do fechamento —
  realizado em 2026-09-29 (todas as `D-*` aprovadas).
- **Acceptance criteria**: `[ADR-0011]` IDs canônicos citados existem · referências D/H/P definidas nos registros ·
  seções mínimas presentes · links internos resolvem · todas as `D-*` registradas como aprovadas · canônicos e
  `activate-ultronpx.mjs` intactos · `npm run verify` verde.
- **Goal command**: `/goal npm run verify exits 0 including tests/communication.test.ts, every D-* decision in docs/specs/communication/ is recorded as approved, and git diff --stat origin/main -- docs/specs/canonical activate-ultronpx.mjs is empty, stop after 3 tries`
- **Status**: ✅ concluída — PR #19 (squash `846b2e8`).

### Wave 3C — Framework B2C como fonte canônica da comunicação B2C

- **Goal**: o Framework Mestre de Estratégia de Comunicação B2C, entregue pela Luxtory em 2026-09-30, é a fonte
  canônica principal da comunicação B2C; todo documento ou código divergente é ajustado ou substituído, sem alterar o
  modelo de negócio ([ADR-0012](../adr/0012-framework-b2c-fonte-canonica-da-comunicacao-b2c.md), spec
  [`communication`](../specs/communication.md)).
- **IDs**: nenhum dono. Guardrails citados: BR-373, BR-374, BR-380, REQ-100, REQ-101, REQ-104, `03` §13.
- **Scope (slices/files)**: `docs/specs/communication/framework-b2c.md` (cópia byte a byte, congelada);
  `docs/specs/communication/b2c.md` (substituído pela aplicação: limites L1–L9, objeções com IDs, mapa de páginas,
  registro); contrato `docs/specs/communication.md`; escopo de `luxtory.md` §1–§3, `framework-mestre.md` e `D-LX-07`
  a Brand Partners até o Framework B2B (`P-LX-05`); ADR-0012; `tests/communication.test.ts`; guardas lexicais
  (`src/features/catalog/domain/terminology.ts`, `tests/terminology.test.ts`, teste de terminologia do DS); ponteiros em
  `CLAUDE.md`, `AGENTS.md`, índices, DS ref §2/§11, skill `frontend-design`; CTA do Lab.
- **Depends on / parallel with**: W3B; sequencial (fecha antes da W4).
- **Checkpoint**: decisões aprovadas pelo fundador em 2026-09-30 (Framework como fonte canônica; `D-B2C-12`) e
  2026-10-01 (`D-B2C-13`, `D-B2C-14`, `D-B2C-15`).
- **Acceptance criteria**: `[ADR-0012]` sha256 do Framework B2C igual ao recebido · toda referência ao Framework
  resolve · nenhuma decisão ou hipótese substituída citada fora dos registros · `b2c.md` sem decisões só de Brand
  Partners · `[REQ-101]` guarda de disponibilidade ou uso sem limite · canônicos e `activate-ultronpx.mjs` intactos ·
  `npm run verify` verde.
- **Goal command**: `/goal npm run verify exits 0 including tests/communication.test.ts and tests/terminology.test.ts, docs/specs/communication/framework-b2c.md matches the pinned sha256, no superseded D-* or H-* is cited outside a register row, and git diff --stat origin/main -- docs/specs/canonical activate-ultronpx.mjs is empty, stop after 3 tries`
- **Status**: ✅ concluída — PR #21 (squash `7818aab`).

### Wave 3D — Framework Brand Partners como fonte canônica da comunicação Brand Partners

- **Goal**: o Framework Mestre de Estratégia de Comunicação Brand Partners, entregue pela Luxtory em 2026-10-01, é a
  fonte canônica da comunicação Brand Partners, com o mesmo arranjo do B2C, sem alterar o modelo de negócio
  ([ADR-0013](../adr/0013-framework-brand-partners-fonte-canonica.md), spec [`communication`](../specs/communication.md)).
- **IDs**: nenhum dono. Guardrails citados: BR-010…BR-025, BR-040…BR-043, BR-350, BR-374, BR-380, REQ-101, REQ-104,
  `03` §13.
- **Scope (slices/files)**:
  - Framework e aplicação:
    - `docs/specs/communication/framework-brand-partners.md` — cópia byte a byte, congelada;
    - `docs/specs/communication/brand-partners.md` — substituído pela aplicação: limites L1–L10, 12 objeções com IDs,
      mapa de páginas, registro.
  - Base e método:
    - `luxtory.md` fica só com guardrails, fatos e nomenclatura; Mentor, personalidade e tom passam aos Frameworks;
      `D-LX-02` a `D-LX-05` e `D-LX-07` substituídas; `P-LX-05` resolvida;
    - `framework-mestre.md` substituído.
  - Decisões: contrato generalizado; ADR-0013.
  - Testes: `tests/communication.test.ts` com os dois Frameworks; guarda lexical de receita, demanda ou remuneração
    garantidas no catálogo e nas varreduras.
  - Ponteiros em `CLAUDE.md`, `AGENTS.md`, índices, DS ref §2/§11 e skill `frontend-design`.
  - Páginas e CTA Brand Partners seguem fora do escopo de qualquer wave até a superfície entrar no `02` (`P-BP-01`).
- **Depends on / parallel with**: W3C; sequencial.
- **Checkpoint**: Framework entregue e "mesmos passos do B2C" pedidos pelo fundador em 2026-10-01 (`D-BP-11`,
  `D-BP-12` pelo mesmo critério do B2C).
- **Acceptance criteria**:
  - `[ADR-0013]`:
    - sha256 de cada Framework igual ao recebido;
    - toda referência aos Frameworks resolve;
    - cada aplicação cita só o próprio Framework;
    - nenhuma decisão ou hipótese substituída é citada fora dos registros.
  - `[REQ-101]`: a guarda recusa receita, demanda ou remuneração garantidas.
  - Canônicos e `activate-ultronpx.mjs` intactos.
  - `npm run verify` verde.
- **Goal command**: `/goal npm run verify exits 0 including tests/communication.test.ts and tests/terminology.test.ts, both frameworks match their pinned sha256, no superseded D-* or H-* is cited outside a register row, and git diff --stat origin/main -- docs/specs/canonical activate-ultronpx.mjs is empty, stop after 3 tries`
- **Status**: ✅ concluída — PR #23 (squash `95f83fe`).

### Wave 4 — Discovery público

- **Goal**: o visitante percorre Coleção → Concept → Edition/oferta, só com leitura.
- **IDs (dona)**: REQ-100, REQ-101. **TECH**: ADR-001, ADR-0003.
- **Scope (slices/files)**: `catalog` (presentation); `src/design-system/` (componentes React finos sobre `lx-*`,
  ADR-0003). Páginas renderizadas no servidor, lidas como `anon` sob RLS (as políticas de leitura pública do
  catálogo entram nesta wave). Exibem só a especificação do Concept e as condições comerciais da Edition registradas
  pela Luxtory — nenhum preço ou número calculado pelo software (ADR-001). Frame tipográfico sem fotografia (P-1);
  `ConceptCredit` só com autorização; metadata. Sem endpoint novo; o botão de interesse entra na W6.
  - Comunicação (W3C): fonte canônica = Framework B2C (`docs/specs/communication/framework-b2c.md`, ADR-0012);
    páginas, papéis, conscientização e estágios dos 5Ps vêm do mapa de `docs/specs/communication/b2c.md` §8, que
    inclui Home e "Como funciona" — a W4 ajusta o próprio escopo a partir dele e decide o conteúdo público de cada
    Concept. A Home segue estritamente o Brief Narrativo do Framework (§12); CTA conforme `D-B2C-13`; limites L1–L9 de
    `b2c.md` §2. Brief de cada página em `docs/specs/catalog.md`; checklist de `docs/specs/communication.md` no aceite.
- **Depends on / parallel with**: W3, W3C; sequencial.
- **Acceptance criteria**: `[REQ-100] nenhum termo vedado nem preço por dia para Co-Owner` · `[REQ-101] nenhuma
  promessa de rentabilidade, valorização, liquidez ou renda` · `[REQ-022] Concept sem Edition aparece sem oferta` ·
  E2E com axe 0 em 390 e 1440 px e sem overflow de 320 a 1920 px.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-100,REQ-101 exits 0, stop after 4 tries`
- **Escopo e decisões de execução (aprovados em 2026-10-01;
  [ADR-0014](../adr/0014-discovery-publico-leitura-anonima-csp-e-publicacao.md), spec [`catalog`](../specs/catalog.md)
  §13)**:
  - Páginas: Home (`/`, Unaware → Product Aware, arco completo, PICTURE = Hero), Como funciona (`/como-funciona`,
    PROOF → PUSH), Coleção (`/colecao`, PROOF → PUSH) e Concept (`/colecao/[conceptId]`, PUSH + prova necessária), com
    as Editions e a oferta dentro do Concept. Interesse (W6) e páginas Brand Partners (`P-BP-01`) fora.
  - CTA da Home e do Como funciona por disponibilidade (`D-B2C-13`, `D-B2C-16`): Edition publicada → "Conheça as
    Residence Editions" (primeira oferta da Coleção); só Concepts → "Conheça os Residence Concepts"; nenhum Concept →
    sem CTA para a Coleção; dados indisponíveis → estado desconhecido, nunca tratado como "sem Edition".
  - Coleção em dois grupos sem repetição: Residence Editions (Concepts com Edition) primeiro, Residence Concepts (ainda
    sem Edition) depois. Configurações canônicas do Co-Owner (`01` §8.1) só no Como funciona, no PROOF, como detalhe
    secundário. Tríade do Framework com Patrimônio → Posse; no Co-Owner, sempre Ação da SPE proprietária + Direito de
    Uso (L1, `P-LX-03`).
  - Técnica mantida das decisões de 2026-09-29: Concept público = versão aprovada + exposição da marca autorizada +
    antes da eficácia do encerramento (limitação temporária que não redefine BR-021/022/023); menor conteúdo público
    (sem elementos essenciais nem premissas); URL por uuid e ordem de registro; portão `PUBLIC_SITE` fechado em
    Production (Data API desligada, sem rota externa ao catálogo); CSP com nonce; sem cache; Frames tipográficos (P-1);
    Admin identifica o conteúdo publicado.
- **Checkpoints**: (1) Checkpoint Visual — Home, Como funciona, Coleção, Concept com e sem Edition, menu do celular
  aberto e Admin com "Público no site", a 390 e 1440 px, sem push → aprovação de copy, narrativa, hierarquia, layout e
  estética; (2) gates, E2E, trace e PR draft com CI verde, parado antes do merge.

### Wave 4.1 — Coleção: discovery curatorial (2026-10-07)

- **Status:** concluída em `main` (#36, `3c26d60`); Production confirmada pelo fundador na repriorização BP0.
- **Goal**: a `/colecao` final como discovery curatorial (spec `catalog.md` §13.12, `D-B2C-21`), sem fase visual
  intermediária: os checkpoints convergem para uma única experiência.
- **IDs**: REQ-020, REQ-022, REQ-100, REQ-103 (complementa a W4). **TECH**: TECH-002, TECH-033, TECH-100.
- **Fases (sequenciais)**: **A** brief + contrato mínimo + mockups → checkpoint do fundador · **B** migrations
  reversíveis (vocabulários, classificações e atributos da versão do Concept, `concept_media`, `concept_curation`,
  `edition_reference_value`), OpenAPI do Admin antes dos handlers, Admin, leitura pública (`anon`), mídia (storage
  privado + rota do domínio + STRIDE) e funções de busca/filtro; a página pública não muda → checkpoint com seed ·
  **C** página final, estados, responsividade, acessibilidade e E2E → Checkpoint Visual → PR → CI → merge → deploy.
- **Depends on / parallel with**: W4 (✅); sequencial; não toca Auth, Admin de outros módulos nem Club.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-020,REQ-022,REQ-100,REQ-103 exits 0, stop after 3 tries`

### BP0 — Product Gate + contratos (2026-10-09)

- **Goal:** tornar BP1 implementável sem decisões materiais inventadas e registrar BP2 como evolução planejada.
- **Scope:** `02` v4.2 (REQ-028/029), `03` v3.14 (TECH-057/058),
  `docs/specs/communication/brand-partners.md`, `docs/specs/catalog.md` §14 e este roadmap; sincronização mínima
  de `AGENTS.md`, `CLAUDE.md`, `docs/specs/README.md` e ponteiros vigentes em `communication.md`. Sem novo ADR.
  REQ-028 resolve `P-BP-01`; `P-BP-02` permanece aberta e não bloqueia BP1.
- **Depends on / parallel with:** W4.1; sequencial. Escopo e execução documental autorizados pelo fundador.
- **Acceptance criteria:** rotas/CTA, briefs, campos, submissão, privacidade, envio/abuso/idempotência/falhas,
  fronteiras do portal e sua entrada definidos; rastreabilidade atualizada; `01` e Framework inalterados;
  nenhum código, migration, dependência ou contrato executável alterado.
- **Gate documental:** `git diff --check`; testes existentes de comunicação e rastreabilidade, mais o teste do
  registro que lê `03`; conferência de links/IDs/contagens e integridade dos arquivos protegidos; uma execução
  final de `npm run verify`, sem E2E (instrução do fundador no checkpoint final).
  `npm run trace -- --gate` é alvo global do produto, não aceite de BP0.
- **Checkpoint:** revisar diff e divergências, parar antes de commit/push. BP1 não começa nesta execução.

### BP1 — Brand Partners Public MVP

- **Goal:** Luxtory apta a prospectar com `/brand-partner`, `/brand-partner/como-funciona` e formulário funcional
  na Home. **IDs (dona):** REQ-028. **TECH:** TECH-057, TECH-056, TECH-100, TECH-110.
- **Contrato/briefs:** [catalog §14](../specs/catalog.md#14-discovery-público-b2b-brand-partners-bp1); D-BP-13.
- **Scope (slices/files):**
  - OpenAPI em `docs/api/openapi.yaml` antes do handler; `POST /v1/brand-partner-contacts`, público, sem conta.
  - Rotas/layout B2B em `src/app`; apresentação/i18n, use case, port de envio e adapter Resend em `catalog`;
    rate limit distribuído/configuração e códigos de erro em `platform`; reuso do `SiteShell` e Core DS.
  - Validação server-side, honeypot, limite por origem/global via Upstash, secrets server-side, PII fora dos logs,
    idempotência do provedor, sucesso só com aceite e falha controlada. Sem persistência do contato, outbox ou CRM.
  - `src/proxy.ts`: restringir exclusão de prefixo `brand` aos assets reais de branding; `/brand-partner/**`
    passa pelo proxy e recebe CSP/nonce. Preservar CSP dos logos, com teste específico. Correção somente na BP1.
  - Configuração de ambientes e envio no runbook `docs/how-to/operacao.md`; dependências Upstash pelo fluxo normal;
    testes unitários/contrato/E2E, responsividade, acessibilidade e SEO. Sem migrations ou refatoração B2C.
- **Sequência:** OpenAPI + testes → endpoint/proteção/envio → formulário e páginas → Checkpoint Visual → gates
  → publicação por CI → smoke real. Preparação de configuração e revisão de comunicação podem avançar em paralelo.
- **Depends on / parallel with:** BP0; sequencial. P-LX-03 não bloqueia implementação técnica; é gate de
  comunicação antes do go-live das afirmações abrangidas. W7/W8, portal e `P-BP-02` não bloqueiam BP1.
- **Acceptance criteria:** `catalog` §14.7; só os cinco campos aprovados, CTA com destino funcional, navegação B2B,
  validação/abuso/falhas/retry testados, nenhum payload nos logs, nenhum contato no banco/Redis/browser;
  axe 0 a 390/1440 px, sem overflow 320–1920 px, fluxo por teclado/touch, CSP nas duas páginas, SEO próprio.
- **Gates de go-live:** caixa/remetente/credenciais, limites técnicos, acesso e retenção definidos operacionalmente,
  validação jurídica aplicável, copy/visual aprovados, P-LX-03 e smoke com dados sintéticos recebidos na caixa real.
  Privacidade: propósito do REQ-028, sem consentimento de marketing inventado; Preview com destino de teste.
- **Goal command:** `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-028,TECH-057 exits 0, stop after 3 tries`
- **Checkpoints:** visual antes de push; depois PR draft/CI verde antes de merge; publicação e smoke conforme
  autorização da BP1. REQ-029 não pode ser declarado implementado por esses gates.

### BP1.1 — Brand Partners Communication Upgrade (2026-10-12)

- **Goal:** a Brand Partner entende cedo o valor bilateral (para quem vive e para a marca), o mecanismo e a
  governança, com a copy e a composição do Decision & Approval Pack aprovado pelo fundador (D1–D7). **IDs:** nenhum
  novo; complementa REQ-028 (copy `D-BP-15`, nomenclatura `D-BP-16`, ADR-0016).
- **Contrato:** [catalog §14.9](../specs/catalog.md#149-bp11--brand-partners-communication-upgrade-2026-10-12).
- **Scope:** Framework Brand Partners de 2026-10-12 (troca do arquivo, sha256, aplicação); i18n e páginas em
  `catalog/presentation/brand-partners`; manifesto de mídia com placeholders M1–M5; complementos genéricos do Core
  (`SiteShell` `navAlign`/`action`/`menuTrigger`, `lx-steps--four`, `lx-media-placeholder`); E2E da BP. Sem mudança de
  rotas, portão, formulário, endpoint, OpenAPI, Resend, Upstash, B2C ou BP2.
- **Sequência:** documentos (ADR, aplicação, spec) → copy → Core → páginas → **Checkpoint 1 visual/editorial**
  (390/768/1440, parar) → **Checkpoint 2 técnico** (gates completos e prova de não vazamento com o portão fechado)
  → PR e merge só com autorização.
- **Gates de go-live:** P-LX-03, ensaio M1–M5 aprovado (`P-BP-03`, manifesto sem placeholder) e autorização expressa
  do fundador. CI verde não autoriza merge nem go-live. Desde 2026-10-12 o manifesto não tem placeholder: M1–M5 usam
  as fotografias provisórias do B2C (`D-BP-17`), sujeitas ao aceite visual final; merge e abertura do portão são
  autorizações separadas do fundador (checklist em `docs/how-to/operacao.md`).
- **Encerramento (2026-10-12): BP1.1 IMPLEMENTATION COMPLETE.** Aprovados pelo fundador: estratégia, arquitetura de
  informação, copy, Design System, Home, Como funciona, M1–M5 provisórias, responsividade, paridade tipográfica
  B2C → B2B e aceite visual final; diretriz de comunicação `D-BP-19`. O que falta para publicar é externo ao
  desenvolvimento (P-LX-03, direitos das fotografias, aviso de privacidade se exigido, configuração de Production,
  autorizações) e não reabre a wave.
- **Merge (2026-10-13):** PR #42 por squash → `main` @ `0f33dcf`; CI da `main` verde (lint, typecheck, test, e2e,
  security, migrate, deploy); Production com o B2C sem regressão e o portão fechado (`/brand-partner*` → 404).
- **Refinamento comercial pós-merge (2026-10-13, `D-BP-20`):** copy e composição visual, sem nova wave funcional —
  "O dilema da expansão" e "Uma nova lógica" (tensão → resposta), "Para a sua marca" sem a nota de limite, Luxchange,
  diagrama de "Para quem vive" no tamanho da Home B2C e títulos no papel de headline
  ([catalog §14.9](../specs/catalog.md#149-bp11--brand-partners-communication-upgrade-2026-10-12)). PR draft próprio,
  parado no Preview até o aceite visual do fundador.
- **Aceite visual final do refinamento (2026-10-13):** `D-BP-20` a `D-BP-23` aprovados pelo fundador sobre `10c2816`
  (Home e Como funciona a 390, 768 e 1440 px; detalhe no item 6 dos checkpoints do catalog §14.9), com a CI verde.
  O PR aguarda a decisão de merge do fundador; o merge publica em Production com o portão fechado, e abrir o portão é
  autorização separada.
- **Go-live (2026-10-13):** refinamento `D-BP-20`–`D-BP-23` merged (#43, `7a864fa`); go-live autorizado pelo fundador
  (`D-BP-24`: `P-LX-03` com risco residual aceito, J-34 e J-35) e merged (#44, `0a9356a`); ajustes posteriores #45
  (`fd9755d`), #49 (`D-BP-25`/`D-BP-26`, `70fae67`) e #50 (`bb4a1a0`). Production serve `/brand-partner` e
  `/brand-partner/como-funciona` (verificado em 2026-10-18).

### BP2 — Portal Brand Partner (evolução planejada)

- **Goal:** representantes autorizados acompanham dados reais da própria parceria; primeiro recorte autenticado,
  read-only: vendas/aquisições atribuíveis à marca e Home Concepts/Home Editions relevantes.
- **IDs (dona):** REQ-029. **TECH:** TECH-050, TECH-052, TECH-058, TECH-100.
- **Entrada obrigatória:** Brand Partner real/necessidade concreta; evento canônico de venda; fonte verificável;
  atribuição à marca; campos visíveis; representação usuário → party → marca; autorização/revogação; isolamento
  A × B especificado e testável por autorização/RLS. Contrato conceitual em REQ-029/TECH-058.
- **Dependências:** estruturas canônicas de W7 e fonte de aquisições de W8 no domínio atual; não antecipar essas
  waves por causa de BP1, nem duplicar suas entidades. Escopo executivo derivado dos processos/dados reais quando
  todos os critérios forem atendidos; sem rota, migration, permissões ou integração comercial inventadas agora.
- **Acceptance criteria futura:** fonte indisponível ≠ zero vendas; guard + RLS da própria marca comprovados,
  revogação e campos permitidos, sem papéis de staff para parceiros nem acesso decorrente do formulário.
- **Fora do recorte:** métricas financeiras, royalties, settlement e novos indicadores sem autorização/fonte.
  W19 só passa a dependência se um requisito financeiro real exigir.
- **Checkpoint:** confirmar os oito critérios antes de autorizar implementação; não existe Goal command de
  execução antecipada. Isolamento implementado/testado é gate de disponibilização, não código exigido na BP0.

### Wave 5 — Interesse (núcleo)

- **Goal**: registrar o interesse com os campos canônicos, sem gerar direito.
- **IDs (dona)**: REQ-023. **TECH**: TECH-100.
- **Scope (slices/files)**: `ownership`.
  - Migration `interest` (`03` §3.1): Concept, Edition opcional, modalidade, região em texto, `approx_days` só para
    Co-Owner (inteiro positivo, sem teto presumido), origem e parceiro autorizado opcional.
  - `POST /v1/interests` público: Idempotency-Key, validação Zod, limite de requisições (port + adapter Upstash;
    sem Redis a escrita é recusada).
  - Lista Admin agrupada por Concept → região → modalidade e, dentro de `co_owner`, pelos valores exatos de
    `approx_days`, sem faixas nem algoritmo comercial (BR-062: Concept, região e necessidade aproximada de uso;
    modalidade acrescentada por este plano). STRIDE `interest`.
- **Depends on / parallel with**: W3; sequencial.
- **Acceptance criteria**: `[REQ-023] origem e parceiro registrados sem prerrogativa` · `[REQ-025] approx_days nunca
  vira Ação nem Direito de Uso` · `[REQ-022] interesse sem Edition é aceito` · `[TECH-100] excesso de requisições →
  429 sem efeito` · contrato OpenAPI.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-023 exits 0, stop after 4 tries`
- **Revisão aprovada pelo fundador (2026-10-19)** — prevalece sobre o texto acima onde diferir:
  - `origin` e `partner_ref`: metadados textuais opcionais, com limite técnico na spec, sem enum, sem FK para
    `brand_partner` e sem entidade de parceiro; declarados e não confiáveis — nunca concedem acesso, autorização,
    representação, comissão, titularidade da demanda ou atribuição comercial, nem alimentam a atribuição da BP2. Um
    modelo canônico futuro de parceiros evolui por migration própria.
  - Com Edition informada, a modalidade precisa estar entre as que a Edition oferece (senão `ERR_VALIDATION`); sem
    Edition, o interesse no Concept segue aceito (REQ-022, BR-030). `approx_days`: obrigatório para `co_owner`,
    inteiro positivo, sem teto; nulo para `owner`; só preferência comercial (REQ-025, BR-060, BR-065).
  - Interesse não é mutação econômica nem de estado crítico (TECH-002): não passa pelo pipeline de commands críticos
    (`operation`, `audit_log` de command, `idempotency_record`, `CRITICAL_COMMANDS` e `app.actor_role` inalterados).
    TECH-056 continua: `POST` + `Idempotency-Key`, resolvido atomicamente no PostgreSQL (replay, conflito e uma única
    linha sob concorrência). Redis só limita requisições; ausente ou com falha, a escrita é recusada antes do banco.
  - Rate limit pelo `RateLimiter`/Upstash/`pseudonymizeNetwork`/`trustedClientAddress` existentes, com namespace
    próprio; segredo HMAC novo só se o threat model demonstrar necessidade. `origin`, `partner_ref` e região nunca
    entram em logs nem em mensagens de erro. A leitura Admin segue as regras de autorização/RLS e de auditoria de
    leitura administrativa.
  - Endpoint fechado (fail-closed) em Production até os pré-requisitos operacionais, inclusive a D2; ativação só no
    checkpoint do fundador.
- **Encerramento (2026-10-19): ✅.** PR #54, squash merge `1fa6f01`, aprovado pelo fundador (substitui o #53, fechado
  como superseded só por três falsos positivos do gitleaks no histórico; scanner inalterado, sem reescrita de
  histórico). CI de `main` run 39281940925: lint, typecheck, test, e2e, security, migrate e deploy verdes; migrations
  `20261019034107_platform_public_idempotency_key` e `20261019034110_ownership_interest` aplicadas; Production em
  `1fa6f01`. Smoke seguro: páginas B2C e Brand Partners 200; `POST /v1/interests` → 404, porque `INTEREST_WRITES`
  continua **fechado** e nenhuma variável `INTEREST_*` foi criada; nenhum interesse gravado. A coleta produtiva segue
  dependente da D2 e de decisão própria do fundador. A W6 segue ⛔ P-3 (**histórico / posteriormente superado**: P-3
  resolvida pelo `02` v4.3, REQ-022; a W6 é a próxima executável desde a W4.2 ✅).

### Wave 4.2 — Ontologia Home Concept → Home Edition → Second Home + correção estrutural do catálogo (2026-10-19)

- **Status:** ✅ concluída em 2026-10-20 — PR #56, squash `7ac1af8` (ver Encerramento). Executada na branch
  `feat/w4-2-ontologia-home-edition` (worktree própria a partir de `origin/main` `89eb638`): uma wave = uma branch = um
  PR = um ciclo, sem deploy intermediário; Production ficou fechada para esta wave até a aprovação explícita do
  fundador, e nenhuma migration foi aplicada em Production durante o desenvolvimento.
- **Goal**: remover a ontologia anterior de todas as camadas ativas e corrigir o modelo da Home Edition, o catálogo e
  a estrutura preexistente do `interest` conforme `01` v10.2 / `02` v4.3 / `03` v3.15.
- **IDs**: REQ-020, REQ-021, REQ-022, REQ-024, REQ-025, REQ-100 (complementa REQ-023 da W5); BR-030 a BR-036, BR-377.
  **TECH**: TECH-002, TECH-033, TECH-056, TECH-100.
- **Fases (sequenciais)**:
  - **A — fontes superiores:** canônicos (1º commit da wave), Frameworks B2C e Brand Partners em versão terminológica
    com novo pin (ADR-0012, ADR-0013), aplicações `b2c.md`/`brand-partners.md`/`luxtory.md`, `CLAUDE.md` (exceção
    estreita da correção ontológica), este plano e a rastreabilidade (`02` §17, `03` §14).
  - **B — arquitetura e contratos:** specs `catalog` (modelo da Home Edition, imutabilidade material e mecanismos não
    materiais, média projetada, brief da página da Home Edition, Home Concept e Coleção revistos) e `ownership`
    (correção estrutural do interesse); ADR-0019; STRIDE pertinente; OpenAPI; dependency map completo do banco
    (tabelas, FKs, constraints, índices, gatilhos, funções, policies, grants, RLS, views, ordem das migrations,
    contratos e tipos) e estratégia de migration por objeto — `ALTER … RENAME`/`ALTER TABLE` preferidos; recriação só
    em substituição real; operação destrutiva com precondição fail-closed; sem `CASCADE` indiscriminado.
  - **C — ontologia técnica:** migrations, tabelas, FKs, constraints, funções, policies, grants/RLS, tipos, domínio,
    commands, readers/stores, APIs, Admin, Design System, arquivos e pastas (`git mv`), fixtures, testes e varredura
    terminológica (denylist explícita + allowlist mínima versionada; sem regex genérica sobre `concept`/`edition`).
  - **D — modelo público e catálogo:** atributos, mídia e média projetada da Home Edition; preparação, finalização
    material e visibilidade pública; remoção de região, modalidade e condições comerciais da Home Edition; interesse com `home_edition_id`
    obrigatório e `desired_location`, sem `concept_id` e sem validação de modalidade contra a Home Edition; Home
    Concept e Coleção revistos; comunicação B2C e Brand Partners; Admin; página pública da Home Edition em
    `/colecao/[homeConceptId]/home-editions/[homeEditionId]`, sem formulário.
  - **E — validação:** checkpoint visual (desktop e mobile: Home Edition, Home Concept, Coleção e comunicação);
    `verify`, E2E, security review, `db:check`, `trace --gate`; PR em draft → CI → parada antes do merge.
- **Fora desta wave:** W6 — `interest_contact`, `interest_qualification`, telefone, HMAC de PII, Aviso de Privacidade
  da jornada, formulário público, Budget Fit, pré-qualificação final, agenda, CRM, scoring e integração comercial;
  W8 — localização concreta, estrutura, alocação inicial e condições da Second Home (além da renomeação).
- **Depends on / parallel with**: W4.1 (✅) e W5 (✅); sequencial — toca migrations, `openapi.yaml`, o registro de
  commands, i18n e `CHANGELOG.md`. Bloqueia a W6.
- **Acceptance criteria**: `[REQ-022] Home Edition sem localização, modalidade nem condições comerciais` ·
  `[REQ-020] vínculo Home Edition → Home Concept imutável` · `[REQ-022] definição material editável em preparação;
  depois da finalização, alteração material é recusada e exige nova Home Edition; visibilidade pública separada e
  Second Home só de Home Edition finalizada` · `[REQ-022] média projetada sem modalidade nem configuração`
  · `[REQ-022] interest.home_edition_id obrigatório, desired_location, sem concept_id; Home Concept derivável da Home
  Edition` · `[REQ-100] nenhuma ocorrência da ontologia anterior nas superfícies ativas (teste terminológico)` ·
  página da Home Edition responsiva com axe 0 a 390 e 1440 px · `npm run db:check` (up → down → up) ·
  `npm run trace -- --gate`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-020,REQ-021,REQ-022,REQ-100 exits 0 and npx vitest run tests/terminology.test.ts exits 0, stop after 5 tries`
- **Encerramento (2026-10-20): ✅.** PR #56, squash merge `7ac1af8` (head aprovado `000d693`), aprovado pelo fundador.
  CI de `main` run 39509801566: lint, typecheck, test, e2e, security, migrate e deploy verdes; migrations
  `20261019210001`…`20261019210007` aplicadas, sem precondição fail-closed disparada; deploy de Production verde em
  `7ac1af8`. Verificação pós-deploy só de leitura: estruturas `home_concept`, `home_concept_version`, `home_edition`,
  `home_edition_projected_investment`, `home_edition_media` e `second_home` com RLS; `POST /v1/interests` → 404
  (escrita de interesse continua fechada); nenhuma Home Edition real publicada. Dependência da W6 satisfeita.

### Wave 6 — Interesse: formulário público

- **Status (2026-10-21):** ✅ concluída — PR #59, squash `1d538cc` (ver Encerramento). O Status de 2026-10-20 abaixo é
  **histórico / posteriormente superado**.
- **Status (2026-10-20):** ⬜ próxima executável. A P-3 está resolvida pelo `02` v4.3 (REQ-022) e a dependência da W4.2
  está satisfeita (✅ #56, `7ac1af8`). A W6 é reconstruída a partir da nova `main`; a branch antiga
  `feat/w6-interesse-formulario` @ `9e41101` é só referência histórica — sem rebase nem cherry-pick integral. O
  cabeçalho "⛔ P-3" e o texto original abaixo (Goal, Scope e Depends com P-3) são **histórico / posteriormente
  superado**: prevalece a Revisão de 2026-10-19.

- **Goal**: publicar o formulário (composição do Lab) com os campos e o consentimento definidos pela Luxtory.
- **IDs**: complementa REQ-022, REQ-024, REQ-025, REQ-100, REQ-101.
- **Scope (slices/files)**: `ownership` (presentation). Campos de contato e qualificação de P-3 (nenhum presumido),
  aviso de privacidade e consentimento com o texto da Luxtory, rota pública e botão na página da Home Edition, dados
  pessoais fora dos logs.
- **Depends on / parallel with**: W4, W5 e P-3; sequencial — entra na fila quando P-3 chegar.
- **Acceptance criteria**: E2E `[REQ-025] campo de dias só para Co-Owner, apresentado como preferência` ·
  `[REQ-024] a confirmação não sugere aquisição` · axe 0.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and the interest form E2E passes with 0 axe violations, stop after 3 tries`
- **Revisão (2026-10-19, W4.2 e `02` v4.3)** — prevalece sobre o texto acima onde diferir:
  - A W6 é reconstruída numa branch nova a partir da `main` já corrigida pela W4.2, portando o que for válido da
    branch provisória `feat/w6-interesse-formulario` (hash chaveado, contato, portões da coleta, Aviso, drill-down do
    Admin). A branch provisória fica intacta como referência: sem rebase, cherry-pick ou reaproveitamento direto.
  - Escopo: `interest_contact` (nome, telefone e e-mail obrigatórios; 1:1; eliminável sem alterar `interest`; sem FK
    para `party`) e `interest_qualification` (dimensão de investimento sem falsa precisão para o Co-Owner, unidade de
    decisão e horizonte) do `03` v3.15; HMAC de PII; Aviso de Privacidade da jornada; formulário de solicitação de
    conversa na própria página da Home Edition (sem página de Interesse separada; `b2c.md` `D-B2C-27`); Budget Fit
    redesenhado; edge cases 14 e 15 do `02` §15.
  - Conferir a ordem dos timestamps das migrations da W6 no dbmate/`db:check` em relação às da W4.2.
  - **Depends on**: W4, W5 e W4.2 (a P-3 está definida pelo REQ-022 do `02` v4.3).
  - **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-022 exits 0 and the Home Edition conversation-request E2E passes with 0 axe violations, stop after 4 tries`
- **Execução (2026-10-20/21):** branch nova `feat/w6-interesse-home-edition` a partir da `main` `97d620d` (a provisória
  ficou intacta, só referência). Checkpoint da dimensão de investimento resolvido pelo fundador em 2026-10-20
  (alternativa A: `reference_fit` só para Owner com média apresentada; contexto de apresentação assinado) e revisto em
  2026-10-21 (pré-qualificação como BANT adaptado: faixa de recursos para iniciar para todos, `reference_fit` adicional
  só para Owner com média, horizonte com "Imediatamente" separado de "Nos próximos 30 dias", faixas sem sobreposição;
  formulário em 4 etapas; sai `investment_definition`). Entregue: spec `ownership` §14, ADR-0018, STRIDE T-409–T-417, inventário
  LGPD, OpenAPI, migrations `20261021030831`/`20261021030838`/`20261021030855` (posteriores às 27 da W4.2), formulário
  na página da Home Edition, Aviso de Privacidade `pending`, drill-down do Admin. Production segue fechada
  (`INTEREST_WRITES` ausente; Aviso `pending`); merge e go-live só por decisão do fundador.
- **Encerramento (2026-10-21): ✅.** PR #59, squash merge `1d538cc` (head aprovado `58a9aa1`), aprovado pelo fundador.
  Pré-qualificação como BANT adaptado, sem score: Need pela manifestação; Budget pela faixa de recursos para iniciar e
  `reference_fit` só para Owner com média apresentada; Authority; Timeline. Formulário progressivo em 4 etapas na
  página da Home Edition. CI de `main` run 39664997196: lint, typecheck, test, e2e, security, migrate e deploy verdes;
  migrations `20261021030831`, `20261021030838` e `20261021030855` aplicadas (30 no total); deploy de Production verde
  em `1d538cc`. Verificação pós-deploy só de leitura: `interest_contact` e `interest_qualification` existem, vazias,
  com RLS e acesso só de `luxtory_app` (nenhum para `anon`/`authenticated`); `public_idempotency_key` com
  `hash_scheme`/`hash_key_id`; `qualification_version = 1`; `decision_horizon` admite `immediate` e `within_30_days`.
  Coleta fechada: seção ausente, `POST /v1/interests` → 404, `/privacidade` → 404 (Aviso `pending`), `/admin*` → 307
  `/entrar`, nenhuma variável `INTEREST_*`, nenhum dado gravado. Go-live da coleta depende dos gates operacionais
  (base legal, Aviso aprovado, canal de direitos, procedimento de eliminação, D2, reavaliação da D3 e os dois segredos).

### Wave 7 — Titulares

- **Status (2026-10-22):** ✅ concluída — PR #61, squash `ef15bbb` (ver Encerramento). Os Status, a Atualização e o
  Checkpoint de 2026-10-21 abaixo são **histórico / posteriormente superados**.
- **Status (2026-10-21):** ⬜ próxima executável (W6 ✅, #59). Ainda não iniciada.
  **Atualização (2026-10-21, noite):** 🔄 em andamento na branch `feat/w7-titulares` (spec, ADR-0020 e STRIDE
  `titular-pii` primeiro; um PR draft, sem merge até o checkpoint do fundador).
  **Checkpoint (2026-10-21):** implementação completa no PR draft da branch; gates locais verdes (verify, E2E,
  trace). Aguarda a decisão de merge do fundador; Production intocada (sem migrations, segredos, parties ou convites).
- **Goal**: o Titular existe como party cifrada e acessa sua área por delegação.
- **IDs**: TECH-050, TECH-052, TECH-100, ADR-0002.
- **Scope (slices/files)**: `identity`.
  - Migrations `party` (CPF/CNPJ em AES-256-GCM + `key_id`; HMAC normalizado `UNIQUE` com segredo separado —
    ADR-0002; sem campo de nome, que o `03` não prevê) e `party_delegation`.
  - Admin cadastra a party e convida o usuário pela Admin API do Supabase; login do Titular por código; estrutura
    da Área do Titular; RLS por party; leitura administrativa mascarada e auditada.
  - API `POST /v1/admin/parties` e `POST /v1/admin/parties/{id}/delegations`. STRIDE `titular-pii`.
  - **Obrigação herdada da W2 (D-W2-1)**: adicionar e validar a FK `authorization_grant.grantee_party_id → party`
    (constraint validada, sem `NOT VALID` pendente) e encerrar a dívida transitória no spec `identity`.
  - **Obrigação herdada da W3 (D-W3-1, spec `catalog` e ADR-0010)**: acrescentar `investor_authorization.party_id` com FK
    para `app.party`, sem reescrever registros (Production com 0 autorizações, sem backfill); nova autorização só com
    party existente, identificada pelo CPF/CNPJ do Investor e resolvida pelo HMAC. (Omitida do resumo original desta
    wave; incluída pelo fundador em 2026-10-21.)
  - **Decisões do fundador (2026-10-21; revisão de 2026-10-22)**: escopo único de delegação (representação da party:
    quem pode representar quem, sem poderes próprios), fim opcional, N:N com vigências sem sobreposição por par (a
    expiração não bloqueia o par); `party` = pessoa física ou jurídica, não sinônimo de Titular; interface "Pessoas e
    empresas" / "Suas representações"; delegação **pendente até a ativação** pelo próprio usuário autenticado; conta
    existente vinculada sem duplicar; conta nova criada pelo convite, nunca já confirmada; CPF/CNPJ nunca como prova de
    conhecimento. Detalhe na spec `identity` §13 e no [ADR-0020](../adr/0020-party-cifrada-e-delegacao.md).
- **Depends on / parallel with**: W2; sequencial.
- **Acceptance criteria**: `[TECH-100] CPF/CNPJ nunca em claro no banco, nos logs nem no audit_log; HMAC barra
  duplicidade` · `[TECH-050] sem delegação vigente não há acesso` · `[TECH-052] Titular A não lê dados do Titular
  B` · `[ADR-0002] valor cifrado com key_id antigo continua legível após rotação`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect TECH-050,TECH-100 exits 0, stop after 4 tries`
- **Encerramento (2026-10-22): ✅.** PR #61, squash merge `ef15bbb` (head aprovado `2c1ecdf`), aprovado pelo fundador
  depois da auditoria de 2026-10-22 (vigências sem sobreposição, um digest por chave do anel, idempotência através da
  rotação, nomenclatura "Pessoas e empresas" / "Representações", `.gitleaksignore` removido). CI de `main` run
  39816721969: lint, typecheck, test, e2e, security, migrate e deploy verdes; migrations `20261021220001` a
  `20261021220006` aplicadas (36 no total); deploy de Production verde em `ef15bbb`. Verificação pós-deploy só de
  leitura: `party`, `party_document_digest` e `party_delegation` existem, vazias, com RLS; `btree_gist` em `extensions`;
  `conflict_party_delegation_overlap` e `conflict_party_document_digest` presentes; FK
  `authorization_grant.grantee_party_id → party` validada e gatilho transitório removido (D-W2-1 encerrada);
  `investor_authorization.party_id NOT NULL` com FK validada (D-W3-1 encerrada); `idempotency_record.request_hash_key_id`
  presente; 0 grants, 0 autorizações de Investor, nenhum convite. Fail-closed: telas do Admin e da Área do Titular →
  307 para o login, APIs de escrita → 403, nenhuma variável `PII_*`, nenhum erro de runtime; Data API com
  `Accept-Profile: app` → `PGRST002` (nada de `party`, digest, delegação ou `document_ciphertext`). Dados reais dependem
  dos gates operacionais: template Invite do Supabase, reavaliação da D3, base legal/aviso, os quatro `PII_*` e as
  autorizações do fundador para a primeira pessoa/empresa e o primeiro convite. O protocolo de rotação em fases do HMAC
  (ADR-0020) continua obrigatório.

### Wave 8 — Formalização e calendário civil

- **Status (2026-10-27):** ✅ concluída — PR #67, squash `266a0ae` (ver Encerramento). O Status de 2026-10-22
  abaixo é **histórico / posteriormente superado**.
- **Status (2026-10-22):** ⬜ próxima executável (W7 ✅, #61). Ainda não iniciada.
- **Goal**: `formalize_acquisition` é o único ato que cria titularidade, Ação e Direito de Uso, com a alocação
  inicial validada contra o calendário civil.
- **IDs (dona)**: REQ-010, REQ-022, REQ-024, REQ-025, REQ-026, PD-003. **TECH**: TECH-020, TECH-026, TECH-040,
  TECH-041, TECH-051.
- **Scope (slices/files)**: `ownership`, `calendar`, `catalog`.
  - Classificação civil pura no módulo `calendar`: temporadas por mês, Carnaval (TECH-041), 29/02 como Média/Baixa,
    exercício = ano civil local da noite, fuso IANA (TECH-040; `temporal-polyfill`). Usada pela validação da
    alocação inicial e pela selagem da W10.
  - Carga imutável de `second_home_configuration` com as 4 configurações do `01` §8.1 (TECH-026).
  - `second_home_administration` com cobertura obrigatória do Co-Owner em operação (TECH-020).
  - `second_home_initial_allocation` com as validações do TECH-020, sem fórmula presumida.
  - Subconjunto inicial do `use_right_ledger` append-only (TECH-026): somente `grant`, com origem
    `configuration | initial_allocation`, Ação, exercício, categoria, quantidade e `operation_id`. A W8 não calcula
    saldo nem implementa consume/restore/expire/correction, grants operacionais futuros, leap, janelas ou rotações
    (W11); não declara os IDs operacionais da W11 entregues.
  - Registro unidirecional do início efetivo na mesma base civil congelada pela formalização; cobertura profissional
    contínua em Co-Owner (`POST /v1/admin/second-homes/{id}/operation-start`, complemento técnico aprovado na W8).
    Não cria lifecycle genérico, encerramento, suspensão, reserva, custódia ou selagem.
  - `formalize_acquisition` (TECH-051): Owner → `holding` de 100%; Co-Owner → `spe` + N `stake` iguais + `holding`s,
    exige a alocação no exercício parcial e agenda o sorteio. Trava da estrutura da Second Home; o adquirente final
    segue as mesmas regras (complemento do REQ-027).
  - API `POST /v1/admin/acquisitions`, `POST /v1/admin/second-homes/{id}/initial-allocation`,
    `POST /v1/admin/second-homes/{id}/administration`; tela Admin.
- **Depends on / parallel with**: W3, W7; sequencial.
- **Acceptance criteria**: `[PD-003][EC-3] Carnaval começa na sexta anterior (01/02 se cair em janeiro) e seleciona
  as 10 primeiras datas válidas, ignorando 29/02 e meses já Alta` · `[TECH-110] Carnaval até 2100, 31/01, 2100 não
  bissexto, fusos` · `[REQ-010] a mesma party é Owner em A e Co-Owner em B` · `[REQ-024] Owner com 2 adquirentes é
  recusado; a formalização Owner cria holding de 100%; não existe cadastro de Second Home sem Home Edition de Home Concept aprovado (nem imóvel preexistente)`
  · `[REQ-025] não existe Ação nem Direito de Uso antes da formalização` · `[REQ-026] Ação, Direito de Uso, reserva
  e Crédito são entidades distintas; Ações iguais (base da divisão de despesas pela Ação; cobrança fora de escopo,
  03 §15); configuração imutável` · `[REQ-022] modalidade não muda após a trava` · `[TECH-110] Co-Owner em operação
  sem administração válida falha; alocação com data passada, desigual ou com distribuição sazonal inválida falha`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-010,REQ-022,REQ-024,REQ-025,REQ-026,PD-003 exits 0, stop after 5 tries`
- **Encerramento (2026-10-27): ✅.** PR #67, squash merge `266a0ae3b58f926a9a84488c1d06c09c12b85b19` (head
  aprovado `36c7bab`), com fechamento funcional e operacional aprovado pelo fundador. CI de `main` run
  40559250949 (CI201), attempt 2: lint, typecheck, test, e2e, security, migrate e deploy verdes; 1.154/1.154 testes em
  121 arquivos, E2E 121 passed / 1 skipped, WebKit aprovado e gate W8 fechado 4/4. As seis migrations W8
  (`20261025024807` a `20261025160200`) foram aplicadas pelo pipeline sobre as 36 anteriores: **42 aplicadas / 0
  pendentes**. Production sincronizada com o squash da W8: `/v1/version` nos dois domínios confirmou o SHA completo;
  smoke somente de leitura 28/28 aprovado, sem respostas 5xx, erros ou eventos fatais nos logs do novo deployment
  na janela consultada.
  `ACQUISITION_WRITES` permanece ausente/fechado; identidade institucional real não provisionada, nenhuma
  formalização real executada, nenhum dado real, convite ou segredo `PII_*` criado. As quatro configurações
  canônicas são a única carga imutável da W8; os demais gates operacionais continuam fechados. O único `57P01`
  assíncrono da primeira tentativa, após as 1.154 asserções aprovadas, fica registrado como **Minor técnico de
  intermitência do harness**: uma única reexecução dos failed jobs no mesmo SHA passou, sem alteração de código ou
  hotfix; a causa exata não foi comprovada. A W9 é a próxima wave; W9, W10 e W11 permanecem não iniciadas. Este
  encerramento não autoriza a execução de outra wave nem abre os gates operacionais.

### Wave 9 — Sorteio auditável

- **Status (2026-10-29):** ✅ concluída — PR #71, squash `a6a1f6b` (ver Encerramento).
- **Goal**: ordem inicial das Ações por sorteio verificável (TECH-093).
- **IDs (dona)**: PD-011 (fecha aqui; a metade de auditoria vem da W1). **TECH**: TECH-093.
- **Scope (slices/files)**: `ownership`.
  - Migration `draw`: participantes congelados, compromisso `SHA-256(seed)`, rodada futura do beacon, seed, valor do
    beacon, algoritmo `fy-v1` e resultado (posição inicial por Ação) — passos 1–7 do TECH-093.
  - Port `RandomnessBeacon`: adaptador drand (quicknet, com verificação de assinatura) e fake determinístico.
  - Conclusão do sorteio agendado pelo `formalize_acquisition` (TECH-020) feita pelo consumidor do outbox — sem
    command nem job novo (TECH-051, TECH-090).
  - Evidência na Área do Titular e no Admin; notificação do resultado (REQ-097); STRIDE do beacon.
- **Depends on / parallel with**: W8; paralela com W10 (nenhum arquivo em comum, ver "Paralelismo") → **sequencial**
  (correção D3, 2026-10-28).
- **Acceptance criteria**: `[PD-011] a evidência mostra participantes, método ou insumo de aleatoriedade e
  resultado` · `[TECH-093] vetor fixo reproduz exatamente fy-v1; índice uniforme por rejection sampling, sem viés de
  módulo` · `[TECH-110] beacon fora do ar deixa o sorteio pendente, sem resultado parcial`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect PD-011 exits 0, stop after 4 tries`
  → no fechamento, `--expect PD-011,TECH-093` e conferência dos títulos exatos de AC1–AC3 (a tag `PD-011` já existia
  desde a W1; spec `ownership` §16.7).
- **Encerramento (2026-10-29): ✅.** PR #71, squash merge `a6a1f6bfd3d4323c7549b1dcebf44d88837fab64` (head aprovado
  `a589070`), com aprovação técnica do fundador condicionada a D4, smoke real do beacon e conferência da anterioridade,
  todas satisfeitas antes do merge. CI do PR (run 40792213922) e CI de `main` run 40808120930: lint, typecheck, test,
  e2e, security, migrate e deploy verdes; 1.230/1.230 testes em 132 arquivos, cobertura 98,91 / 94,75 / 99,41 / 99,25,
  E2E 122 passed (inclui WebKit) / 1 skipped e gate W8 fechado 4/4; gitleaks, `npm audit` e Semgrep sem achados. As
  duas migrations W9 (`20261028230905`, `20261028230907`) foram aplicadas pelo pipeline sobre as 42 anteriores: **44
  aplicadas / 0 pendentes**, tabelas `initial_draw*` vazias com RLS e `available_at` nulo nas linhas existentes.
  Production sincronizada: `/v1/version` nos dois domínios com o SHA completo; smoke somente de leitura 34/34 (os 28
  controles da W8 e 6 da W9); logs do novo deployment sem erro, fatal ou 5xx na janela consultada. Smoke real da drand
  quicknet pelo adaptador (sem banco): chain igual ao `ChainInfo` fixado e rodada publicada verificada nos quatro
  relays. Conferência D4 agregada e somente leitura antes e depois do deploy: nenhum evento `ownership.initial_draw_*` e
  0 aquisições. `DRAW_*`, `ACQUISITION_WRITES`, `INTEREST_WRITES` e `PII_*` permanecem ausentes; nenhum sorteio,
  formalização, identidade ou dado real. A anterioridade do compromisso é garantia do banco para o código da aplicação;
  o limite T-910 (HIGH, spec `ownership` §16.3) não está coberto pela D5 e bloqueia a ativação do sorteio até a mitigação
  aprovada (carimbo de COMMIT do servidor) ser implementada, testada e validada operacionalmente. A W10 é a próxima wave, em sequência; W10 e W11
  permanecem não iniciadas. Este encerramento não autoriza a execução de outra wave nem abre os gates operacionais.

### Wave 10 — Custódia e selagem

- **Goal**: toda noite de Second Home em operação fica selada com exatamente uma custódia ativa.
- **IDs (dona)**: REQ-040, INV-2, INV-3. **TECH**: ADR-003, ADR-004, TECH-021, TECH-022, TECH-023, TECH-042,
  TECH-056, TECH-090, TECH-101.
- **Scope (slices/files)**: `calendar`, `inventory`.
  - Migrations `second_home_date` (ADR-003), `date_custody` e `date_occupancy` com o DDL do `03` §3.2 (ADR-004).
  - Triggers das barreiras do TECH-021, da cadeia de origem do TECH-022 e da matriz do TECH-023, completas aqui
    para as waves seguintes só usarem.
  - Job `open_exercise`: mantém selados o exercício corrente e o seguinte, porque a posição 1 abre em 15/09 do ano
    anterior (TECH-042); cria a custódia raiz `owner`/`spe_pool` (TECH-021).
  - Check-in às 14:00 e check-out às 10:00 locais (ADR-003).
  - Consultas de INV-1/INV-2/INV-3 após todo teste `db`; alerta `open_exercise_failure` (log estruturado +
    notificação de staff, fora do outbox — TECH-101). Sem telas.
- **Depends on / parallel with**: W8; paralela com W9 → **sequencial, depois da W9** (correção D3, 2026-10-28).
- **Acceptance criteria**: `[TECH-110] Data da Second Home selada sem custódia ativa falha` · `[TECH-041] a selagem exige
  103 + 262 datas (+29/02); data selada não é reclassificada` · `[INV-3] quarta origem falha` · `[INV-2] par
  ocupação/custódia fora da matriz falha com ERR_CAPACITY_UNAVAILABLE` · `[REQ-040] entrada no Inventário Luxtory
  sem origem, autorização ou tratamento econômico é recusada; reversão só volta à custódia pai` · `[REQ-024]
  open_exercise cria a custódia owner da Second Home Owner formalizada` · `[TECH-110] check-in 14:00 e check-out
  10:00 locais convertidos em UTC`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-040,INV-2,INV-3 exits 0, stop after 5 tries`
- **Execução (2026-10-29)**: plano aprovado pelo fundador após auditoria — [`w10-custodia-e-selagem.md`](w10-custodia-e-selagem.md),
  [ADR-0024](../adr/0024-custodia-selagem-e-fronteira-de-confianca.md). Os critérios acima ficam; a rastreabilidade
  distingue o que a W10 entrega: **INV-3 completo**; **REQ-040 e INV-2 na parte estrutural** (barreiras, cadeia de
  origem, matriz, entrada no Inventário Luxtory sem command da wave dona recusada) — a prova econômica (capacidade
  anual Luxtory, Créditos ao cedente, ausência de compensação na recuperação, settlements apontando à custódia) é
  complemento de W13, W14, W17, W19 e W20, sem declarar os IDs integralmente entregues antes disso. Acrescentados:
  `[TECH-090]` repetição, execuções simultâneas, queda, timeout, orçamento e falha → correção → sucesso produzem uma
  selagem e uma custódia ativa por noite · `[TECH-101]` alerta de item e de execução, transporte simulado e recusa
  segura sem configuração · `[TECH-053]` duas conexões reais nas duas ordens. Pendências novas: P-12, P-13, P-14.

### Wave 11 — Direito de Uso, janelas e rotações

- **Goal**: saldos por Ação, exercício e categoria, e janelas cumulativas conforme o `01`, com folga zero.
- **IDs (dona)**: REQ-030, REQ-031, REQ-032, REQ-033, REQ-039, PD-004, INV-4, INV-5. **TECH**: TECH-026, TECH-027,
  TECH-042, TECH-051, TECH-090.
- **Scope (slices/files)**: `calendar`.
  - Migrations `use_right_ledger` (só-inserção: grant · consume · restore · expire · correction) e
    `use_right_balance` (TECH-026); concessões só da configuração ou da alocação inicial.
  - Saldo próprio do 29/02 (`leap`) e lista bissexta própria (TECH-027/042); janelas e rotação (TECH-042, BR-101).
  - Job `close_exercise`; `correct_use_right` em `POST /v1/admin/use-right-corrections` → **emenda D2 (2026-10-30):**
    o command e o endpoint passam para a W13; na W11 o movimento `correction` é só estrutural (nunca sobre concessão,
    referência obrigatória a consumo ou expiração da mesma Ação, exercício e categoria, projeção nunca negativa) e
    fechado a todos. O texto original fica como **histórico / posteriormente superado**.
  - Consultas de INV-4/INV-5 após todo teste `db`; notificações de abertura anual e de direito ao 29/02 (REQ-097).
- **Depends on / parallel with**: W9, W10; sequencial.
- **Acceptance criteria**: `[INV-4] limites somados + Luxtory = capacidade de cada categoria; excesso ou categoria
  errada falha` · `[INV-5] saldo do ano N não atende N+1` · `[REQ-030] categorias não se compensam; saldo
  insuficiente → ERR_USE_RIGHT_BALANCE` · `[REQ-031] lista bissexta nunca é recalculada` · `[TECH-110] o 29/02 é
  Média/Baixa e consome só o saldo leap, nunca o ordinário` · `[REQ-032] rotação e abertura cumulativa` ·
  `[REQ-033] exercício parcial usa só a alocação definida na estruturação da Second Home; janelas contam da formalização` · `[PD-004][EC-4] o
  29/02 abre em 15/09 ou na formalização e expira sem transporte nem Inventário` · `[REQ-039] capacidade não
  reservada fica coletiva até o fim do exercício` · `[TECH-110] correção nunca altera concessão`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-030,REQ-031,REQ-032,REQ-033,REQ-039,PD-004,INV-4,INV-5 exits 0, stop after 5 tries`
- **Execução (2026-10-30)**: plano aprovado pelo fundador após duas rodadas de revisão —
  [`w11-direito-de-uso-janelas-e-rotacoes.md`](w11-direito-de-uso-janelas-e-rotacoes.md),
  [ADR-0025](../adr/0025-direito-de-uso-ledger-rotacao-derivada-e-fronteira.md). Os critérios acima ficam. Decisões: D3
  (INV-4 com igualdade estrita na configuração integral; exercício parcial pela alocação aprovada na W8), D4 (uma
  notificação por Ação na abertura, pelo outbox, sem afetar a elegibilidade), D5 (derivações do 29/02 fundamentadas nos
  canônicos: data-base em 29/02 conta; primeira posição da lista na fixação; fonte `configuration`; "+7 dias" civis;
  sem concessão retroativa de 29/02 vencido). **Emenda D2:** `correct_use_right` (command e endpoint) passa para a W13;
  TECH-051 sai da lista acima. Risco residual da W11 pendente de ratificação (ADR-0025) → ratificado pelo fundador em
  2026-10-30, exclusivo da W11 e condicionado (ADR-0025, "Ratificação do risco residual da W11"). Restrição operacional
  temporária de ativação (não regra canônica): nenhuma reserva real antes dos mecanismos necessários da W13.
- **Encerramento (2026-10-30): ✅.** PR #76, squash merge `3a989e63806d9bde3e6a18f34d710771a0a4ef88` (HEAD auditado
  `813ff30`, `--match-head-commit`), autorizado pelo fundador junto com a ratificação do risco residual. CI do PR (run
  41118554660) e CI da `main` run 41119540245: lint, typecheck, test, e2e, security, migrate e deploy verdes. As três
  migrations W11 (`20261030164710`, `20261030164712`, `20261030164714`) foram aplicadas pelo pipeline sobre as 49
  anteriores: **52 aplicadas / 0 pendentes**. Production sincronizada (somente leitura): `/v1/version` = `3a989e6` nos
  dois domínios; health 200; smoke (jobs 401 sem execução, Admin e Titular → login, `/privacidade` 404, páginas
  públicas 200); `vercel crons ls`: `close_exercise 41 5 * * *`, `open_exercise 23 4 * * *`, `outbox 17 6 * * *`; logs
  do deployment sem erro nem 5xx; 0 aquisições, linhas no ledger e no saldo, noites, custódias, ocupações e eventos de
  calendário; consultas de invariantes vazias; privilégios conforme ADR-0025; 24 nomes de env, sem gates. O cron
  `close_exercise` está registrado, mas nenhuma execução foi observada (registro não é execução). Este encerramento não
  autoriza a execução de outra wave nem abre os gates operacionais.

### Wave 12 — Reserva de uso próprio

- **Goal**: Owner e Co-Owner reservam dentro de janelas, saldos e limites de permanência.
- **IDs (dona)**: REQ-034, REQ-035, REQ-037, PD-002, INV-1. **TECH**: TECH-023, TECH-045, TECH-051, TECH-055.
- **Scope (slices/files)**: `booking`.
  - Migration `booking`; `create_own_use_booking` em `POST /v1/bookings` (sem Membership). Co-Owner: `spe_pool →
    use_right/reserved_right` + consume + ocupação `own_use`. Owner: ocupação sobre `owner`, sem janela nem rotação.
  - Reserva sobre `reserved_right` já devolvido da mesma Ação não consome de novo (TECH-023; testado na W22).
  - Validação noite a noite; permanência e adjacência (TECH-045); o 29/02 conta para permanência (REQ-031).
  - Telas renderizadas no servidor: calendário do Titular (disponibilidade, saldos, janelas), reservas e central de
    notificações; componente de calendário entra no DS.
- **Depends on / parallel with**: W11; sequencial.
- **Acceptance criteria**: `[INV-1][CONC-1] reservas concorrentes na mesma noite → exatamente uma; a outra recebe
  ERR_BOOKING_CONFLICT` · `[CONC-2][CONC-3] saldo contra saldo e adjacência sob concorrência` · `[PD-002] de 10 a
  12/03 consome 10 e 11/03` · `[TECH-110] reserva de 1 noite é aceita; 0 noites é recusada` ·
  `[REQ-034][EC-1][EC-2] período que cruza categoria ou exercício é validado noite a noite; adjacentes acima de 14
  noites são recusadas` · `[REQ-031][EC-4] o 29/02 conta para permanência e adjacência` · `[REQ-035] o limite vale
  só no uso próprio do Co-Owner` · `[REQ-037] Owner sem janela nem rotação` · E2E com axe 0.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-034,REQ-035,REQ-037,PD-002,INV-1 exits 0, stop after 5 tries`
- **Execução (2026-10-31): em andamento até PR draft.** Plano aprovado pelo fundador após quatro rodadas de auditoria:
  [`w12-reserva-de-uso-proprio.md`](w12-reserva-de-uso-proprio.md), [ADR-0026](../adr/0026-reserva-de-uso-proprio-autorizacao-no-banco-e-ativacao.md).
  Decisões: D1 autorização no banco presa à reserva + ativação privilegiada (`app.capability_activation`, vazia na W12)
  + instante de aceite no momento de cada escrita (T3); risco residual pendente de ratificação. **Emenda D6:** a entrada
  é só a Server Action da Área do Titular — `POST /v1/bookings` sai do escopo até haver consumidor fora da web (adaptador
  fino sobre o mesmo handler); a idempotência por chave continua no executor. **Emenda D4:** a reserva sobre
  `reserved_right` devolvido sai da W12 (fechada no banco) e vai para a W22, que produz validamente esse estado e já
  tem o critério da TECH-023. D3 resolve a P-14 para a W12 (noites seladas, limite técnico transitório). Aceite
  acrescentado: `[TECH-053]` travas em ordem com duas conexões · `[TECH-050]` representação revogada ou expirada no
  ponto de decisão → ERR_PERMISSION · `[TECH-045]` preenchimento de intervalo acima de 14 → ERR_STAY_LENGTH, também
  concorrente · `[TECH-052]` isolamento de leitura entre Titulares · `[REQ-097]` notificação à party que reservou ·
  escrita direta sem ativação recusada pelo banco. Oportunidade futura, sem wave: seleção de múltiplos períodos numa
  única ação (spec booking §9). Restrição operacional mantida: nenhuma reserva real antes da W13 em Production e de
  autorização específica; a ativação é migration própria, posterior.
- **Encerramento (2026-11-02): ✅ — infraestrutura implantada com as reservas desativadas.** PR #78, squash merge
  `57015e1d9d2ac9257b028655c311ba3ba2effe16` (HEAD auditado `2c33033`, merge fixado nesse SHA; árvore idêntica),
  autorizado pelo fundador exclusivamente para a implantação fechada. CI do PR (run 41538065617) e CI da `main` run
  41556251722: lint, typecheck, test, e2e, security, migrate e deploy verdes. As três migrations W12
  (`20261031164128`, `20261031164132`, `20261031164135`) foram aplicadas pelo pipeline sobre as 52 anteriores:
  **55 aplicadas / 0 pendentes**. Registro das verificações de Production e das limitações de observabilidade no
  [plano](w12-reserva-de-uso-proprio.md#encerramento-2026-11-02). `app.capability_activation` vazia. Este encerramento
  não autoriza reservas reais, não ratifica R1–R5, não autoriza a execução de outra wave nem abre os gates operacionais.

### Wave 13 — Cancelamento, no-show, recuperação e exceção

- **Goal**: reversões devolvem à origem econômica certa e exceções não criam efeito econômico.
- **IDs (dona)**: REQ-080, REQ-081, REQ-083, PD-010. **TECH**: TECH-043, TECH-046, TECH-055, TECH-060, TECH-090.
- **Scope (slices/files)**: `booking`, `inventory`.
  - `cancel_own_use_booking` (TECH-043, contado no fuso da Second Home) com classificação gravada; tardio → noites
    futuras `forfeited_right`; Owner permanece `owner`.
  - `declare_no_show` (TECH-046) + job `flag_no_show_candidates`; `recover_future_capacity`; job
    `advance_booking_states` (TECH-055).
  - `open_exception`/`resolve_exception` sobre reserva de uso próprio (mecanismos do Club na W18).
  - **Emenda D2 (2026-10-30, vinda da W11):** `correct_use_right` em `POST /v1/admin/use-right-corrections` (TECH-026,
    TECH-051): correção só de consumo ou expiração comprovados contra reserva, ocupação e custódia; direção e limites
    decididos com o fundador; nunca altera concessão, nunca desfaz `forfeited_right` nem duplica `restore`; regra de
    autorização no banco antes de abrir o gate do movimento (ADR-0024 §3, ADR-0025 §8).
  - API `POST /v1/bookings/{id}/cancel`, `POST /v1/admin/bookings/{id}/{no-show,recover-future-capacity,exceptions}`,
    `POST /v1/admin/exceptions/{id}/resolve`; telas do Titular e do Admin; notificações.
  - **Emenda W12 (2026-10-31, ADR-0026):** o cancelamento substitui, para o próprio caso, o gate de `restore` e a
    liberação da ocupação; decidir o remédio de uma reserva forjada a menos de 15 dias do check-in (R4) e definir a
    pré-condição da migration de ativação das reservas (`app.capability_activation`), que só entra depois desta wave em
    Production e de autorização específica do fundador.
- **Depends on / parallel with**: W12; sequencial.
- **Acceptance criteria**: `[REQ-080] com 15 dias o saldo volta; com 14 o consumo fica; a classificação gravada não
  é recalculada` · E2E `[REQ-080] a consequência aparece antes de confirmar` · `[EC-10] após início parcial, só as
  noites futuras viram forfeited_right e são recuperáveis` · `[REQ-081] cancelamento do Owner não gera Inventário
  Luxtory` · `[TECH-060] forfeited_right não é reservável, depositável nem locável` · `[PD-010][REQ-083][EC-12]
  exceção sem restituição, Crédito ou compensação; resolução auditada` · `[TECH-110] correção nunca altera concessão;
  correção sem prova é recusada; não duplica restauração nem desfaz forfeited_right` (emenda D2).
- **Emenda E0 (2026-11-03, ADR-0027; `02` v4.4 e `03` v3.16 em auditoria no PR documental):**
  - **IDs (dona) acrescidos:** REQ-084 (invalidação de reserva de uso próprio não autorizada, distinta de
    cancelamento) e EC-16. Spec: [`booking` §10](../specs/booking.md); plano: [`w13-cancelamento-no-show-recuperacao-e-excecao.md`](w13-cancelamento-no-show-recuperacao-e-excecao.md).
  - **Entradas:** só Server Actions sobre handlers de `application/`. Adiadas até existir consumidor externo as seis
    rotas REST previstas acima (`POST /v1/bookings/{id}/cancel`, `POST /v1/admin/bookings/{id}/no-show`,
    `POST /v1/admin/bookings/{id}/recover-future-capacity`, `POST /v1/admin/bookings/{id}/exceptions`,
    `POST /v1/admin/exceptions/{id}/resolve`, `POST /v1/admin/use-right-corrections`); o domínio fica reutilizável.
  - **Correção de expiração (emenda de escopo da D2):** permanece estrutural e fechada — o banco grava `expire` exato
    só depois do fim efetivo, recusa `consume`/`restore`/`correction` depois dele, a reversão deixaria saldo
    inutilizável e o aumento é impossível; reabrir exige caso concreto e decisão do fundador. A `correction` da W13 é
    só a reversão de consumo da invalidação Co-Owner.
  - **Chaves:** K1 `own_use_booking` (criação) e K2 `own_use_lifecycle` (os seis commands da W13); jobs fora; a W13 só
    amplia o `CHECK` de `app.capability_activation`, que continua vazia. Contenção em três degraus (ADR-0027 §5).
  - **Autorização independente do `luxtory_app`** (papel `luxtory_booking_authorizer` + aprovação num GitHub
    Environment, solicitação com id opaco, uso único) para no-show, recuperação, resolução de exceção como
    cancelada e invalidação. Configuração real (Environment, senha) fora da W13.
  - **Prazo:** tempestivo ⇔ `cancelled_at ≤ checkin_at − 360 h` (decisão funcional expressa, D11).
  - **Exceção operacional (P-A):** resolução `cancelled` classificada no instante; tardia em `forfeited_right`, sem
    entrada automática no Inventário; recuperação de origem P-A só com autorização e atestação de disponibilidade.
  - **No-show:** janela `[1º checkin_at, checkout_at)`; recuperação só depois do no-show commitado.
  - **Acceptance criteria (emenda E0):** `[REQ-084][EC-16] invalidação de Owner e de Co-Owner só com autorização
    independente; datas iniciadas inalteradas; sem comprovação → confirmed ou completed conforme o período` ·
    `[TECH-051] sem autorização, no-show, recuperação, exceção cancelada e invalidação são recusados no banco` ·
    `[TECH-055] cadeia de estados linear sob SQL direto e concorrência` · `[TECH-043] 360 h exatas, fusos com e sem
    horário de verão` · `[TECH-046] no-show em reserva de uma noite e na última noite; recusado em checkout_at` ·
    K2 ausente → os seis commands recusados · tabela de ativação com 0 linhas.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-080,REQ-081,REQ-083,REQ-084,PD-010 exits 0, stop after 4 tries`

### Wave 14 — Seleção Luxtory, parâmetros e convidados

- **Goal**: a Luxtory seleciona seu quantitativo por categoria; parâmetros ganham autoridade e vigência; o Titular indica
  convidado.
- **IDs (dona)**: REQ-016, REQ-036, REQ-092, REQ-095. **TECH**: TECH-022, TECH-023, TECH-030, TECH-051.
- **Scope (slices/files)**: `calendar`, `admin`, `booking`.
  - `select_luxtory_capacity`: janela N+1, finalidade por data, `inventory ⇔ annual_allocation`; finalidade
    diferente de `inventory` cria reserva e ocupação `luxtory_use` (TECH-023); manutenção só a partir da janela.
  - Migration `parameter` (TECH-030: só-inserção, vigências sem sobreposição, autoridade, `authorization_ref`) +
    `set_parameter`.
  - `guest_rules` = texto versionado por Second Home, exibido e aceito na indicação; nenhuma regra executável
    presumida (conteúdo em P-5).
  - `nominate_guest`: sem `guest_rules` publicado → `ERR_PARAMETER_MISSING`; dados do convidado ⛔ P-6 (registra só
    a indicação e a versão aceita).
  - Registro fechado dos commands Admin. API `POST /v1/admin/second-homes/{id}/luxtory-selection`,
    `POST /v1/admin/parameters`, `POST /v1/bookings/{id}/guests`; telas.
- **Depends on / parallel with**: W12; sequencial depois da W13 (compartilha `openapi.yaml` e o registro de
  commands).
- **Acceptance criteria**: `[REQ-016][EC-5] capacidade da Luxtory preservada com Co-Owners sem saldo` · `[CONC-11] seleção
  Luxtory contra reserva` · `[TECH-110] seleção para Inventário exige annual_allocation` · `[REQ-036] cada data
  selecionada tem finalidade; finalidade diferente de inventory ocupa com luxtory_use; manutenção antes da janela é
  recusada` · `[REQ-095] parâmetro sem autoridade ou vigência é recusado; vigências não se sobrepõem` · `[REQ-092]
  indicar convidado não consome Direito de Uso nem cria direito; sem guest_rules → ERR_PARAMETER_MISSING`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-016,REQ-036,REQ-092,REQ-095 exits 0, stop after 4 tries`
- **Emenda W14 (2026-11-19, plano corrigido aprovado pelo fundador e pela auditoria; prevalece sobre as linhas acima
  no que divergir):** plano [`w14-selecao-luxtory-parametros-e-convidados.md`](w14-selecao-luxtory-parametros-e-convidados.md),
  [ADR-0030](../adr/0030-selecao-luxtory-parametros-e-convidados.md).
  - **D1:** a seleção registra só a custódia `luxtory/{finalidade}` (03 §7); seleção de capacidade não é ocupação.
    "finalidade diferente de inventory cria reserva e ocupação `luxtory_use`" e o critério "ocupa com luxtory_use"
    saem do escopo: o critério do REQ-036 passa a ser "cada data selecionada tem custódia `luxtory/{finalidade}`;
    nenhuma ocupação, Crédito ou ledger nasce da seleção; manutenção antes da janela é recusada".
  - **D2:** K3 `luxtory_selection` entra fechada; ativação só por migration própria autorizada pelo fundador.
  - **D3:** `parameter` só por inserção, só com `guest_rules` por Second Home; início estritamente crescente, nunca
    retroativo, nunca antes de um `effective_to` explícito; fim derivado.
  - **D4:** `nominate_guest` grava uma declaração por (reserva, versão aceita), sem dados nem quantidade (P-6).
  - **D5:** as rotas `POST /v1/admin/second-homes/{id}/luxtory-selection`, `POST /v1/admin/parameters` e
    `POST /v1/bookings/{id}/guests` ficam adiadas (emenda D6 estendida): entrada por Server Actions sobre o executor;
    a TECH-056 não é declarada cumprida para esses commands; nenhuma rota nova no OpenAPI (só o enum global
    `ErrorCode` ganha `ERR_GUEST_RULES_CHANGED`, na E3).
  - **Critérios acrescentados:** `[TECH-027]` 29/02 nunca selecionável · `[TECH-051]` sem a K3 nenhuma seleção pelo
    papel da aplicação · `[REQ-037]` Second Home Owner sem capacidade Luxtory · `[REQ-095]` término explícito nunca
    antecipado · `[TECH-110]` rollback restaura as definições da W13.
  - **Cobertura parcial:** REQ-095 só na parte de parâmetros (PRL na W16; demais parâmetros na W15/W16); REQ-092 sem
    dados do convidado (P-6); TECH-022 sem saída da seleção (P-12).
  - **Execução:** um PR draft; checkpoint C1 obrigatório depois das migrations e dos testes de banco (E1 + E2), antes de
    handlers e telas.

### Wave 15 — Membership

- **Goal**: Membership condiciona os mecanismos do Club, verificado no instante da ação, sem tocar direitos
  patrimoniais.
- **IDs (dona)**: REQ-011, REQ-050, PD-001. **TECH**: TECH-030, TECH-050, TECH-055.
- **Scope (slices/files)**: `identity`. Migrations `membership` (`party_id UNIQUE`, estados TECH-055) e
  `membership_plan_version` (opcional; nenhum plano, benefício ou prioridade presumidos — TECH-030; prioridade por
  plano em P-5); ciclo de vida pelo Admin sob guard e auditoria, efeitos só para o futuro (BR-320/321);
  elegibilidade por mecanismo (TECH-050) verificada no instante da ação; notificação de mudança de elegibilidade;
  API `POST /v1/admin/memberships…`; visão do Titular.
- **Depends on / parallel with**: W7; sequencial.
- **Acceptance criteria**: `[PD-001] segundo Membership para o mesmo CPF/CNPJ é recusado` · `[REQ-011] suspensão
  entre duas ações bloqueia a segunda` · `[REQ-050] suspensão e encerramento preservam direitos e compromissos;
  mudar o Membership não cria nem altera Taxa, despesas, Ação, Direito de Uso ou rotação` · `[REQ-032] plano não
  altera janela nem rotação` · `[TECH-055] transição inválida → ERR_STATE_TRANSITION`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-011,REQ-050,PD-001 exits 0, stop after 4 tries`
- **Execução (2026-11-19): E0 + E1 + E2 em PR draft, parada no C1.** Plano aprovado pelo fundador e pela auditoria
  independente: [`w15-membership.md`](w15-membership.md), [ADR-0031](../adr/0031-membership-estado-historico-e-elegibilidade-no-executor.md).
  Decisões: D1 sem `membership_plan_version`; D2 só party Titular (holding vigente) ativa ou reativa — decisão de
  elegibilidade da W15, Membership da party e nunca da holding; D3 sem cobrança, validade, renovação ou job; D4 sem
  capability nova, nenhum Membership real em Production sem autorização operacional expressa. API: rotas
  `POST /v1/admin/parties/{id}/membership/{activate|suspend|reactivate|end}` (a "…/memberships…" do escopo) + Server
  Actions sobre os mesmos handlers. Verificação de elegibilidade no executor (E3), com obrigação futura de verificar as
  duas parties no aceite de Request (REQ-064). Cobertura parcial: Taxa/despesas do REQ-050 só estrutural (`03` §15;
  Taxa como parâmetro na W16); Créditos na W17; fechamento de Request na W21/W22. Migration: 64 no total.

### Wave 16 — PRL, parâmetros econômicos e snapshot

- **Goal**: PRL e parâmetros econômicos versionados, com snapshot do que formou cada operação.
- **IDs (dona)**: REQ-013, REQ-052. **TECH**: TECH-030, TECH-031, TECH-033.
- **Scope (slices/files)**: `pricing`. Migration `prl` por (Second Home, data) versionado (TECH-030): inicial por Admin
  ou Super Admin, publicado só o Super Admin altera, efeitos só para o futuro. Tipos de parâmetro: Membership
  (valor-base), Taxa de Administração (sem cobrança — `03` §15), multiplicador, validade dos Créditos, Fee, prazo da
  Request, descontos Luxplus, taxas e comissões de locação. Os valores iniciais do TECH-030 são publicados pelo
  runbook, nunca como padrão no código. Snapshot (TECH-031); `decimal.js` com HALF_UP (TECH-033); API
  `POST /v1/admin/prl` e `POST /v1/admin/prl/changes`; telas.
- **Depends on / parallel with**: W10, W14; sequencial.
- **Acceptance criteria**: `[REQ-013] Admin não altera PRL publicado; Super Admin altera` · `[REQ-052] operação
  formada preserva o PRL; data sem PRL não é ofertável` · `[TECH-001] parâmetro ausente → ERR_PARAMETER_MISSING;
  zero nunca presumido` · `[TECH-033] HALF_UP uma única vez no valor final`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-013,REQ-052 exits 0, stop after 4 tries`
- **Emenda W16 (2026-11-20, plano aprovado pelo fundador e pela auditoria independente; prevalece sobre as linhas
  acima no que divergir):** plano [`w16-prl-parametros-e-snapshot.md`](w16-prl-parametros-e-snapshot.md),
  [ADR-0032](../adr/0032-prl-parametros-economicos-e-contrato-de-snapshot.md).
  - **D1:** seis chaves econômicas globais em `app.parameter` — multiplicador, validade dos Créditos, percentual e
    mínimo do Fee, prazo da Request e valor-base anual do Membership (só registro: sem cobrança, renovação,
    faturamento, plano ou integração financeira; D1–D4 da W15 preservadas). Taxa de Administração, descontos Luxplus e
    taxas e comissões de locação ficam adiados até a Luxtory definir a forma e haver consumidor.
  - **D2:** `POST /v1/admin/prl` e `POST /v1/admin/prl/changes` como adaptadores mínimos dos handlers das Server Actions;
    `POST /v1/admin/parameters` segue adiada (D5 da W14).
  - **D3:** contrato `EconomicTerms` na W16; a tabela de snapshot nasce na primeira wave que produzir o efeito econômico,
    na mesma transação (obrigação de W17, W19, W20, W21 e W23).
  - **D4:** sem capability nova; nenhum PRL ou parâmetro econômico real em Production sem autorização operacional.
  - **Cobertura parcial:** REQ-052 sem o vínculo persistente à operação (W20/W21; EC-9 na W21); REQ-095 sem Taxa de
    Administração, descontos e taxas de locação.
  - **Execução:** um PR draft; checkpoint C1 obrigatório depois das migrations e dos testes de banco (E1 + E2).
    Migrations: 66 no total.

### Wave 17 — Créditos e Carteira

- **Goal**: Créditos por lote com ledger imutável, consumo FEFO e Carteira não monetária.
- **IDs (dona)**: REQ-053, REQ-054, PD-008, INV-6. **TECH**: ADR-007, TECH-025, TECH-044, TECH-051, TECH-070,
  TECH-071, TECH-072, TECH-090.
- **Scope (slices/files)**: `credits`. Migrations `credit_lot` e `credit_entry` (ADR-007); movimentos do TECH-070;
  FEFO e Garantia (TECH-071); validade por adição calendárica em UTC (TECH-044); uso só antes de `expires_at` + job
  `expire_credit_lots` (TECH-072); `reverse_credit`; Carteira e extrato (estados do REQ-096); consultas de INV-6
  após todo teste `db`; aviso de expiração próxima ⛔ P-7.
- **Depends on / parallel with**: W15; sequencial.
- **Acceptance criteria**: `[INV-6] gasto duplo, transferência ou origem inválida falham` · `[TECH-025] retry não
  duplica o lote` · `[PD-008] consome o lote que vence antes; empate pela originação mais antiga` · `[TECH-044]
  31/08 + 24 meses → 31/08; 29/02 + 12 meses → 28/02; job atrasado não prorroga a validade` · `[CONC-8] mesmos
  Créditos sob concorrência` · `[TECH-070] reversão após a expiração vira expired` · `[REQ-053] Membership
  inelegível bloqueia uso sem pausar validade; reativação restabelece saldo válido; a Carteira não usa formato
  monetário nem oferece venda ou cessão` · `[REQ-054] extrato com data, tipo, quantidade, lote e operação`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-053,REQ-054,PD-008,INV-6 exits 0, stop after 4 tries`
- **Emenda W17 (2026-11-22, iniciada pelo fundador; prevalece sobre as linhas acima no que divergir):** plano
  [`w17-creditos-e-carteira.md`](w17-creditos-e-carteira.md),
  [ADR-0033](../adr/0033-creditos-lote-ledger-snapshot-e-k4.md), spec [`credits`](../specs/credits.md).
  - Buckets escritos só pelo gatilho do ledger; originação decidida no banco (só `deposit_capacity`/`accept_request`,
    validade calculada a partir do snapshot); snapshot persistido (`economic_snapshot` + `economic_snapshot_parameter`;
    noites de PRL na W20); K4 `credits` sem linha; job `expire_credit_lots` no cron.
  - FEFO, Garantia, liberação e consumo como funções para W20–W23; `reverse_credit` sem tela/rota até haver consumo.
  - **Cobertura parcial:** originação real na W20/W22; Garantia × Request no banco na W21; fato gerador detalhado com a
    custódia `luxchange_cession` (W20); aviso de expiração próxima ⛔ P-7. Migrations: 68 no total.

### Wave 18 — Políticas comerciais

- **Goal**: nenhum mecanismo confirma sem política vigente e nenhuma política contorna regra estrutural.
- **IDs (dona)**: REQ-082, REQ-104, PD-009. **TECH**: TECH-032, TECH-051.
- **Scope (slices/files)**: `pricing`. Migration `commercial_policy` versionada com estrutura fechada por mecanismo
  (TECH-032); efeitos limitados a `capacity · credits · fee · money · remuneration` e validados contra BR-163 e os
  INV; `publish_policy`; avaliação por snapshot + evento. Eventos com command: no-show (`declare_no_show`) e exceção
  (`open_exception`/`resolve_exception`); o evento de cancelamento é avaliado só no domínio até P-11. Componente de
  aceite da política; `ERR_POLICY_MISSING`; API `POST /v1/admin/policies`.
- **Depends on / parallel with**: W16; sequencial.
- **Acceptance criteria**: `[PD-009] sem política vigente nada confirma; a política aceita fica vinculada à
  operação` · `[REQ-082] nenhum tratamento econômico por padrão` · `[REQ-104] política ou parâmetro que contrarie
  BR-163 ou um INV é recusado` · `[PD-010] exceção em mecanismo com política aplica só os efeitos da política
  vinculada`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-082,REQ-104,PD-009 exits 0, stop after 4 tries`

- **Emenda W18 (2026-11-22, iniciada pelo fundador; prevalece sobre as linhas acima no que divergir):** plano
  [`w18-politicas-comerciais.md`](w18-politicas-comerciais.md),
  [ADR-0034](../adr/0034-politicas-comerciais-esquema-fechado-e-avaliacao.md), spec [`pricing`](../specs/pricing.md) §5 "Políticas comerciais".
  - `app.commercial_policy` append-only por mecanismo, esquema fechado v1 validado no Zod, no domínio e no banco;
    `publish_policy` (Admin + base) em `POST /v1/admin/policies` e `/admin/politicas`; nenhuma política real.
  - Avaliação pura (snapshot + evento → efeitos normalizados); capacidade sempre à origem imediatamente anterior
    (BR-163); resolução da versão vigente e aceita no `resolveEconomicTerms` → `ERR_POLICY_MISSING`.
  - **Cobertura parcial:** vínculo persistente da política à operação (`economic_snapshot`) nasce na W21 com a primeira
    operação (D3 da W16); aplicação dos efeitos pelos ledgers nas W21–W25; cancelamento só no domínio até P-11 (D6).
    Migrations: 69 no total.

### Wave 19 — Pagamentos, Fee e settlement

- **Goal**: pagamento nunca reserva capacidade e todo efeito financeiro é único, monotônico e separado por categoria.
- **IDs (dona)**: REQ-094. **TECH**: ADR-006, ADR-008, TECH-025, TECH-080, TECH-081, TECH-082, TECH-083, TECH-090,
  TECH-101.
- **Scope (slices/files)**: `billing`. Port `PaymentGateway` com fake determinístico (recusado em produção,
  TECH-001); `payment` monotônico, `fee_charge`, `refund`, `webhook_inbox` (TECH-025, ADR-006); sequência do
  TECH-080; Fee = maior entre o percentual do PRL do período e o mínimo publicados (`01` §24, BR-230, BR-232);
  `settlement` por categoria (TECH-083); conciliação de pagamentos no job `reconciliation` e alerta
  `payment_without_outcome`; `POST /v1/webhooks/psp/{provider}`; relatório Admin por categoria. STRIDE `payments`.
- **Depends on / parallel with**: W16; sequencial.
- **Acceptance criteria**: `[REQ-094] o relatório nunca soma as categorias; Brand Partner e margem do Investor nunca
  são receita Luxtory` · `[BR-230] Fee calculado pela regra do 01 com os parâmetros publicados` · `[TECH-080]
  pagamento aprovado + falha no domínio → estorno` · `[TECH-025] retry não duplica settlement nem refund` ·
  `[TECH-110] webhook duplicado ou fora de ordem não regride o estado; queda após o pagamento → conciliação confirma
  ou estorna` · `[TECH-082] Fee nunca vira Crédito`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-094 exits 0, stop after 4 tries`

- **Emenda W19 (2026-11-22, iniciada pelo fundador; prevalece sobre as linhas acima no que divergir):** plano
  [`w19-pagamentos-fee-e-settlement.md`](w19-pagamentos-fee-e-settlement.md),
  [ADR-0035](../adr/0035-pagamentos-duas-fases-fee-settlement-e-k5.md), spec [`billing`](../specs/billing.md).
  - Decisão comercial do fundador: Fee de referência 12% do PRL total do período, mínimo R$ 120 (`01` v10.8 §24,
    `03` v3.19 TECH-030); valor publicado só pelo runbook com autorização operacional.
  - Duas fases do TECH-080 sem mudar o executor (`payment(pending)` antes do PSP; `fee_charge` no command consumidor);
    estados monotônicos; Fee conferido pelo banco com o snapshot; reversão integral pré-aceite; settlement fechado por
    categoria (só `luxchange_fee` gravável); webhook HMAC + inbox; job `reconciliation`; K5 `payments` sem linha;
    `/admin/financeiro` só leitura.
  - **Cobertura parcial:** consumidores reais nas W21–W25; PRL total ↔ noites do snapshot na W20/W21; categorias além
    do Fee nas waves donas (BR-352); P-11 aberta; PSP real e ativação dependem de P-2, D2 e autorização. Migrations: 70
    no total.

### Wave 20 — Luxchange: depósito

- **Goal**: o Titular converte capacidade elegível em Créditos e a capacidade entra no Inventário Luxtory no mesmo
  ato.
- **IDs (dona)**: REQ-051, REQ-060. **TECH**: TECH-023, TECH-043, TECH-051.
- **Scope (slices/files)**: `luxchange`. `deposit_capacity` em `POST /v1/luxchange/deposits` (Membership;
  antecedência do TECH-043); Owner deposita `owner` livre, Co-Owner só `reserved_right`. Créditos = Σ PRL das noites
  × multiplicador publicado (`01` §20). A reserva de uso próprio cedida termina `cancelled` com
  `release_reason='ceded'`, sem restore (TECH-023). Créditos + custódia `luxchange_cession` no mesmo commit; tela;
  notificação de originação.
- **Depends on / parallel with**: W13, W16, W17; sequencial.
- **Acceptance criteria**: `[REQ-060] Créditos e entrada no Inventário no mesmo resultado; o dia do Co-Owner segue
  consumido` · `[REQ-051] depósito exige Membership; Co-Owner só data reservada; Owner só capacidade própria livre;
  Titular com Membership suspenso segue criando e cancelando uso próprio` · `[BR-201] Créditos = Σ PRL × multiplicador
  publicado` · `[CONC-10] depósito contra cancelamento` · `[TECH-043] antecedência de 14 dias`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-051,REQ-060 exits 0, stop after 4 tries`

- **Emenda W20 (2026-11-23, iniciada pelo fundador; prevalece sobre as linhas acima no que divergir):** plano
  [`w20-luxchange-deposito.md`](w20-luxchange-deposito.md),
  [ADR-0036](../adr/0036-deposito-luxchange-cessao-snapshot-por-noite-e-k6.md), spec [`luxchange`](../specs/luxchange.md).
  - A reserva Co-Owner cedida termina `cancelled` por uma transição própria `cession` (só `deposit_capacity`), com
    liberação `ceded` e sem movimento do Direito de Uso; o Co-Owner cede reservas inteiras (uma ou mais da mesma
    holding); o Owner, noites livres consecutivas ou não.
  - Snapshot por noite (`economic_snapshot_night`), quantidade do lote e completude do depósito conferidas pelo banco;
    K6 `luxchange_deposit` sem linha (o lote segue exigindo a K4); termos revisados conferidos no command
    (`ERR_DEPOSIT_TERMS_CHANGED`).
  - Auditoria (2026-11-24): K7 `luxchange_exchange` sem linha fecha originação por aceite e Garantia/consumo/liberação
    de Request e Direct até o lastro das W21–W23 (W21/W22/W23 trocam a regra "só com a K7" pelas regras de lastro no
    banco e só então pedem a ativação ao fundador); escritas do depósito só na transação do snapshot; fronteiras
    registradas em [`w20-luxchange-deposito.md`](w20-luxchange-deposito.md) ("Auditoria independente").

### Wave 21 — Request: envio

- **Goal**: enviar Request com snapshot, Garantia e Fee, sem bloquear a capacidade.
- **IDs (dona)**: REQ-062, PD-005, PD-007. **TECH**: TECH-024, TECH-031, TECH-044, TECH-061, TECH-071, TECH-072,
  TECH-082, TECH-090.
- **Scope (slices/files)**: `luxchange`. `send_request` (rota do TECH-061; política aceita antes; snapshot; Garantia
  só com lotes válidos até a expiração da Request; Fee pago antes — TECH-082; sem bloqueio — TECH-024);
  `withdraw_request`; job `expire_requests` com expiração também checada nos commands (TECH-044); perda de
  elegibilidade encerra a Request (TECH-024), com gatilhos nos commands das W12, W13, W15 e W20; API
  `POST /v1/luxchange/requests` e `POST /v1/luxchange/requests/{id}/withdraw`; telas; notificações de Request
  recebida, Garantia e Fee.
- **Depends on / parallel with**: W18, W19, W20; sequencial.
- **Acceptance criteria**: `[PD-005] exige Membership, Garantia e Fee; Requests coexistem` · `[PD-007][EC-9] PRL
  alterado não muda o snapshot` · `[REQ-062] Fee apresentado separado dos Créditos` · `[EC-6] lote que vence antes
  da Request não serve de Garantia` · `[EC-7] perda de elegibilidade encerra, libera Garantia e reverte Fee` ·
  `[TECH-072] lote vencido em Garantia é liberado como expired, nunca como available` · `[TECH-044] Request vencida
  não é aceita mesmo sem o job ter rodado`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-062,PD-005,PD-007 exits 0, stop after 5 tries`
- **Emenda W21 (2026-11-24, C0 aprovado pelo fundador; prevalece sobre as linhas acima no que divergir):** plano [`w21-luxchange-request-envio.md`](w21-luxchange-request-envio.md),
  [ADR-0037](../adr/0037-request-lastro-complemento-por-datas-e-encerramentos.md) , `01` v10.9, `02` v4.7
  (PD-012) e `03` v3.20 (TECH-073).
  - Direção aprovada pelo fundador: complemento por datas sob a condição do aceite, `G = max(0, N − P)` com FEFO entre os
    lotes elegíveis, depósito da W20 preservado, W21 = envio/compromissos/encerramentos e W22 = aceite composto/recusa.
  - Lastro da Request no banco (Request, noites, complemento, consentimento, política no snapshot, completude no
    COMMIT); compromisso efetivo pelo relógio do banco e por inelegibilidade provada; materialização idempotente por
    `after()`, consumidor e Cron diário, nunca como única proteção; chaves fechadas só impedem compromisso novo.
  - W22 passa a incluir o aceite composto do contrato da ADR-0037 §8; a W21 grava e confere no envio os termos vinculantes do aceite.
  - Goal: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect
    REQ-062,PD-005,PD-007,PD-012 exits 0, stop after 5 tries`.

### Wave 22 — Request: aceite e recusa

- **Goal**: o primeiro aceite válido confirma, e todas as concorrentes se encerram sem penalidade.
- **IDs (dona)**: REQ-061, REQ-063, REQ-064, REQ-096, PD-006. **TECH**: TECH-023, TECH-024, TECH-055, TECH-061,
  TECH-070.
- **Scope (slices/files)**: `luxchange`. `accept_request` (revalidação integral; cessão + reserva `luxchange_request`
  + `held→consumed` + Créditos ao cedente com originação própria; encerra concorrentes); `reject_request`; estados da
  Request (TECH-055); API `POST /v1/luxchange/requests/{id}/accept` e `…/reject`; telas do detentor; notificação do
  resultado.
- **Depends on / parallel with**: W21; sequencial.
  - **Emenda D4 (W12, 2026-10-31):** habilitar no command e no banco a ocupação `own_use` sobre `reserved_right`
    devolvido (fechada desde a W12, `custody_reserved_right_reuse`), com o critério da TECH-023 abaixo.
- **Acceptance criteria**: `[REQ-061] sem aceite tácito; o solicitante não aceita a própria Request` ·
  `[REQ-063][EC-8] confirmar uma encerra as concorrentes sem penalidade` · `[REQ-064] revalida capacidade,
  Membership dos dois e Garantia` · `[PD-006][CONC-4][CONC-5] vale o primeiro aceite válido; aceite contra retirada
  ou expiração; a avaliação de cancelamento pós-aceite nunca debita os Créditos do cedente` (domínio, P-11) ·
  `[TECH-023] reserved_right devolvido por política (exceção resolvida) recebe nova reserva de uso próprio sem novo
  consumo` · `[REQ-096] estados de Home Concept, Membership, Crédito, Request e Reserva conferem com o 02`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-061,REQ-063,REQ-064,REQ-096,PD-006 exits 0, stop after 5 tries`
- **Emenda W22 (E0, 2026-11-26; C0 do fundador com GO condicionado — E1 só com aprovação expressa do plano revisto):** plano
  [`w22-luxchange-request-aceite-recusa.md`](w22-luxchange-request-aceite-recusa.md), sobre o contrato vinculante da
  [ADR-0037](../adr/0037-request-lastro-complemento-por-datas-e-encerramentos.md) §8 e §10 (canônicos inalterados).
  - Q1: aceitação registrada pela própria transição `accepted` (equivalência com a tabela da ADR demonstrada no plano;
    emendas da ADR na E0b). Q2: reserva `luxchange_request` com `party_id` da party solicitante, `holding_id` nulo só
    nesse canal, caminho `own_use` intacto. Q4: concorrentes encerradas com os motivos já provados, rastreio até a
    Request vencedora e economia separada da aceita. Q5: revisão do detentor em página, sem motivo livre nem identidade
    do solicitante. Serialização envio × aceite pela trava da noite, revarredura e `40001` transitório no executor.
  - Q3 — **critério `[TECH-023] reserved_right devolvido` preservado e adiado condicionalmente:** nenhum fluxo da W22
    produz o estado; depende da P-11 (TECH-051 sem command de cancelamento por política; nova versão do `03`, D6); o E0
    da primeira wave que implementar cancelamento ou reversão por política sobre ocupação apoiada em `reserved_right`
    reabre o critério; até lá `custody_reserved_right_reuse` segue recusando, com teste de preservação na W22.
  - Acréscimos ao trace: `[CONC-18]` (da W21) e `[PD-012]` (aceite).
- **Encerramento (2026-11-29):** C4 aprovado e publicação fechada do #113 em `772adcf`, com `migrate` e
  `deploy` concluídos na CI `46281015743`. Production verificada com 74 migrations, última `20261128024452`,
  zero capabilities ativas e zero violações nas quatro invariantes. D2 permanece exigida para o go-live econômico.

### Wave 23 — Luxchange Direct

- **Status (2026-11-29):** C0b consolidado no [plano W23](w23-luxchange-direct.md), com E1 em HOLD até
  a aprovação expressa do fundador. W22 publicada com capabilities fechadas.
- **Status (2026-12-02):** E1–E3 aprovadas (C1 `21d377f`, C2 `bbff763`, C3 `db837ad`) e E4 executada no PR #114
  draft, com evidências no [plano W23 §9](w23-luxchange-direct.md#9-e4-e-checkpoint-c4). Migration 75 só na branch;
  Production na W22, com K4, K5 e K7 fechadas. Publicação fechada depende de autorização expressa do fundador.
- **Goal**: reservar capacidade do Inventário Luxtory com Créditos, sem aceite de terceiro.
- **IDs (dona)**: REQ-065. **TECH**: TECH-061, TECH-080, TECH-082.
- **Scope (slices/files)**: `luxchange`. `create_direct` em `POST /v1/luxchange/direct`: só Inventário Luxtory,
  Membership, Créditos por FEFO, Fee antes da confirmação, política, revalidação pós-pagamento (TECH-080).
- **Depends on / parallel with**: W22; sequencial.
- **Acceptance criteria**: `[REQ-065] Direct sem aceite de terceiro; exige Membership, Créditos e Fee` · `[CONC-9]
  Request contra Direct` · `[CONC-8] mesmos Créditos` · `[REQ-035] Direct acima de 14 noites é aceito`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-065 exits 0, stop after 3 tries`

### Wave 24 — Luxplus

- **Status (2026-12-03):** C0b consolidado no [plano W24](w24-luxplus.md): desconto global `luxplus_discount_rate`
  (D1), faixa `[0, 1)` (D2) e revalidação estrita de versões (D3) recomendados, pendentes de ratificação; vínculo
  financeiro por `settlement.payment_id`; Luxplus × Request como hipótese a provar na E1. E1 em HOLD até autorização
  expressa. Nenhuma migration, código ou contrato alterado.
- **Status E1 (2026-12-03):** D1–D3 ratificados; E1 concluída em branch (C1): migration 76
  `20261203182031_luxplus_integrity.sql`, K8 `luxplus` fechada, provas PostgreSQL de vínculo financeiro, completude,
  concorrência e Request. E2 aguarda autorização expressa.
- **Status E2 (2026-12-03):** C1 aprovado (`9dc5b4b`, CI `47193278485`); E2 autorizada e implementada no PR #116 (draft):
  contratos e rotas Luxplus, `buy_luxplus`, Billing com vínculo pelo settlement, Admin com desconto `0`. E3 aguarda
  autorização expressa.
- **Status E3 (2026-12-04):** C2 aprovado (`25803f0`, CI `47247344102`); E3 autorizada e implementada no PR #116 (draft):
  jornada do Titular, reserva Luxplus no Booking, notificação `booking.luxplus_confirmed` e formulário do desconto
  verificado. E4 aguarda autorização expressa.
- **Status E4 (2026-12-04):** C3 aprovado (`00dc33e`, CI `47257469279`); E4 autorizada e executada no PR #116 (draft):
  auditoria final sem defeito material, prova da Área do Titular com K5 ou K8 fechada, CHANGELOG e runbook de
  publicação fechada ([plano §10](w24-luxplus.md#10-e4-e-checkpoint-c4)). Nenhum código de produção, migration ou
  contrato alterado na E4. Merge, migration 76 em Production e ativação só com autorização expressa do fundador.
- **Goal**: compra em dinheiro de noites do Inventário Luxtory, com preço congelado.
- **IDs (dona)**: REQ-066, REQ-070. **TECH**: TECH-031, TECH-080, TECH-083.
- **Scope (slices/files)**: `booking`, `billing`. `buy_luxplus` em `POST /v1/luxplus/purchases`: só Inventário;
  Membership; independe de Créditos; preço = PRL × (1 − desconto publicado) congelado na compra; pagamento;
  settlement de receita Luxtory; política.
- **Depends on / parallel with**: W23 (Direct × Luxplus); sequencial.
- **Acceptance criteria**: `[REQ-070] preço congelado; sem nova remuneração ao cedente` · `[REQ-066][CONC-7] Direct
  e Luxplus na mesma data → uma única confirmação` · `[TECH-001] sem desconto publicado → ERR_PARAMETER_MISSING`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-066,REQ-070 exits 0, stop after 4 tries`
- **Encerramento (2026-12-04):** C4 aprovado e publicação fechada do #116 em `492099a`, com `migrate` e `deploy`
  concluídos na CI `47375905575`. Production verificada com 76 migrations, última `20261203182031`, zero capabilities
  ativas e zero violações nas quatro invariantes.

### Wave 25 — Locação externa

- **Goal**: o Titular monetiza capacidade elegível pelo canal Luxtory; a receita líquida é dele e o locatário não
  adquire direitos.
- **IDs (dona)**: REQ-012, REQ-041, REQ-042, REQ-043, REQ-071, REQ-072. **TECH**: TECH-023, TECH-024, TECH-051,
  TECH-063, TECH-083.
- **Scope (slices/files)**: `booking`, `billing`.
  - `authorize_rental` → `rental_offer` (não altera custódia); `withdraw_rental_offer`; `confirm_rental` (Admin)
    registra o valor bruto informado pelo canal (BR-253, BR-260).
  - Toda confirmação incompatível fecha as ofertas abertas no mesmo commit: uso próprio (W12), depósito (W20),
    aceite (W22), locação e comercialização por inadimplência (W27) — TECH-024.
  - `rental_contract` sem direitos, com referência externa do canal (⛔ P-6); settlement ao Titular (bruto −
    deduções publicadas; repasse bancário fora de escopo, `03` §15); Owner sem Membership fica fora do canal
    (TECH-063).
  - API `POST /v1/rental-offers`, `POST /v1/rental-offers/{id}/withdraw`, `POST /v1/admin/rental-offers/{id}/confirm`;
    telas.
- **Depends on / parallel with**: W22; sequencial.
- **Acceptance criteria**: `[REQ-041] capacidade locável não entra no Inventário Luxtory` · `[REQ-042][CONC-6]
  reserva de uso próprio, depósito ou aceite sobre data ofertada fecham a oferta no mesmo ato` · `[REQ-043] oferta
  retirável até o compromisso` · `[REQ-071] Owner escolhe as datas; sem Membership não usa o canal` · `[TECH-063]
  voltar ao canal exige ato expresso e revalidação` · `[REQ-072] dia locado do Co-Owner segue consumido, sem
  Créditos` · `[REQ-012] convidado e locatário sem Ação, Membership, Direito de Uso nem Créditos`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-012,REQ-041,REQ-042,REQ-043,REQ-071,REQ-072 exits 0, stop after 5 tries`
- **Status E2 (2026-12-05):** C1 aprovado (`306c22c`, CI `47543183055`); E2 autorizada e implementada no PR #117 (draft):
  migration 78 `20261205175833_rental_confirmation`, `confirm_rental` com encerramento das Requests concorrentes no mesmo
  commit (Garantias em lote, achado A11), settlements `titular_net`/`rental` (D1), referência externa única (D2) e
  avanço `rental_external` + correção autorizada do avanço Luxplus (lacuna da W24). E3 aguarda autorização expressa
  ([plano §12](w25-locacao-externa.md#12-e2--confirmação-e-apuração-checkpoint-c2-2026-12-05)).
- **Status E3 (2026-12-05):** C2 aprovado (`9c3bc2c`, CI `47557055932`); E3 autorizada e implementada no PR #117 (draft):
  telas do Titular (oferta Owner pelo calendário, reserva inteira Co-Owner, aceite de política e comissão, estado efetivo,
  retirada) e do Admin (lista segura, confirmação com apuração do servidor), consumidor `booking.rental_confirmed` e
  estornos pós-COMMIT na action do Admin. Sem migration. E4 aguarda autorização expressa.
- **Status E4 (2026-12-07):** E4 autorizada; auditoria final no PR #117 (draft), checkpoint C4
  ([plano §14](w25-locacao-externa.md#14-e4--auditoria-final-regressões-e-encerramento-técnico-checkpoint-c4-2026-12-07)):
  pontos A–F avaliados sem mudança de código, defeito único corrigido (`CapabilityNotActivatedError` → 503 nas rotas
  Admin), reversão das 77/78 provada literal, runbook de publicação fechada e ativação
  ([`operacao.md`](../how-to/operacao.md#preparar-a-w25-em-produção-locação-externa)). Production intacta (76, K9 sem
  linha). Merge só com autorização expressa.
- **Encerramento (2026-12-08):** C4 aprovado e publicação fechada do #117 em `618b3ca`, com `migrate` e `deploy`
  concluídos na CI `47968173173`. Production verificada com 78 migrations, última `20261205175833`, zero capabilities
  ativas e zero violações nas seis invariantes.

### Wave 26 — Fechamento do R3

- **Goal**: provar, entre todos os mecanismos, unicidade econômica, base registrada e paridade Owner/Co-Owner.
- **IDs (dona)**: REQ-073, REQ-102, REQ-103. **TECH**: TECH-064, TECH-110.
- **Scope (slices/files)**: testes transversais, sem feature nova.
- **Depends on / parallel with**: W24, W25; sequencial (fecha o R3).
- **Acceptance criteria**: `[REQ-073] para cada par de mecanismos, a mesma data não produz benefícios econômicos
  incompatíveis (BR-270) entre Créditos, receita Luxtory e receita do Titular; a cessão em troca de Créditos seguida
  da comercialização pela Luxtory é compatível (BR-203, BR-245)` · `[REQ-102] toda oferta, reserva do Inventário e
  locação aponta custódia com base registrada; sem base, é recusada` · `[REQ-103] o mesmo mecanismo produz o mesmo
  efeito para Owner e Co-Owner, exceto nas diferenças listadas no REQ-103` · `npm run trace` encontra CONC-1 a
  CONC-12.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-073,REQ-102,REQ-103,CONC-1,CONC-2,CONC-3,CONC-4,CONC-5,CONC-6,CONC-7,CONC-8,CONC-9,CONC-10,CONC-11,CONC-12 exits 0, stop after 3 tries`
- **Encerramento (2026-12-09):** C4 aprovado e publicação fechada do #119 em `cbbeb96`, com `migrate` e `deploy`
  concluídos na CI `48397599151` (7/7). Vercel Production `dpl_EYhh694ifAmTsWb2qPsoe871c9JA` READY em `cbbeb96`.
  Production verificada com 78 migrations, última `20261205175833`, zero capabilities ativas e zero violações nas seis
  invariantes; nenhuma migration nem código de produto na W26. D2, P-4, P-5 e P-11 seguem pendências operacionais.

### Wave 27 — Inadimplência

- **Goal**: restrição e comercialização por inadimplência só com base registrada, sem tocar reservas confirmadas nem
  rotação.
- **IDs (dona)**: REQ-090. **TECH**: TECH-050, TECH-051, TECH-062, TECH-090.
- **Scope (slices/files)**: `billing`, `booking`. `register_debt`; `apply_delinquency_restriction` (nunca
  automática; torna o Membership inelegível para o mecanismo — TECH-050; `ERR_DELINQUENCY_RESTRICTED`);
  `authorize_delinquency_commercialization` com custódia `use_right/delinquency`; venda via `confirm_rental`;
  settlement dívida → custos → excedente ao Co-Owner, sem Créditos; job `close_delinquency_authorization`; API
  `POST /v1/admin/debts…`; notificações de suspensão e regularização.
- **Depends on / parallel with**: W26; sequencial.
- **Acceptance criteria**: `[REQ-090] débito sem restrição aplicada não bloqueia nada; a restrição bloqueia só novas
  ações; comercialização limitada ao exercício atual, aos saldos e ao débito; a quitação encerra autorização e
  restrição` · `[TECH-110] inadimplência não altera reserva confirmada nem rotação` · `[TECH-062] não gera Créditos
  nem entra no Inventário`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-090 exits 0, stop after 4 tries`

### Wave 28 — Transferência

- **Goal**: transferir a titularidade preservando compromissos e o que pertence à Ação.
- **IDs (dona)**: REQ-093. **TECH**: TECH-024, TECH-042, TECH-051.
- **Scope (slices/files)**: `ownership`. `transfer_holding` (TECH-051 e `03` §7) em
  `POST /v1/admin/holdings/{id}/transfer`: Ação, saldo remanescente, posições e histórico de rotação seguem a Ação;
  reservas e compromissos continuam; Membership e Créditos não se transferem; adesão do adquirente registrada;
  Requests e ofertas pendentes tratadas pelo TECH-024; notificação de transferência concluída.
- **Depends on / parallel with**: W26; sequencial depois da W27.
  - **Nota W12 (ADR-0026):** serializar a transferência contra a reserva de uso próprio (classe 4 do TECH-053 para
    Co-Owner; definir a trava do Owner, cuja reserva não trava Ação) e decidir se o novo titular é avisado das reservas
    herdadas (a notificação de confirmação fica com a party que reservou).
  - **Dependência W12 — leitura das reservas que sobrevivem (auditoria do PR #78, 2026-11-02):** na W12 a reserva é lida
    só pela holding que a abriu (`h.id = booking.holding_id`); numa transferência, adquirente e transmitente deixam de
    vê-la na Área do Titular, enquanto reserva, ocupação e consumo seguem íntegros no banco (BR-344) e as noites aparecem
    ao adquirente como indisponíveis. A W28 decide quem vê e exerce as reservas futuras que sobrevivem (REQ-093,
    BR-344 a BR-346) — sem expor dados pessoais do transmitente ao adquirente — e ajusta RLS e telas com teste de
    transferência real (`transfer_holding`), mantendo o saldo remanescente líquido do consumido ou comprometido (BR-345).
- **Acceptance criteria**: `[REQ-093][EC-11] Co-Owner: o adquirente recebe a Ação, o saldo remanescente e as
  posições e histórico das rotações; reservas e compromissos futuros permanecem; Membership e Créditos do
  transmitente não se transferem; Owner: Membership não segue`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-093 exits 0, stop after 3 tries`

### Wave 29 — Conformidade e parceiros

- **Goal**: não conformidade suspende o que o `01` permite, sem alterar propriedade, Direito de Uso nem compromissos.
- **IDs (dona)**: REQ-021, REQ-038, REQ-091. **TECH**: TECH-020.
- **Scope (slices/files)**: `catalog`. Registro de conformidade (TECH-020); suspensão pela BR-020 →
  `ERR_COMPLIANCE_SUSPENDED` nos mecanismos do Club; encerramento de Brand Partner com direitos sobreviventes;
  autorizações de parceiros de execução; Discovery oculta crédito de marca não autorizado.
- **Depends on / parallel with**: W27 (mesmos guards dos mecanismos); sequencial.
- **Acceptance criteria**: `[REQ-021] personalização não essencial do Owner é aceita; elemento essencial exige
  aprovação registrada; não conformidade material suspende Club, certificação e uso de marca sem alterar direitos;
  após o encerramento da parceria, nenhum uso novo de marca` · `[REQ-038] Second Home sem conformidade registrada não
  participa do Club; administração integral do Owner é opcional` · `[REQ-091] Second Home preserva a Home Edition e a versão do
  Home Concept; parceiro de execução sem autorização é recusado` · `[EC-13] Second Home suspensa preserva reservas
  confirmadas de terceiros` · `[TECH-110] personalização incompatível de Co-Owner falha`.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0 and npm run trace -- --expect REQ-021,REQ-038,REQ-091 exits 0, stop after 4 tries`

### Wave 30 — Hardening e gate final

- **Goal**: evidência protegida, divergências detectadas e o gate do `03` §12 cumprido.
- **IDs (dona)**: REQ-097. **TECH**: TECH-090, TECH-092, TECH-101, TECH-110.
- **Scope (slices/files)**: `platform`. `audit_seal` com cadeia SHA-256 sobre JCS RFC 8785 `audit-v1` (TECH-092),
  selado após o commit e varrido no `reconciliation` (sem job novo), com a prova `.ots` do OpenTimestamps guardada
  junto do selo (ADR-0002); conciliação de divergências (saldos × ledgers) com bloqueio do agregado e correção
  compensatória; alertas `invariant_breach · drift · audit_chain_failure`; teste de restauração sobre backup
  gerenciado (depende de D2), na sequência restauração → conciliação → reabertura das escritas (TECH-101); STRIDE
  consolidado e `/security-scan`; catálogo de notificações × REQ-097.
- **Depends on / parallel with**: W28, W29 e D2; sequencial (última).
- **Acceptance criteria**: `[TECH-092] commits concorrentes → um selo por evento e cadeia válida` · `[REQ-097] todo
  evento listado sai pelo outbox, sem duplicata; Titular sem Membership recebe os de calendário` · conciliação sem
  divergência · migrations up/down · `npm run trace -- --gate` = 66/66 REQ · 11/11 PD · 6/6 INV · 16/16 EC · 12/12
  CONC.
- **Gate global após BP0:** a aprovação integral também depende das entregas BP1/REQ-028 e BP2/REQ-029.
  Enquanto BP2 estiver condicionada, o gate global permanece incompleto; não antecipar o portal para satisfazê-lo.
  Esse gate não bloqueia o marco de prospecção BP1.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0, npm run trace -- --expect REQ-097 exits 0, and npm run trace -- --gate reports 66/66 REQ, 11/11 PD, 6/6 INV, 16/16 edge cases and 12/12 concurrency pairs, stop after 5 tries`

### Matriz de cobertura (uma wave dona por ID)

| Wave | REQ | PD | INV |
|---|---|---|---|
| W1 | REQ-015, REQ-098 | — | — |
| W2 | REQ-014 | — | — |
| W3 | REQ-020, REQ-027 | — | — |
| W4 | REQ-100, REQ-101 | — | — |
| BP1 | REQ-028 | — | — |
| BP2 (planejada) | REQ-029 | — | — |
| W5 | REQ-023 | — | — |
| W8 | REQ-010, REQ-022, REQ-024, REQ-025, REQ-026 | PD-003 | — |
| W9 | — | PD-011 | — |
| W10 | REQ-040 | — | INV-2, INV-3 |
| W11 | REQ-030, REQ-031, REQ-032, REQ-033, REQ-039 | PD-004 | INV-4, INV-5 |
| W12 | REQ-034, REQ-035, REQ-037 | PD-002 | INV-1 |
| W13 | REQ-080, REQ-081, REQ-083, REQ-084 | PD-010 | — |
| W14 | REQ-016, REQ-036, REQ-092, REQ-095 | — | — |
| W15 | REQ-011, REQ-050 | PD-001 | — |
| W16 | REQ-013, REQ-052 | — | — |
| W17 | REQ-053, REQ-054 | PD-008 | INV-6 |
| W18 | REQ-082, REQ-104 | PD-009 | — |
| W19 | REQ-094 | — | — |
| W20 | REQ-051, REQ-060 | — | — |
| W21 | REQ-062 | PD-005, PD-007, PD-012 (envio) | — |
| W22 | REQ-061, REQ-063, REQ-064, REQ-096 | PD-006, PD-012 (aceite) | — |
| W23 | REQ-065 | — | — |
| W24 | REQ-066, REQ-070 | — | — |
| W25 | REQ-012, REQ-041, REQ-042, REQ-043, REQ-071, REQ-072 | — | — |
| W26 | REQ-073, REQ-102, REQ-103 | — | — |
| W27 | REQ-090 | — | — |
| W28 | REQ-093 | — | — |
| W29 | REQ-021, REQ-038, REQ-091 | — | — |
| W30 | REQ-097 | — | — |

**Total planejado: 66/66 REQ · 11/11 PD · 6/6 INV.** BP0 só especifica; BP1/BP2 ainda não entregam cobertura de software.
W0, W6 e W7 não são donas de REQ; justificam-se por TECH-010/011/100/110,
pela superfície Interesse (`02` §2) e por TECH-050 + ADR-0002.

- **Complementos** (acrescentam casos à suíte da dona): REQ-022, REQ-024 e REQ-025 em W5, W6 e W10 · REQ-027 em W8 e
  W19 · REQ-031 em W12 · REQ-032 em W15 e W27 · REQ-035 e REQ-051 em W21–W25 · REQ-038 em W8 e W19 · REQ-095 em
  cada wave com command Admin (PRL na W16) · REQ-096 em W3, W12, W13, W15 e W17 · REQ-097 em cada wave que emite
  evento · REQ-100 e REQ-101 na varredura da W0 e em toda tela · PD-009 em W21–W25 · PD-010 na W18 · PD-011 na W1 ·
  REQ-040 e INV-2 (dona W10, parte estrutural) com a prova econômica em W13, W14, W17, W19 e W20.
- **INV como regressão transversal**: as consultas de INV-1…INV-6 rodam após todo teste `db` a partir da wave em que
  as tabelas nascem (W10, W11, W17); a conciliação da W30 reusa as mesmas consultas.
- **Edge cases (`02` §15)**: EC-1 e EC-2 → W12 · EC-3 → W8 · EC-4 → W11/W12 · EC-5 → W14 · EC-6, EC-7 e EC-9 → W21 ·
  EC-8 → W22 · EC-10, EC-12 e EC-16 → W13 · EC-11 → W28 · EC-13 → W29.
- **Concorrência (TECH-110)**: CONC-1, CONC-2 e CONC-3 → W12 · CONC-4 e CONC-5 → W22 · CONC-6 → W25 · CONC-7 → W24 ·
  CONC-8 → W17/W23 · CONC-9 → W23 · CONC-10 → W20 · CONC-11 → W14 · CONC-12 → W0/W1.
- **Commands e jobs**: todo command do TECH-051 e todo job do TECH-090 têm wave (W1 `outbox`; W10 `open_exercise`;
  W11 `close_exercise`; W13 `advance_booking_states`, `flag_no_show_candidates` (e o command `correct_use_right`,
  emenda D2); W17 `expire_credit_lots`; W19 e W30
  `reconciliation`; W21 `expire_requests`; W27 `close_delinquency_authorization`).

### Pendências externas

| # | Pendência | Bloqueia | Como seguir sem inventar |
|---|---|---|---|
| P-1 | Fotografia oficial e logo Pure White | nenhuma wave | Frame tipográfico e Warm Sand sobre scrim; assets chegam como commit aditivo |
| P-2 | PSP não contratado | go-live de W21–W25 | port + fake determinístico (TECH-081); fake recusado em produção |
| P-3 | Campos de contato e qualificação do interesse + base LGPD, consentimento e aviso de privacidade (REQ-025) — **resolvida em 2026-10-19** pelo `02` v4.3 (REQ-022) | **W6** e o go-live do R1-Interesse (**histórico / posteriormente superado**) | W5 grava só os campos canônicos |
| P-4 | Políticas comerciais (PD-009) | operação de W22–W25 | políticas de teste; sem política → `ERR_POLICY_MISSING` (REQ-082) |
| P-5 | PRL por data; conteúdo de `guest_rules`; descontos Luxplus; taxas e comissões de locação; planos de Membership e seus benefícios (prioridade por plano sem mecânica no `02`/`03`) | operação de W14, W15 e W16–W25 | ausência → `ERR_PARAMETER_MISSING`/`ERR_PRL_MISSING`; zero nunca presumido. Os valores iniciais do TECH-030 **não** são pendência: são publicados pelo runbook |
| P-6 | Dados do convidado (REQ-092) e do locatário (`rental_contract`) | parte da W14 e da W25 | só a indicação e a versão aceita, ou a referência do canal, sem dado pessoal |
| P-7 | Antecedência do aviso de expiração próxima de Créditos (REQ-097) | só esse aviso (W17) | não emitido até a definição (TECH-001); o gate o registra como bloqueado |
| P-8 | Regras de exposição de marca por Brand Partner (BR-015) | nenhuma wave | exposição e `ConceptCredit` só com autorização registrada |
| P-9 | SMTP próprio (D4) — **resolvida em 2026-09-27**: SMTP customizado do Supabase Auth com Resend | go-live do login de Titulares (W7) | SMTP padrão do Supabase só envia a membros da org; notificações dentro do app. Resolvida: o login por código envia pelo Resend (credencial só no Supabase, nunca no repositório) |
| P-10 | Banco Upstash Redis + envs (`NOTES.md`) | go-live das escritas públicas (W5, W6) e do formulário BP1 | sem Redis a escrita pública/envio é recusada; testes com fake |
| P-11 | **Lacuna normativa**: o `02` exige cancelamento de Request aceita, Direct, Luxplus e locação pela política (PD-006, PD-009, REQ-082), mas a tabela fechada do TECH-051 só tem `cancel_own_use_booking` | cancelamento pelo usuário nesses mecanismos (W18, W22–W25) | nenhum command criado; avaliação só no domínio; no-show e exceção seguem pelos commands existentes; exige nova versão do `03` (D6) |
| P-12 | **Lacuna normativa (W10)**: a TECH-022 não tem saída de `luxtory/{maintenance, marketing, promotion, production}` — capacidade selecionada pela Luxtory para finalidade fora do inventário não volta à SPE nem muda de finalidade | liberação ou troca de finalidade da seleção Luxtory (W14) | gatilho recusa a transição (tabela fechada); nenhuma saída presumida; exige nova versão do `03` (D7) |
| P-13 | **Lacuna normativa (W10)**: a TECH-022 não tem saída de `use_right/delinquency` — fim da inadimplência ou da autorização não devolve a custódia | encerramento da autorização de inadimplência (W27) | gatilho recusa a transição; nenhuma saída presumida; exige nova versão do `03` (D7) |
| P-14 | Horizonte de reserva do Owner (W10): a selagem cobre o exercício corrente e o seguinte para as duas modalidades; o `01`/`02` não fixam até quando o Owner pode reservar à frente (REQ-037) | reserva do Owner além do exercício seguinte (W12) | noite não selada recusa a operação (falha fechada); decidir na W12 com o fundador, sem diferença Owner/Co-Owner presumida → **resolvida para a W12 (D3, 2026-10-31):** o Owner reserva noites seladas (corrente e seguinte), limite técnico transitório da selagem, não regra de produto nem restrição contratual; ir além exige decisão do fundador e emenda do ADR-0024 |

### Riscos

1. **Planos gratuitos × produção comercial**: Vercel Hobby veda uso comercial e limita cron a 1×/dia; Supabase Free
   não tem o backup que o ADR-0002 pressupõe. O plano não depende de job para validade (TECH-044) e dispara o outbox
   após o commit. Decisões D1 e D2.
2. **`main` sem proteção e deploy automático concorrendo com migrations**: a W0 desliga esse deploy e só publica
   depois dos gates e do `migrate`; PR obrigatório por disciplina.
3. **Fidelidade dos testes**: GoTrue e Supavisor não rodam localmente; SQL, RLS e concorrência são testados em PG
   real, mas login e pooler reais só em staging (D3).
4. **Pendências travam releases, não o desenvolvimento**: P-3 segura o R1-Interesse; P-9 o R2; PSP, políticas e PRL
   a operação do R3; P-11 impede cancelar pelo usuário os mecanismos do Club até a nova versão do `03`. (P-9 resolvida
   em 2026-09-27 com a D4; P-3 resolvida em 2026-10-19 pelo `02` v4.3, REQ-022.)
5. **Concorrência no R3**: risco de PRs grandes e testes instáveis. Mitigação: Request em duas waves, tags CONC,
   barreiras determinísticas, retentativa com a mesma chave, relógio injetável e fechamento na W26.

### Decisões

| # | Decisão | Recomendação | Status |
|---|---|---|---|
| D1 | Vercel Pro antes do go-live público do R1 (termos de uso comercial; cron por minuto) | sim | aberta |
| D2 | Supabase Pro (backup diário, sem pausa) antes de dados reais; PITR no go-live econômico (ADR-0002). Pré-requisito da W30 | sim, no go-live do R1 | aberta — 2026-10-19: não bloqueia o desenvolvimento da W5, mas bloqueia a coleta produtiva de interesses (fundador) |
| D3 | Segundo projeto Supabase Free como staging (Previews + validação de migrations na CI) | criar antes da W1 | **adiada** em 2026-09-26 (opção A: sem staging; Previews sem credencial do banco; reavaliar antes de dados reais, PII, 1ª transação econômica ou go-live — [ADR-0007](../adr/0007-ambientes-pre-lancamento-sem-staging.md)); **reavaliada** em 2026-09-26 na W2 (PII do 1º staff em `auth.users`): mantida sem staging; nova reavaliação antes de PII de clientes, 1ª transação econômica ou go-live público |
| D4 | Provedor SMTP para login e notificações | escolher antes do go-live do R2 | **resolvida** em 2026-09-27: **Resend** (SMTP customizado do Supabase Auth, remetente `acesso@luxtory.club`, domínio com SPF/DKIM; credencial exclusiva da plataforma só no Supabase) |
| D5a | `NOTES.md` já existia → atualizado no lugar, sem recriar | — | adotada em 2026-09-25 |
| D5b | Este arquivo: seção DS e Anexo A preservados byte a byte; plano Luxtory acrescentado no topo | — | adotada em 2026-09-25 |
| D5c | R1 pode ir ao ar só com Discovery (W3–W4) se P-3 atrasar? | — | aberta |
| D6 | Encaminhar P-11 à Luxtory: nova versão do `03` com command de cancelamento para os mecanismos do Club | encaminhar antes da W18 | aberta |
| D7 | Encaminhar P-12 e P-13 à Luxtory: saídas da TECH-022 para `luxtory/{finalidade ≠ inventory}` e `use_right/delinquency` | encaminhar antes da W14 | registrada na W10 (2026-10-29); **aprovada pelo fundador em 2026-10-30**: encaminhar à revisão normativa antes da W14, sem alterar os canônicos agora |

### Registro da revisão (2026-09-25)

Revisão com evidência (grep dos canônicos + releitura do `03` §3.2–§12), 20 achados F1–F20:

1. Classificação civil (PD-003, `temporal-polyfill`) movida da W10 para a W8: a alocação inicial da W8 valida a
   distribuição sazonal (TECH-020) — F1.
2. REQ-027 passa da W8 para a W3: a autorização do Investor condiciona o cadastro da Residence (BR-310) — F12.
3. P-11 e D6: o `02` exige cancelamento dos mecanismos do Club, ausente da tabela fechada do TECH-051 — F2.
4. Paralelismo reduzido a W9 ∥ W10; status atualizado pela sessão principal após o merge — F3.
5. Contrato único `openapi.yaml`/`asyncapi.yaml`; removido `GET /v1/residences/{id}/calendar` — F4, F19.
6. Testes novos: TECH-110 (selagem, 29/02, 1 noite, 14h/10h, job atrasado, `expires_at`), TECH-023, TECH-024,
   TECH-025, TECH-044, TECH-072, fórmulas do Fee e dos Créditos, cláusulas dos REQ-024, REQ-026, REQ-036, REQ-050,
   REQ-051, REQ-053, REQ-080 e do PD-011 — F6–F10, F20.
7. Critérios vagos descritos; convenções `EC-n` e `CONC-n`; CONC 12/12 no gate — F11.
8. TECH-030: Membership e Taxa de Administração como tipos de parâmetro; P-5 corrigida — F13.
9. ADR-0004 cobre UI, validação, e-mail, observabilidade e Storage; W30 depende de D2 e ganha `.ots` e reabertura
   das escritas após a conciliação — F14, F15.
10. Ambiguidades resolvidas: conteúdo do Discovery, `guest_rules`, reserva cedida, prioridade por plano — F16.
11. Ultron: gitleaks e `.vercelignore` na lista de ignores — F17.
12. IDs por extenso; TECH-011, ADR-001 e ADR-005 citados; base de 15/09 citada pelo TECH-042; emissor de JWT de teste
    na W2 — F5, F18.

### Execution notes

- Sequential waves run in the main session, one branch/PR per wave (`feat/w<n>-<slug>`, squash merge, Conventional
  Commits); o PR cita os IDs cobertos.
- A sequential wave can run as a **goal loop**: invoke its Goal command and let the evaluator hold the session to the
  acceptance criteria instead of trusting "looks done". Close the wave with `/verify` before marking it ✅.
- O único grupo paralelo é **W9 ∥ W10**, que pode rodar como subagentes em worktrees isoladas — uma wave por agente,
  merge de um PR por vez.
- Ações do responsável fora do código: secrets `VERCEL_TOKEN` e `DATABASE_URL_MIGRATIONS` após a W0; desligar a Data
  API do Supabase e definir a senha do papel de aplicação (runbook, W1); indicar o primeiro Super Admin (W2).
- When a wave completes, mark it ✅ here AND in NOTES.md (sessão principal, após o merge) — the Stop hook then forces
  the final NOTES.md continuity pass and suggests /compact.

## Design System (DS) — `docs/specs/design-system.md`

Implementação tecnologicamente neutra (ADR-0003): tokens + CSS `lx-*` + Lab estático + docs.
Todas as ondas são **sequenciais**: compartilham `tokens.json` e `styles/index.css`.
Commit Conventional por onda, push em `claude/busy-edison-h75ufo`.

| Wave | Deliverable | Depends on | Parallel with | Status |
|------|-------------|------------|---------------|--------|
| DS-0 | Spec + ADR-0003 + wave plan + NOTES sync | — | — | ✅ |
| DS-1 | Foundations: tokens, fontes OFL, base, scripts de teste | DS-0 | — | ✅ |
| DS-2 | Layout e narrativa: Container, Grid, Scene, Marker, Frame, Sequence, Evidence | DS-1 | — | ✅ |
| DS-3 | Interação e formulário: Button, Link, Field, Choice Group, Message, States | DS-2 | — | ✅ |
| DS-4 | Navegação, Coleção e marca: Header, Mobile Nav, Footer, Collection Card, Credit, Logo slot | DS-3 | — | ✅ |
| DS-5 | Design System Lab + três composições R1 | DS-4 | — | ✅ |
| DS-6 | Documentação normativa + contexto para IAs | DS-5 | — | ✅ |
| DS-7 | QA visual, acessibilidade, `/verify` | DS-6 | — | ✅ |

### DS-0 — Governança e spec

- **Goal**: contrato antes do código.
- **Scope (files)**: `docs/specs/design-system.md`, `docs/adr/0003-design-system-camada-compartilhada.md`, este
  arquivo, `docs/adr/README.md`, `docs/specs/README.md`, `NOTES.md` (local).
- **Acceptance criteria**: spec segue `docs/specs/_template.md`; o Anexo A é idêntico ao plano anterior.
- **Goal command**: `/goal docs/specs/design-system.md and ADR-0003 exist and the Anexo A section of docs/plan/implementation-waves.md is byte-identical to the previous plan, stop after 2 tries`

### DS-1 — Foundations

- **Goal**: tokens, fontes e base prontos e verificados por teste.
- **Scope (files)**: `src/design-system/{tokens,fonts,styles/base.css,styles/fonts.css,styles/index.css,scripts}`.
- **Acceptance criteria**: `node --test src/design-system/scripts/*.test.mjs` verde; paleta imutável exata; contraste por
  fundo e scrim aprovado; zero literais proibidos; fontes ≤ 220KB total e ≤ 100KB com preload; `OFL.txt` presentes.
- **Goal command**: `/goal node --test src/design-system/scripts/*.test.mjs exits 0, stop after 4 tries`

### DS-2 — Layout e narrativa

- **Goal**: a gramática LUXURY + STORY (Scene, Marker, Frame, Sequence, Evidence) disponível como classes `lx-*`.
- **Scope (files)**: `src/design-system/styles/layout.css`, `styles/components/{typography,marker,frame,scene,sequence,evidence,motion}.css`.
- **Acceptance criteria**: testes verdes; Frames com proporção declarada; drift ≤ 4.8s e 1×; reduced motion
  sem transform.
- **Goal command**: `/goal node --test src/design-system/scripts/*.test.mjs exits 0 and every DS-2 component class listed in the spec exists in styles/, stop after 3 tries`

### DS-3 — Interação e formulário

- **Goal**: controles acessíveis para o formulário de interesse.
- **Scope (files)**: `styles/components/{button,link,field,choice,message,states}.css`, `src/design-system/icons/`.
- **Acceptance criteria**: testes verdes; controles ≥ 48px; erro com ícone + texto; foco visível por fundo.
- **Goal command**: `/goal node --test src/design-system/scripts/*.test.mjs exits 0 and every DS-3 component class listed in the spec exists in styles/, stop after 3 tries`

### DS-4 — Navegação, Coleção e marca

- **Goal**: estrutura de navegação e vitrine de Concepts.
- **Scope (files)**: `styles/components/{header,mobile-nav,footer,collection,credit,logo}.css`, `src/design-system/brand/logo/README.md`.
- **Acceptance criteria**: testes verdes; nenhum logo provisório versionado; card sem caixa nem sombra.
- **Goal command**: `/goal node --test src/design-system/scripts/*.test.mjs exits 0 and every DS-4 component class listed in the spec exists in styles/, stop after 3 tries`

### DS-5 — Design System Lab

- **Goal**: página de referência visual e de regressão.
- **Scope (files)**: `src/design-system/lab/{index.html,lab.css,lab.js}`.
- **Acceptance criteria**: todas as seções da spec §6 presentes; três composições R1; `check-hardcodes` cobre o Lab.
- **Goal command**: `/goal node --test src/design-system/scripts/*.test.mjs exits 0 and lab/index.html contains the three R1 compositions, stop after 3 tries`

### DS-6 — Documentação e contexto para IAs

- **Goal**: qualquer IA ou dev encontra e segue o sistema.
- **Scope (files)**: `docs/reference/design-system.md`, `.claude/skills/frontend-design/SKILL.md` (seção
  `[CUSTOMIZE]`), `CLAUDE.md`, `AGENTS.md`, `docs/reference/README.md`, `docs/README.md`, `CHANGELOG.md`.
- **Acceptance criteria**: links internos resolvem; somente adições em `CLAUDE.md` e `AGENTS.md`; canônicos intactos.
- **Goal command**: `/goal every relative link in docs/reference/design-system.md resolves and git diff --stat docs/specs/canonical is empty, stop after 2 tries`

### DS-7 — QA visual, acessibilidade e `/verify`

- **Goal**: evidência de qualidade antes do GO/NO-GO.
- **Scope (files)**: correções pontuais apontadas pelo QA.
- **Acceptance criteria**: axe sem violações; sem overflow horizontal em 320–1920px; teclado completo; reduced
  motion; `/verify` executado.
- **Goal command**: `/goal axe reports 0 violations on the Lab at 390 and 1440px and no viewport from 320 to 1920 has horizontal overflow, stop after 4 tries`

### Execution notes

- O W0 (scaffold Next.js, CI, `## Commands`) é pré-requisito dos wrappers React do DS, não destas ondas.
- Pendência externa: kit oficial de logos (commit aditivo em `src/design-system/brand/logo/`).

## Core Design System Luxtory — CP1…CP5 (2026-10-06)

> Fonte: [`docs/specs/design-system.md` §13](../specs/design-system.md) (plano FINAL aprovado pelo fundador em
> 2026-10-06). Missão: entregar corretamente a **W4 — Discovery público** (= CP2) sobre um único Core Design System;
> Auth e Admin vêm depois e não bloqueiam a W4. Base: `main@10a3a2b`.

| Checkpoint | Deliverable | Depends on | Parallel with | Status |
|------------|-------------|------------|---------------|--------|
| CP1 | Core DS + Lab: foundations, primitives, estados, patterns oficiais, diagramas, contratos; nenhuma página migrada | — | — | ✅ (#30, `d04e8ef`) |
| GATE-COPY-W4 | Fonte autorizada da copy da W4 (Framework → `b2c.md`/registro → fundador) | CP1 | — | ✅ (`D-B2C-19`) |
| CP2 = W4 | Core aplicado às superfícies da W4 (`/`, `/como-funciona`, `/colecao`, `/colecao/[conceptId]`, shell, 404) | CP1, GATE-COPY-W4 | — | ✅ (#32, `ba1dc8d`) |
| CP3 | Auth no Core (`/entrar`, `/entrar/mfa`, estados focados) | CP2 | — | ⬜ |
| CP4 | Admin no Core ("folha de papel inteligente", 16 rotas) | CP3 | — | ⬜ |
| CP5 | Consolidação: Core default, legado sem consumidores, docs sincronizados | CP4 | — | ⬜ |

Todos sequenciais: compartilham `tokens.json`, `styles/index.css` e a spec do DS. Cada checkpoint = branch/worktree e PR
próprios, nascidos da `main` com o anterior mergeado (nunca CP1 + CP2 numa branch longa).

### CP1 — Core Design System + Lab

- **Goal**: construir o sistema-mãe que sustenta a W4 e a expansão futura, sem migrar páginas do produto.
- **Scope**: `src/design-system/` (tokens, `styles/core/`, scripts de teste, Lab `core*.html`), `public/diagrams/core/`,
  `tests/e2e/lab-core.spec.ts`, docs (spec do DS §13, reference, `catalog.md` §13.9, este plano, CHANGELOG).
- **Depends on / parallel with**: `main@10a3a2b`; sequencial.
- **Acceptance criteria**: `npm run test:ds` verde (paleta de 5 valores, 3 famílias, matriz papel × superfície, hardcodes,
  contexto sem foundations, regras do Core só sob o flag, nenhum shell do produto com o flag, assinatura dos diagramas);
  `npx playwright test tests/e2e/lab-core.spec.ts` verde (axe 0 a 390/1440, overflow 0 de 320 a 1920, teclado, dialog,
  carrossel pausável, reduced motion, alvos ≥ 44 px, contraste do hero nos pixels); superfícies da W4 idênticas ao
  baseline; lint, typecheck e build verdes; Preview privado → STOP → aprovação → PR/CI → merge.
- **Goal command**: `/goal npm run test:ds && npm run lint && npm run typecheck && npx playwright test tests/e2e/lab-core.spec.ts --no-deps exit 0, stop after 4 tries`

### GATE-COPY-W4

- **Goal**: definir a fonte autorizada da copy da W4 antes do CP2; o CP1 não depende desta decisão.
- **Acceptance criteria**: todo delta candidato (inclusive de branches antigas, que não são fonte canônica) confrontado
  com `framework-b2c.md` → `b2c.md`/registro de decisões → instruções explícitas do fundador; sem cherry-pick automático
  de i18n; versões materiais concorrentes apresentadas em diff ao fundador → decisão registrada.
- **Goal command**: `/goal o registro de b2c.md contém a decisão do fundador sobre a copy da W4, stop after 1 try`

### CP2 — Wave 4 · Discovery público

- **Goal**: aplicar o Core aprovado às superfícies existentes da W4 e encerrar a W4.
- **Scope**: `catalog/presentation` (discovery), shell público, receitas de `catalog.md` §13.9. Domínio, queries, RLS,
  publicação, disponibilidade, Coleção, SSR, CSP, `PUBLIC_SITE`, nomenclatura, copy autorizada e regras de CTA intactos.
  Critério de aceite da W4 falhando é corrigido minimamente conforme canônicos/specs/decisões; decisão nova → STOP.
- **Sequência**: `main` com CP1 → GATE-COPY-W4 → implementação local → **CP2-A Checkpoint Visual sem push** (Home, Como
  funciona, Coleção, Concept com e sem Edition, menu do celular aberto, Admin com "Público no site", a 390 e 1440 px) →
  aprovação → **CP2-B** DS gates, unitários, E2E da W4, axe, overflow, `npm run verify && npm run test:e2e && npm run
  trace -- --expect REQ-100,REQ-101`, WebKit smoke (`PLAYWRIGHT_WEBKIT=1`, aceite da §13.6) → PR draft + CI verde → STOP →
  autorização → merge → gates pós-merge verdes → NOTES/roadmap → W4 concluída.
- **Acceptance criteria**: todos os critérios de `catalog.md` §13.6 e do roadmap da W4. Falha herdada é provada
  preexistente e reportada à parte; se for exigida pelo gate de fechamento (ex.: formato do hook até o merge do #29),
  é resolvida separadamente antes de declarar a W4 concluída.
- **Goal command**: `/goal npm run verify && npm run test:e2e && npm run trace -- --expect REQ-100,REQ-101 exit 0, stop after 4 tries`

### CP3 — Auth

- **Goal**: Auth no mesmo Core (canvas `blue`, painel `deep`), sem novo DS. Baseline de Auth imediatamente antes.
- **Acceptance criteria**: login + MFA a 390 px com toque; E2E `auth`/`admin-access`; axe e overflow por rota; WebKit smoke.
- **Goal command**: `/goal npx playwright test tests/e2e/admin-access.spec.ts tests/e2e/app-shell.spec.ts exit 0, stop after 3 tries`

### CP4 — Admin

- **Goal**: Admin no Core como "folha de papel inteligente", preservando toda a funcionalidade. Baseline das 16 rotas
  imediatamente antes.
- **Acceptance criteria**: smoke visual das 16 rotas; responsivo; axe; estados principais (vazio, aviso, sucesso, erro,
  destrutivo); fluxos críticos por módulo (Brand Partner: criar, exposição, encerramento; Home Concept: versão, aprovação,
  autorização e revogação de investor; Home Edition: criar, publicar e detalhar; Second Home: criar e detalhar); zero mudança de domínio ou dados.
- **Goal command**: `/goal npx playwright test tests/e2e/catalog-admin.spec.ts tests/e2e/admin-access.spec.ts tests/e2e/app-shell.spec.ts exit 0, stop after 3 tries`

### CP5 — Consolidação global

- **Goal**: Core default; zero consumidores do DS superseded (`design-system.md` §13.9); flag e aliases temporários
  removidos quando permitido; imports antigos eliminados; docs sincronizados.
- **Acceptance criteria**: gate integral + regressão integral.
- **Goal command**: `/goal npm run verify && npm run test:e2e exit 0, stop after 3 tries`

---

## Anexo A — plano do template (concluído)

# Implementation waves — Loop engineering primitives

> Source spec: `docs/specs/loop-engineering.md`. This file is the source of
> truth for the wave roadmap; the NOTES.md table mirrors the Status column.
>
> Worked example: this plan was derived with `/waves` and executed wave by wave
> on the template itself.

| Wave | Deliverable | Depends on | Parallel with | Status |
|------|-------------|------------|---------------|--------|
| 0 | Spec + wave plan + NOTES sync | — | — | ✅ |
| 1 | `/verify` skill | 0 | 2, 3 | ✅ |
| 2 | `/waves` emits per-wave `Goal command` | 0 | 1, 3 | ✅ |
| 3 | `/babysit-pr` skill | 0 | 1, 2 | ✅ |
| 4 | `docs/how-to/loops.md` + generic task-completed gate | 1, 2, 3 | — | ✅ |
| 5 | Sync README + CLAUDE.md + final pass | 1–4 | — | ✅ |

## Wave 0 — Spec + wave plan

- **Goal**: the spec and this plan exist and the NOTES.md roadmap mirrors it.
- **Scope (files)**: `docs/specs/loop-engineering.md`, `docs/plan/implementation-waves.md`, `NOTES.md` (local).
- **Depends on / parallel with**: — (foundation, always sequential).
- **Acceptance criteria**: spec follows `docs/specs/_template.md` sections; this
  plan follows the `/waves` output format; NOTES.md table matches this table.
- **Goal command**: `/goal docs/specs/loop-engineering.md and docs/plan/implementation-waves.md exist and the NOTES.md roadmap table matches the plan table, stop after 2 tries`

## Wave 1 — `/verify` skill (turn-based lever)

- **Goal**: Claude can verify its own change end-to-end instead of the user
  reviewing by eye.
- **Scope (files)**: `.claude/skills/verify/SKILL.md` (new).
- **Depends on / parallel with**: depends on 0; parallel with 2 and 3 (disjoint
  files, no shared interface).
- **Acceptance criteria**: skill has valid frontmatter (`name`, `description`,
  `allowed-tools`); body covers scope → static gates from `CLAUDE.md → ## Commands`
  → behavioral check per project type (`[CUSTOMIZE]`) → evidence rule →
  restart-from-step-1 failure rule; degrades with an explicit warning when
  `## Commands` still has placeholders.
- **Goal command**: `/goal .claude/skills/verify/SKILL.md exists with valid frontmatter and covers all five steps listed in the spec's file contract, stop after 3 tries`

## Wave 2 — `/waves` emits per-wave `Goal command` (goal-based lever)

- **Goal**: every generated wave plan ships a ready-made `/goal` invocation
  derived from that wave's acceptance criteria, cap included.
- **Scope (files)**: `.claude/skills/waves/SKILL.md` (edit).
- **Depends on / parallel with**: depends on 0; parallel with 1 and 3.
- **Acceptance criteria**: Process derives the command from acceptance criteria
  and requires verifiable conditions (command exits green / score / count) plus
  an explicit cap; Output format shows the `**Goal command**` line; Execution
  notes explain running a sequential wave as a goal loop and closing it with
  `/verify`.
- **Goal command**: `/goal .claude/skills/waves/SKILL.md output format includes a Goal command line and the process section requires a verifiable condition with an explicit cap, stop after 3 tries`

## Wave 3 — `/babysit-pr` skill (time-based lever)

- **Goal**: a skill designed for `/loop 5m /babysit-pr <n>` that addresses
  review comments and fixes failing CI, acting only when something changed.
- **Scope (files)**: `.claude/skills/babysit-pr/SKILL.md` (new).
- **Depends on / parallel with**: depends on 0; parallel with 1 and 2.
- **Acceptance criteria**: frontmatter has `argument-hint` and
  `disable-model-invocation: true`; body covers PR resolution (argument or
  current branch), state gathering via `gh`, cheap no-change turns, acting on
  review comments and failing CI, merged/closed stop condition, and an explicit
  never-force-push rule; local gates referenced via `## Commands` with
  `[CUSTOMIZE]`.
- **Goal command**: `/goal .claude/skills/babysit-pr/SKILL.md exists and covers resolve/gather/idle/act/stop plus the never-force-push rule, stop after 3 tries`

## Wave 4 — Loops how-to guide + generic quality gate (proactive, doc-only)

- **Goal**: a how-to that maps the four loop types to the template's assets,
  with recipes and cost rules; `task-completed.sh` presented as the
  deterministic stop-condition reference.
- **Scope (files)**: `docs/how-to/loops.md` (new), `.claude/hooks/task-completed.sh`
  (header comment edit), `docs/how-to/README.md` (index, if it lists content).
- **Depends on / parallel with**: depends on 1, 2, 3 (references their names);
  sequential.
- **Acceptance criteria**: guide contains the four-type table with a template
  asset per row, at least three recipes with explicit stop conditions/caps, the
  cost rules, and the composition example; every referenced file exists;
  `task-completed.sh` stays unwired by default.
- **Goal command**: `/goal docs/how-to/loops.md exists, every file it references exists in the repo, and every example carries a stop condition, stop after 3 tries`

## Wave 5 — Sync pass (README, CLAUDE.md, NOTES)

- **Goal**: no divergence between shipped reality and the documents that
  describe it.
- **Scope (files)**: `README.md`, `CLAUDE.md`, this file (statuses → ✅),
  `NOTES.md` (final continuity pass, local).
- **Depends on / parallel with**: depends on 1–4; sequential (touches the files
  the parallel waves deliberately avoided).
- **Acceptance criteria**: README skills tree lists `verify/` and `babysit-pr/`
  and the hooks list reflects the task-completed reframing; CLAUDE.md
  Definition of Done includes end-to-end verification via `/verify`; wave table
  here and in NOTES.md all ✅ and identical.
- **Goal command**: `/goal README tree matches the actual .claude/skills contents and CLAUDE.md Definition of Done mentions /verify, stop after 2 tries`

## Execution notes

- Sequential waves run in the main session, one atomic Conventional Commit per
  wave (this repo is trunk-based on `main`; push only on request).
- Waves 1–3 are parallelizable (disjoint files, no shared public interface) —
  they may run as subagents in isolated worktrees; all README/CLAUDE.md
  touchpoints are deferred to wave 5 precisely to keep 1–3 conflict-free.
- When a wave completes, mark it ✅ here AND in NOTES.md — the Stop hook then
  forces the final NOTES.md continuity pass and suggests /compact.


## SHP2 — três perfis na página única (2026-11-17)

Autorizada pelo fundador após validação da copy completa. Dependência: SHP1 publicada (#91). Execução sequencial: contratos/versionamento → testes de perfil → copy/layout/formulário → verificação completa/revisão. REQ-105 / TECH-057; plano detalhado em [shp-partner-profiles.md](shp-partner-profiles.md), aceite em catalog §20.6. Sem nova rota, serviço financeiro, afiliação ou operação do Club. Status: implementação e gates locais concluídos; PR de Preview, sem merge/publicação de produção nesta etapa (condição de lançamento D-SHP-16).

Refinamento SHP2 autorizado após o Preview em 2026-11-17: Hero em duas frases, oportunidade com foto/narrativa, fechamentos e carteira já vendida/futura. D-SHP-17; catalog §20.7; plano detalhado no adendo de shp-partner-profiles.md. Sem mudança de economia ou duração contratual.

Definição complementar SHP2 em 2026-11-17: duração do direito de participação enquanto o imóvel permanecer afiliado, conforme fundador/01 v10.7; catalog §20.8 e D-SHP-18. Corrigir cadeia de carregamento/fallback das fotos observadas no print, sem alterar originais, APIs ou operação do Club.

## Página pública Luxtory Club

Dependência: Home dos PRs #102 e #103. Escopo e aceite em [catalog §22](../specs/catalog.md#22-página-pública-luxtory-club).

1. Auditoria das regras, dos benchmarks e dos padrões da Home e do explicador histórico.
2. Após 1, brief e copy em `club-pt-br.ts`. Cobrir origem e uso de créditos, compromisso de datas e pendências de afiliação.
3. Após 2, testar e implementar a página e os adaptadores de rota. Verificar a navegação B2C e o portão de Discovery.
4. Após 3, build, tipos, lint, testes direcionados e revisão visual. Apresentar a prévia para aprovação.
