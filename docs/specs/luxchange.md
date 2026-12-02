# Spec: luxchange

> Módulo `luxchange` (TECH-011). W20: depósito de capacidade (`deposit_capacity`). Request, aceite e Direct chegam nas
> W21–W23. Canônicos: `01` v10.8 (BR-146, BR-151, BR-160–BR-171, BR-180–BR-203), `02` v4.6 (REQ-051, REQ-060, REQ-052,
> REQ-053, REQ-096–REQ-098, REQ-100, INV-2, INV-3, INV-6), `03` v3.19 (TECH-022, TECH-023, TECH-025, TECH-031, TECH-033,
> TECH-043, TECH-051–TECH-054, TECH-056, TECH-070, TECH-091; `03` §12 CONC-10). Decisão:
> [ADR-0036](../adr/0036-deposito-luxchange-cessao-snapshot-por-noite-e-k6.md). Plano:
> [`w20-luxchange-deposito.md`](../plan/w20-luxchange-deposito.md). STRIDE:
> [`luxchange.md`](../security/threats/luxchange.md). O texto canônico prevalece; aqui só o contrato de implementação.
>
> **W21 (§13):** envio de Request, complemento por datas e encerramentos pré-aceite — `01` v10.9, `02` v4.7 (REQ-062,
> PD-005, PD-007, PD-012), `03` v3.20 (TECH-024, TECH-031, TECH-043, TECH-044, TECH-061, TECH-071–TECH-073, TECH-082,
> TECH-090). Decisão: [ADR-0037](../adr/0037-request-lastro-complemento-por-datas-e-encerramentos.md). Plano:
> [`w21-luxchange-request-envio.md`](../plan/w21-luxchange-request-envio.md). Aceite e recusa: W22; Direct: W23.
>
> **W22 (§14):** aceite composto e recusa — `02` v4.7 (REQ-061, REQ-063, REQ-064, REQ-096, PD-006, aceite do PD-012),
> `03` v3.20 (TECH-023, TECH-024, TECH-043, TECH-051, TECH-055, TECH-061, TECH-070, TECH-073). Decisão: ADR-0037 §8, §10 e
> emenda §14. Plano: [`w22-luxchange-request-aceite-recusa.md`](../plan/w22-luxchange-request-aceite-recusa.md).

## 1. Goal

O Titular converte capacidade elegível da sua Second Home em Créditos Luxchange, e a capacidade entra no Inventário
Luxtory no mesmo resultado (REQ-060, BR-202): Créditos = Σ PRL das noites cedidas × multiplicador publicado (`01` §20,
BR-201), com validade e procedência rastreáveis (REQ-053).

## 2. Non-goals

Request e Garantia (W21), aceite (W22), Direct (W23), Luxplus, locação, Fee (o depósito não cobra Fee), retirada do
depósito (BR-171: vinculante depois da originação; nenhuma restituição automática), cessão de parte de uma reserva de
uso próprio (ADR-0036 §2), imóveis fora do modelo de Second Home.

## 3. Users / actors

- **Titular Owner** — deposita noites próprias livres (custódia `owner`, sem ocupação ativa).
- **Titular Co-Owner** — deposita reservas de uso próprio confirmadas da sua holding (custódia `use_right/reserved_right`
  da Ação), inteiras.
- O mesmo usuário pode representar parties diferentes e ser Owner numa Second Home e Co-Owner noutra; o depósito é por
  holding vigente da party representada.

## 4. User stories

- Como Owner, escolho noites livres (consecutivas ou não) com ao menos 14 dias de antecedência, vejo os Créditos por
  noite e o total, revejo as consequências e confirmo; as noites entram no Inventário Luxtory e recebo o lote de Créditos.
- Como Co-Owner, vejo as "Datas do seu Direito de Uso" (minhas reservas confirmadas), escolho uma ou mais reservas
  inteiras e confirmo; a reserva é encerrada por cessão, o dia segue consumido do meu Direito de Uso e recebo os Créditos.
- Como Titular sem Membership elegível, vejo por que não posso depositar (o uso próprio continua disponível).

## 5. Contracts

### 5.1 Banco (migration `luxchange_deposit`)

- **K6** `luxchange_deposit` e **K7** `luxchange_exchange` no CHECK de `app.capability_activation`, sem linha. Depósito
  exige K6 (cessão) e K4 (lote). K7 fecha os movimentos de Créditos de Request e Direct (originação no aceite,
  Garantia, consumo, liberação) até o lastro das W21–W23: ativar a K4 para o depósito não abre o intercâmbio.
- **Mesma transação:** toda escrita do depósito e toda noite do snapshot exigem o snapshot inserido pela transação
  corrente — identidade pelo `xmin` do snapshot, não por tempo (`economic_snapshot_night_transaction`,
  `luxchange_deposit_transaction`; ADR-0036 §3).
- **`app.economic_snapshot_night`** `(operation_id, second_home_id, stay_date, prl_id)`, PK `(operation_id, stay_date)`,
  FK para `app.economic_snapshot`, `app.second_home_date` e `app.prl`; só-inserção; versão do PRL = a vigente no
  `resolved_at` (`app.prl_at`), mesma Second Home em todas as noites da operação.
- **Transição `cession`** (ADR-0036 §1): `confirmed → cancelled`, só `deposit_capacity`, Co-Owner, todas as noites não
  iniciadas, antecedência de 14 dias, Membership `active`, representação da holding da reserva, noites no snapshot.
- **Escritas do depósito** (`app.luxchange_deposit_write`; ADR-0036 §3): fechamento de `owner`/`reserved_right`,
  abertura de `luxtory/inventory/luxchange_cession` com `authorization_ref = 'deposit_capacity:<op>'`, liberação `ceded`.
