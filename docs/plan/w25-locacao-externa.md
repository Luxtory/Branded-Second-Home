# W25 — Locação externa

**Status (2026-12-04):** E0 documental revisada pela auditoria C0b (§0). D1–D5 aguardam ratificação do fundador;
**E1 não autorizada**. Nenhuma migration, código funcional, endpoint, capability ou alteração de Production.
**Base:** `main` `492099aaa3f02039b7f98cbc5a62ca4e10bbea4b` (W24 publicada pelo #116; CI `47375905575`), 76 migrations
em Production (última `20261203182031`), capabilities sem linha, invariantes `booking`/`billing`/`credit`/`luxchange`
vazias e nenhuma reserva `rental_external`, tabela/função `rental*` ou settlement (leituras de 2026-12-04, E0 e C0b).
**Rastreabilidade:** [roadmap W25](implementation-waves.md#wave-25--locação-externa), `01` §18, §26, §27 (BR-146,
BR-151, BR-161, BR-164 a BR-171, BR-250 a BR-261, BR-270, BR-352, BR-375, BR-376), `02` REQ-012, REQ-041, REQ-042,
REQ-043, REQ-051, REQ-071, REQ-072, REQ-073, REQ-082, REQ-095 a REQ-097, REQ-101 a REQ-103, PD-009, PD-012, `03`
TECH-001, TECH-021 a TECH-025, TECH-030 a TECH-033, TECH-051, TECH-053, TECH-054, TECH-063, TECH-080, TECH-083, TECH-110
(CONC-6), §13 e §15. Precedentes: ADR-0034 (política), ADR-0035 (settlement), ADR-0036 (cessão integral), ADR-0037
(compromisso efetivo e encerramentos) e os planos [W22](w22-luxchange-request-aceite-recusa.md),
[W23](w23-luxchange-direct.md) e [W24](w24-luxplus.md).

## 0. Auditoria C0b (2026-12-04)

Confronto do E0 (`e066f0b`) com `01`/`02`/`03`, ADR-0034 a ADR-0037 e o código da `main`. O plano não é fonte superior
aos canônicos; onde divergiu, foi corrigido abaixo.

| # | Achado | Evidência | Correção |
| --- | --- | --- | --- |
| A1 | O E0 citou a ADR-0037 como rejeição geral do encerramento síncrono. Ela só o rejeita **nos commands das W12–W20** (alteração retroativa contra a ordem da TECH-053); os commands novos que confirmam sobre capacidade disputada encerram Requests no próprio commit. | ADR-0037, "Alternatives considered" e §3–§4 da decisão do aceite; `create-direct.ts` (`pendingRequests` → `lockRequests` → `rescan` → `insertClosing` → `releaseHold`/`reverseLuxchangeFee`). | `confirm_rental` é command novo: encerra as Requests concorrentes **no mesmo commit** (D5-b). |
| A2 | O E0 aplicou às ofertas o trecho da TECH-024 sobre materializar a inelegibilidade da Request. Para ofertas vale a frase anterior: "Confirmação incompatível **fecha ofertas no mesmo commit**". | `03` TECH-024, 2º parágrafo; `03` l. 809 (o job materializa só Requests). | D5-a explicita a leitura proposta e a alternativa literal; **decisão do fundador** (divergência canônica 1). |
| A3 | O E0 previa "materialização na leitura". | §13 (escrita só por command). | Removido: leitura nunca grava. |
| A4 | O E0 excluiu o avanço temporal "como no Luxplus". O plano W24 (E3) previa o avanço, mas `BOOKING_ADVANCE_CHANNELS` não contém `luxplus`: o job nunca avança reservas Luxplus. O banco já aceita só `advance` nesse canal. | `own-use-lifecycle-ports.ts:27`; `postgres-booking-job-store.ts:29`; `20261203182031_luxplus_integrity.sql` (`booking_luxplus_transition_guard`). | Avanço de `rental_external` entra na W25 (REQ-096). Lacuna do Luxplus registrada como **pré-existente** (§7); não é corrigida aqui. |
| A5 | O E0 adiou a notificação de confirmação. REQ-097 exige notificar a confirmação de reserva e o resultado da Request, e a W24 a entregou pela outbox. | `02` REQ-097; consumidor `booking_luxplus_notification`; `requestClosedEvent`. | Notificação entra na E3 por reuso (§3). |
| A6 | A D1 do E0 tratava o bruto como valor único e ignorava a retenção do canal. A ADR-0034 fixa `money` = bruto pago pelo locatário e `remuneration` = líquido do Titular. | ADR-0034 §1; `assertRentalFunded`. | D1 separa bruto, retenção do canal e valor repassado (§2). |
| A7 | A D2 aceitava rótulo livre de canal: a unicidade da referência externa falharia com grafias diferentes, e o padrão das ações Admin exige base registrada (`authorization_ref`). | `03` TECH-051 (Admin + base registrada); `app.parameter.authorization_ref`. | Código normalizado, referência com formato fechado, unicidade e `authorization_ref` (§2). |

## 1. Escopo recomendado

O Titular autoriza capacidade elegível para locação pelo canal Luxtory. O Admin confirma a locação com base registrada,
e a receita líquida é apurada como obrigação ao Titular (TECH-083). A capacidade **não** entra no Inventário Luxtory
(REQ-041): não há custódia `luxtory`, Créditos nem receita Luxplus.

| Ato | Command (TECH-051) | Efeito |
| --- | --- | --- |
| Ofertar | `authorize_rental` (Titular, Membership elegível) | `rental_offer` aberta; **nenhuma** mudança de custódia, ocupação ou reserva (TECH-024). |
| Retirar | `withdraw_rental_offer` (ofertante, sem Membership) | oferta terminal; nada mais muda (REQ-043). |
| Confirmar | `confirm_rental` (Admin + base registrada) | reserva `rental_external`, ocupações, `rental_contract`, snapshot, settlements e encerramento das Requests concorrentes, tudo no mesmo commit. |

**Capacidade elegível (BR-151, TECH-023).**
- **Owner:** noites `owner` seladas, futuras e sem ocupação. Uma reserva de uso próprio do Owner precisa ser cancelada
  antes (TECH-023).
- **Co-Owner:** uma reserva de uso próprio `confirmed` da própria Ação sobre `use_right/reserved_right`, com todas as
  noites não iniciadas.
  - Na confirmação, a reserva sai por `cession` com liberação `ceded`.
  - A ocupação `rental_external` abre sobre a **mesma** custódia `reserved_right`.
  - O dia segue consumido do Direito de Uso, sem movimento no ledger e sem Créditos (REQ-072).
- **Complemento (PD-012):** a oferta sobre unidade comprometida em complemento não é recusada ("exposição sem
  compromisso"). A confirmação é recusada enquanto o compromisso for efetivo, pelas guardas existentes
  (`luxchange_complement_transition_guard`/`_occupancy_guard`).

**Locatário (REQ-012, BR-261).** Não é `party`, `user`, `holding` nem titular de lote. O `rental_contract` não tem
coluna de party nem dado pessoal (P-6). A ausência de vínculo é a garantia estrutural, provada por teste de esquema e
por invariante.

**Incluídos por reuso (A4, A5):**
- Avanço temporal `confirmed → in_use → completed` da reserva `rental_external`: canal adicionado à lista do job e só
  `advance` permitido, como o banco já faz no Luxplus.
- Notificação de confirmação ao Titular pela outbox.
- Notificações de encerramento das Requests pelo consumidor existente.

**Fora da W25:**
- Cancelamento, no-show e correção de locação confirmada (⛔ P-11).
- Repasse bancário, periodicidade e contestação (`03` §15).
- Integração com plataformas, calendários ou channel managers.
- Dados do locatário e entidade `guest` (⛔ P-6).
- Preço de venda da locação: o `01`/`02` não o definem e a comercialização é da Luxtory (BR-251).
- Comercialização por inadimplência (`use_right/delinquency`, W27), transferência (W28) e testes transversais entre
  todos os pares (W26).
- A correção do avanço Luxplus (§7).

## 2. Decisões que exigem ratificação

### D1 — Economia da locação

**Semântica (fatos declarados pelo Admin a partir do extrato do canal; nada é taxa inventada):**

| Campo | Significado | Regra |
| --- | --- | --- |
| `gross_amount` | total pago pelo locatário ao canal pela estadia | base `money` da política (ADR-0034); `> 0` |
| `channel_retained_amount` | valor retido pelo canal ou operador antes do repasse (comissão e custos do canal); `0` na venda direta | `0 ≤ retido < bruto` |
| repasse (derivado) | `gross_amount − channel_retained_amount`: recurso efetivamente devido à Luxtory pela estadia | `> 0` |

**Cálculo no servidor (TECH-033):**
- comissão Luxtory = `HALF_UP(repasse × rental_commission_rate)`, uma vez;
- `titular_net` = repasse − comissão.

**Settlements:**
- `rental`, sem beneficiário: a comissão;
- `titular_net`, com beneficiário = party ofertante: o líquido.

A soma dos dois é exatamente o repasse, que nunca excede o bruto. Por isso o settlement **nunca supera** o recurso
devido, e `assertRentalFunded` (líquido ≤ bruto) vale por construção.

**Fora do produto e auditável:**
- A retenção do canal fica registrada no `rental_contract`, sem settlement, porque não é obrigação da Luxtory.
- Tributos não são calculados: o `titular_net` é obrigação apurada **antes** de tributos de responsabilidade do
  Titular. Retenção na fonte e repasse ocorrem fora do produto (`03` §15).
- O snapshot grava política, versão da taxa, bruto, retido, repasse, comissão e líquido, e o invariante os recalcula.

**Fundamento:**
- TECH-030 prevê "taxas/comissões de locação" como parâmetro.
- TECH-083 tem uma só categoria Luxtory "locação".
- BR-253/BR-260 listam gestão, comissões, tributos, taxas e custos, sem base nem alíquota.
- BR-352 proíbe inventá-los.

**O fundador ratifica (decisão comercial mínima):**
- (1) bruto e retido como dois valores declarados;
- (2) base da comissão = repasse (alternativa: bruto, com recusa se o líquido ficar negativo);
- (3) uma taxa única por Second Home cobrindo gestão e comissão Luxtory, faixa `[0, 1)`, ausente →
  `ERR_PARAMETER_MISSING`, `0` só se publicado, valor publicado pelo runbook (P-5);
- (4) nenhum tributo deduzido no produto.

**Se a Luxtory precisar reter tributo no produto, a E2 fica em HOLD** até a regra ser definida.

### D2 — Canal e referência externa (P-6)

A confirmação recebe quatro campos, todos obrigatórios:
- `channel`: código normalizado `^[a-z0-9][a-z0-9_-]{1,39}$`;
- `external_reference`: identificador opaco da reserva no canal, `^[A-Za-z0-9._:/#-]{1,120}$`. Sem espaço nem `@`, o
  formato já impede nome e e-mail;
- `authorization_ref`: base registrada, ≤ 255 caracteres, mesmo contrato de `set_parameter`/`publish_policy`, que
  aponta o acordo ou extrato que autoriza o canal;
- o bruto e o retido da D1.

Garantias:
- `UNIQUE (channel, external_reference)` em `rental_contract` impede confirmar duas vezes a mesma reserva externa,
  inclusive com chaves de idempotência diferentes.
- O responsável fica em `operation.actor_user_id` (staff com MFA) e na auditoria.

Sem catálogo e sem integração. A autorização do canal (BR-251/BR-258) é ato da Luxtory, registrado na própria
confirmação Admin pela `authorization_ref`. Um catálogo ou parâmetro de canais seria regra sem fonte no `02`, e a
TECH-030 restringe parâmetros a valores autorizados no `01`/`02`. Só se justificaria se o fundador exigir bloqueio
preventivo de canais.

### D3 — Termos vinculados na oferta (exigência canônica, não preferência)

A oferta vincula a versão vigente da política `rental_external` e a versão de `rental_commission_rate`, exibidas e
aceitas pelo Titular antes de ofertar.

A confirmação exige que **as versões vinculadas sejam as vigentes no instante do banco**. Versão nova com
`effective_from` futuro só invalida a oferta quando entra em vigor. Se a versão mudou, o Titular oferta de novo.

Fundamento: PD-009 manda que a política seja "exibida e aceita … antes da confirmação", "vinculada à operação" e
operada "só com política vigente". Confirmar com outra versão violaria a aceitação, e confirmar com versão expirada
violaria a vigência. É a mesma regra estrita das W23 e W24 (D3).

### D4 — Granularidade

- **Co-Owner:** uma reserva inteira. É tecnicamente necessário: `cession`/`ceded` operam sobre a reserva inteira
  (TECH-023, ADR-0036 §2). Ceder parte exigiria dividir a reserva, com transição nova e mudança nos invariantes da W13,
  sem benefício comprovado para o MVP.
- **Owner:** um período contíguo `[entrada, saída)`; uma noite basta.
- A confirmação é sempre da oferta inteira, e uma noite tem no máximo uma oferta aberta.

**Restrição comercial que o fundador precisa aceitar:** a locação precisa cobrir exatamente o período ofertado. Na
prática, a Luxtory anuncia o bloco exato no canal; para vender um trecho menor, o Owner retira a oferta e oferta de novo.

**Precaução sem custo:** reserva e `rental_contract` têm período próprio. Uma futura confirmação de subperíodo do Owner
fica aditiva, sem migrar dados.

### D5 — Encerramentos (ver §4 para as oito demonstrações)

**D5-a — Ofertas fechadas por atos de outros mecanismos**

São os atos incompatíveis já existentes: uso próprio Owner (W12), cancelamento Co-Owner (W13), depósito (W20), aceite
(W22), transferência e Membership. Proposta:
- Nenhum command das W12–W24 muda.
- O estado exposto da oferta é **derivado**: `closed` desde o commit do fato incompatível, por
  `app.rental_offer_closure_reason(id)`, que considera custódia registrada fechada, ocupação ou transição de reserva
  com instante `≥ offered_at`, Membership fora de `active`, holding encerrada, período iniciado e versões da D3 fora de
  vigência.
  - API, Admin, `confirm_rental` e invariantes leem só o estado derivado, então nenhum leitor vê a oferta aberta depois
    daquele commit.
  - A oferta não carrega Garantia, Fee, pagamento nem custódia, portanto não há recurso cuja liberação dependa de
    gravação.
- O estado `closed` só é **gravado** por um command da própria oferta sob a classe 2: na retirada, ou quando
  `authorize_rental` precisa das noites. A gravação registra motivo e a operação do fato como evidência.
- Leitura literal alternativa (D5-a′): uso próprio, depósito e aceite travariam ofertas na classe 2 e as fechariam
  com o padrão `pending`/`lock`/`rescan` do Direct. É compatível com a ordem da TECH-053, mas altera três commands
  centrais (W12, W20, W22) e suas regressões.
- Rejeitado: gatilho do ato alheio gravando a oferta, que é escrita fora da ordem de travas (ADR-0037 rejeitou o
  mesmo para compromissos).

**D5-b — Requests concorrentes da locação**

`confirm_rental` é command novo e segue o aceite (W22) e o Direct (W23):
- Trava na classe 1 as Requests pendentes com noite solicitada ou complemento ativo no período. Reusa
  `direct_pending_requests`/`direct_rescan`, que são genéricas por Second Home e datas.
- Revarre depois das noites: uma Request fora do conjunto → `40001` e nova tentativa com a mesma chave.
- Encerra cada Request como `cancelled_pre_accept` (ou `expired`) com motivo provado pelo banco.
- Libera a Garantia (classe 7) e reverte o Fee com estorno `pending` (classe 8), no mesmo commit.
- Emite `requestClosedEvent`.
- A completude no COMMIT recusa locação que deixe Request pendente sobre noite locada.
- O job `close_ineligible_request` fica só como rede de segurança para causas alheias, como hoje.

## 3. Reuso real e mudanças necessárias

**Já existe e é reutilizado sem alteração:**
- **Registro e travas:** `authorize_rental`, `withdraw_rental_offer` (autoridade `offerer`) e `confirm_rental` no
  registro fechado; classe 2 `rental_offer` em `LOCK_CLASSES`.
- **Modelo do canal:** canal `rental_external` em `booking` e `date_occupancy`, e o par da TECH-023.
- **Política e settlement:** política `rental_external` (`capacity`, `money`, `remuneration`) com `assertRentalFunded`;
  categorias `rental`/`titular_net` (fechadas desde a W19).
- **Infraestrutura de command:** executor TECH-054, `LockSequence`, idempotência ADR-006, outbox e auditoria;
  `requireEligibleMembership`, `lockRepresentation` e trava de reserva.
- **Cessão e complemento:** `cession` + `ceded` (W20); guardas do complemento PD-012.
- **Encerramento de Request:** `luxchange_request_closure_reason`, `direct_pending_requests`/`direct_rescan`,
  `insertClosing`, `releaseHold`, `reverseLuxchangeFee`, `requestClosedEvent` e consumidores de notificação.
- **Economia e parâmetros:** `set_parameter`, `resolveEconomicTerms`, snapshot e `money.ts`.
- **Jornada:** job `advance_booking_states`, consumidor de notificação W24, `lx-app-*`.

**Novo, mínimo:**

| Camada | Mudança |
| --- | --- |
| Banco (E1, migration 77) | K9 `rental_external` no CHECK de `capability_activation` (sem linha); `rental_offer` (party, holding, Ação, Second Home, período, `booking_id` no Co-Owner, versões da D3, estado gravado `open → withdrawn \| closed \| confirmed`, `offered_at`); `rental_offer_night` (noite, custódia registrada, índice único parcial de oferta aberta por noite); `rental_offer_transition` só-inserção (motivo e evidência); `app.rental_offer_closure_reason` e visão de estado derivado; regras de escrita por command; RLS de leitura do Titular; ramos em `booking_invariant_breaches`. |
| Banco (E2, migration 78) | `rental_contract` 1:1 com a reserva (canal, referência, `authorization_ref`, bruto, retido, sem party; `UNIQUE (channel, external_reference)`). Ramos de `confirm_rental` em `booking_open`, `date_occupancy_open`, `cession`/`ceded`, escritores de snapshot, guard de `operation` e `settlement_write`. Inclusão de `confirm_rental` nas listas de origem do encerramento pré-aceite (transição de fechamento, liberação de Garantia, reversão do Fee e estorno), como a W23 fez com `create_direct`. Chave `rental_commission_rate`. Transição `rental_external` só `advance`. Completude diferida no COMMIT; invariantes. |
| Aplicação | `booking/application`: `authorize-rental.ts`, `withdraw-rental-offer.ts`, `confirm-rental.ts` e leitura; `rental_external` em `BOOKING_ADVANCE_CHANNELS`. `luxchange` exporta uma função pública **nova** de encerramento por período que compõe as peças existentes; o Direct não é alterado. Billing e Pricing pelas interfaces públicas. |
| Contratos | OpenAPI antes dos handlers: `POST /v1/rental-offers`, `POST /v1/rental-offers/{id}/withdraw`, `POST /v1/admin/rental-offers/{id}/confirm`, `GET /v1/rental-offers`, `GET /v1/admin/rental-offers`. AsyncAPI: `booking.rental_confirmed`. |
| Docs | spec `booking` §13, `billing` §4.4, `pricing` (chave), STRIDE `booking`, CHANGELOG e runbook na E4. |

## 4. Protocolos e concorrência

**Protocolos (TECH-054):**
- **`authorize_rental`:**
  1. K9; ofertas abertas das noites, travadas na classe 2 em ordem de id;
  2. Membership `FOR SHARE` (3); representação; Ação (4, Co-Owner); noites (5); reserva (Co-Owner);
  3. política e parâmetro;
  4. revarredura das ofertas (oferta nova fora do conjunto → `40001`);
  5. grava `closed` nas não efetivas e recusa se alguma ainda é efetiva;
  6. oferta e noites com custódia registrada; auditoria; outbox.
- **`withdraw_rental_offer`:** oferta (2) → delegação vigente da party ofertante → `withdrawn` se efetiva, ou `closed`
  com o motivo provado. Terminal repetido é replay idempotente.
- **`confirm_rental`:**
  1. K9; papel Admin e base (D2); Requests do período (1); oferta (2); Membership do ofertante `FOR SHARE` (3);
     Ação (4); noites (5);
  2. revarredura das Requests; reserva Co-Owner; versões da D3;
  3. revalidação integral: oferta efetiva, custódias registradas ativas, noites livres, período não iniciado;
  4. custódias (6); `cession` + `ceded` (Co-Owner); reserva `rental_external` e ocupações; `rental_contract`;
     snapshot; settlements;
  5. encerramento das Requests: transição, Garantia (7), Fee e estorno (8);
  6. oferta `confirmed`; auditoria; `COMMIT`; outbox (estorno ao PSP depois do commit, TECH-080).

**As oito demonstrações da D5:**

| # | Pergunta | Resposta |
| --- | --- | --- |
| 1 | Quando a oferta deixa de ser efetiva | No COMMIT do fato incompatível. O predicado usa o relógio do banco e o histórico só-inserção, sem janela. |
| 2 | Quando é materialmente encerrada | Estado exposto `closed` desde esse commit (D5-a); estado gravado só pelo próximo command da própria oferta. **Não** é gravação no commit alheio: leitura a ratificar (divergência 1). Se pela própria locação: `confirmed` no mesmo commit. |
| 3 | Quando uma Request concorrente deixa de poder ser aceita | Locação primeiro: a Request é encerrada no commit da locação. Mesmo fora da varredura, o aceite revalida `closure_reason` sobre a ocupação `≥ sent_at` e recusa. Aceite primeiro: custódia cedida, e a confirmação recusa. |
| 4 | Quando a Garantia é liberada | No mesmo commit da locação (D5-b). Causas alheias seguem no job, sem mudança. |
| 5 | Quando o Fee é revertido e o estorno solicitado | Reversão e estorno `pending` no mesmo commit; a chamada ao PSP sai depois do COMMIT pela outbox (fake até a P-2). |
| 6 | Se o job atrasar ou falhar | A oferta não depende de job. Request encerrada pela locação também não. Atraso afeta só estornos ao PSP (reprocessados) e encerramentos por causas alheias, com o mesmo comportamento atual, sem aceite indevido. |
| 7 | Corridas nas duas ordens | Tabela abaixo. |
| 8 | Duplicação, deadlock, contradição | **Duplicação:** idempotência, `booking_one_per_operation`, `UNIQUE (channel, external_reference)`, `UNIQUE (operation_id, kind, beneficiary)` e um estado terminal por oferta. **Deadlock:** todos os caminhos seguem a ordem total 1→8 da `LockSequence` e nenhum gatilho grava objeto das classes 1–2 de outro command. **Contradição:** estado derivado; completude diferida (`confirmed` ⇔ reserva, contrato, snapshot, settlements e encerramentos da mesma operação); nenhuma Request pendente sobre noite locada no COMMIT. |

| Corrida | Locação vence | Ato concorrente vence |
| --- | --- | --- |
| × aceite (detentor = ofertante) | Request encerrada; aceite → `ERR_STATE_TRANSITION` | custódia cedida; confirmação → `ERR_CAPACITY_UNAVAILABLE` |
| × envio de Request nova | após a trava das noites o gatilho espera e depois recusa; antes dela → `40001` e nova tentativa que a encerra | — |
| × uso próprio Owner / depósito | ocupação ativa recusa o ato | ocupação ou custódia fechada; oferta `closed` derivada |
| × cancelamento Co-Owner | `cession` já gravada; cancelamento recusado | reserva cancelada; confirmação recusa |
| × retirada | `confirmed`; retirada → `ERR_STATE_TRANSITION` | `withdrawn`; confirmação recusa |
| × confirmação (repetida ou outra chave) | idempotência, classe 2 e unicidade da referência | — |
| × complemento efetivo / não efetivo | — / Request encerrada pela locação | guarda recusa a confirmação |
| × `close_ineligible_request` | ambos na classe 1; o segundo encontra estado terminal | idem |
| × suspensão de Membership | locação preservada (REQ-050) | `FOR SHARE` → recusa |
| × nova política ou taxa vigente | travas de publicação | D3 → recusa, sem recálculo de preço |
| oferta × oferta (mesmas noites) | classe 2 + índice único | o perdedor → `ERR_CAPACITY_UNAVAILABLE` |

**Unicidade econômica (REQ-073; prova local, transversal na W26):**
- O dia locado não origina Crédito.
- Depositar dia locado é impossível (ocupação ativa), e locar dia depositado também (custódia fechada).
- Luxplus e Direct só alcançam custódia `luxtory`, disjunta da capacidade ofertada.

## 5. Etapas e checkpoints

| Etapa | Objetivo | Testes indispensáveis | GO / HOLD |
| --- | --- | --- | --- |
| **E1 — Oferta** | Migration 77, `authorize_rental`, `withdraw_rental_offer`, leitura, OpenAPI da oferta. | `rental-offer.db.test.ts` com `luxtory_app` e sessões concorrentes: elegibilidade Owner/Co-Owner; complemento não recusa a oferta; cada motivo do predicado com instante `≥ offered_at`; estado derivado `closed` no commit de uso próprio, depósito, aceite e cancelamento **sem nenhuma alteração** nesses commands; oferta não altera custódia, ocupação, reserva ou ledger; oferta × oferta; retirada × retirada; K9 fechada → nada gravado; nenhuma escrita em leitura. Regressão focal W12, W13, W20–W24; `db:check` 77 up → down → up. | **GO** com oferta sem efeito sobre capacidade e ato incompatível nunca recusado. **HOLD** se algum command existente precisar mudar ou se o fundador escolher D5-a′. |
| **E2 — Confirmação e economia** | Migration 78, `confirm_rental`, D1, D2, avanço, AsyncAPI, STRIDE. | `rental-confirm.db.test.ts`: efeito parcial impossível (antecipação da constraint, snapshot de outra transação); D1 (repasse, `HALF_UP`, soma = repasse ≤ bruto, taxa ausente/`0`/`≥ 1`, retido ≥ bruto); D2 (formato, unicidade com chaves diferentes); D3 (versão trocada e versão futura); corridas do §4 nas duas ordens; Request concorrente encerrada no commit com Garantia liberada, Fee revertido e estorno `pending`; `40001` da revarredura; completude recusa Request pendente; REQ-072; REQ-012; só `advance` em `rental_external`. Regressão: Request, Direct, Luxplus, Billing W19, cessão W20. | **GO** com um desfecho por oferta e nenhuma Request pendente ou aceitável sobre noite locada. **HOLD** sem D1/D2 ratificados. |
| **E3 — Telas e notificações** | Titular: ofertar (calendário Owner; detalhe da reserva Co-Owner), revisão da política e da taxa, estado derivado e retirada. Admin: ofertas efetivas e confirmação. Consumidor de notificação de `booking.rental_confirmed`; terminologia do `02` (REQ-100, REQ-101). | E2E focal: oferta, retirada, confirmação, isolamento entre parties; axe 390/1440 px, sem overflow 320–1920 px, toque a 390 px; notificação só após o commit. | **GO** com economia só no servidor. **HOLD** com dado de outra party ou valor calculado no cliente. |
| **E4 — Evidência** | `npm run verify`, `npm run test:e2e`, `npm run trace -- --expect REQ-012,REQ-041,REQ-042,REQ-043,REQ-071,REQ-072`; CHANGELOG, runbook, PR draft. | Prova com K9 sem linha. | **GO técnico** com CI verde no SHA exato. Publicação só com instrução própria. |

**Migration e reversão (planejadas).**
- Duas migrations aditivas e reversíveis (77 e 78), sem tocar migrations aplicadas.
- Cada função redefinida carrega o corpo anterior mais o ramo novo, e o `down` restaura o corpo anterior exato.
- Não há dado a migrar (K9 fechada).
- `db:check` em cada etapa; Production só recebe as migrations pelo `migrate` da CI após merge autorizado.

## 6. Fronteiras

- **W26:** todos os pares de mecanismos (REQ-073), REQ-102 e REQ-103.
- **W27:** `use_right/delinquency` já é par válido no banco, mas a W25 recusa essa origem.
- **W28:** holding encerrada torna a oferta `closed` (D5-a); a transferência não é implementada aqui.
- **P-11:** locação confirmada sem cancelamento, no-show ou correção; política vinculada para quando o command existir.
- **P-2:** a locação não usa PSP para o locatário; só os estornos de Fee das Requests encerradas usam o adapter.

## 7. Riscos residuais

- **Obrigação apurada antes do recebimento:** o canal repassa depois da estadia. Cancelamento no canal sem a P-11 deixa
  `titular_net` sem correção no software. A ativação de K9 em Production deve aguardar a P-11 ou um procedimento
  operacional aprovado.
- **Valores declarados pelo Admin:** mitigados por base registrada, unicidade da referência, MFA, auditoria,
  conferência no runbook e cálculo só no servidor.
- **D1 incompleta:** retenção tributária no produto, se exigida, bloqueia a E2.
- **Leitura da TECH-024 (D5-a):** se o fundador exigir gravação no commit alheio, a E1 é replanejada para D5-a′, com
  W12, W20 e W22 alterados e regressões ampliadas.
- **Migrations sobre funções centrais e listas de encerramento:** mitigação por regressões focais W12–W24.
- **Lacuna pré-existente da W24:** reservas `luxplus` não avançam no tempo (A4). Correção de uma linha mais teste
  focal; requer autorização própria e não entra na W25 por padrão.

## 8. Referências da Luxtory2.0 (`c9f9a20`)

Nada transacional é aproveitável: a locação lá é só o canal declarativo `airbnb_operado` em `disponibilidade` (janela
`daterange`, sem custódia, sem lastro, vocabulário vedado pelo REQ-100). Aproveitável apenas como cuidado de
comunicação: o guardrail de copy que restringe menção a plataformas de terceiros (`src/content/marca/guardrails.ts`).

## 9. Prioridade para o MVP

A W25 é pré-requisito da W26 (fechamento do R3) e é o único mecanismo do Club sem PSP para o pagador. A operação ainda
depende de D1, da política `rental_external` publicada (P-4), da taxa publicada (P-5) e, para ativação segura, da P-11.

- **Adiáveis:** filtros do Admin, entidade `guest`, subperíodo do Owner.
- **Não adiáveis:** estado derivado da oferta, encerramento síncrono das Requests, cessão Co-Owner com dia consumido,
  unicidade da referência externa e soma dos settlements igual ao repasse.

## 10. Decisão de entrada

- **Ratificação:** GO para submeter D1–D5 revisadas ao fundador. Divergência canônica a decidir: a leitura da TECH-024
  para ofertas (D5-a, recomendada) ou a leitura literal (D5-a′).
- **E1:** GO técnico condicionado à ratificação de D3, D4 e D5-a e à autorização expressa. Com D5-a′, HOLD para
  replanejamento.
- **E2:** HOLD até D1 (os quatro itens) e D2 ratificados.
- **E3/E4:** dependem dos checkpoints anteriores.
