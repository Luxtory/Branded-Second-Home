# Spec: billing

- **Status**: W19 — E0–E4 em PR draft; aguardando auditoria e autorização de merge
- **Owner**: módulo `billing` (TECH-011)
- **IDs**: REQ-094 (dona, W19); ADR-006, ADR-008, TECH-025, TECH-080, TECH-081, TECH-082, TECH-083, TECH-090,
  TECH-101; complementos BR-230–232, BR-350–352, BR-360, BR-361, TECH-001, TECH-031, TECH-033, TECH-052, TECH-053,
  TECH-054, TECH-056, TECH-110
- **Plano**: [`w19-pagamentos-fee-e-settlement.md`](../plan/w19-pagamentos-fee-e-settlement.md) · **Decisão**:
  [ADR-0035](../adr/0035-pagamentos-duas-fases-fee-settlement-e-k5.md) · **STRIDE**:
  [`threats/payments.md`](../security/threats/payments.md)

## 1. Goal

Infraestrutura financeira para os mecanismos do Club: pagamento que nunca reserva capacidade (ADR-008), estados
monotônicos e efeitos únicos (TECH-025, TECH-080), Luxchange Fee por operação a partir dos parâmetros vigentes (`01`
§24, TECH-082), settlement separado por categoria e beneficiário (TECH-083, REQ-094), conciliação e alerta
`payment_without_outcome` (TECH-090, TECH-101).

## 2. Non-goals

- Jornadas de Request, Direct, Luxplus e locação (W21–W25); telas de pagamento do Titular.
- PSP real, captura de dinheiro, repasse bancário e emissão de cobrança (`03` §15; P-2).
- Publicar `luxchange_fee_rate`, `luxchange_fee_minimum` ou qualquer valor econômico em Production (D4 da W16).
- Categorias de settlement além do Luxchange Fee com valor ou beneficiário (BR-352): ficam na estrutura e no relatório,
  fechadas para escrita.
- Cancelamento pós-aceite dos mecanismos do Club (⛔ P-11).

## 3. Atores

- **Titular** (party representada por delegação vigente): inicia o pagamento do Fee da própria party (W21/W23 chamam).
- **Commands consumidores**: `send_request` e `create_direct` vinculam o pagamento (`fee_charge`); desfechos pré-aceite
  revertem; `accept_request`/`create_direct` apuram o Fee (settlement).
- **PSP** (via `PaymentGateway`): responde à cobrança, à consulta e ao estorno; envia webhooks autenticados.
- **Sistema**: job `reconciliation`.
- **Admin**: relatório `/admin/financeiro` (só leitura).

## 4. Regras

### 4.1 Luxchange Fee (`01` §24 v10.8, BR-230–232, TECH-033)

`Fee = max(PRL total do período × percentual vigente, mínimo vigente)`, em unidade mínima, `HALF_UP` uma única vez no
valor percentual final; o mínimo é por operação, nunca por noite. Referência comercial atual (decisão do fundador de
2026-11-22): **12%** (fração canônica `0.12`) e mínimo R$ 120 — valores publicados pelo runbook, nunca no código, seed,
migration ou teste. Percentual ou mínimo ausente → `ERR_PARAMETER_MISSING`. O multiplicador de Créditos (`01` §20,
PRL × 10) é outra regra e não é tocado.

### 4.2 Pagamento (TECH-080, TECH-081, ADR-008)

1. O consumidor pré-valida e cota o Fee com os termos vigentes.
2. `initiatePayment` grava `payment(pending)` (idempotente por usuário + `Idempotency-Key`; mesmo key com payload
   diferente → `ERR_IDEMPOTENCY_CONFLICT`) e só então chama `createCharge` com a chave `payment.id`.
3. Confirmação: status `approved` da resposta, da consulta ou de webhook autenticado; `failed` é terminal.
4. O command consumidor, dentro da própria transação, resolve os termos, grava o snapshot e chama
   `chargeLuxchangeFee`: trava o pagamento (classe 8), confere estado, pagador, finalidade, moeda e valor recalculado; o
   banco confere de novo.
5. Recusa do domínio → pagamento aprovado sem desfecho → `reconcilePayment` (mesmo command de sistema do job) grava o
   estorno e chama o PSP.

Pagamento, pendente ou aprovado, não toca custódia, ocupação, PRL nem Créditos.

### 4.3 Estados