- **Lote**: na originação de `deposit_capacity`, `quantidade × 100 = Σ amount_minor × multiplicador` do snapshot.
- **Completude no COMMIT** (`app.assert_luxchange_deposit_complete`) e `app.luxchange_invariant_breaches()`.
- Recusas nomeadas → códigos (TECH-056): `deposit_min_notice` → `ERR_MIN_NOTICE`; `custody_*` →
  `ERR_CAPACITY_UNAVAILABLE`; `permission_representation` → `ERR_PERMISSION`; `credit_membership_ineligible` →
  `ERR_MEMBERSHIP_INELIGIBLE`; `conflict_booking_transition_stale` → `ERR_STATE_TRANSITION`; `luxchange_deposit_*`,
  `credit_lot_deposit_*`, `economic_snapshot_night_*` → falha técnica (só por bug ou forja).

### 5.2 Aplicação (`src/features/luxchange`)

- `domain/deposit.ts`: elegibilidade por noite (Owner/Co-Owner), cessão integral por reserva, antecedência
  (`checkin_at − 336 h`), soma exata de Créditos (texto decimal, sem `Number`).
- `application/deposit-capacity.ts`: handler do executor (TECH-054) — K4/K6 → Membership (classe 3) → representação →
  Ação (4) → noites (5) → reservas → termos econômicos (`parameter`, `prl`; instante único) → comparação com os termos
  revisados → originação (snapshot + lote) → transições `cession` → liberações `ceded` → custódias → outbox → auditoria.
- Portas públicas: `pricing.resolveEconomicTerms` com `nights` (conjunto explícito) e snapshot por noite;
  `inventory.createLuxchangeCessionInventory()`; `booking.createOwnUseCessionPort()`;
  `credits.readAvailableCredits()`.

### 5.3 Command e API

`POST /v1/luxchange/deposits` (OpenAPI `depositCapacity`, tag `luxchange`) e a Server Action da tela usam o mesmo
handler. Sessão do Titular (cookie), mesma origem, `Idempotency-Key`. Corpo:

```json
{ "party_id": "uuid", "second_home_id": "uuid", "nights": ["2027-03-01", "2027-03-04"],
  "expected_credits": "12500", "expected_validity_months": 24 }
```

`nights`: 1–366 datas civis distintas, em ordem crescente. Resposta 201: `operation_id`, `lot_id`, `second_home_id`,
`nights`, `credits` (decimal em texto), `originated_at`, `expires_at`, `ceded_bookings`. Recusas: `ERR_PERMISSION`,
`ERR_MEMBERSHIP_INELIGIBLE`, `ERR_CAPACITY_UNAVAILABLE`, `ERR_MIN_NOTICE`, `ERR_PRL_MISSING`, `ERR_PARAMETER_MISSING`,
`ERR_STATE_TRANSITION`, `ERR_DEPOSIT_TERMS_CHANGED`, `ERR_IDEMPOTENCY_CONFLICT`, `ERR_VALIDATION`. K4/K6 ausentes:
funcionalidade fechada (503 `ERR_UNAVAILABLE`, nada gravado).

### 5.4 Jornada (`/titular/luxchange/deposito`)

1. **Second Home** — holdings vigentes das parties representadas (Owner e Co-Owner), com o vínculo explícito.
2. **Datas** — calendário do DS, **um mês por vez em todas as larguras** (os Créditos exatos de cada noite precisam caber
   legíveis na célula; dois meses lado a lado os truncariam), com "Próximo/Anterior" e **ir direto a mês e exercício**
   (seletores nativos rotulados, como no calendário do PRL da W16); foco itinerante; alvos ≥ 44 × 48 px. Por noite
   elegível: Créditos, **temporada de apresentação da W16** (Super Alta — janela de Carnaval —, Alta, Média/Baixa;
   ADR-0032 §11, só leitura: o grupo canônico continua governando direitos), seleção inequívoca e o motivo de cada
   indisponibilidade (antecedência, já depositada, reservada para uso próprio — Owner precisa cancelar antes —, não
   reservada — Co-Owner reserva antes —, sem referência econômica publicada, indisponível). Co-Owner: título "Datas do
   seu Direito de Uso"; tocar uma noite seleciona a reserva inteira, com todas as suas noites (a dica não sugere
   cancelar nem refazer reservas).
   **Antecedência mínima (BR-200, TECH-043 — 336 horas antes do check-in oficial):** objetivo comercial da Luxtory de
   ter janela para ofertar as noites depositadas. Só é selecionável a noite com check-in a pelo menos 336 h do instante
   atual (no limite exato, permitida; 335h59 bloqueada); as demais ficam bloqueadas ao toque, ao teclado e a qualquer
   outro meio, com o motivo acessível "Esta data exige pelo menos 14 dias de antecedência para depósito." O calendário
   aberto reaplica a regra com o passar do tempo (relógio ancorado no instante do banco da leitura, reavaliado no
   próximo prazo, ao voltar à aba e a cada minuto): a noite que passa do prazo sai da seleção — e a revisão volta ao
   resumo — com aviso. Co-Owner: a reserva só é selecionável se todas as noites cumprem o prazo. O command e o banco
   revalidam com o relógio do banco (`app.luxchange_deposit_notice_met(checkin_at, clock_timestamp())`), inclusive
   contra chamadas diretas à API e concorrência.
3. **Resumo** — datas, noites, "Créditos a receber", "Saldo atual" (zero real quando não há lote), "Saldo potencial após
   o depósito" (informativo) e validade dos novos Créditos.
4. **Revisão e confirmação** — prévia do servidor: Second Home, vínculo (Owner ou Co-Owner), cada data com os seus
   Créditos, total, saldos e validade; consequências (as datas deixam de estar disponíveis para uso incompatível; no
   Co-Owner, o dia segue consumido do Direito de Uso; a cessão é vinculante depois da originação); confirmação explícita.
   Termos alterados entre a revisão e a confirmação: recusa com aviso e "Revisar valores atualizados" (um único aviso
   por vez).
5. **Resultado** (`/titular/luxchange/deposito/[operationId]`) — lido do banco: datas cedidas, Créditos originados,
   validade, referência da operação e acesso à Carteira.

