# 0038. Inadimplência: débito em ledger, restrição por escopo, venda limitada à margem e settlement no recebimento

- **Date**: 2026-12-10
- **Status**: Accepted (R1–R4 ratificadas pelo fundador em 2026-12-10, com `03` v3.22; implementação nas W27 E1–E3,
  em HOLD até o merge da E0b e o C0b; K10 fechada até procedimento operacional aprovado)
- **Deciders**: Fundador (Luxtory), agente de engenharia
- **Tags**: architecture, security, database, billing, booking, inventory, W27

## Context

A W27 entrega o REQ-090 (BR-290 a BR-298) com TECH-022, TECH-023, TECH-024, TECH-051, TECH-053, TECH-054, TECH-062,
TECH-083 e TECH-090. Plano: [`w27-inadimplencia.md`](../plan/w27-inadimplencia.md) (§13 prevalece sobre o §12, o §12
sobre o §11 e o §11 sobre o resto, conforme o cabeçalho do plano).
Fatos verificados na `main` (`cbbeb96`, 78 migrations em Production, nenhuma capability ativa):

- Já existem: transição de custódia `spe_pool → use_right/delinquency` sem saída (P-13); par TECH-023
  `rental_external` × `use_right/delinquency`; commands `register_debt`, `apply_delinquency_restriction` e
  `authorize_delinquency_commercialization` registrados como Admin, sem handler; job `close_delinquency_authorization`;
  erro `ERR_DELINQUENCY_RESTRICTED`.
- W25: `confirm_rental` ancorado em `rental_offer` (`rental_contract.offer_id NOT NULL UNIQUE`);
  `assert_rental_complete` recusa custódia, Direito de Uso, Créditos e Fee na operação e exige `titular_net` + `rental`
  somando a remessa.
- `use_right_ledger.consume` só aceita reserva de uso próprio (`booking_consumption_binding`).
- `app.settlement`: categorias fechadas, imutável, sem reversão, `amount_minor ≥ 1`.
- O executor tem um portão único de Membership (classe 3); `create_own_use_booking` trava a Ação (classe 4).
- PSP não contratado (P-2); nenhuma integração bancária; a W8 não registra instrumento contratual.
- O TECH-051 fechado não tem command de pagamento de débito; o `03` v3.22 é necessário.

## Decision

### 1. Modelo

Quatro tabelas, só-inserção salvo o estado gravado de restrição e autorização:

- `debt`: party, holding, Ação (nula no Owner), Second Home, natureza fechada (`administration_fee`, `membership`,
  `property_services`, `second_home_expenses`), credor explícito (`creditor` ∈ {`luxtory`, `spe`}; `creditor_party_id` = `spe.party_id` só quando `spe`), valor, vencimento,
  referência do documento de cobrança. Imutável.
- `debt_entry`: cadeia `(debt_id, seq)` com sucessor único; tipos `constitution`, `correction`, `destination`,
  `payment`, `destination_release`; cada linha grava `outstanding_after` e `pending_after` (`CHECK ≥ 0`).
- `delinquency_restriction`: 1:1 com débito; escopos `own_use`, `club`; referência do instrumento.
- `delinquency_authorization`: 1:1 com débito; Ação, exercício, referência do instrumento; no máximo uma efetiva por
  Ação (índice parcial único).

Estado efetivo por predicado (padrão W21/W25): vale enquanto não encerrada e com saldo > 0; a autorização também só no
exercício gravado. Encerramento gravado no commit que zera o saldo; o job só materializa o fim do exercício.

### 2. Commands (D1)

`register_debt` registra a constituição e a correção compensatória (só reduz, até o saldo). `register_debt_payment`
(`03` v3.22) registra recebimento atestado, direto ou de repasse, e o aplica. O pagamento é ato distinto porque é o
único efeito que quita e encerra restrição; um command com três efeitos esconderia isso da auditoria e do guard.

### 3. Restrição (D4)

`own_use` bloqueia `create_own_use_booking` nas holdings da Second Home do débito, lida sob a trava da Ação (4).
`club` bloqueia `deposit_capacity`, `send_request`, `accept_request`, `create_direct`, `buy_luxplus` e
`authorize_rental` da party, lida no portão de Membership (3). Nunca bloqueia cancelamento, retirada, recusa, indicação
de convidado em reserva existente, leituras ou regularização. Os predicados TECH-024 ganham o fato da restrição `club`.

### 4. Venda por inadimplência (D2, D3, limite)

Variante do `confirm_rental` com âncora própria: `rental_contract.offer_id` anulável e
`CHECK (num_nonnulls(offer_id, delinquency_authorization_id) = 1)`; o ramo de oferta de `assert_rental_complete` fica
literal. A venda é confirmada só se:

- a autorização é efetiva, a K9 e a K10 estão abertas e a noite é `spe_pool`, futura, selada, do exercício corrente,
  dentro do saldo da Ação por bucket e sem reserva confirmada, com a janela da Ação aberta (TECH-042; R3);