| Objeto | Transições | Regra |
|---|---|---|
| `payment` | `pending → approved \| failed` | terminais; repetição ou ordem inversa = no-op |
| `refund` | `pending → succeeded \| failed` | nova tentativa = nova linha; Σ estornos não falhos ≤ valor |
| `fee_charge` | append-only | um por operação e por pagamento |
| `fee_charge_reversal` | append-only | um por Fee; só Fee de `send_request` |
| `settlement` | append-only | `UNIQUE NULLS NOT DISTINCT (operation_id, kind, beneficiary_party_id)`; Fee: um por `fee_charge` |
| `webhook_inbox` | append-only | `UNIQUE (provider, event_id)` |

### 4.4 Settlement (TECH-083, REQ-094)

| Grupo | Categorias (`kind`) | Escrita na W19 |
|---|---|---|
| Receita Luxtory | `membership`, `administration_fee`, `design_build`, `property_services`, `luxchange_fee`, `luxplus`, `rental`, `structuring_commercialization` | só `luxchange_fee` |
| Despesas da Second Home | `second_home_expenses` | fechada |
| Obrigações com terceiros | `brand_partner_obligation`, `investor_margin`, `titular_net` | fechadas |

`beneficiary_party_id` nulo = Luxtory. O relatório mostra cada categoria por moeda (quantidade e soma) e nunca soma
categorias nem grupos; Brand Partner e margem do Investor nunca aparecem como receita Luxtory.

**W24 e W25/E2 (acréscimo).** `luxplus` passou a ser gravável pela compra Luxplus (W24). Desde a migration 78, `rental` e
`titular_net` são graváveis **só** por `confirm_rental` (W25/E2, plano D1), sem pagamento e com a K9 (não a K5):
`titular_net` = repasse − comissão, beneficiária a party ofertante; `rental` = HALF_UP(repasse × `rental_commission_rate`),
gravado só quando ≥ 1; soma = repasse = bruto − retido pelo canal, conferida pelo banco
(`app.assert_rental_settlement`, `app.assert_rental_complete`). São obrigações apuradas: recebimento do canal,
conciliação e repasse ao Titular ficam fora do produto (`03` §15) e qualquer correção depende da P-11. O texto do
relatório Financeiro por categoria (hoje genérico para as categorias habilitadas) é ajustado na E3, junto das telas.

### 4.5 Conciliação (TECH-090, TECH-101)

Item a item, idempotente, com chave `reconciliation:<tipo>:<id>:<execução>`:

| Situação | Ação |
|---|---|
| `pending` além da carência | consulta ao PSP e transição monotônica |
| `approved` sem `fee_charge` nem estorno além da carência | alerta `payment_without_outcome` + estorno (operação `reconciliation`) + PSP |
| estorno `pending` | chamada ao PSP com a chave `refund.id` |
| estorno `failed` sem estorno ativo | nova tentativa + alerta `payment_without_outcome` |

Carência: `PAYMENT_OUTCOME_GRACE_SECONDS` (runbook, sem padrão; ausente → a execução falha fechada). Sem gateway
configurado, a execução é no-op (`unconfigured`).

## 5. Contratos

- **Port** `PaymentGateway` (`billing/application/ports.ts`): `createCharge`, `getCharge`, `refund`, `verifyWebhook`;
  `provider` identifica o adaptador. Fake determinístico: `billing/infrastructure/fake-payment-gateway.ts`.
- **Funções para os commands**: `chargeLuxchangeFee`, `reverseLuxchangeFee`, `recordFeeSettlement` (dentro da
  transação do command); `initiatePayment`, `processRefund`, `reconcilePayment` (fora dela).
- **HTTP**: `POST /v1/webhooks/psp/{provider}` (OpenAPI); job `POST /api/jobs/reconciliation` (cron diário).
- **Banco**: migration `billing_payments` (K5, tabelas, gatilhos, RLS, `app.billing_invariant_breaches()`).
- **Ambiente**: `PAYMENT_GATEWAY` (`fake`, recusado em Production), `PAYMENT_WEBHOOK_SECRET` (fake, ≥ 32),
  `PAYMENT_OUTCOME_GRACE_SECONDS` (runbook).

- **Luxplus (W24/E2)**: finalidade `luxplus` com `luxplus_intent` imutável (`initiatePayment` com `luxplusIntent`) e
  `recordLuxplusSettlement` dentro de `buy_luxplus`, sob a trava do pagamento. Dois vínculos legítimos: Fee não revertido
  (Request/Direct) ou settlement `luxplus` da compra (`settlement.payment_id`). `lockPayment` expõe `luxplusSettlement`;
  `paymentsNeedingRefund`, `reconciliationSummary` e o command `reconciliation` tratam o pagamento apurado como vinculado e
  o aprovado sem settlement como sem desfecho (mesmo job, mesma carência). Leitura compatível com o schema da 75 (JSON).
  Tentativa: `findLuxplusAttempt`. Categoria `luxplus` habilitada no relatório.

## 6. Edge cases