Nunca PRL em reais (REQ-100). Termos internos (`reserved_right`, custódia, snapshot) não aparecem.

**Reserva cedida** (W13 × W20): no Titular e no Admin, a reserva encerrada pela transição `cession` aparece como
**"Cedida ao Luxchange"** — nunca "Cancelada" —; o detalhe do Titular mostra a seção "Cessão ao Luxchange" (instante,
noites cedidas, o Direito de Uso segue consumido) com link para o resultado do depósito; o histórico do Admin mostra
"Confirmada → Cedida ao Luxchange".

### 5.5 Evento e notificação

`luxchange.credits_originated` (AsyncAPI), `dedup_key = luxchange.credits_originated:<lot_id>`, payload só com ids,
datas, contagem e quantidade. Consumidor `luxchange_deposit_notification` grava a notificação
`luxchange.deposit_completed` para a party (idempotente por evento/destinatário/tipo). Recusa ou rollback não emitem.

## 6. Acceptance criteria

- [ ] `[REQ-060]` lote e custódias `luxchange_cession` no mesmo commit; sem lote não há cessão e vice-versa.
- [ ] `[REQ-060]` Co-Owner: Direito de Uso continua consumido (nenhum `restore`/`correction`; saldo igual).
- [ ] `[REQ-051]` sem Membership elegível → `ERR_MEMBERSHIP_INELIGIBLE`, nada gravado; uso próprio segue sem Membership.
- [ ] `[REQ-051][BR-151]` Owner só `owner` livre; Co-Owner só `reserved_right` da própria reserva confirmada, inteira.
- [ ] `[BR-201]` Créditos = Σ PRL × multiplicador publicado, exatos; quantidade divergente recusada pelo banco.
- [ ] `[TECH-043]` antecedência de 14 dias pelo relógio do banco.
- [ ] `[CONC-10]` depósito × cancelamento: exatamente um vence; estado íntegro.
- [ ] `[TECH-025]` replay sem duplicidade; mesma chave com outro payload → `ERR_IDEMPOTENCY_CONFLICT`.
- [ ] `[REQ-052]` snapshot com a versão de PRL de cada noite e as versões de multiplicador e validade.
- [ ] `[REQ-097]` uma notificação por depósito; nenhuma em recusa.

## 7. Edge cases

- Noite sem PRL no conjunto → `ERR_PRL_MISSING`; noite intermediária (não pedida) sem PRL não importa.
- Multiplicador ou validade ausentes → `ERR_PARAMETER_MISSING`.
- PRL, multiplicador ou validade publicados entre a revisão e a confirmação que mudem os **Créditos de qualquer data, o
  total ou a validade** apresentados → `ERR_DEPOSIT_TERMS_CHANGED` (alterações que se compensam entre noites também);
  versão nova com os mesmos valores confirma, com as versões novas no snapshot (ADR-0036 §8).
- Reserva Co-Owner em exceção, em uso ou já encerrada → `ERR_STATE_TRANSITION`/`ERR_CAPACITY_UNAVAILABLE`.
- Noite de outra Second Home, de outra holding ou já depositada → `ERR_CAPACITY_UNAVAILABLE`.
- Owner com reserva de uso próprio na noite → `ERR_CAPACITY_UNAVAILABLE` (cancelar antes, TECH-023).
- 29/02 do Co-Owner contemplado: depositável se reservado (consumo `leap` mantido).

## 8. Security considerations

STRIDE em [`docs/security/threats/luxchange.md`](../security/threats/luxchange.md). Autorização no guard, no handler e no
banco; RLS na leitura; K4 e K6 fechadas em Production.

## 9. Observability

Logs estruturados do executor (`command`, `operation_id`, `code`); auditoria do depósito sem dado pessoal (ids, noites,
quantidade, versões); evento de outbox; invariantes consultáveis (`app.luxchange_invariant_breaches()`).

## 10. Rollout plan

Migration aplicada pelo pipeline com K6 sem linha; ativação = migration própria + autorização do fundador, depois de D2,
PRL e parâmetros publicados por autorização operacional.

## 11. Open questions

Nenhuma bloqueante. Encerramento de Requests pendentes pelo depósito é da W21 (TECH-024).

## 12. References

`02` §15 e `03` §12 (CONC-10); ADR-0024, ADR-0026, ADR-0027, ADR-0031, ADR-0032, ADR-0033, ADR-0036.

## 13. W21 — Request: envio, complemento por datas e encerramentos

Contrato de implementação da W21. Regras: `02` v4.7 (PD-005 a PD-007, PD-012, REQ-062 a REQ-064, REQ-096 a REQ-098) e
`03` v3.20 (TECH-073 e associados). Decisões técnicas, banco, chaves e prova de concorrência:
[ADR-0037](../adr/0037-request-lastro-complemento-por-datas-e-encerramentos.md) — não repetidas aqui.

### 13.1 Goal

O membro solicitante envia uma Request para noites contínuas de outro Titular, fora do Inventário Luxtory, com
Créditos em Garantia e, se escolher, datas próprias comprometidas sob a condição do aceite; paga a Taxa de intermediação
antes do envio; acompanha, retira ou vê encerrar a Request sem que a capacidade solicitada seja bloqueada.

### 13.2 Non-goals

Aceite composto e recusa (W22); Direct (W23); envio automático depois de pagamento assíncrono (wave do PSP real);
cancelamento pós-aceite (⛔ P-11); qualquer ativação, PSP real ou valor econômico real.

### 13.3 Actors

- **Membro solicitante** — Titular com holding vigente em qualquer Second Home e Membership elegível; não representa o
  detentor.
- **Membro solicitado** — Titular da capacidade solicitada (Owner: noites livres; Co-Owner: reservas inteiras); na W21
  só é notificado e vê a solicitação recebida, sem ação.
- **Sistema** — job `expire_requests` e consumidor de eventos (encerramentos).

### 13.4 Commands e API