- **líquido = bruto − retenção do canal ≤ saldo − destinações pendentes** (R1), com bruto e retenção de canal habilitado
  e referência única no canal (`UNIQUE (channel, external_reference)`, compartilhado com a W25). Caso contrário,
  `ERR_CAPACITY_UNAVAILABLE`.

Na mesma operação: custódia `spe_pool → use_right/delinquency` (pai `spe_pool`, `authorization_ref`), `consume` por
noite, reserva e ocupação `rental_external`, `rental_contract` e `debt_entry destination` = líquido. Nenhum settlement,
Crédito, Fee, cessão ou snapshot de parâmetro. Sem comissão Luxtory (D6).

### 5. Recebimento e settlement (D5)

O saldo só cai por `payment` ou `correction` (`valor ≤ saldo`). O repasse do canal é registrado por
`register_debt_payment` com o contrato, uma única vez por contrato (`UNIQUE`) e só integralmente: aplica `min(destinado, saldo)`, libera o resto
(`destination_release`) e grava, no mesmo commit, settlement `delinquency_debt` (beneficiário = credor) e
`titular_net` (beneficiário = party da Ação), cada um só se > 0; nenhuma entrada de valor zero. Beneficiário do `delinquency_debt`: `spe.party_id` quando o credor é
`spe`; `NULL` só quando é `luxtory` (conferido contra o débito). Pagamento direto não gera settlement. Saldo zero
por pagamento é quitação (`debt_settled`); por correção, encerramento sem quitação (`debt_corrected`). Os dois encerram
restrição e autorização no mesmo commit e emitem `delinquency.regularized`.

Settlement no recebimento, e não na confirmação, porque `app.settlement` é imutável e sem reversão: categorizar antes
creditaria ao credor valor não recebido ou exigiria reversão quando um pagamento direto se interpusesse.

### 6. Concorrência

Venda: 4 → 5 → 6. Pagamento, correção e restrição: 3 → 4. Nenhum command pede classe menor depois de maior. A cadeia
do `debt_entry` é a defesa em profundidade: escritas concorrentes no mesmo `seq` falham com `unique_violation` e são
refeitas com a mesma `Idempotency-Key`.

### 7. Evidências (D8)

Referência documental estruturada (instrumento, cobrança, transação financeira) + atestação do Admin com MFA, autoria
e auditoria. `UNIQUE (tipo, referência normalizada)` por pagamento. Sem upload, hash ou armazenamento. A quitação é
atestada, não conciliada por máquina, até existir PSP (R2).

### 8. Capability e ativação

K10 `delinquency` fecha todos os commands e a variante de venda; as rotas respondem 503 com a K10 fechada. A K10 só é
ativada com o instrumento da BR-291, canal com relatório de repasse e procedimento aprovado para repasse parcial ou
divergente, não recebimento, pagamentos atestados e cancelamento (P-11/P-13).

## Consequences

### Positive

- Nenhuma venda vende além do necessário, e nenhuma confirmação quita: a quitação só nasce de dinheiro registrado.
- Settlement nunca precisa de reversão nem de linha zero; o credor só aparece quando há valor aplicado.
- Fluxo voluntário W25 intacto; a variante tem verificações próprias no banco.
- Sem infraestrutura nova (documentos, PSP, motor de cobrança).

### Negative

- Resíduo de débito menor que qualquer venda possível só é pago diretamente (R1).
- Destinação de canal que não repassa fica pendente; bloqueia margem até pagamento direto (L2).
- Quitação depende de atestação humana (R2).
- Débitos de credores diferentes na mesma Ação são comercializados um por vez, na ordem que o Admin fundamentar.

### Neutral / follow-ups

- `03` v3.22 (TECH-051, TECH-062, TECH-083) antes da E1. O teste do registro lê a tabela da TECH-051 do próprio `03`:
  o PR que versiona a v3.22 registra `register_debt_payment` no `commandRegistry` (sem handler, como os demais commands
  de inadimplência) e ajusta a contagem de 29 para 30.
- P-11/P-13 e liberação por inadimplência do canal: fora da W27; condicionam a ativação da K10.
- OpenAPI/AsyncAPI na E1/E2, antes de cada handler.

## Alternatives considered

- **`register_debt` com ações tipadas (pagamento, correção)**: rejeitada; ver §2.
- **Amortizar o débito na confirmação da venda**: rejeitada; quitaria com dinheiro pendente.
- **Settlement na confirmação**: rejeitada; ver §5.
- **Admitir venda com margem > 0 e excedente ao Co-Owner**: rejeitada; vende capacidade além do necessário
  (BR-293). Uma noite indivisível acima da margem fica como alternativa de R1.
- **Reutilizar a comissão da W25**: rejeitada; ela remunera a locação voluntária (BR-253/BR-260).
- **SHA-256 do documento calculado no navegador**: rejeitada; não prova autenticidade nem recebimento e acrescenta
  código cliente sem ganho de garantia.
- **Reusar `rental_offer` como âncora**: rejeitada; carrega ofertante Titular, Membership e política aceita.
- **Booleano `adimplente` com bloqueio automático (Luxtory2.0)**: rejeitada; restrição nunca é automática (TECH-062).