- Webhook duplicado, atrasado (`approved` depois de `failed`, `pending` depois de `approved`) → no-op registrado no inbox.
- Webhook com assinatura inválida, timestamp fora da tolerância ou provedor diferente → 401/404 sem tocar o banco.
- Queda depois de `createCharge` e antes de gravar a resposta → pagamento `pending` → webhook ou conciliação resolvem.
- Timeout depois do commit do command → replay idempotente (ADR-006); o pagamento já vinculado não é estornado.
- Termos mudaram entre cotação e envio → valor diferente → recusa (`ERR_PAYMENT_FAILED`) → estorno.
- Vínculo do Fee concorrente com estorno da conciliação → a trava do pagamento serializa; exatamente um vence.
- Estorno falhou no PSP → nova tentativa na execução seguinte + alerta; nunca dois estornos ativos acima do valor.
- Luxplus (W24): compra confirmada nunca é estornada pela conciliação (vínculo pelo settlement; o banco também recusa);
  aprovado sem compra é estornado após a carência; confirmação × estorno serializados pela trava do pagamento.

## 7. Critérios de aceite

- `[BR-230][TECH-082]` Fee = maior entre percentual × PRL total e mínimo publicados; 12% como referência e outros
  percentuais; HALF_UP uma vez; mínimo por operação; sem default.
- `[TECH-025]` retry não duplica cobrança, Fee, estorno nem settlement.
- `[TECH-080][TECH-110]` webhook duplicado ou fora de ordem não regride; aprovado + falha do domínio → estorno; queda →
  conciliação confirma ou estorna.
- `[ADR-008]` pagamento não toca custódia, ocupação nem Créditos.
- `[TECH-082]` Fee nunca vira Crédito; reversão pré-aceite integral.
- `[REQ-094]` relatório por categoria sem total consolidado; Brand Partner e Investor nunca como receita Luxtory;
  categoria sem definição não é gravável.
- Nenhuma cobrança real: K5 fechada; fake recusado em Production.

## 8. Cobertura parcial

- Consumidores reais (W21–W25); finalidades `luxplus`/locação; categorias além do Fee.
- Vínculo PRL total ↔ noites do snapshot (W20/W21) e Fee ↔ Request (W21/W22).
- Encerramentos por perda de elegibilidade revertendo Fee (W21); cancelamento pós-aceite (⛔ P-11).
- PSP real e ativação (P-2, D2, autorização do fundador). **Condição obrigatória para ativar a K5 (fundador, 2026-11-23):** validação confiável da aprovação pelo PSP real. Como o banco não fala com o PSP, um servidor comprometido com a credencial do `luxtory_app` poderia gravar `approved` sem aprovação real; antes da ativação, o adaptador do PSP contratado precisa confirmar cada aprovação na fonte do provedor (webhook autenticado pelo protocolo dele e/ou consulta servidor-a-servidor) e a conciliação precisa comparar todo `approved` com o provedor, alertando divergência. Nada disso é implementado na W19 (sem integração fictícia); é critério de aceite da wave que integrar o PSP.

## 9. Inadimplência: débito, restrição, autorização e recebimento (W27 — E0b/C0b, R1–R4 ratificadas; não implementada)

- **Status**: E0b/C0b documental (2026-12-10). R1–R4 ratificadas; `03` v3.22 preparado, vigente com o merge da E0b;
  nada implementado; K10 `delinquency` sem linha em Production.
- **IDs**: REQ-090 (dono, W27); BR-290 a BR-298; REQ-097, REQ-098; TECH-022–TECH-024, TECH-042, TECH-051, TECH-053,
  TECH-054, TECH-062, TECH-083, TECH-090 (`03` v3.22).
- **Plano**: [`w27-inadimplencia.md`](../plan/w27-inadimplencia.md) §11–§13 · **Decisão**:
  [ADR-0038](../adr/0038-inadimplencia-debito-destinacao-e-venda.md) · **STRIDE**:
  [`threats/payments.md`](../security/threats/payments.md) §W27 · **Venda**: [`booking.md`](booking.md) §16

### 9.1. Goal

Registrar débito vencido e exigível, restringir por escopo e autorizar a comercialização do Direito de Uso do
exercício somente quando o Admin registra o instrumento; destinar a receita da venda ao débito e reduzir o saldo só
com recebimento atestado.

### 9.2. Non-goals

Motor de cobrança, juros, multa, parcelas, varredura de vencidos, portal de débitos do Titular, conciliação bancária,
upload de documentos, comissão Luxtory na venda, cancelamento de locação (P-11), saída de `use_right/delinquency`
(P-13), liberação por inadimplência do canal, recebimento parcial de repasse.

### 9.3. Atores