| Command | Rota | Autoridade | Notas |
|---|---|---|---|
| — (prévia) | `POST /v1/luxchange/requests/preview` | Titular | as regras do envio sem trava nem escrita; devolve os termos no formato de `expected` (E3) |
| — (pagamento do Fee) | `POST /v1/luxchange/requests/fee-payment` | Titular | refaz a prévia no servidor e chama `initiatePayment` com o Fee da prévia; devolve `payment_id`, estado e valor |
| `send_request` | `POST /v1/luxchange/requests` | Titular + Membership | corpo: `party_id`, `second_home_id`, `checkin`, `checkout`, unidades do complemento, `payment_id`, `accepted_policy_id`, `consent_text_version` e os termos revisados (Créditos por noite, `N`, Créditos potenciais por noite, `P`, `G`, Fee, prazo em horas, validade); 201 com `request_id`, `sent_at`, `expires_at`, `N`, `G`, `P`, `C`, `E` |
| `withdraw_request` | `POST /v1/luxchange/requests/{id}/withdraw` | requester | `cancelled_pre_accept` (`withdrawn`) ou `expired` se vencida |
| `expire_requests`, `close_ineligible_request` | job `POST /api/jobs/expire_requests` | system | materialização idempotente por Request |

Todas com `Idempotency-Key`, mesma origem e OpenAPI antes do handler. Recusas: `ERR_PERMISSION`,
`ERR_MEMBERSHIP_INELIGIBLE`, `ERR_CAPACITY_UNAVAILABLE`, `ERR_MIN_NOTICE`, `ERR_CREDITS_INSUFFICIENT`,
`ERR_CREDIT_HOLD_INVALID`, `ERR_PAYMENT_FAILED`, `ERR_POLICY_MISSING`, `ERR_PRL_MISSING`, `ERR_PARAMETER_MISSING`,
`ERR_REQUEST_TERMS_CHANGED` (novo), `ERR_STATE_TRANSITION`, `ERR_IDEMPOTENCY_CONFLICT`, `ERR_VALIDATION`. Chave fechada:
503 `ERR_UNAVAILABLE`, nada gravado.

### 13.5 Jornada (`/titular/luxchange/solicitacoes*`)

1. **Second Home** com capacidade solicitável (catálogo; "a partir de N Créditos por noite"; só com Membership elegível).
2. **Datas** — calendário do Design System, um mês por vez, "Solicitável"/"Indisponível"/"Passada", sem motivo nem
   identidade; período contínuo; detentor Co-Owner por reserva inteira.
3. **Como cobrir os Créditos necessários** — Créditos necessários; datas próprias a comprometer (opcional; calendário do
   depósito, só datas com 336 h cumpridas no prazo de resposta; Co-Owner por reserva inteira) com Créditos potenciais por
   data e total; Créditos da Carteira que ficarão em Garantia (calculados, FEFO); total coberto; excedente; Créditos que
   continuam disponíveis, com a validade.
