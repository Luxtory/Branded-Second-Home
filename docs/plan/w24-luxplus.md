# W24 — Luxplus

**Status (2026-12-03):** D1–D3 ratificados pelo fundador. E1 concluída e C1 aprovado no SHA `9dc5b4b` (CI `47193278485`,
success, cinco gates). **E2 em desenvolvimento** no PR #116 (draft), autorizada expressamente; E3 e E4 aguardam
autorização. C0b documental consolidado em 2026-12-03. → E1–E3 aprovadas (C1 `9dc5b4b`, C2 `25803f0`, C3 `00dc33e`)
→ E4 executada em 2026-12-04 ([seção 10](#10-e4-e-checkpoint-c4)). Publicação fechada depende de autorização expressa
do fundador.
**Atualização E1 (C1, 2026-12-03):** D1, D2 e D3 ratificados pelo fundador, que autorizou exclusivamente a E1. Migration
`20261203182031_luxplus_integrity.sql` (76ª) e provas `tests/migrations/luxplus.db.test.ts` em PostgreSQL descartável;
hipótese Luxplus × Request provada sem encerrar Requests (§4). E2–E4 aguardam autorização expressa; Production intocada.
**Atualização E3 (C3, 2026-12-04):** C2 aprovado em `25803f0` (CI `47247344102`); E3 autorizada e implementada no PR #116
(draft): jornada do Titular (seleção, revisão, pagamento, retomada, recibo), reserva Luxplus em `/titular/reservas`,
notificação pela outbox e verificação do formulário do desconto no Admin. E4 aguarda autorização expressa.
**Base:** `main` `d3039f364a0bc38a149758e965515af156721466` (W23 publicada pelo #114; CI `47137058181`), 75 migrations
em Production (última `20261129175502`), capabilities fechadas e nenhuma operação econômica real.
**Rastreabilidade:** [roadmap W24](implementation-waves.md#wave-24--luxplus), `01` §19, §25 (BR-180, BR-182,
BR-240 a BR-245, BR-352, BR-361), `02` REQ-035, REQ-051, REQ-066, REQ-070, REQ-073, REQ-082, REQ-097, REQ-103, PD-009,
`03` TECH-001, TECH-021, TECH-023/024/025, TECH-030 a TECH-033, TECH-051, TECH-053/054, TECH-080 a TECH-083 e CONC-7.
Precedentes: ADR-0032 (parâmetros e snapshot), 0034 (política), 0035 (Billing), 0037 (concorrência) e o
[plano W23](w23-luxchange-direct.md).

## 1. Escopo e base

O membro paga em dinheiro para ocupar noites que já sejam Inventário Luxtory (`luxtory/inventory`, origens da BR-161).
O recorte é `[entrada, saída)`; todas as noites seladas, futuras, com PRL e livres; uma noite basta e não há limite de
14 noites (REQ-035). Período com noite fora do Inventário recusa sem cobrança. O Luxplus preserva a custódia, não
consome Direito de Uso, não toca Créditos (BR-241) nem remunera o cedente (BR-245): nenhum `credit_lot`,
`credit_entry` ou settlement `titular_net`. A receita é da Luxtory (BR-242): settlement `luxplus` sem beneficiário.
Exige Membership elegível e holding vigente (TECH-051, como no Direct) e política `luxplus` vigente vinculada (PD-009).
Owner e Co-Owner seguem a mesma regra (REQ-103).

Não entram na W24: cancelamento, no-show ou reversão de compra Luxplus (P-11 segue dependência normativa do go-live);
planos de Membership e prioridade por plano (P-5); PSP real; valores reais; ativação; W25.

## 2. Decisões comerciais (ratificadas em 2026-12-03)

Recomendações técnicas do C0b, **ratificadas pelo fundador em 2026-12-03**: D1 e D2 definem CHECKs da migration da E1 e
D3 define a revalidação da E2.

| ID | Recomendação | Alternativa | Avaliação |
| --- | --- | --- | --- |
| **D1** | Desconto global único: chave `luxplus_discount_rate` em `app.parameter`, versionada pelo `set_parameter` existente, sem plano. | Desconto por plano de Membership. | A BR-244 diz que descontos **PODEM** variar por Membership; não obriga. Planos não existem (D1 da W15, P-5) e a ADR-0032 §7 adiou a chave só por isso. Descontos futuros por Membership exigirão decisão própria; a chave global nunca vira fallback implícito de um plano. |
| **D2** | Faixa `[0, 1)`: ausente → `ERR_PARAMETER_MISSING`; `0` publicado → compra sem desconto; `0 < valor < 1` → desconto aplicável; `≥ 1` → inválido. | `(0, 1)`, como as frações da W16. | A W16 recusa zero porque, nas suas seis chaves, zero neutralizaria a regra que o parâmetro serve (BR-361; Fee devido, multiplicador, prazos). No Luxplus, zero mantém a fórmula e o PRL como referência (BR-243) e a BR-244 só faculta o desconto: zero publicado não contorna regra estrutural. TECH-001 veda zero **presumido**, não publicado. `1` zeraria o preço de compra "em dinheiro" (§25, REQ-070). CHECK próprio da nova chave; os validadores das demais chaves não mudam. |
| **D3** | Revalidação estrita de versões, a regra já ratificada no Direct (plano W23 §2D/§7): qualquer versão vinculada divergente exige nova revisão, mesmo com totais iguais. Antes do PSP recusa sem cobrar; após aprovação e antes da confirmação recusa a compra e segue a recuperação financeira existente, sem repricing nem cobrança complementar. Compra confirmada preserva seus termos (BR-182). | Aceitar republicação economicamente equivalente. | Comparar IDs de versão é mais simples de auditar; a alternativa exige provar equivalência de cada termo e não reduz risco. |

## 3. Decisões técnicas do C0b

### A. Preço, desconto e snapshot

**Fórmula:** `preço = HALF_UP(PRL_total × (1 − desconto))`, com `PRL_total` = soma do PRL por noite (BR-180) e um único
arredondamento no valor final (TECH-033). O desconto exibido é `PRL_total − preço`, derivado, sem arredondamento
próprio. Dinheiro em unidade mínima `bigint` + `BRL`; preço `< 1` ou acima do limite de `payment.amount_minor` recusa
antes do PSP (mesma proteção da E3 da W23). Função pura em `pricing/domain` com `Exact` de `money.ts`; o banco recalcula
com `round(numeric)` (meio para longe do zero = HALF_UP para positivos) a partir do snapshot.

**Reuso:** `resolveEconomicTerms` com `period`, `parameters: ['luxplus_discount_rate']` e `policy: { mechanism:
'luxplus' }`, sob as travas compartilhadas de política, parâmetro e PRL e um único `resolvedAt`. Limite de 366 noites
(`MAX_PRL_NIGHTS`, o mesmo do Direct). Ausências: PRL → `ERR_PRL_MISSING`; desconto → `ERR_PARAMETER_MISSING`;
política → `ERR_POLICY_MISSING`. Nenhum valor em código, seed, migration ou teste de produção.

**Vínculo das versões:** o snapshot da operação `buy_luxplus` grava `resolved_at`, uma linha por noite com o ID da
versão do PRL, a versão de `luxplus_discount_rate` e a política `luxplus`. Os escritores existentes do snapshot ganham
apenas o mapeamento `buy_luxplus → luxplus` e a chave nova no CHECK de `economic_snapshot_parameter`.

### B. Vínculo financeiro: `settlement.payment_id`

**Evidência (main `d3039f3`).** O único vínculo pagamento ↔ operação é `fee_charge`:

- `billing/application/reconciliation.ts` trata como sem desfecho todo pagamento aprovado com `feeCharge === null`
  (ou Fee revertido); `paymentsNeedingRefund` e `reconciliationSummary` usam o mesmo critério em
  `billing/infrastructure/postgres-billing-store.ts`.
- `app.refund_open()` (migration 72) só protege pagamento vinculado a `fee_charge`; a conciliação estorna qualquer outro.
- `app.settlement` aceita `kind = 'luxplus'` (receita Luxtory, `beneficiary_party_id` nulo), mas não tem coluna de
  pagamento; `settlement_write()` (migration 75) recusa toda categoria além de `luxchange_fee`.

Sem vínculo próprio, o job estornaria um Luxplus confirmado. **Solução:** coluna `app.settlement.payment_id`, anulável,
FK para `app.payment`, `UNIQUE`, com `CHECK ((payment_id IS NOT NULL) = (kind = 'luxplus'))`. O Luxplus paga e confirma
na mesma operação, sem fase "cobrado e ainda não apurado"; o settlement é o próprio desfecho.

**Compatibilidade verificada.** Append-only preservado: `ADD COLUMN` anulável, sem UPDATE; Production tem zero
settlements. Operação: `settlement.operation_id` é a `buy_luxplus`. Party: pagador e autor ficam no `payment`;
beneficiário nulo = receita Luxtory (CHECK existente). Estados financeiros monotônicos inalterados. Estorno: pagamento
apurado não tem caminho de estorno até a P-11 (risco residual §8).

| Garantia exigida | Mecanismo |
| --- | --- |
| 1. Pagamento aprovado, da party, valor, moeda e intenção | `settlement_write`, ramo `buy_luxplus`, sob `payment FOR UPDATE` (classe 8): `approved`, finalidade `luxplus`, pagador = `acting_party_id`, autor = `actor_user_id`, intenção igual à reserva e ao snapshot, valor = preço recalculado = `payment.amount_minor`. |
| 2. Uma compra por pagamento | `UNIQUE (payment_id)` + `UNIQUE (operation_id, kind, beneficiary_party_id)` existente. |
| 3. Uma reserva por capacidade | `lock_night` (classe 5) + `uq_occupancy_active` (INV-1). |
| 4. Sem estorno após compra | `refund_open` recusa pagamento com settlement `luxplus`; `lockPayment`, `paymentsNeedingRefund`, `reconciliationSummary` e o handler `reconciliation` o tratam como vinculado. |
| 5. Sem confirmação após estorno | `settlement_write` recusa pagamento com qualquer `refund`, sob a mesma trava (padrão `payment_refunded` do Fee). |
| 6. Settlement isolado ou incompleto | Ramo só para operação `buy_luxplus` na transação do seu snapshot, sem o atalho de dono do schema; verificador diferido no COMMIT (C); guard de `operation` exige snapshot para `buy_luxplus` encerrada. |
| 7. Recuperação sem desfecho | Pagamento `luxplus` aprovado sem settlement entra no critério existente de `paymentsNeedingRefund`; mesmo command `reconciliation`, mesmo job e carência `PAYMENT_OUTCOME_GRACE_SECONDS`. Recusa definitiva no fluxo dispara a conciliação imediata, como no Direct. |
| 8. Fee preservado | `fee_charge_write` exige finalidade `luxchange_fee`: pagamento `luxplus` nunca vincula Fee; ramos de Request e Direct inalterados; suítes W19–W23 como regressão. |

**Leitores a ajustar (E1/E2):** `refund_open`; `BillingStore.lockPayment` (expor o vínculo `luxplus`);
`paymentsNeedingRefund`; `reconciliationSummary`; handler `reconciliation` (regra de "sem vínculo"); nova consulta da
tentativa Luxplus análoga a `findDirectAttempt`; `ENABLED_SETTLEMENT_KINDS` (relatório por categoria). Sem mudança:
`settlementTotals` (agrupa por `kind`), webhook, `applyCharge`, estados de estorno.

**Descartado:** tabela `luxplus_charge` (espelho de `fee_charge` sem ganho até a P-11), novo cron, checkout paralelo e
generalização de `direct_intent` (alteraria hash e dados da W23).

### C. Intenção do pagamento e completude de `buy_luxplus`

Finalidade `luxplus` no CHECK de `payment` e coluna `luxplus_intent jsonb` anulável, imutável, validada por função
estrutural (padrão `direct_intent_valid`): versão, Second Home, entrada, saída, política, ID da versão do desconto e IDs
de PRL por noite em ordem. `CHECK ((purpose = 'luxplus') = (luxplus_intent IS NOT NULL))` e intenção Direct nula nesse
ramo. O hash do pagamento inclui ator, chave e intenção canônica, como no Direct. `payment_open`/`payment_advance`
recebem o ramo e a coluna na tupla de imutabilidade.

Verificador `buy_luxplus` chamado pelo gatilho diferido `economic_snapshot_operation_constraint` já existente. No
COMMIT exige: uma reserva `luxplus` da party que age, no período da intenção, com `holding_id`/`stake_id` nulos; uma
ocupação ativa por noite sobre a custódia `luxtory/inventory` vigente, sem noite extra; snapshot com cobertura exata e
versões vigentes no instante da confirmação; um settlement `luxplus` com o pagamento vinculado e o valor do item A;
nenhum efeito em custódia, Direito de Uso, Créditos, Fee, estorno ou Request.

Ramos nos guards existentes, preservando o corpo da migration 75: `booking_open` e CHECKs de canal de `booking`
(`luxplus` com `party_id`), `date_occupancy_open`, RLS de leitura por party (padrão `booking_direct_read`), guard de
transição para o avanço `in_use`/`completed` e a função de invariantes do módulo dono. Capability nova `luxplus` (K8)
junto de K5 `payments`; K4 e K7 não são exigidas. `down` restaura as definições da 75 e recusa havendo intenção,
settlement ou reserva Luxplus gravados.

### D. Pagamento, retomada e conciliação

**Mantido:** TECH-080/081 e ADR-0035 tal como o Direct os usa. Prévia no servidor; `payment(pending)` com intenção
antes do PSP; cobrança fora da transação; retomada pela mesma tentativa (`created_by_user_id`, `idempotency_key`);
consulta ao PSP pela chave quando a resposta inicial se perde (`findChargeByKey`); webhook e consulta só resolvem o
estado financeiro; confirmação somente por ação explícita, nunca por webhook. Mesma chave com outro conteúdo →
`ERR_IDEMPOTENCY_CONFLICT`. A cobrança não ocupa noite (ADR-008). Funções públicas do Direct permanecem idênticas; o
Luxplus entra por ramo paralelo no Billing.

## 4. Concorrência e integridade

**Protocolo `buy_luxplus` (TECH-053/054):** autoriza → idempotência → `BEGIN` → Membership `FOR SHARE` pelo executor
(classe 3) → noites em ordem (classe 5) → política, parâmetro e PRL compartilhados (extensões entre 5 e 6) →
revalidação integral e igualdade da revisão → custódias (6) → pagamento (8) → snapshot, reserva, ocupações, settlement
e auditoria → `COMMIT` → outbox. Sem classe 1 (ver Request), 2, 4 ou 7. O `FOR NO KEY UPDATE` de Membership do Direct
coordena originação de Créditos; o Luxplus não a toca, e o `FOR SHARE` já bloqueia suspensão concorrente até o commit.

| Corrida | Mecanismo existente | Prova mínima |
| --- | --- | --- |
| Luxplus × Luxplus | Classe 5 + `uq_occupancy_active` | Dois commands completos, mesma noite e noites sobrepostas: um vencedor; perdedor `ERR_CAPACITY_UNAVAILABLE` e pagamento elegível à conciliação. |
| Luxplus × Direct (CONC-7, REQ-066) | O mesmo; barreira já provada por fixture em `tests/migrations/luxchange-direct.db.test.ts` | Commands completos nas duas ordens: uma única confirmação; Créditos e Fee do Direct intactos quando o Luxplus vence. |
| Luxplus × Request pendente | Custódia (abaixo) | Hipótese a comprovar na E1. |
| Pagamento aprovado × perda de capacidade | ADR-008 + conciliação | Recusa sem efeito; estorno pela conciliação; nenhum settlement. |
| Confirmação × estorno | Classe 8 em `settlement_write` e `refund_open` | Duas ordens: settlement exclui estorno; estorno exclui settlement. |
| Membership, desconto, PRL ou política mudam | Executor `FOR SHARE`; travas de publicação; versões no instante do banco | Suspensão concorrente, nova versão agendada que entra em vigor entre prévia e confirmação, política revogada: recusa antes do PSP ou recuperação após aprovação (D3). |
| Repetição | Idempotência ADR-006; `UNIQUE (created_by_user_id, idempotency_key)`; `UNIQUE (payment_id)` | Replay devolve o mesmo resultado; webhook repetido ou invertido não regride estado. |

**Hipótese Request.** A noite solicitada guarda a custódia ativa no envio, que só pode ser `owner` ou
`use_right/reserved_right` do detentor (`luxchange_request_night_write`, migration 72); unidades do complemento são
capacidade própria do solicitante. Para a noite estar em `luxtory/inventory`, a custódia referenciada precisa ter sido
fechada (`uq_custody_active`; histórico não é reescrito, TECH-021). Com ela fechada, `luxchange_request_closure_reason`
já devolve `capacity_unavailable` com evidência de custódia, e o aceite recusa. Logo o Luxplus nunca torna inaceitável
uma Request aceitável: não trava classe 1 nem encerra Requests no seu commit; o `close_ineligible_request` existente
materializa o encerramento com liberação da Garantia e reversão do Fee (TECH-024, TECH-090). **Prova E1:** envio sobre
noite do Inventário recusa; depósito de noite solicitada seguido de Luxplus → aceite recusado e encerramento
materializado com evidência de custódia; Request aceita antes → Luxplus recusa pela ocupação; complemento efetivo nunca
é Inventário. **HOLD:** se qualquer trajetória deixar Request aceitável sobre noite que o Luxplus confirme, reaproveitar
o encerramento da W23 (`direct_pending_requests`, revarredura, ramos de transição e reversão), sem travas novas.

## 5. Etapas e checkpoints

Quatro etapas, como na W23: o risco está em E1 (banco) e E2 (Billing); E3 reaproveita padrões da jornada Direct e E4 é
curta. Fundir etapas não reduz trabalho e misturaria provas de natureza diferente no mesmo checkpoint.

| Etapa | Objetivo, reuso e alterações | Testes e regressões | GO / HOLD |
| --- | --- | --- | --- |
| **E1 — PostgreSQL** | Migration única e reversível após a 75: K8 `luxplus`; chave `luxplus_discount_rate` (CHECK `[0, 1)` conforme D2) em `parameter` e `economic_snapshot_parameter`; finalidade `luxplus` + `luxplus_intent`; `settlement.payment_id`; ramos em `booking_open`, `date_occupancy_open`, escritores do snapshot, guard de `operation`, `settlement_write`, `refund_open`, `payment_open/advance`, RLS de reserva, avanço e invariantes; verificador diferido. Reusa gatilhos, travas e constraint diferida da W20/W23. | `tests/migrations/luxplus.db.test.ts` com `luxtory_app` e sessões independentes: efeito parcial, settlement isolado, snapshot de outra transação, antecipação da constraint, corridas do §4, hipótese Request, desconto `0`, ausente e `1`, nenhum efeito em Créditos. Regressão: suítes focais W16–W23, `db:check` up → down → up com 76. | **GO** com garantias 1–8 do §3B, hipótese Request provada, quatro invariantes vazias. **HOLD** com efeito parcial, corrida sem vencedor único ou Request aceitável sobre noite confirmada. |
| **E2 — Contratos e command** | OpenAPI antes dos handlers (`POST /v1/luxplus/purchases/preview`, `.../payment`, `POST /v1/luxplus/purchases`); AsyncAPI `booking.luxplus_confirmed`. `buy_luxplus` em `booking/application` (prévia, fluxo, command) sobre interfaces públicas de Pricing, Inventory, Billing e Identity, sem importar internos de `luxchange`. Billing: finalidade, intenção, hash, tentativa e vínculo. Pricing: unidade da chave e preço puro. Admin: tipo da chave com zero aceito só nela. Erro de revisão divergente próprio do Luxplus. STRIDE de `payments` e `booking`; specs `booking`, `billing`, `admin`, `pricing`. | PSP fake e PostgreSQL descartável: idempotência, aprovação tardia, resposta perdida, webhook repetido ou invertido, revisão alterada antes e depois do PSP, perda de capacidade após aprovação, confirmação × estorno, capabilities fechadas (503 sem PSP). Regressão: 43 provas Direct, Billing W19, Request W21/W22. | **GO** com um desfecho financeiro por tentativa e nenhuma regressão W23. **HOLD** se o pagamento escapar do vínculo ou a recuperação duplicar efeito. |
| **E3 — Jornada e leitura** | Área do Titular: calendário de noites do Inventário, revisão (PRL total, desconto, preço, política), estado do pagamento e retomada, detalhe na lista de reservas (canal `luxplus`, "Luxplus"), avanço temporal e notificação de confirmação pela outbox (REQ-097). Telas novas em `booking/presentation` com `lx-app-*` e i18n pt-BR; nenhum componente da W23 é movido. | E2E focal com fake: uma noite, retomada, perda e devolução em processamento, isolamento entre parties; axe a 390/1440 px, sem overflow de 320 a 1920 px, toque a 390 px. Regressão Chrome W20–W23. | **GO** com reserva exibida só após commit e estorno só após PSP. **HOLD** com dado de outra party ou economia decidida no cliente. |
| **E4 — Evidência integral** | `npm run verify`, `npm run test:e2e`, `npm run trace -- --expect REQ-066,REQ-070,CONC-7`; CHANGELOG, runbook de publicação fechada, registro deste plano, PR draft. | Prova com K5/K8 sem linha: nada gravado. | **GO técnico** com CI verde no SHA exato. Publicação fechada só com instrução própria. |

## 6. Referências da Luxtory2.0 (`c9f9a200`)

Aproveitar como experiência: quebra subtotal → desconto → total (`src/components/clube/luxplus/LuxplusPriceBreakdown.tsx`),
painel de revisão com estado indisponível explícito (`src/components/clube/checkout/LuxplusPanel.tsx`) e calendário de
disponibilidade (`LuxplusCalendarioDisponibilidade.tsx`). Não transplantar: sessão de checkout com prazo que bloqueia o
Inventário (`luxplus_criar_checkout`; ADR-008, `03` §13), `COALESCE` do desconto para zero e prazo padrão (TECH-001),
valores em ponto flutuante e arredondamento duplo, RPCs `SECURITY DEFINER`, sincronização de consumo que remunera o
cedente (BR-245), separação do inventário por modalidade (Direct e Luxplus disputam as mesmas noites), rótulos de
locação e de "taxas" sem base canônica.

## 7. Componentes reutilizados

Executor TECH-054, `LockSequence`, idempotência, outbox e auditoria; `buy_luxplus` já registrado (booking, Titular,
`eligible`); `lock_night`, `uq_occupancy_active` e matriz TECH-023 com `luxplus`; resolvedor de termos, snapshot e
`money.ts`; política `luxplus` (`capacity`, `money`) e `publish_policy`; `set_parameter` e tela de parâmetros; Billing
em duas fases, porta do PSP e fake, inbox, estornos, command e job `reconciliation`; categoria `luxplus` de settlement;
`close_ineligible_request`; avanço de reservas, Central de Notificações e padrões de jornada da W23.

## 8. Riscos residuais

- Compra confirmada não tem cancelamento nem estorno no software até a P-11 (dependência de go-live já registrada).
- Tentativa sem registro no PSP permanece `pending` até o adaptador real distinguir ausência definitiva de resposta
  atrasada (herdado da W23).
- Migration extensa: cada função redefinida carrega o corpo da 75 mais o ramo Luxplus; mitigação por regressões
  focais W16–W23 e `down` que restaura a 75.
- Request já inelegível por custódia libera a Garantia quando o job a materializa (comportamento W21 inalterado).
- Comprador que confirma depois da carência recebe estorno pela conciliação, como no Direct.
- Limites de requisição passam a ser divididos entre Request, Direct e Luxplus; definir antes da ativação.
- Publicar `0` (D2) torna o preço igual ao PRL; ato comercial sob `set_parameter`, autoridade e auditoria.

## 9. Decisão de entrada

**E1 concluída (C1 aprovado em `9dc5b4b`); E2 autorizada e em desenvolvimento.** No C0b, o HOLD da E1 dependia da
ratificação de D1–D3 e da autorização expressa do fundador, ambas obtidas em 2026-12-03.
Ativação, PSP real, política, PRL e desconto reais, P-11 e D2 (backup) seguem para o go-live. Este C0b encerra com
documentação.

**Atualização E2 (C2, 2026-12-03):** contratos (`/v1/luxplus/purchases/preview`, `/payment`, `/v1/luxplus/purchases`;
evento `booking.luxplus_confirmed`), command `buy_luxplus`, Billing com dois vínculos legítimos (Fee ou settlement
`luxplus`), conciliação que nunca estorna compra apurada, Admin com `0` só em `luxplus_discount_rate` e código
`ERR_LUXPLUS_TERMS_CHANGED`. Prova: `tests/features/booking/luxplus-flow.db.test.ts`. E3 aguarda autorização expressa.

**Atualização E3 (C3, 2026-12-04):** telas em `booking/presentation` com o calendário do Direct reutilizado por extensão
(rota de revisão e rótulos opcionais; comportamento do Direct inalterado), revisão e recibo só com valores do servidor,
canal `luxplus` na lista e no detalhe de reservas, consumidor `booking_luxplus_notification` e entrada na Área do Titular
só com K5/K8 ativas. Nenhuma migration, rota de escrita, cron ou fila nova; E1/E2 intactas. Provas:
`tests/features/booking/luxplus-journey.db.test.ts` e `tests/e2e/luxplus-purchase.spec.ts` (Admin, 16 noites, desconto
zero e positivo, nova revisão, resposta perdida, pendente, confirmação, Booking, aviso único, isolamento, recuperação).
E4 aguarda autorização expressa.
→ C3 aprovado em `00dc33e` (CI `47257469279`); E4 autorizada e executada em 2026-12-04 (seção 10).

## 10. E4 e checkpoint C4

Fundador autorizou exclusivamente a E4 em 2026-12-04, sem merge, deploy, migration 76 em Production, ativação, PSP
real, parâmetros ou políticas reais. Base C3 `00dc33e`, CI `47257469279` com lint, typecheck, test, e2e e security
aprovados; `migrate` e `deploy` pulados. Main `d3039f3` sem mudanças posteriores.

| Etapa | HEAD | CI | Entrega |
| --- | --- | --- | --- |
| C0b | `4173f63` | — | plano, decisões D1–D3 recomendadas |
| E1 | `9dc5b4b` | `47193278485` | migration 76, vínculo financeiro, completude de `buy_luxplus`, corridas e hipótese Request |
| E2 | `25803f0` | `47247344102` | contratos, command, Billing, recuperação, conciliação e desconto `0` no Admin |
| E3 | `00dc33e` | `47257469279` | jornada do Titular, Booking, recibo e notificação |
| E4 | PR #116 | CI do SHA final | auditoria, prova das capabilities fechadas na Área do Titular, runbook e registros |

**Auditoria.** Cada corrida da seção 4 e cada critério da seção 5 têm prova nomeada nas suítes W24: completude,
efeitos parciais, isolados ou antecipados, intenção imutável, desconto ausente, `0` e `1`, preço HALF_UP com
arredondamento único, snapshot com versões, invariantes que acusam adulteração e `down` que preserva fatos (E1,
`tests/migrations/luxplus.db.test.ts`); confirmação × estorno nas duas ordens, Luxplus × Luxplus, Luxplus × Direct nas
duas ordens, Request inaceitável sobre a noite do Inventário, idempotência, revisão alterada antes e depois do PSP,
webhook repetido ou invertido, resposta perdida e estorno único após a carência (E1/E2,
`tests/features/booking/luxplus-flow.db.test.ts`); retomada que reconstrói a revisão do servidor, reserva e recibo só
da party compradora, aviso único depois do COMMIT e desconto `0` publicado (E3,
`tests/features/booking/luxplus-journey.db.test.ts` e `tests/e2e/luxplus-purchase.spec.ts`, com axe a 390/1440 px).
Segurança conferida no código: sessão de Titular com representação revalidada no command, RLS
`booking_luxplus_read` por party, preço e disponibilidade só no servidor, payload da notificação com IDs e datas e
limites de requisição herdados da Request.

**Lacuna corrigida.** A API já provava o estado da publicação fechada (K5 ou K8 sem linha: prévia e pagamento 503 sem
PSP, confirmação sem tentativa 404, nenhum pagamento, reserva, settlement ou operação gravados). A entrada na Área do
Titular depende de K5 **e** K8, mas só a K8 fechada era exercitada: uma regressão que ignorasse a K5 anunciaria o
Luxplus sem falha. A E4 estende o cenário existente de `luxplus-journey.db.test.ts` às duas chaves; a mutação que
remove a K5 de `luxplusOpen` faz o teste falhar. Nenhuma mudança de código de produção, migration ou contrato.

**Gates locais.** Na árvore final: suítes Luxplus 46/46 (E1 24, E2 15, E3 5, formatação 2);
`trace --expect REQ-066,REQ-070,CONC-7,REQ-096,REQ-097` 5/5; ESLint e Prettier no arquivo alterado; TypeScript sem
erro fora de `.next/types` (artefato local já registrado). `verify`, cobertura, `db:check` com 76 migrations,
Design System, E2E e security têm como evidência a CI do SHA final, que roda todos os gates; a E4 não altera código
de produção, por isso as suítes integrais não foram repetidas localmente.

**Publicação fechada.** O merge executa a migration 76 e publica rotas e telas com as chaves fechadas. Sem K5 e K8,
nenhuma rota Luxplus chama o PSP ou grava pagamento, reserva, settlement ou snapshot, e a Área do Titular não anuncia
o Luxplus. Permanecem desativadas todas as capabilities. Validação antes e depois da publicação:
[runbook W24](../how-to/operacao.md#preparar-a-w24-em-produção-luxplus).

**Go-live econômico (fora da W24).** D2 com restauração testada, PSP real com aprovação validada na fonte, PRL,
`luxplus_discount_rate` e política `luxplus` publicados, limites Upstash para a divisão Request/Direct/Luxplus, decisão
sobre a P-11 e migration de ativação autorizada.

**Riscos residuais (classificação C4).** Nenhum bloqueia a publicação fechada; todos dependem de ativação.

| Gravidade | Risco | Tratamento |
| --- | --- | --- |
| Alta no go-live | Compra confirmada sem cancelamento nem estorno no software (P-11). | Decisão normativa antes da ativação. |
| Alta no go-live | Sem D2 testada, um incidente após a ativação não tem recuperação provada. | Gate do go-live. |
| Média no go-live | Tentativa sem registro no PSP fica `pending` até o adaptador real distinguir ausência de atraso. | Herdado da W23; PSP real. |
| Média no go-live | Limites de requisição divididos entre três mecanismos. | Dimensionar antes da ativação. |
| Baixa | Comprador que confirma após a carência recebe estorno (comportamento do Direct). | Copy e carência na ativação. |
| Baixa | `0` publicado iguala o preço ao PRL. | Ato comercial auditado por `set_parameter`. |
| Baixa | Migration extensa com corpos da 75 redefinidos. | `down` que restaura a 75 e regressões W16–W23 na CI. |