Admin com MFA (todos os commands, base registrada; sem quatro olhos, TECH-051). Titular: só notificação e recusa
(D9). Sistema: job `close_delinquency_authorization` (fim do exercício).

### 9.4. Regras

- **Débito.** Natureza `administration_fee`, `membership`, `property_services` ou `second_home_expenses`; credor
  explícito: `luxtory` ou `spe` (com `spe.party_id` da Second Home). Constituído com documento de cobrança (identificador, valor, vencimento ≤
  hoje) e atestação de exigibilidade. Saldo e destinações pendentes na cadeia `debt_entry`.
- **Correção** (`register_debt`): só reduz, `valor ≤ saldo`, com referência e atestação; nunca reescreve. Correção que
  zera o saldo encerra restrição e autorização como `debt_corrected` — não é quitação.
- **Restrição** (`apply_delinquency_restriction`): exige débito com saldo e instrumento; escopos `own_use`/`club`
  (ADR-0038 §3). Nunca automática. Sem efeito sobre reservas confirmadas, ocupações, rotação ou Créditos.
- **Autorização** (`authorize_delinquency_commercialization`): só Co-Owner, exercício corrente, instrumento com a
  cláusula da BR-291; não altera custódia; no máximo uma efetiva por Ação.
- **Pagamento** (`register_debt_payment`, `03` v3.22): `source = direct` ou `channel_remittance` (com o contrato da
  venda, valor = líquido do contrato, uma vez por contrato); referência financeira (`bank_statement` ou `channel_remittance_statement`,
  identificador, data, valor) única; `valor ≤ saldo` no direto. Repasse: aplica `min(destinado, saldo)`, libera o
  resto e grava settlement `delinquency_debt` (credor) e `titular_net` (party da Ação), cada um só se > 0; nenhuma entrada de valor zero.
- **Quitação.** Só por pagamento; no commit que zera o saldo: autorização `debt_settled`, restrição levantada, outbox
  `delinquency.regularized`. Leitura Admin rotula "quitação atestada".
- **Settlement** `delinquency_debt`: categoria própria (TECH-083, `03` v3.22), nunca somada a receita Luxtory nem a
  despesa; beneficiário = `spe.party_id` se o credor é `spe`, `NULL` só se é `luxtory` (conferido contra o débito).
- **Travas**: pagamento, correção e restrição tomam 3 (Membership da party devedora) → 4 (Ação do débito).

### 9.5. Contratos (OpenAPI/AsyncAPI obrigatórios na E1/E2, antes de cada handler)

| Rota | Command |
|---|---|
| `POST /v1/admin/debts` | `register_debt` (constituição) |
| `POST /v1/admin/debts/{id}/corrections` | `register_debt` (correção) |
| `POST /v1/admin/debts/{id}/payments` | `register_debt_payment` |
| `POST /v1/admin/debts/{id}/restrictions` | `apply_delinquency_restriction` |
| `POST /v1/admin/debts/{id}/commercialization-authorizations` | `authorize_delinquency_commercialization` |
| `POST /v1/admin/delinquency-authorizations/{id}/confirm-rental` | `confirm_rental` (variante, [`booking.md`](booking.md) §16) |

Todas com `Idempotency-Key`, 503 com a K10 fechada. Eventos: `delinquency.restricted` (party, escopos, data) e
`delinquency.regularized` (party, data), sem valores. Cada rota e evento entra no `openapi.yaml`/`asyncapi.yaml` no mesmo PR e antes do
handler correspondente; nenhum handler é concluído sem o contrato e o teste de contrato. Erros existentes: `ERR_PERMISSION`, `ERR_STATE_TRANSITION`,
`ERR_CAPACITY_UNAVAILABLE`, `ERR_IDEMPOTENCY_CONFLICT`, `ERR_DELINQUENCY_RESTRICTED`; nenhum código novo.

### 9.6. Edge cases

Débito não vencido ou sem saldo → restrição/autorização recusadas; Owner → autorização recusada; segunda autorização
efetiva na Ação → recusa; pagamento acima do saldo ou referência repetida → recusa; repasse de valor diferente do
líquido → recusa (L1); repasse após quitação direta → todo o destinado vira `titular_net` (caso Q); correção que zera →
`debt_corrected`, encerramento sem pagamento nem quitação; virada do exercício → autorização encerrada pelo job,
restrição mantida enquanto houver saldo.

### 9.7. Critérios de aceite

Testes T1–T18 do plano (§11.8 com o delta do §12.9), com `[REQ-090]` e os BR citados; INV-1…INV-6 após cada teste db;
E2E-1 (Admin, 390 touch e 1440, axe 0) e E2E-2 (Titular: recusa e notificação).