4. **Revisão e aceites** — os itens do PD-012 item 4, a Taxa de intermediação (só o total, em R$), o prazo ("24 horas a
   partir do envio"), a política e dois aceites separados (política; complemento). Datas aparecem como **a comprometer**.
5. **Pagamento e envio** — pagamento aprovado → envio; pendente → "Pagamento em processamento"; recusa → "Revisar valores
   atualizados" e "Pagamento sem solicitação enviada — devolução em processamento".
6. **Resultado** — prazo exato, Créditos em Garantia, datas comprometidas, Taxa paga.
7. **Minhas solicitações** — lista e detalhe com histórico, estados financeiros (ADR-0037 §11) e **Retirar**;
   **Recebidas** só leitura (datas, Second Home, prazo).
8. **Telas existentes** — reserva, cancelamento e depósito mostram a data comprometida e orientam a retirar a
   solicitação; a Carteira mostra "datas comprometidas com solicitação pendente (Créditos potenciais, não utilizáveis)".

Nunca PRL em reais; Créditos potenciais nunca como saldo; textos pela camada de i18n, com versão do texto do
consentimento.

### 13.6 Eventos e notificações

`luxchange.request_sent` e `luxchange.request_closed` (AsyncAPI; ids, datas, quantidades, motivo; sem PII). Solicitante:
enviada (Garantia, datas comprometidas, Taxa paga) e encerrada (motivo, Garantia liberada, datas liberadas, devolução da
Taxa). Solicitado: recebida e encerrada. Notificação não cria direito nem prazo (REQ-097).

### 13.7 Acceptance criteria

Os do [plano da W21](../plan/w21-luxchange-request-envio.md#critérios-de-aceite-da-w21), com as tags `[REQ-062]`,
`[PD-005]`, `[PD-007]`, `[PD-012]`, `[EC-6]`–`[EC-9]`, `[EC-17]`–`[EC-21]` e `[CONC-13]`–`[CONC-18]` nos títulos dos
testes; preservação das W12–W20 (inclusive `luxchange-deposit.db.test.ts`) e invariantes vazias após todo teste `db`.

### 13.8 Edge cases

`02` §15 itens 6–9 e 17–21; Request cujo check-in chega antes do prazo (encerra por período iniciado); Garantia com lote
que vence entre o envio e o encerramento (liberado como `expired`); unidades de mais de uma holding do solicitante;
29/02 reservado pelo Co-Owner contemplado como unidade do complemento (elegível como no depósito).

### 13.9 Rollout

Migration aplicada pelo pipeline com K4–K7 sem linha; nada enviável em Production. Ativação só depois da W22, de D2, do
PSP com validação confiável, de parâmetros (`credit_multiplier`, `credit_validity_months`, `luxchange_fee_rate`,
`luxchange_fee_minimum`, `request_deadline_hours`) e política `luxchange_request` publicados, por migration e autorização
do fundador.

### 13.10 Aplicação (E2) — contratos implementados

Slice `src/features/luxchange` (ADR-0037; decisões técnicas não repetidas aqui):

- **Domínio** (`domain/request.ts`, puro): capacidade solicitada (Owner livre, Co-Owner por reserva confirmada inteira,
  noites futuras, sem compromisso efetivo), unidades do complemento (como no depósito, com 336 h cumpridas no prazo de
  resposta), composição `N`, `P`, `G`, `C`, `E` com a regra de seleção, e o documento de termos do consentimento no formato
  que o banco recompõe (`app.luxchange_request_terms`).
- **`send_request`** (`application/send-request.ts`; registro TECH-051 `titular` + Membership; escopo do guard `party`):
  entrada `party_id`, `second_home_id`, `checkin`, `checkout`, `complement[]` (`owner_night` com `second_home_id` e
  `stay_date`; `co_owner_booking` com `booking_id`), `payment_id`, `accepted_policy_id`, `consent_text_version` e
  `expected` (Créditos por noite, `credits_required`, Créditos potenciais por noite do complemento, `complement_credits`,
  `guarantee_credits`, `fee_amount_minor`, `deadline_hours`, `credit_validity_months`); resultado com `request_id`,
  `sent_at`, `expires_at`, `N`, `G`, `P`, `C`, `E`, Taxa, `fee_charge_id` e, no reenvio que materializa encerramentos
  (EC-21), `materialized[]` e `refund_ids[]`. Garantia pelo `holdCredits` (FEFO, cobertura até `expires_at`); no reenvio,
  `holdCreditsReleasing`.
- **Prévia** (`quoteRequest`; ADR-0037 §3 item 1): as mesmas regras sem travas nem escrita, com a política vigente; devolve os valores no
  formato de `expected`.
- **Fluxo** (`application/request-flow.ts`): `payRequestFee` refaz a prévia e cobra a Taxa da prévia (`initiatePayment`,
  chave da revisão); `submitRequest` executa o envio e, recusado ou com falha depois de pagamento aprovado **da própria
  party**, dispara `reconcilePayment` (estorno imediato); confirmado, processa os estornos do reenvio.
- **`withdraw_request`** (autoridade `requester`: delegação vigente da party que age, escopo `party`; sem Membership;
  entrada `party_id`, `request_id`): Request de outra party ou inexistente → `ERR_NOT_FOUND`; encerrada →
  `ERR_STATE_TRANSITION`. **`expire_requests`/`close_ineligible_request`** (sistema, job `expire_requests`; entrada
  `request_id`): só com o motivo correspondente. Resultado comum: `state`, `reason` (decididos pelo banco),
  `guarantee_released`, `refund_id` (processado depois do commit).
- **Job `expire_requests`** (cron diário no `vercel.json` e disparo manual): uma transação por Request, chave
  `<command>:<request_id>`; contagens `due`, `expired`, `closed_ineligible`, `skipped`, `failed`, `deferred`.
- **Eventos** `luxchange.request_sent` e `luxchange.request_closed` (AsyncAPI) e **notificações**
  `luxchange.request_sent` e `luxchange.request_closed` (solicitante; o encerramento traz motivo e Garantia liberada),
  `luxchange.request_received` e `luxchange.request_received_closed` (solicitado; Second Home, datas, prazo e estado —
  nunca motivo, party do solicitante, Créditos ou complemento).
- **Erros**: `ERR_REQUEST_TERMS_CHANGED` (produto, 409); recusas do banco mapeadas (antecedência do complemento →
  `ERR_MIN_NOTICE`; compromisso efetivo, unidade já comprometida, capacidade, período iniciado →
  `ERR_CAPACITY_UNAVAILABLE`; detentor inelegível → `ERR_MEMBERSHIP_INELIGIBLE`; autonegociação e encerramento por outra
  party → `ERR_PERMISSION`; Garantia sem lastro → `ERR_CREDIT_HOLD_INVALID`; Request ainda aceitável →
  `ERR_STATE_TRANSITION`); as demais constraints da Request só falham por bug ou forja (falha técnica).

Fica para a E3: rotas `/v1/luxchange/requests*` (OpenAPI antes do handler), telas, texto das notificações na central
(hoje caem no aviso genérico), E2E 390/1440 e o seed do E2E da Carteira com a Request completa (hoje grava Garantia sem
Request, com gatilhos desligados).

### 13.11 Rotas, telas e encerramentos por evento (E3) — contratos implementados

- **Rotas** (OpenAPI `previewRequest`, `payRequestFee`, `sendRequest`, `withdrawRequest`): mesma origem, sessão do
  Titular, `party_id` representada, corpo JSON limitado a 64 KiB, `Idempotency-Key` nos commands e no pagamento.
  `sendRequest` e `withdrawRequest` usam o utilitário de rota do Titular (guard, executor de produção, Membership);
  prévia e pagamento usam a variante sem command (`createTitularSessionRoute`). Depois da resposta (`after()`): estornos
  das Requests encerradas no reenvio; envio recusado ou com falha depois de pagamento aprovado da própria party →
  recuperação do pagamento (estorno), com a conciliação como rede de segurança; retirada confirmada → processamento do
  estorno no PSP. Nada disso muda a resposta do command. Recusas de negócio respondem 422; termos mudados, estado e
  idempotência, 409.
- **Limite de taxa** (TECH-100; STRIDE T-2111/T-2113), com o limitador existente (`createUpstashRateLimiter`, modo
  fake só local/CI): superfície `read` (catálogo, calendário e prévia — página, rota e action) e `send` (pagamento da
  Taxa por usuário, rota e action; `send_request` por representação, pelo gancho `consumeQuota` do executor, inclusive em
  chamada direta — o replay não consome), com limite global e uma janela comum (5 variáveis), em namespaces próprios por
  ambiente; chave SHA-256 de `luxtory:<superfície>:<id>`; excesso → 429 `ERR_RATE_LIMITED`; limites ausentes → 422
  `ERR_PARAMETER_MISSING`; Upstash sem resposta → 503. A retirada nunca é limitada. Variáveis e proposta de valores:
  runbook, "Preparar a W21 em produção".
- **Encerramento sem Garantia** (correção da revisão do C3): Request com `G = 0` (o complemento cobre `N`) não retém
  Créditos; retirada, expiração e encerramento por inelegibilidade liberam só as datas e revertem a Taxa
  (`guarantee_released` = 0). Antes da correção, o encerramento recusava com `ERR_STATE_TRANSITION`.
- **Encerramentos por evento** (ADR-0037 §7): o consumidor `luxchange_request_closure_trigger` só anota que um evento
  relevante foi entregue (`identity.membership_state_changed`, `booking.own_use_confirmed`, `…_cancelled`,
  `…_no_show_declared`, `…_exception_opened`, `…_exception_resolved`, `…_invalidated`, `luxchange.credits_originated`,
  `luxchange.request_sent`); terminada a varredura do outbox (transações de entrega encerradas), o job
  `expire_requests` roda uma vez, pelo executor, sobre as Requests que o banco diz não poderem mais ser aceitas. Falha do
  disparo não desfaz o evento; o cron diário recupera. Nenhuma fila, tabela ou agendador novo.
- **Telas** (`/titular/luxchange/solicitacoes`, `/nova`, `/[requestId]`): lista (Minhas solicitações; Recebidas só
  leitura), escolha da party e da Second Home ("a partir de N Créditos por noite"), calendário da Second Home solicitada
  ("Solicitável"/"Indisponível"/"Passada", sem motivo; reserva Co-Owner do detentor inteira), datas próprias opcionais
  (Owner por noite; Co-Owner por reserva; só com 336 h no fim do prazo e sem compromisso efetivo), resumo estimado,
  prévia do servidor numa lista única, na ordem de leitura — Créditos necessários, saldo disponível antes do envio,
  Créditos em Garantia, Créditos potenciais do complemento (ainda não originados, com as datas), cobertura total
  (Garantia + complemento), excedente só quando existe (com a validade), saldo disponível após o envio — e Taxa e prazo,
  com os Créditos por noite recolhíveis. Sem "saldo potencial para intercâmbio" na Request: ele somaria Créditos que não
  ficam disponíveis ao mesmo tempo (o conceito segue na simulação do depósito). A política `luxchange_request` fica numa
  seção da página que separa os dois regimes — até a resposta, sem aceite, Taxa devolvida integralmente, Garantia e
  datas liberadas; depois do aceite, os termos efetivos (`PolicyTerms`, onde "Luxchange Fee" é a Taxa de
  intermediação) — e a revisão traz dois aceites (política — `PolicyAcceptance`, o id da versão apresentada precisa ser
  o da prévia; complemento), "Pagar a
  Taxa e enviar" (pendente → "Pagamento em processamento"; termos mudados antes da cobrança → nova prévia, nada cobrado;
  recusa depois do pagamento → "devolução em processamento") e detalhe com o estado real da Request, do pagamento e do
  estorno — Taxa com o estado do pagamento na mesma linha ("paga", "pagamento em processamento") e "Devolução integral
  da Taxa" só quando existe ("solicitada — em processamento" até o PSP confirmar, nunca "concluída" antes) — e "Retirar
  solicitação". Encerrada, os rótulos passam ao passado sem mudar valores: "Datas anteriormente comprometidas —
  liberadas", "Créditos potenciais considerados no envio — não originados", "Taxa de intermediação paga no envio" e a
  devolução integral em linha própria. Texto ampliado (200% a 320 px): a prévia e a grade do calendário cabem na janela
  (as seções da jornada ficam em `lx-grid`, cuja coluna não cresce com uma palavra longa de título); resta só o título
  de uma palavra do `PageHeader` ("Solicitações"), que passa 2 px — dívida registrada abaixo.
- **Dívida de acessibilidade (antes de declarar conformidade plena; prioridade relativa baixa).**
  - Reprodução: 320 px de largura, fonte da raiz a 200% (`html { font-size: 200% }`), páginas
    `/titular/luxchange/solicitacoes`, `/nova` e `/[requestId]`.
  - Componente: título `h1.lx-display-m` do `PageHeader`; o Design System desliga a hifenização dos títulos de display
    (`hyphens: none`), e a palavra "Solicitações" (282 px) não cabe na coluna (240 px).
  - Medição: a página rola 2 px na horizontal; os últimos 2 px da caixa do título ficam fora da janela até a rolagem.
  - Impacto: visual e de baixo impacto; nenhum controle ou conteúdo fica inacessível; WCAG 1.4.10 (reflow) não é atendido
    integralmente nesse cenário (1.4.4, redimensionamento, segue verificável).
  - Critério de resolução: nenhuma rolagem horizontal não intencional a 320 px com texto a 200% e com zoom de 400%,
    verificando redimensionamento do texto e reflow. Correção local (título ou composição da página) ou do Design System
    — a decidir; o hífen opcional não funciona com `hyphens: none`.
  - Teste: o E2E atribui a rolagem ao título sem tolerância fixa — ela nunca vai além do quanto o próprio texto do
    `h1.lx-display-m` passa da janela (2 px localmente, 3 px no Chrome do CI) —, exige que nada fora do cabeçalho
    transborde e que nenhum controle fique alcançável só com rolagem horizontal; não declara conformidade; resolvida a
    dívida, a exceção é removida. A
  capacidade alheia só é lida com Membership ativo; Créditos potenciais nunca como saldo; nunca PRL em reais. Versão do
  texto dos aceites: `request-consent.pt-br.v2` (i18n).
- **Integração**: Carteira (seção "Datas comprometidas com solicitação pendente", Créditos potenciais não utilizáveis),
  depósito (data comprometida riscada, com orientação de retirar a solicitação), reserva e cancelamento (aviso na
  reserva Co-Owner comprometida) e calendário de uso próprio (datas comprometidas da Second Home) — compostos pelas
  rotas do app, sem importação do luxchange pelos slices `booking` e `credits`. Central: textos dos quatro avisos.
- **E2E** (`luxchange-request.spec.ts`): Request completa a 390 px com toque (depósito real para os Créditos, datas
  próprias, prévia, termos e aceite da política, pagamento no PSP fake, detalhe, Carteira, recebida e aviso do
  solicitado, retirada e estorno), a 1440 px (Garantia só, do início à retirada) e Co-Owner (reserva inteira como datas
  próprias, `G = 0` e excedente, aviso na reserva comprometida, retirada); axe e overflow a cada etapa. Capturas `w21-`
  a 320, 390 e 1440 px publicadas pela CI como artefato `ui-captures` do run. O PSP fake roda num segundo
  `next start` do servidor de E2E (porta + 3), só para este spec. O seed da Carteira da W17 continua como histórico
  sintético; a Carteira com uma Request real fica provada por este spec.

## 14. W22 — Request: aceite composto e recusa

Contrato de implementação da W22. Regras: `02` v4.7 (REQ-061, REQ-063, REQ-064, REQ-096, PD-006, aceite do PD-012) e
`03` v3.20 (TECH-073 e associados). Decisões técnicas, banco, chaves e prova de concorrência: ADR-0037 §8, §10 e emenda
§14 — não repetidas aqui. Plano, testes e checkpoints:
[`w22-luxchange-request-aceite-recusa.md`](../plan/w22-luxchange-request-aceite-recusa.md).

### 14.1 Goal

O membro solicitado vê cada Request recebida com as datas, o prazo e os Créditos que receberá, e a aceita ou recusa. O
primeiro aceite válido confirma, num único resultado, a cessão, a reserva do solicitante, os lotes do cedente e do
complemento, o consumo dos Créditos e a apuração da Taxa; as Requests concorrentes se encerram no mesmo commit, sem
penalidade. A recusa encerra a Request como os demais desfechos pré-aceite.

### 14.2 Non-goals

Direct (W23); Luxplus (W24); cancelamento pós-aceite e no-show ou exceção da reserva `luxchange_request` (⛔ o
cancelamento depende da P-11; wave de implementação ainda não definida); reutilização de `reserved_right` devolvido (emenda D4 da W12; adiada com dependência da P-11 — plano da W22, Q3);
escolha do cedente no aceite (o detentor é o registrado no envio); PSP real, ativação e valores econômicos reais.

### 14.3 Actors

- **Membro solicitado (detentor)** — party `holder_party_id` da Request, representada pelo usuário com delegação
  vigente; Membership elegível para aceitar (não para recusar); nunca representa também o solicitante (BR-211).
- **Membro solicitante** — não age no aceite; recebe a reserva, o lote do complemento (se houver) e as notificações.
- **Solicitantes concorrentes** — têm as Requests encerradas pelo aceite, sem penalidade.

### 14.4 Commands e API

| Command | Rota | Autoridade | Notas |
|---|---|---|---|
| `accept_request` | `POST /v1/luxchange/requests/{requestId}/accept` | `holder` + Membership | corpo `party_id`, `expected_credits` (Créditos do cedente exibidos na revisão); 201 com `request_id`, `state`, `booking_id`, datas cedidas, lote do detentor (`lot_id`, `credits`, `originated_at`, `expires_at`) — nada do solicitante nem das concorrentes |
| `reject_request` | `POST /v1/luxchange/requests/{requestId}/reject` | `holder` | corpo `party_id`; 200 com `state` (`declined`, ou `expired` se vencida) |

Mesma origem, sessão do Titular, `Idempotency-Key` e OpenAPI antes do handler, com o utilitário de rota do Titular da
W21. Recusas: `ERR_PERMISSION`, `ERR_NOT_FOUND` (Request de outra party ou inexistente, sem oráculo),
`ERR_MEMBERSHIP_INELIGIBLE`, `ERR_CAPACITY_UNAVAILABLE`, `ERR_MIN_NOTICE`, `ERR_STATE_TRANSITION` (encerrada ou já
aceita), `ERR_CONCURRENT_CONFIRMATION` (encerrada por outra confirmação), `ERR_REQUEST_TERMS_CHANGED` (`expected_credits`
diferente do que o banco recompõe), `ERR_IDEMPOTENCY_CONFLICT`, `ERR_VALIDATION`. Chave fechada no aceite: 503
`ERR_UNAVAILABLE`, nada gravado; a recusa nunca depende de chave. Depois da resposta (`after()`): estornos das
concorrentes. Aceite e recusa sem limitador próprio, como a retirada.

### 14.5 Jornada (`/titular/luxchange/solicitacoes*`)

1. **Recebidas** — cartões com Second Home, período ("Entrada · Saída"), noites, prazo exato e restante, "Créditos que
   você receberá" e estado; estado vazio explicativo; ação "Analisar solicitação" enquanto puder ser aceita.
2. **Revisão do detentor** (página, não modal) — datas e vínculo (Owner: noites livres; Co-Owner: reserva inteira, que
   será encerrada por cessão, com o dia seguindo consumido do Direito de Uso); Créditos a receber, originados no aceite,
   com a validade em meses; prazo; consequência da cessão; confirmação explícita e "Aceitar e ceder as datas";
   "Recusar" com confirmação e sem campo de motivo. Nunca a identidade do solicitante nem o complemento.
3. **Resultado** — datas cedidas, Créditos recebidos com validade e acesso à Carteira; recusa: "Solicitação recusada".
4. **Solicitante** — detalhe "Aceita" (reserva confirmada, Créditos consumidos da Garantia e do complemento, excedente
   disponível com validade, datas cedidas como "Cedidas ao Luxchange", "Taxa definitiva") ou "Recusada" (rótulos de
   encerramento da §13.11); estadia no detalhe da Request ("Minhas reservas" segue `own_use`).
5. **Telas existentes** — Carteira com os lotes novos (origens já rotuladas); reserva Co-Owner cedida como "Cedida ao
   Luxchange", com link para a solicitação.

Design System, mobile-first, componentes atuais (`PageHeader`, `lx-app-*`, prévia da Request, mês do calendário,
`PolicyTerms`); textos pela camada de i18n; nunca PRL em reais, "cota", "diárias" ou Créditos como dinheiro.

### 14.6 Eventos e notificações

`luxchange.request_accepted` (novo; AsyncAPI; ids, datas e quantidades — `N`, `G`, `P`, `C`, `E` e Créditos do cedente —,
sem PII) e `luxchange.request_closed` (recusa e concorrentes). Notificações: solicitante — aceita (reserva confirmada,
Créditos consumidos, excedente) e recusada (Garantia liberada, datas liberadas, devolução da Taxa); detentor — aceite
concluído (datas cedidas, Créditos recebidos e validade); concorrentes — as notificações de encerramento da W21.
Nenhuma traz party, nome ou complemento da outra parte; notificação não cria direito nem prazo (REQ-097).

### 14.7 Acceptance criteria

Os do [plano da W22](../plan/w22-luxchange-request-aceite-recusa.md#critérios-de-aceite-da-w22), com as tags `[REQ-061]`,
`[REQ-063]`, `[REQ-064]`, `[REQ-096]`, `[PD-006]`, `[PD-012]`, `[EC-8]`, `[CONC-4]`, `[CONC-5]`, `[CONC-16]` e `[CONC-18]`
nos títulos dos testes; preservação das W12–W21 e invariantes vazias após todo teste `db`.

### 14.8 Edge cases

`02` §15 itens 8, 17, 19 e 20; aceite no limite do prazo (relógio do banco); Request vencida sem o job (TECH-044);
envio concorrente sobre as mesmas noites durante o aceite (ADR-0037 §14.4); detentor que perdeu a holding (Request
inelegível); usuário que representa as duas parties; Request com `G = 0` e excedente; Request sem complemento;
complemento em mais de uma holding ou Second Home do solicitante; 29/02 reservado pelo Co-Owner como unidade do
complemento.

### 14.9 Rollout

Migration 73 aplicada pelo pipeline com K4–K7 sem linha; nada aceitável em Production. Ativação só depois de D2, PSP
validado, parâmetros e política `luxchange_request` publicados e da decisão sobre operar sem cancelamento pós-aceite
enquanto a P-11 estiver aberta, por migration e autorização do fundador.


## 15. W23 — Luxchange Direct

Escopo proposto no C0b. E1 aguarda autorização expressa. → Implementado nas E1–E3 (C1 a C3 aprovados) e
verificado na E4 com as capabilities fechadas ([plano W23 §9](../plan/w23-luxchange-direct.md#9-e4-e-checkpoint-c4)).
Referências:
[plano W23](../plan/w23-luxchange-direct.md), `01` §§23–24, `02` REQ-035, REQ-065 e PD-009,
`03` TECH-061, TECH-080–083 e TECH-053/054. Os contratos canônicos prevalecem.

- **Jornada:** Titular com delegação vigente e Membership elegível escolhe um período de noites elegíveis
  do Inventário Luxtory e revê Créditos, Luxchange Fee monetário e política vigente. Uma noite é válida.
  A W23 não aplica o limite do Direito de Uso nem a antecedência do depósito. Intervalos mistos seguem TECH-061.
- **Command:** `create_direct` em `POST /v1/luxchange/direct`, com `Idempotency-Key`, revisão aceita e
  pagamento aprovado para a mesma tentativa. Prévia sem escrita. O servidor calcula e revalida termos e
  disponibilidade. Estados pendentes e estornos refletem o estado financeiro confirmado. Revisão de versões
  divergentes segue a decisão comercial indicada na seção 2D do plano.
- **Confirmação:** uma reserva `luxchange_direct` da party solicitante, ocupações sobre as custódias vigentes,
  snapshot, consumo FEFO, Fee e settlement no mesmo commit. Encerramentos incompatíveis da Request são
  comprovados e registrados na mesma operação, com os efeitos próprios da W21/W22.
- **Portões:** K4 + K5 + K7 para novos efeitos. Preservar RLS por party, AAL2 nas autoridades aplicáveis,
  ledger, auditoria e outbox. A W23 cobre prova descartável, sem ativação, PSP real ou cancelamento comercial.
  P-11 e D2 permanecem requisitos da etapa de operação real.

Provas e marcos C1–C4 constam no [plano W23](../plan/w23-luxchange-direct.md#4-etapas-e-checkpoints).

### 15.1 Jornada do Titular (E3)

[REQ-065] A Área do Titular encaminha ao Direct para escolher a party, a Second Home e o período. A leitura
de Inventário projeta somente datas elegíveis. O calendário usa entrada inclusiva e saída exclusiva; um dia
indisponível para hospedagem pode ser a saída de um período integralmente elegível. A prévia aplica a faixa
técnica do PRL e a elegibilidade vigentes. A revisão apresenta saldo disponível, Créditos do período, Fee
monetário e o aceite da versão de política, sem PRL em reais.

[TECH-052][TECH-080] A tela de revisão conserva a chave da tentativa na navegação. Recarregar ou abrir o
acompanhamento consulta somente o pagamento persistido do usuário que ainda representa a party, no mesmo período
e Second Home. Se a conexão cair antes do registro do pagamento, a mesma chave permite reabrir a revisão e
aceitar os termos antes de tentar pagar novamente. Pagar e confirmar são atos explícitos pelos contratos E2.
A revisão anterior à cobrança pode ser atualizada. Após a cobrança, a tentativa original continua consultável,
inclusive quando entrar na conciliação.

[REQ-097] Após o commit, o resultado leva ao detalhe na lista de reservas e à Carteira existentes. A Central usa
o outbox para uma notificação da confirmação ao destinatário da reserva. RLS filtra reservas, saldo e notificações
pela representação vigente. Os checkpoints incluem toque, teclado, axe e overflow nas larguras da ADR-0009.
