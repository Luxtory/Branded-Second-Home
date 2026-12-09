# W26 — Fechamento do R3: testes transversais (plano E0, checkpoint C0 final)

> **Status (2026-12-09):** E3 executada — gates completos verdes e checkpoint C3 (= C4 da wave, §12); PR draft para
> revisão; merge, publicação e o ✅ do roadmap só depois, com autorização expressa. E2 commitada em `e2c06c2` (§11).
> **Status anterior (2026-12-08):** E2 implementada só com testes, checkpoint C2 (§11); E3 só com autorização expressa. E1
> commitada em `3429678` (§10). E0
> concluído, só documental, com a revisão do C0 pelo fundador incorporada (§9) e DW-1, DW-2 e DW-3 aprovadas. Nenhum
> código de produto, migration, contrato ou configuração alterado.
> Branch `feat/w26-fechamento-r3`, worktree `/home/rjr-idb/luxtory-w26`, a partir de `origin/main` `618b3ca`.
> Roadmap: [`implementation-waves.md` → Wave 26](implementation-waves.md#wave-26--fechamento-do-r3).

## 0. Estado verificado no E0 (só leitura)

| Item | Evidência |
|---|---|
| `main` | `618b3cac89d0ac275fed3bd5dfdac8478d296cba` (`git ls-remote`), pai único `492099a`; árvore `949db6f` = árvore do `3001b3c` (`git rev-parse`) |
| PR #117 | `closed`, `merged=true`, `merge_commit_sha` = `618b3ca` (API pública do GitHub) |
| CI `47968173173` | 7 jobs `success` no `618b3ca`: lint, typecheck, test, e2e, security, migrate, deploy |
| Vercel Production | `dpl_7Vn8CC5TYKqqG9w8T6SSKWMZKVGs` READY em `618b3ca`; anterior `dpl_EvuFC8jH4…` em `492099a` |
| Supabase | 78 migrations, última `20261205175833`, md5 das versões `fc51dd83cb4fa054e39cdab1833e109e` |
| Capabilities | `app.capability_activation` = 0 |
| Dados | operation 2, audit_log 4, outbox 0, booking 0, rental_offer 0, rental_contract 0, settlement 0 |
| Invariantes | `booking`, `billing`, `credit`, `luxchange`, `inventory`, `use_right` = 0 violações |
| Cron `advance_booking_states` (17:11 UTC de 2026-12-08) | **não comprovável pelo banco**: o job sem reservas não grava nada e não há tabela de execução; `operation` continuou 2 às 17:14 UTC. Prova só pelo painel da Vercel (Cron Jobs/Logs) — o MCP `get_runtime_logs` não retorna a produção (gotcha do `NOTES.md`) |

Pendências que não bloqueiam a W26 mas bloqueiam ativação comercial: D2 (restauração não comprovada), P-4, P-5,
P-11. A W26 não as resolve nem as altera.

## 1. Objetivos e requisitos canônicos

| ID | Texto canônico | Leitura de teste |
|---|---|---|
| REQ-073 [BR-270] (`02` §11) | "A mesma capacidade não gera benefícios econômicos incompatíveis simultaneamente." | cada cadeia de atos sobre a mesma noite gera só os benefícios compatíveis previstos no `01`; nenhum benefício duplicado ou incompatível (§3.1) |
| REQ-102 [BR-375] (`02` §16) | "Nenhuma capacidade é exposta ou comercializada sem direito, autorização ou base válida registrada." | a operação aponta a custódia que lhe dá base; sem essa base — e só por ela — é recusada (§3.2) |
| REQ-103 [BR-376] (`02` §16) | sem diferença econômica Owner/Co-Owner ausente do `01`; as diferenças expressas permanecem | sob condições comerciais equivalentes, o mesmo resultado econômico; as diferenças do `01` afirmadas, não neutralizadas (§3.3) |
| TECH-064 (`03` §7) | Owner e Co-Owner compartilham mecanismos; diferenças só do `01` | idem REQ-103 |
| TECH-110 (`03` §12) | camadas de QA; lista de concorrência | CONC-1…CONC-12 encontrados pelo `npm run trace` (já aprovados, §2) |

Âncoras estruturais (já implementadas, não reabertas): TECH-022 (transições fechadas), TECH-023/INV-2 (matriz
ocupação × custódia), INV-1 (ocupação única), INV-3 (três origens do Inventário), TECH-024 (encerramentos
multicanal), TECH-025 (unicidade por operação), INV-6 (lote + ledger).

**Leitura de BR-270 (revisada no C0, §9).** O `01` §27 dá a cada mecanismo um benefício principal — Luxchange:
Créditos ao cedente; Luxplus: receita Luxtory; locação externa: receita líquida do Titular. BR-270 não proíbe que
uma cadeia sobre a mesma noite tenha mais de um benefício; proíbe os **incompatíveis**. O próprio `01` define a
cadeia cessão → utilização posterior como compatível: originados os Créditos, a capacidade integra o Inventário
(BR-202) e sua comercialização pela Luxtory não gera nova remuneração ao cedente (BR-203, BR-245; REQ-070). A
locação também gera dois valores no mesmo ato (líquido do Titular e comissão), que são partes de um único benefício
(BR-260), não dois benefícios.

## 2. Inventário dos testes existentes e evidências

Execução direcionada no E0 (worktree W26, `618b3ca`): os 23 arquivos com tag `[CONC-1…12]` ou `[REQ-103]` —
**326/326 aprovados** (≈3 min 20 s); `npm run trace -- --expect CONC-1,…,CONC-12,REQ-103` → **13/13**;
`--expect` do Goal da W26 → **13/15, faltam REQ-073 e REQ-102**. A CI `47968173173` aprovou a suíte completa.

**Regressão transversal já existente:** `tests/support/test-database.ts` consulta as seis funções
`app.*_invariant_breaches()` **depois de todo teste `db`** (ADR-0005). Todo cenário W12–W25 já termina provando
INV-1…INV-6, a matriz TECH-023 e os ramos `REQ-070/luxplus`, `REQ-060/deposit`, `TECH-082/*`, `rental_offer_*`.

| Mecanismo (wave) | Suítes principais | O que já provam para W26 |
|---|---|---|
| Uso próprio (W12) | `booking/own-use-booking.db`, `migrations/booking.db` | INV-1/CONC-1, CONC-2, CONC-3; Owner e Co-Owner nos dois blocos |
| Cancelamento, no-show, recuperação (W13) | `booking/own-use-cancellation.db`, `own-use-lifecycle-*.db`, `migrations/booking-lifecycle.db` | consequências por modalidade (diferença expressa), recuperação sem Créditos (BR-284), jobs concorrentes |
| Seleção Luxtory (W14) | `migrations/luxtory-selection.db`, `calendar/w14-commands.db` | CONC-11, INV-4 |
| Créditos (W17) | `credits/credit-ledger.db`, `migrations/credits.db` | CONC-8, INV-6, FEFO, validade |
| Billing (W19) | `billing/billing.db`, `billing/webhook-route.db` | TECH-025 (estorno único, conciliações paralelas), Fee revertido × apurado |
| Depósito (W20) | `luxchange/deposit-capacity.db`, `deposit-concurrency.db` | C único por noite (`[INV-2][TECH-025]`), CONC-10, Owner e Co-Owner |
| Request envio (W21) | `luxchange/send-request.db`, `request-commitment.db`, `request-concurrency.db` | CONC-8, CONC-13…17, encerramento por inelegibilidade, complemento por datas (PD-012) |
| Aceite/recusa (W22) | `luxchange/w22-*.db`, `request-acceptance.db`, `request-closing.db` | CONC-4, CONC-5, CONC-12 (job × retirada), detentor Owner e Co-Owner (`it.each`, PRLs distintos) |
| Direct (W23) | `luxchange/direct-flow.db`, `migrations/luxchange-direct.db` | CONC-8, CONC-9, Request × Direct, Inventário misto recusado |
| Luxplus (W24) | `booking/luxplus-flow.db`, `migrations/luxplus.db` | CONC-7, noite fora do Inventário recusada (`luxplus.db:471`), sem tocar custódia, Créditos ou cedente (`luxplus.db:205`) |
| Locação (W25) | `booking/rental-offer.db`, `rental-confirm.db`, `rental-luxplus-advance.db` | CONC-6, oferta × depósito/aceite/uso próprio e confirmação × depósito/aceite/uso próprio nas duas ordens, Owner e Co-Owner |
| Plataforma | `platform/infrastructure/commands.db`, `outbox.db`, `public-idempotency.db` | CONC-12 (mesma chave, varreduras paralelas) |

**Rastreio CONC (todos já aprovados):** CONC-1 `own-use-booking.db:303` · CONC-2 `own-use-booking.db:326`,
`use-right.db:460` · CONC-3 `own-use-booking.db:314` · CONC-4 `w22-concurrency.db:242,263`,
`request-acceptance.db:370` · CONC-5 `w22-concurrency.db:398,426` · CONC-6 `rental-offer.db:282`,
`rental-confirm.db:600` · CONC-7 `luxplus.db:68,643`, `luxplus-flow.db:62,648` · CONC-8 `credits.db:414`,
`credit-ledger.db:462`, `request-concurrency.db:435`, `send-request.db:419`, `luxchange-direct.db:300` · CONC-9
`luxchange-direct.db:300` · CONC-10 `deposit-concurrency.db:84` · CONC-11 `luxtory-selection.db:357,391` · CONC-12
`postgres-harness.db:96`, `commands.db:207`, `outbox.db:130`, `public-idempotency.db:105`, `interest.db:455,471`,
`initial-draw-consumers.db:184`, `request-closing.db:246`. Nenhum teste CONC novo é necessário.

**Achado de rastreabilidade (não é defeito de produto):** a única tag `[REQ-103]` hoje está em
`tests/features/catalog/presentation/api-routes.db.test.ts:256` (W4.1, operações da Coleção; leitura de comunicação
"Owner e Co-Owner com o mesmo peso", spec `catalog`). Ela faz o `trace` contar REQ-103 como coberto **sem nenhuma
prova econômica**. Decisão: preservar o teste e a tag (conteúdo existente só é estendido) e não contá-la como
evidência da W26; a prova econômica vem do teste novo da E2.

**Luxtory2.0:** app Vite/Supabase sem custódia, ledger, concorrência ou testes transacionais (109 testes de UI e
utilitários, E2E de páginas). Nada aplicável à W26.

## 3. Matrizes revisadas

### 3.1 REQ-073 — benefícios por etapa da cadeia

**Natureza dos benefícios** (registro de origem que o teste lê):

| Código | Benefício | Beneficiário | Registro | Ato que o constitui |
|---|---|---|---|---|
| C | Créditos originados pela cessão | cedente | `credit_lot` com `origin_operation_id` = operação que abriu a custódia `luxtory/inventory` (depósito) ou cedeu a noite (aceite) | depósito (BR-202, REQ-060); aceite (BR-212) |
| T | receita líquida da locação | Titular ofertante | `settlement` `titular_net`, `beneficiary_party_id` | confirmação da locação (BR-260) |
| L-com | comissão da locação | Luxtory | `settlement` `rental` (mesmo ato de T; parte do mesmo benefício) | confirmação da locação |
| L-lux | receita do Luxplus | Luxtory | `settlement` `luxplus` | compra Luxplus (BR-242) |
| L-fee | Luxchange Fee | Luxtory | `settlement` `luxchange_fee`; o Fee pago no envio da Request é estornado (`fee_charge_reversal`) se ela não for aceita (W19/W21) | Direct; aceite da Request (BR-230) |
| — | consumo de Créditos do solicitante | — | `credit_entry` de débito; **não é originação** | Direct; aceite (BR-212, BR-221) |

**Momento em que a oferta vira compromisso** (BR-164, BR-167, BR-170, BR-171; esclarecimento v10.9):

| Ato | Natureza | Benefício constituído | Retirável |
|---|---|---|---|
| Oferta de locação (`authorize_rental`) | exposição, sem compromisso | nenhum | sim, até a confirmação |
| Complemento por datas na Request | oferta sob condição | nenhum até o aceite | sim; retirá-lo encerra a Request |
| Request enviada | pendente | nenhum (Garantia bloqueia saldo; Fee pago, estornável) | sim |
| Depósito | cessão imediata | C no mesmo ato; a noite entra no Inventário | não |
| Aceite da Request | cessão | C ao cedente + L-fee definitivo + débito do solicitante | não |
| Direct / Luxplus | reserva confirmada sobre o Inventário | L-fee / L-lux | não (cancelamento ⛔ P-11) |
| Confirmação da locação | reserva confirmada | T + L-com | não |
| Recuperação (tardio/no-show) | entrada no Inventário | nenhum ao Titular (BR-284) | — |

Por isso a **ordem importa**: exposição seguida de compromisso fecha a exposição sem recusar o compromisso
(TECH-024; `rental-offer.db:256,282`); compromisso seguido de outro compromisso incompatível recusa o segundo
(`rental-confirm.db:600,651`).

**Cadeias compatíveis (o teste afirma que os dois benefícios existem e vêm de operações distintas):**

| # | Cadeia sobre a mesma noite | Originação na cessão | Utilização posterior | Base canônica |
|---|---|---|---|---|
| K1 | depósito → Luxplus | C ao cedente (operação do depósito) | L-lux (operação da compra); nenhum C ou T dela | BR-202, BR-203, BR-245, REQ-070 |
| K2 | depósito → Direct | C ao cedente | L-fee + débito de Créditos do comprador; nenhum C novo | BR-202, BR-203, BR-221 |
| K3 | aceite da Request | C ao cedente | a noite é usada pelo solicitante: L-fee + débito, no mesmo ato | BR-212 |
| K4 | recuperação → Luxplus/Direct | nenhum ao Titular | L-lux / L-fee | BR-283, BR-284 |
| K5 | oferta de locação → confirmação | — | T + L-com no mesmo ato | BR-253, BR-260 |
| K6 | uso próprio Co-Owner → depósito ou locação da reserva inteira | C (depósito) ou T + L-com (locação) | — | REQ-060, REQ-072 (dia segue consumido) |

**Combinações incompatíveis ou duplicadas (o teste afirma ausência):**

| # | Combinação | Base canônica | Barreira existente | Cobertura existente | Prova nova |
|---|---|---|---|---|---|
| I1 | duas originações de C para a mesma noite (depósito × depósito, depósito × aceite) | BR-202, TECH-025 | custódia única; Request encerra quando a custódia muda (TECH-024) | ✅ `deposit-concurrency.db:72`, `deposit-capacity.db:219`, `request-commitment.db`, `w22-competitors.db` | — (asserções já leem os lotes) |
| I2 | nova remuneração ao cedente (C ou T) na utilização posterior pela Luxtory | BR-203, BR-245, REQ-070 | Luxplus/Direct não tocam a custódia nem o cedente | ✅ parcial `luxplus.db:205` (Luxplus); Direct sem afirmação sobre o cedente | **K1 e K2** |
| I3 | C e T sobre a mesma noite | BR-202 (cedida, deixa de estar disponível ao Titular), REQ-072 | custódia muda na cessão; ocupação única | 🟡 `rental-offer.db:256,282`, `rental-confirm.db:600,651` afirmam recusa e estado da oferta, não os benefícios | **T73-3, T73-4** |
| I4 | C ou T ao Titular sobre capacidade recuperada | BR-284 | origem `recovered_future_capacity` | ✅ W13 (recuperação sem Créditos) + INV-3 | — |
| I5 | duas reservas confirmadas (L+L, T+T, uso próprio + venda) | BR-165, BR-166 | INV-1 | ✅ CONC-1, CONC-6, CONC-7, `rental-confirm.db:568` | — |
| I6 | retirada da cessão depois do compromisso | BR-171 | depósito e aceite sem retirada; oferta fecha no compromisso | ✅ `rental-confirm.db:682`, W22 retirada × aceite (CONC-5) | — |

Pares fora de alcance: locação × Direct/Luxplus direto (custódias disjuntas; só via cessão, I3); seleção Luxtory ×
depósito/locação (`spe_pool → luxtory` disjunto); reversão `luxtory/inventory → pai` e cancelamento por política
(nenhum command abre essa transição — ⛔ P-11); inadimplência e transferência (W27/W28, R4).

**Conclusão:** nenhum par aplicável está sem barreira testada. A lacuna é de **afirmação econômica** em duas
frentes: (a) cadeias compatíveis K1/K2 provando originação e utilização em operações distintas, sem nova
remuneração ao cedente; (b) I3 nas duas ordens, provando qual benefício a noite carrega — não só que o segundo ato
foi recusado.

### 3.2 REQ-102 — base registrada por superfície

Método: **prova diferencial**. Cada recusa tem um controle positivo na mesma noite, com as mesmas entradas, em que
só a base muda. Assim a recusa demonstra ausência de direito, autorização ou base — e não motivo indireto (preço,
Membership, prazo).

| Superfície | Base registrada que a operação aponta | Recusas já provadas por ausência de base (reusar) | Prova nova |
|---|---|---|---|
| Oferta de locação | `rental_offer_night.custody_id` → custódia ativa `owner` (Owner) ou `reserved_right` da reserva inteira da própria Ação (Co-Owner) | Co-Owner sem reserva ou parcial (`rental-offer.db:156`); Owner sem Membership/suspenso (`rental-offer.db:346`, TECH-063) | noite sem custódia × mesma noite selada com custódia da party; custódia de outra party × da própria; positivo afirma `custody_id` |
| Reserva do Inventário (Direct, Luxplus) | ocupação sobre custódia `luxtory/inventory` com origem INV-3 e autorização (`date_custody_open`) | noite fora do Inventário (`luxplus.db:471`); Inventário misto (`direct-flow.db:295`); origem forjada ou sem autorização recusada pelo banco (`inventory.db:187,217`) | mesma noite recusada em `owner` e aceita depois do depósito; positivo afirma que a ocupação aponta a custódia aberta pela operação do depósito |
| Locação (`rental_external`) | ocupação na custódia da oferta efetiva (TECH-023) | oferta retirada (`rental-confirm.db:682`), custódia alterada (`:651`), Membership suspenso (`:728`) | positivo: a ocupação da confirmação aponta a mesma custódia da `rental_offer_night` |

> **Nota de harmonização (E3, 2026-12-09):** a coluna "Prova nova" registra o desenho do C0. Na implementação final
> (E1, §10), a recusa "sem base" da oferta usa a noite gêmea já cedida ao **Inventário Luxtory** (custódia
> `luxtory/inventory`) — não custódia de outra party titular nem noite sem custódia, estado impossível pela
> `custody_sealed_night_constraint`; a ausência de direito é provada pela party sem holding (`ERR_PERMISSION`). O
> positivo da locação ficou no mesmo teste da oferta (T102-1), sem caso separado.

Sem nova função de banco nem mecanismo de autorização para teste: as leituras usam `date_custody`,
`date_occupancy.custody_id`, `rental_offer_night.custody_id` e os commands existentes.

### 3.3 REQ-103 — paridade sob condições comerciais equivalentes

Condição equivalente = mesmo PRL por noite, mesma versão de comissão e de política, mesmo bruto e mesmo retido
informado, mesmo plano de Membership. Deduções diferentes que o `01` admite (Taxa de Administração, administração
integral, rateio — BR-260) entram como **entrada** (retido informado), não como ramo por modalidade; o teste iguala a
entrada e afirma o resultado.

| Lado | Mecanismo | Igual para Owner e Co-Owner | Diferença expressa a afirmar (não neutralizar) | Cobertura existente |
|---|---|---|---|---|
| Disponibilização | Depósito | C por noite e validade (BR-201) | Owner: capacidade própria livre; Co-Owner: só data reservada, dia segue consumido (REQ-060) | ambos exercitados, PRLs distintos — sem comparação |
| Disponibilização | Aceite (detentor) | C ao cedente | origem da capacidade elegível (custódia) | `request-acceptance.db:137` `it.each` com PRLs e estruturas distintas — sem comparação |
| Disponibilização | Locação | `titular_net` e `rental` (BR-260) | Co-Owner: só a reserva inteira (D4), dia consumido, sem Créditos (REQ-072) | ambos exercitados, valores distintos — sem comparação |
| Aquisição | Direct, Luxplus | Fee, preço e débito de Créditos | nenhuma no `01` (variação só por Membership, BR-145/BR-244) | só comprador Owner |
| — | Uso próprio, cancelamento, recuperação | sem efeito econômico comparável | consequências por modalidade são diferença expressa (BR-280–BR-284) | ✅ W12/W13 |

Leitura estática do E0: nenhuma fórmula de Créditos, preço, Fee ou settlement lê a modalidade; os ramos por
modalidade estão só na elegibilidade e nas consequências de cancelamento. A E2 transforma essa leitura em prova.

## 4. Lacunas reais, por risco

| # | Lacuna | Risco | Por quê |
|---|---|---|---|
| G1 | REQ-073: nenhuma asserção econômica das cadeias compatíveis (K1, K2) nem de I3 nas duas ordens | **médio** | as barreiras passam, mas uma regressão que remunerasse o cedente na utilização posterior, ou gerasse C e T na mesma noite por outro caminho, passaria pelos testes de recusa |
| G2 | REQ-102: recusas espalhadas sem controle positivo e sem a ligação operação → custódia afirmada | **médio-baixo** | estrutura (INV-2/INV-3, proveniência) já recusa; faltam o caso "noite sem custódia" na oferta e a prova diferencial |
| G3 | REQ-103: nenhuma comparação sob condições equivalentes; Direct/Luxplus nunca com comprador Co-Owner | **médio-baixo** | paridade hoje é por construção; sem teste, um ramo futuro passaria |
| G4 | `[REQ-103]` contado pelo `trace` a partir de teste de comunicação | **baixo** (rastreio) | resolvido pela prova da E2, sem alterar o teste antigo |

Fora do escopo (DW-3, sem evidência de necessidade): jobs `advance_booking_states` e `expire_credit_lots` em
paralelo sobre R3; recuperação → Luxplus afirmando ausência de C (I4 já provado).

## 5. Plano mínimo de testes por etapa

Princípios: só testes; PostgreSQL real; reuso dos harnesses existentes (`depositRunner`, `creditsHarness`,
`coOwnerScenario`, `rentalRunner`/`adminRentalRunner`, `luxplus-support`, `direct-support`, `sendRequest`,
`pricedNights`); cadeias **sequenciais** (corridas já provadas por CONC-1…12); nenhum E2E, migration, command,
função SQL, hook global ou teste antigo alterado.

**Leitura de benefícios:** uma única função local `nightBenefits(db, homeId, night)` em
`tests/transversal/night-benefits.ts`. Ela só lê e devolve as linhas de origem da noite — natureza (C, T, L-com,
L-lux, L-fee, débito), beneficiário, `operation_id` e quantidade/valor —, ligando lotes pela custódia
(`credit_lot.origin_operation_id` = `date_custody.opened_by_operation`) e settlements pela ocupação
(`date_occupancy.opened_by_operation`). **Não decide compatibilidade**: cada teste afirma a lista exata esperada.

> **Nota de harmonização (E3, 2026-12-09):** a E1 terminou com **arquivo único**
> (`tests/transversal/r3-cross-mechanism.db.test.ts`, dois `describe`), com `nightBenefits` local; o arquivo
> `night-benefits.ts` só foi criado na E2, quando surgiu o segundo consumidor (§10, §11). Os nomes de arquivo abaixo
> são os do C0. T102-1 recusa sem direito (party sem holding) e sem base (noite cedida ao Inventário Luxtory) e
> absorve o positivo do T102-3 (§3.2, nota).

### E1 — REQ-073 e REQ-102 (checkpoint C1)

`tests/transversal/r3-economic-uniqueness.db.test.ts` — `[REQ-073]`, Owner, uma noite nova por caso:

| Caso | Cadeia | Asserções |
|---|---|---|
| T73-1 `[REQ-070]` | K1 depósito → Luxplus | C do cedente pela operação do depósito; L-lux pela operação da compra; a compra não origina C, não gera T, não altera o saldo nem os lotes do cedente |
| T73-2 | K2 depósito → Direct | C do cedente pelo depósito; L-fee e débito do comprador pela operação do Direct; nenhum C novo, nenhuma linha ao cedente |
| T73-3 `[REQ-042]` | I3 locação × depósito | (a) oferta → depósito → confirmação: depósito aceito, oferta fechada, confirmação recusada; a noite carrega só C, nenhum settlement; (b) confirmação → depósito: depósito recusado; a noite carrega só T + L-com, nenhum lote |
| T73-4 `[REQ-042]` | I3 locação × aceite | (a) oferta → aceite → confirmação recusada: só C ao cedente + L-fee + débito; (b) confirmação → aceite recusado: só T + L-com; a Request encerrada tem estorno do Fee registrado (`fee_charge_reversal`) |

`tests/transversal/r3-registered-basis.db.test.ts` — `[REQ-102]`, prova diferencial:

| Caso | Recusa (sem base) | Controle positivo (com base) |
|---|---|---|
| T102-1 oferta | noite sem custódia; custódia ativa de outra party | mesma noite com custódia `owner` da party: oferta aceita e `rental_offer_night.custody_id` = essa custódia |
| T102-2 Inventário | Direct e Luxplus sobre a noite em `owner` (sem origem INV-3) | depois do depósito, a mesma noite é comprada; a ocupação aponta a custódia `luxtory/inventory` aberta pela operação do depósito |
| T102-3 locação | — (recusas por perda de base já provadas, §3.2) | a ocupação `rental_external` aponta a mesma custódia da `rental_offer_night` confirmada |

Gates direcionados: os dois arquivos (3× isolados para estabilidade), `npm run lint`, `npm run typecheck`,
`npm run trace -- --expect REQ-073,REQ-102`.

### E2 — REQ-103 (checkpoint C2)

`tests/transversal/r3-owner-co-owner-parity.db.test.ts` — `[REQ-103][TECH-064]`, entradas equivalentes (§3.3):

| Caso | Comparação | Diferença expressa afirmada |
|---|---|---|
| T103-1 depósito | mesmos C por noite e mesma validade | Co-Owner: reserva cedida e dia consumido; Owner: sem Direito de Uso |
| T103-2 aceite (detentor) | mesmos C ao cedente e mesmo Fee do solicitante | origem da custódia cedida |
| T103-3 locação | mesmos `titular_net` e `rental` | Co-Owner: reserva inteira, dia consumido, sem Créditos |
| T103-4 aquisição | Direct e Luxplus com comprador Owner e Co-Owner no mesmo plano: mesmo Fee, preço e débito | nenhuma |

Gates direcionados + `npm run trace -- --expect REQ-103` (agora com prova econômica no arquivo novo).

### E3 — Fechamento (checkpoint C3 = C4 da wave)

`npm run verify` · `npm run test:e2e` (regressão; sem E2E novo) ·
`npm run trace -- --expect REQ-073,REQ-102,REQ-103,CONC-1,…,CONC-12` · seis invariantes 0 · Production relida (só
SELECT) · plano §E3 e roadmap (Status da W26 só pela sessão principal após o merge) · CHANGELOG: não (nada
visível ao usuário).

## 6. Arquivos potencialmente afetados

| Arquivo | Etapa | Natureza |
|---|---|---|
| `tests/transversal/r3-cross-mechanism.db.test.ts` | E1 | novo (REQ-073 e REQ-102 num arquivo; leitura de benefícios local — §10) |
| `tests/transversal/r3-owner-co-owner-parity.db.test.ts` | E2 | novo (§11) |
| `tests/transversal/night-benefits.ts` | E2 | novo: leitura de benefícios extraída da E1, sem mudança de lógica, ao ganhar o segundo uso (§11) |
| `docs/plan/w26-fechamento-r3.md` | E0–E3 | este plano |
| `docs/plan/implementation-waves.md` | E0 (feito), E3 | E0: ✅ da W25 (commit isolado) e redação do critério REQ-073; E3: Status da W26 pela sessão principal após o merge |

Fora: `src/**`, `migrations/**`, `docs/api/*.yaml`, registro de commands e jobs, `vercel.json`, `package.json`,
`CHANGELOG.md`, canônicos, testes existentes. `tests/transversal/` já é coberto por `tests/**/*.db.test.ts` no
`vitest.config.ts` (sem mudar configuração).

## 7. Critérios objetivos de GO/HOLD

**GO para fechar a W26 (C3):**

1. `npm run verify` e `npm run test:e2e` verdes localmente e na CI do PR.
2. `trace --expect` do Goal 15/15, com REQ-073, REQ-102 e REQ-103 vindos dos arquivos novos (conferido no
   relatório: título e arquivo).
3. Seis invariantes vazias depois de todos os testes (já garantido pelo harness).
4. Diff restrito ao §6 (`git diff --stat origin/main`); zero mudança de código de produção, migration ou contrato.
5. Production relida igual ao §0.

**HOLD imediato se:**

- algum teste novo revelar defeito real (parar, relatar evidência, impacto e recomendação; nenhuma correção sem
  autorização);
- a prova exigir migration, command, função SQL nova ou mudança em teste aprovado;
- teste novo instável (3× isolado; flutuação → HOLD, não retry cego);
- a cobertura do REQ-103 depender do teste da Coleção.

## 8. Riscos residuais e decisões

| # | Risco | Mitigação |
|---|---|---|
| R1 | Falsa confiança: o `trace` já passa CONC-1…12 e REQ-103 hoje | gate exige arquivo e título novos (§7.2) |
| R2 | Leitura de benefícios diverge do schema em W27+ | função pequena, só colunas estáveis (`origin_operation_id`, `opened_by_operation`, `custody_id`, `settlement.kind`); quebra explícita se o schema mudar |
| R3 | Tempo de CI (+3 arquivos, ~3–5 min) | `beforeAll` compartilhado por arquivo; sem corridas novas |
| R4 | W27 (venda por inadimplência via `confirm_rental`) cria nova cadeia de benefícios | fora da W26; a W27 acrescenta seu caso à matriz §3.1 |
| R5 | "R3 fechado" lido como liberação comercial | registrar: fecha a prova técnica; ativação segue bloqueada por D2, P-4, P-5, P-11 |
| R6 | Fixtures do aceite e do Direct exigem PSP fake e Garantias; custo de montagem na E1 | reusar `sendRequest`/`direct-support` como estão; se a montagem exigir mudar harness compartilhado → HOLD |

| # | Decisão | Situação |
|---|---|---|
| DW-1 | ✅ da W25 no roadmap | **aprovada**: commit documental isolado, primeiro da branch (§9) |
| DW-2 | Pasta dos testes | **aprovada**: `tests/transversal/`, sem abstração além da função de leitura |
| DW-3 | Opcionais O-1/O-2/O-3 | **aprovada**: fora |
| DW-4 | Varredura global diagnóstica | **retirada** no C0 final (§9) |

## 9. Revisão do C0 pelo fundador (2026-12-08)

| Orientação | Decisão | Justificativa técnica |
|---|---|---|
| REQ-073 proíbe incompatíveis, não qualquer combinação | **aceita** | BR-202/BR-203/BR-245 definem cessão → comercialização como compatível; a matriz §3.1 separa originação, utilização, compatíveis (K1–K6) e incompatíveis (I1–I6) |
| Distinguir oferta sem compromisso de compromisso efetivo, nas duas ordens | **aceita** | tabela de momentos §3.1; T73-3/T73-4 nas duas ordens com resultados distintos (exposição fecha; compromisso recusa) |
| Evitar helper que rejeite mais de um benefício por noite | **aceita** | `incompatibleNights()` e a varredura T73-5 saem; fica só leitura de origem, operação e natureza, com asserções explícitas |
| Corrigir minimamente o resumo do REQ-073 no roadmap | **aceita** | o critério dizia "não produz dois benefícios econômicos", que literalmente proíbe K1 (C + L-lux) e a própria locação (T + L-com); corrigido para "incompatíveis", citando BR-270, BR-203 e BR-245 |
| REQ-102: negativos por ausência de base, não por motivo indireto | **aceita** | prova diferencial com controle positivo; recusas já provadas por ausência de base são reusadas, não repetidas |
| REQ-103: sem identidade artificial; equivalência comercial | **aceita** | §3.3: entradas iguais, diferenças do `01` afirmadas; deduções diferentes entram como entrada |
| Reusar CONC-1…12 | **aceita** | nenhuma prova CONC nova; I1, I4, I5, I6 cobertos por testes existentes |
| Verificação exploratória não commitada | **retirada** (DW-4) | sem lacuna demonstrada: as seis invariantes já rodam após todo teste `db`; uma varredura de benefícios sobre fixtures forjadas das waves antigas produziria falsos positivos sem valor de prova |
| Teste dedicado de REQ-102 para retirada, custódia alterada e Membership suspenso | **rejeitada** (minha proposta anterior) | já provados por ausência de base em `rental-confirm.db:651,682,728` e `rental-offer.db:156,346` |
| Ajustar a redação do critério REQ-103 no roadmap ("mesmo efeito") | **não feito** | a ressalva "exceto nas diferenças listadas" já preserva o sentido; fora do pedido de correção mínima |

## 10. E1 — REQ-073 e REQ-102 (checkpoint C1, 2026-12-08)

Branch publicada para auditoria (`origin/feat/w26-fechamento-r3` = `05b570f` antes da E1; sem PR, merge ou deploy).
Arquivo único `tests/transversal/r3-cross-mechanism.db.test.ts`, 7 testes, pelos commands e fluxos de produção já
aprovados: depósito W20 (`depositRunner`), aceite W22 (`createAcceptRequestProductionHandler`), Direct W23 e Luxplus
W24 (`productionDirectFlow`/`productionLuxplusFlow`: prévia → pagamento no PSP fake → confirmação explícita), oferta e
confirmação W25 (`rentalRunner`, `adminRentalRunner`). A Request pendente usa o fixture existente `sendRequest`, como
nas suítes W22/W25.

**Ajuste ao §5/§6 (simplificação):** um arquivo com dois `describe` em vez de dois arquivos e um helper compartilhado.
Um só harness PostgreSQL; `nightBenefits`, `receivedBy`, `activeCustody` e `activeOccupancy` ficam locais (sem
reutilização concreta fora do arquivo). Se a E2 precisar da leitura, ela é extraída então. (Estado do C1. Na E2,
`nightBenefits` foi extraído para `night-benefits.ts`, §11; `receivedBy`, `activeCustody` e `activeOccupancy` seguem
locais no arquivo da E1.)

| Teste | Prova | Natureza comprovada |
|---|---|---|
| T73-1 `[REQ-073][REQ-070]` | K1 depósito → Luxplus | `credits_originated` do cedente por `deposit_capacity` + `luxplus` (Luxtory) por `buy_luxplus`; lote do cedente intacto; nenhum lote ou settlement novo a favor do cedente em **qualquer** operação (BR-203, BR-245) |
| T73-2 `[REQ-073]` | K2 depósito → Direct | `credits_originated` do cedente + `credits_consumed` do comprador e `luxchange_fee` por `create_direct`; cedente sem nada novo |
| T73-3 `[REQ-073][REQ-042]` | I3 locação × depósito | exposição → compromisso: depósito aceito, oferta `closed/capacity_unavailable`, confirmação `ERR_CAPACITY_UNAVAILABLE`, noite só com Créditos; compromisso → cessão: depósito recusado (`ERR_CAPACITY_UNAVAILABLE`), noite só com `rental` 10.001 + `titular_net` 43.335 do mesmo `confirm_rental` |
| T73-4 `[REQ-073][REQ-042]` | I3 locação × aceite | aceite → confirmação recusada: consumo da Garantia, Créditos ao cedente e `luxchange_fee` do `accept_request`; confirmação → aceite `ERR_STATE_TRANSITION` porque a própria `confirm_rental` encerrou a Request (`cancelled_pre_accept/capacity_unavailable`): só a locação; o Fee da Request tem 1 estorno e 0 settlement, à parte dos settlements da locação |
| T102-1 `[REQ-102]` | oferta e locação | sem direito: party sem holding na Second Home → `ERR_PERMISSION`; sem base: noite gêmea já em `luxtory/inventory` → `ERR_CAPACITY_UNAVAILABLE`; controle: a mesma noite pelo Owner → `rental_offer_night.custody_id` = custódia `owner` ativa, e a ocupação `rental_external` aponta a mesma custódia |
| T102-2 `[REQ-102]` | Inventário | Luxplus e Direct recusam (`ERR_CAPACITY_UNAVAILABLE`) noites em custódia `owner`; só a base muda (depósito) e as mesmas noites são compradas; a ocupação aponta a custódia `luxtory/inventory` aberta por `deposit_capacity`, com origem e `authorization_ref` |
| `[INV]` | seis invariantes | vazias depois de todas as cadeias (além da conferência do harness no `drop()` do banco) |

Compatíveis K3 (aceite), K5 (locação) e K1/K2 foram afirmados; I2 e I3 afirmados nas duas ordens. I1, I4, I5 e I6
seguem pelas provas existentes (§3.1), sem duplicação. Recusas por perda de base (retirada, Membership suspenso)
seguem pelas suítes W25 (§3.2).

**T102-1 × C0 (§5):** o C0 previa "noite sem custódia" e "custódia ativa de outra party". O segundo foi
provado com a noite gêmea já cedida ao Inventário Luxtory (custódia `luxtory/inventory`, não de outra party titular):
o Owner perdeu a base. O controle positivo usa outra noite equivalente; a comparação da mesma noite antes e depois
da mudança de base fica com o T102-2. O primeiro é estado impossível: toda noite selada termina a transação com
exatamente uma custódia ativa (`custody_sealed_night_constraint`, deferida, `20261029193227`), e uma data não selada
não é `second_home_date` — a recusa viria por outra causa. Sem fixture artificial; a ausência de direito ficou com a
party sem holding (`ERR_PERMISSION`), com Membership e termos válidos.

**Gates focais:** arquivo 3× isolado → 7/7 nas três (≈38–45 s cada); revisão pré-commit fixou o código da recusa do
depósito (T73-3) e a causa da recusa do aceite (T73-4), reexecutado → 7/7; `npm run lint` verde; `npm run typecheck`
verde; `reports/vitest.json` conferido (7 aprovados, 0 falhas, só o arquivo novo); `npm run trace -- --expect
REQ-073,REQ-102` → 2/2, e nenhum outro teste traz essas tags. Nenhum defeito de produto encontrado. Suíte completa e
`verify` reservados para a E3.

**Cron `advance_booking_states` (17:11 UTC):** sem evidência acessível. O MCP da Vercel recusou a janela
(`400 bad_request`: o plano Hobby retém só 1 hora de logs de runtime); a conferência fica pelo painel da Vercel
(Cron Jobs).

## 11. E2 — REQ-103 (checkpoint C2, 2026-12-08)

Arquivo `tests/transversal/r3-owner-co-owner-parity.db.test.ts`, 5 testes, um banco PostgreSQL, pelos mesmos commands e
fluxos de produção da E1. Cada Co-Owner vem de uma Second Home Co-Owner própria do teste (saldo de Direito de Uso
isolado), com o mesmo `activate_membership` do Owner. A comparação troca as parties pelo papel (cedente, solicitante,
comprador, titular) e iguala o resultado; as condições comerciais são afirmadas iguais pelo snapshot econômico da
operação (versões de política e de parâmetro), e o leitor do snapshot falha se a operação não tiver um — a igualdade
nunca é vazia.

| Caso | Entrada igual | Resultado igual afirmado | Diferença expressa do `01` afirmada |
|---|---|---|---|
| T103-1 depósito | PRL 7.000, multiplicador, validade e Membership | lote de 700 ao cedente por `deposit_capacity`; mesma quantidade, `origin_command` e validade (`age(expires_at, originated_at)`); mesmo snapshot | Owner encerra custódia `owner`, sem reserva; Co-Owner encerra a `use_right/reserved_right` da própria Ação, a reserva fica `cancelled/cession` pela mesma operação e o `consume` do Direito de Uso continua (sem `restore`) — REQ-060, BR-151 |
| T103-2 aceite | Request com PRL 5.000, Garantia 500 e solicitante Owner; mesmo snapshot do envio | consumo de 500 do solicitante, 500 originados ao cedente e o mesmo `luxchange_fee`; o cedente ganha só 1 lote e 0 settlement; mesmo saldo final do lote do solicitante | origem da custódia cedida (`owner` × `use_right/reserved_right`); reserva do Co-Owner `cancelled/cession`; dia segue consumido |
| T103-3 locação | bruto 60.000, retido 6.664, comissão e termos vigentes | repasse 53.336, `rental` 10.001 e `titular_net` 43.335; 0 lote e 1 settlement ao titular; mesmo snapshot (política e comissão) | Owner aluga noite própria livre; Co-Owner só a reserva inteira (D4), cedida pela confirmação, com o dia consumido; nenhuma originação de Créditos (REQ-071, REQ-072) |
| T103-4 compradores | mesmas noites do Inventário (PRL 1.000, depositadas pelo mesmo Owner) e 200 Créditos de saldo | Direct: mesma prévia (Créditos, política, parâmetros, Fee), mesmo snapshot, consumo de 100 e o mesmo Fee; Luxplus: mesmo preço, desconto e snapshot, settlement `luxplus` 1.000, saldo de Créditos intocado | nenhuma no `01` para o comprador (variação só por Membership, BR-145/BR-244, igual nos dois) |
| `[INV]` | — | seis invariantes vazias ao fim (além do `drop()`) | — |

**Leitura do snapshot do aceite:** o `accept_request` não grava snapshot próprio; os termos da Request ficam no snapshot do
envio, que o aceite lê. A E2 compara o snapshot do envio (condição) e os benefícios do aceite (resultado).

**Ajuste ao §5/§6:** `nightBenefits` saiu do arquivo da E1 para `tests/transversal/night-benefits.ts` ao ganhar o segundo
uso, como previsto no §10; a E1 só troca a declaração local pelo import e segue 7/7.

**Gates focais:** arquivo E2 isolado → 5/5 nas duas execuções após as correções do próprio teste; E1 + E2 juntos →
12/12 em três execuções (a última com o código final, depois da troca de `useRight` por `stakeLedger`); `npm run lint` e
`npm run typecheck` verdes; `reports/vitest.json` da última execução com 12 aprovados e 0 falhas;
`npm run trace -- --expect REQ-103,REQ-073,REQ-102` → 3/3. A tag antiga `[REQ-103]` em
`catalog/presentation/api-routes.db` não foi alterada. Nenhum defeito de produto. Suíte completa, `verify` e E2E ficam
para a E3.

## 12. E3 — Fechamento (checkpoint C3 = C4 da wave, 2026-12-09)

Ponto de partida: `origin/feat/w26-fechamento-r3` = `f4a900e` (C2 aprovado), 5 commits à frente de `main` `618b3ca`,
worktree limpa. A E3 não altera teste nem código: só este plano (status, notas de harmonização em §3.2, §5 e §10, e
esta seção).

**Revisão final mínima dos testes (sem reabrir E1/E2):** T73-1..4 afirmam benefícios compatíveis em operações
distintas (K1, K2, K3, K5) e a ausência de benefício incompatível nas duas ordens (I3) — REQ-073/BR-270; T102-1..2
afirmam recusa por ausência de direito (`ERR_PERMISSION`) e de base (`ERR_CAPACITY_UNAVAILABLE`), com controle
positivo que aponta a custódia — REQ-102/BR-375; T103-1..4 comparam resultado e snapshot por papel e afirmam as
diferenças do `01` — REQ-103/BR-376, TECH-064. Nenhum defeito material.

| Gate | Resultado | Evidência |
|---|---|---|
| `npm run verify` | ✅ (15:10:52Z–15:27:47Z) | lint + prettier ✅; typecheck ✅; coverage **288 arquivos, 2615/2615**, cobertura global 96,56% statements / 91,6% branches / 97,91% linhas (limite do `vitest.config.ts` cumprido); DS 56/56; `db:check` 78 migrations up → down → up; build ✅. `reports/vitest.json` da mesma execução: 288 arquivos, 2615 aprovados, 0 falhas, 0 pendentes |
| Arquivos novos na suíte completa | ✅ | `r3-cross-mechanism.db` 7/7; `r3-owner-co-owner-parity.db` 5/5 |
| `npm run test:e2e` | ✅ **184 aprovados, 1 skip por desenho, 0 falhas, 0 flaky** (17,7 min, 2 workers) | `next build` ✅. 1ª tentativa: os 2 testes de `setup` falharam por **ambiente** (`chrome` ausente em `/opt/google/chrome/chrome`) e 183 não rodaram; 2ª com o `playwright.local.config.ts` local já usado nas W20/W21/W25 (não versionado, `.git/info/exclude`; herda o config e o reporter e só troca o Chrome do sistema pelo Chromium do Playwright). `reports/playwright.json` da 2ª execução: 184 esperados, 0 inesperados |
| `trace --expect` do Goal | ✅ **15/15** | REQ-073 (4 testes) e REQ-102 (2) só de `r3-cross-mechanism.db`; REQ-103 de 4 testes de `r3-owner-co-owner-parity.db` (a tag antiga da Coleção também aparece e não é contada, §2); CONC-1…12 dos testes já aprovados (§2) |
| `trace --gate` (03 §12) | ⚠️ alvo de go-live, **não cumprível no R3**: REQ 61/67, PD 12/12, INV 6/6, EC 19/21, CONC 18/18 | ausentes só de waves futuras: REQ-090 (W27), REQ-093 e EC-11 (W28), REQ-021, REQ-038, REQ-091 e EC-13 (W29), REQ-029 (BP2). Antes da W26: REQ 59/67; a W26 acrescenta REQ-073 e REQ-102. A CI roda `npm run trace` (listagem), não `--gate` |
| Invariantes | ✅ 0 | seis `app.*_invariant_breaches()` vazias nos testes `[INV]` dos dois arquivos e no `drop()` de todo banco de teste |
| Diff | ✅ | `git diff --stat origin/main`: só os arquivos do §6 (dois testes, `night-benefits.ts`, este plano, roadmap do E0) |

**Production (só leitura, 2026-12-09 ≈15:12Z):** Supabase 78 migrations, última `20261205175833`, md5
`fc51dd83cb4fa054e39cdab1833e109e` (= §0); `app.capability_activation` 0; operation 2, audit_log 4, outbox, booking,
rental_offer, rental_contract e settlement 0; seis invariantes 0. Vercel Production `dpl_7Vn8CC5TYKqqG9w8T6SSKWMZKVGs`
READY em `618b3ca`; nenhum runtime error desde 2026-12-08 02:45Z. GitHub: `main` = `618b3ca`.

**Cron `advance_booking_states`:** segue **sem evidência de execução**. O job sem reservas não grava nada, não há tabela
de execução e o plano Hobby retém só 1 h de logs de runtime. Não se presume sucesso; a ausência de runtime errors não
prova execução. Não bloqueia a E3: o job não tem dado a processar em Production.

**Limitações e riscos residuais:** (1) E2E local com Chromium do Playwright, não com o Chrome do sistema; a CI do PR
roda com o Chrome e é a evidência complementar. (2) O merge na `main` aciona `migrate` (nenhuma migration nova; 78 já
aplicadas) e `deploy` do mesmo código de produto, ambos sob `production-ci`. (3) "R3 fechado" é prova técnica:
ativação comercial segue bloqueada por D2, P-4, P-5 e P-11 (R5). (4) Roadmap: a linha 26 permanece ⬜ neste PR; o ✅
entra só depois do merge e da verificação pós-publicação (§6).
