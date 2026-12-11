# W27 — Inadimplência (R4) · plano C0

> **Status:** C0b documental (2026-12-10) — **R1–R4 ratificadas pelo fundador; §13 prevalece** sobre o §12, o §12
> sobre o §11 (pontos do §12.1) e o §11 sobre os itens marcados "(revisto no §11)". `03` v3.22 preparado no worktree,
> vigente com o merge da E0b. Opção A autorizada e aplicada (§13.7): só o registro inerte de `register_debt_payment`
> e a contagem do teste; nenhuma migration, handler, rota ou contrato. **E1 não autorizada.** Merge, deploy, escrita em
> Production e ativação de capability exigem autorização expressa do fundador.
>
> Base: `main` = `cbbeb96` (#119). Production verificada só em leitura em 2026-12-10: Supabase 78 migrations
> (última `20261205175833`, md5 `fc51dd83…`), `capability_activation` 0, `settlement` 0, `booking` 0, custódia
> `delinquency` 0; Vercel `dpl_EYhh694ifAmTsWb2qPsoe871c9JA` READY em `cbbeb96`; CI `48397599151` 7/7.
>
> Canônicos: `01` v10.9 (BR-290 a BR-298), `02` v4.7 (REQ-090; REQ-097, REQ-098 complementares), `03` v3.21
> (TECH-022, TECH-023, TECH-024, TECH-050, TECH-051, TECH-053/054, TECH-056, TECH-062, TECH-083, TECH-090,
> TECH-110, §13, §15).

## 1. Diagnóstico da infraestrutura existente

### 1.1. O que já existe para a W27 (desde W0/W10, sem uso)

| Peça | Onde | Estado |
|---|---|---|
| `date_custody.basis = 'delinquency'` e transição `spe_pool → use_right/delinquency` | `20261029193227` (`custody_transition_valid`) | aceita pelo gatilho; nenhum command a abre |
| Sem saída de `use_right/delinquency` (P-13) | mesma função; teste `tests/migrations/inventory.db.test.ts:268` | recusada por desenho |
| Par TECH-023 `rental_external` × `use_right/delinquency` | `20261029193230` (`occupancy_pair_valid`) | aceito; "o resto pertence à W27" |
| Commands `register_debt`, `apply_delinquency_restriction`, `authorize_delinquency_commercialization` | `platform/application/commands/registry.ts:84-86` | registrados (Admin), sem handler |
| Job `close_delinquency_authorization` | `platform/application/jobs/names.ts` | nome registrado, sem handler nem cron |
| `ERR_DELINQUENCY_RESTRICTED` (422) | `platform/domain/errors.ts`, i18n, `openapi.yaml` | código e mensagem prontos |
| Leitura Admin "Direito de Uso (inadimplência)" | `booking/presentation/own-use-admin-read.ts` | rótulo pronto |
| `settlement` com naturezas do TECH-083 (`administration_fee`, `membership`, `property_services`, `second_home_expenses`, `titular_net`, `rental`…) | `20261123032330` | reutilizável sem natureza nova |
| SPE como `party` (`app.spe.party_id`) | `20261025054013` | permite beneficiário SPE |

### 1.2. Mecanismos aprovados que a W27 reutiliza

- **Executor TECH-054** (`platform/application/commands/executor.ts`): autoriza → idempotência → transação → travas →
  revalidação → auditoria → outbox. O portão de Membership (`MembershipGate.ineligible(tx, keys, spec)`) já recebe o
  `spec` do command — ponto único, no domínio, para acrescentar a restrição por mecanismo (TECH-050).
- **`confirm_rental` (W25)**: reserva `rental_external`, `rental_contract` (canal, referência externa única, bruto e
  retido, sem dado do locatário), snapshot (política `rental_external` + `rental_commission_rate`), apuração
  `rental_settlement_amounts` (repasse = bruto − retido; comissão HALF_UP; líquido) e conferência de completude no
  COMMIT (`assert_rental_complete`).
- **Predicados monotônicos de encerramento** (TECH-024): `luxchange_request_closure_reason` (W21) e
  `rental_offer_closure_reason` (W25) — definidos uma única vez, nunca redefinidos; leem fatos só-inserção com instante
  `≥ sent_at/offered_at`.
- **`use_right_ledger`** (W10–W13): `consume` vinculado hoje só à reserva de uso próprio
  (`booking_consumption_binding`), bucket e exercício da própria noite (INV-4/INV-5).
- **Validação de uso próprio Co-Owner** (`booking/application/create-own-use-booking.ts`): janela da Ação (TECH-042),
  permanência 1–14 (TECH-045), adjacência, buckets, noite selada.
- **Autoridade Admin** com trava compartilhada (`lock_own_use_admin_authority`), auditoria, outbox e consumidores de
  notificação (W13/W25), capabilities K1–K9 fechadas em Production.

### 1.3. Luxtory2.0 (`c9f9a20`)

Só um booleano `coproprietarios.adimplente DEFAULT true` que bloqueia automaticamente reservas, Luxchange e check-in
(`20260224110000_fase_1b_adimplencia_bloqueios.sql`, `rebuild_direito_uso`, `rebuild_luxchange`), com limites por
`COALESCE(..., 14)`. **Rejeitado**: bloqueio automático (contraria BR-290/TECH-062), segunda fonte mutável sem débito
nem base, default presumido (TECH-001) e bloqueio de check-in de reserva confirmada (contraria REQ-090). Não há
comercialização por inadimplência. Aproveita-se apenas a confirmação de que a recusa pertence ao guard de cada
mecanismo, com causa clara (REQ-098).

## 2. Lacunas reais para atender o REQ-090

| # | Lacuna | Natureza |
|---|---|---|
| G1 | Não há modelo de débito, restrição nem autorização (o `03` só nomeia commands) | implementação (W27) |
| G2 | **Quitação fora da comercialização** (pagamento direto do Co-Owner) e correção de débito registrado por erro não têm command na tabela fechada do TECH-051 | **normativa** → D1 |
| G3 | P-13: `use_right/delinquency` não tem saída na TECH-022 | **normativa**; neutralizada pela D2 |
| G4 | Restrição precisa entrar no portão de elegibilidade (domínio) e nos dois predicados TECH-024 (Request e oferta de locação) | implementação |
| G5 | `confirm_rental` não abre custódia nem consome Direito de Uso (W25: "nunca `delinquency`"); `consume` só aceita uso próprio | implementação (ramo novo) |
| G6 | Apuração de dívida → custos → excedente inexiste; `rental_contract.offer_id` é obrigatório | implementação |
| G7 | Job `close_delinquency_authorization`, notificações de suspensão/regularização (REQ-097), API e telas Admin | implementação |

## 3. Decisões já resolvidas pelos canônicos (não submetidas)

| # | Regra | Fonte |
|---|---|---|
| R1 | Débito sozinho não bloqueia nada; restrição nunca é automática; exige ato Admin + base registrada | BR-290, REQ-090, TECH-062, TECH-051 |
| R2 | Restrição só afeta **novas** ações; reservas confirmadas, rotação, Direito de Uso, Créditos e compromissos confirmados permanecem | TECH-050, TECH-062, §13 |
| R3 | Comercialização só para **Co-Owner** (Owner pode ser restringido, nunca comercializado) | BR-291 (§29.1), TECH-022 |
| R4 | Comercialização exige autorização expressa nos instrumentos **e** débito vencido e exigível relacionado à Second Home perante SPE ou Luxtory | BR-291, BR-292 |
| R5 | Só noites do **exercício atual** (ano civil local da noite, TECH-040), dentro do saldo remanescente e dos buckets, sem tocar reservas confirmadas, apenas o necessário à dívida | BR-293, BR-298, TECH-026, TECH-062 |
| R6 | Custódia `use_right/delinquency`, ocupação `rental_external`; sem Crédito, sem Inventário Luxtory, sem quarta origem | BR-294, TECH-023, TECH-062 |
| R7 | Receita líquida quita primeiro débito e custos; excedente é do Co-Owner (`titular_net`) | BR-295, BR-296, TECH-062 |
| R8 | Quitação encerra autorização e restrição daquele débito | BR-297, TECH-062 |
| R9 | Restrição que torna solicitante ou detentor inelegível encerra Requests pendentes; oferta de locação do restringido deixa de ser efetiva | TECH-024 (v3.21), TECH-050 |
| R10 | Sem autorização independente (quatro olhos): o TECH-051 a exige só para no-show, recuperação, exceção e invalidação | TECH-051 |
| R11 | Notificar suspensão e regularização, via outbox, sem efeito próprio | REQ-097, TECH-091 |
| R12 | Job só materializa; validade decidida por predicado e relógio do banco | TECH-090, §13 |
| R13 | Settlement é obrigação apurada; repasse bancário e emissão de cobrança fora de escopo | TECH-083, `03` §15 |

## 4. Decisões que exigem o fundador

Cada item traz alternativas, risco e recomendação. **D1 bloqueia a E1**; D2–D9 são ratificações de interpretação.

**D1 — Quitação fora da comercialização e correção (G2). Bloqueante; exige `03` v3.22.** (revisto no §11)
O REQ-090 manda restabelecer o acesso quando o débito é quitado, mas a tabela fechada do TECH-051 só tem
`register_debt`. O caso comum (Co-Owner paga diretamente) não tem command.
- (a) **Recomendado:** esclarecer no `03` (TECH-051/TECH-062) que `register_debt` registra os fatos do débito —
  constituição, pagamento recebido fora da plataforma e correção compensatória de registro indevido — sempre
  append-only, com base registrada. Nenhum nome novo na tabela; um único command Admin.
- (b) Acrescentar `register_debt_payment` à tabela fechada. Mais explícito, mais uma superfície.
- (c) Só a comercialização amortiza. **Rejeitada:** deixaria o restringido sem saída pelo pagamento direto.

**D2 — Momento de "reservar" a capacidade (P-13).**
- (a) **Recomendado:** a autorização não altera custódia (como a oferta, TECH-024); a custódia
  `spe_pool → use_right/delinquency`, o `consume` e a ocupação `rental_external` nascem juntos, no `confirm_rental`.
  Nenhuma noite fica retida sem venda, então a W27 **não precisa** da saída que falta (P-13). A única saída residual
  seria cancelar uma locação confirmada — já inexistente para toda locação (P-11).
- (b) Abrir a custódia na autorização. **Rejeitada:** noites não vendidas ou quitação antecipada ficariam presas sem
  saída canônica (exigiria D7 / nova TECH-022).

**D3 — Regras de disponibilidade das noites vendidas.** (revisto no §11) BR-293 fala em "capacidade disponível correspondente ao saldo
remanescente do Direito de Uso", mas não diz se valem janela e permanência.
- (a) **Recomendado:** as mesmas condições que uma reserva de uso próprio do devedor teria no instante da confirmação
  (janela aberta da Ação, TECH-042; 1–14 noites, TECH-045; adjacência; buckets; noite selada e futura). A Luxtory nunca
  toma do `spe_pool` capacidade que o próprio Co-Owner não poderia tomar — protege a rotação dos demais.
- (b) Só saldo, bucket e disponibilidade. Risco: tomar noites antes da janela de outros Co-Owners (efeito sobre terceiros
  não previsto).

**D4 — Alcance da restrição.** (revisto no §11) "Conforme instrumentos aplicáveis" (BR-290).
- **Recomendado:** a restrição recai sobre a party devedora, com escopos escolhidos pelo Admin e cada um amparado no
  instrumento registrado: `own_use` (novas reservas de uso próprio nas holdings da Second Home do débito) e `club`
  (`deposit_capacity`, `send_request`, `accept_request`, `create_direct`, `buy_luxplus`, `authorize_rental`, em toda a
  party, porque o Membership é da party). Nunca bloqueia cancelar, retirar, recusar, declarar convidado em reserva
  existente nem ler.

**D5 — Momento da amortização.** (revisto no §11)
- (a) **Recomendado:** na confirmação da venda, como obrigação apurada (o mesmo critério do `titular_net` da W25; o
  sistema não acompanha caixa, `03` §15). Risco: canal que não repassa — tratado por novo `register_debt` (D1-a).
- (b) Só ao registrar o recebimento. Exige evento de caixa que o `02` não define.

**D6 — "Custos aplicáveis" (BR-295).** (revisto no §11)
- **Recomendado:** as mesmas deduções publicadas do canal da W25 (retido pelo canal + `rental_commission_rate` do
  snapshot); nenhum parâmetro novo. Custo adicional (cobrança, honorários) só existe se registrado como débito via
  `register_debt`. Sem valor publicado → `ERR_PARAMETER_MISSING` (TECH-001).

**D7 — Granularidade e naturezas do débito.** (revisto no §11)
- **Recomendado:** uma restrição e uma autorização referenciam **um** débito (sem regra inventada de imputação entre
  credores). Naturezas fechadas, mapeadas às categorias de settlement existentes e ao credor da BR-292:
  `administration_fee`, `membership`, `property_services` → Luxtory (beneficiário nulo, regra atual do settlement);
  `second_home_expenses` → SPE da Second Home (`spe.party_id`). Outras naturezas só por decisão nova.

**D8 — Prova de "vencido e exigível" e do instrumento.** (revisto no §11)
- **Recomendado:** vencido = `due_date` anterior à data local da Second Home pelo relógio do banco; exigível e
  autorização contratual = atestação do Admin com referência estruturada não pessoal (tipo societário/contratual,
  identificador, cláusula), gravada na operação e no `audit_log`. Sem upload de documento, sem prazo de carência, sem
  autorização independente (R10). Nenhum fixture ou default cria autorização: em Production, sem registro, nada ocorre.

**D9 — Superfícies do Titular.** (revisto no §11)
- **Recomendado:** só as notificações do REQ-097 (suspensão, regularização) e a causa da recusa (REQ-098). Sem tela de
  débitos do Titular e sem notificação por venda (não listada no REQ-097).

## 5. Arquitetura mínima proposta

### 5.1. Persistência (3 tabelas de domínio + 1 ledger; tudo só-inserção, exceto o estado gravado) (revisto no §11)

- `debt` — `id, operation_id, party_id, holding_id, stake_id (nulo no Owner), second_home_id, nature, creditor_party_id
  (nulo = Luxtory), amount_minor bigint, currency 'BRL', due_date, document_ref, registered_at`. Imutável.
- `debt_entry` — ledger append-only `constitution · amortization · payment · correction`, com `seq` e
  `UNIQUE(debt_id, seq)`, `outstanding_after_minor ≥ 0` conferido no banco; `amortization` aponta o `settlement`.
  A unicidade da sequência serializa movimentos concorrentes sem nova classe de trava (ADR-005: travas + constraints;
  conflito → retry com a mesma `Idempotency-Key`).
- `delinquency_restriction` — `id, operation_id, debt_id, party_id, scopes text[] ⊂ {own_use, club}, instrument_ref,
  applied_at, recorded_state, lifted_at, lift_reason, lifted_by_operation`.
- `delinquency_authorization` — `id, operation_id, debt_id, stake_id, second_home_id, exercise_year, instrument_ref,
  authorized_at, recorded_state, closed_at, closure_reason ∈ {debt_settled, exercise_ended}, closed_by_operation`.

Estado efetivo por predicado (padrão W21/W25): restrição e autorização valem enquanto não encerradas **e** saldo do
débito > 0; a autorização também só no exercício gravado. O encerramento é gravado no mesmo commit da quitação; o job
só materializa o fim do exercício.

**Rejeitado:** reusar `rental_offer` como âncora da venda. Ele carrega ofertante Titular, Membership elegível, política
aceita pelo Titular e custódia `owner`/`reserved_right`; ramificá-lo mexeria em seis funções da W25 sem ganho.
**Rejeitado:** motor genérico de cobrança, tabela de parcelas, juros/multa, job de varredura de vencidos.

### 5.2. Commands (revisto no §11)

| Command | Autoridade | Efeito | Recusas principais |
|---|---|---|---|
| `register_debt` | Admin + base | `constitution`; com D1-a também `payment` e `correction`; a entrada que zera o saldo encerra no mesmo commit restrições e autorizações do débito e emite `delinquency.regularized` | `ERR_PERMISSION`, `ERR_STATE_TRANSITION`, valor/moeda inválidos |
| `apply_delinquency_restriction` | Admin + base (instrumento) | restrição com escopos; emite `delinquency.restricted` | débito sem saldo ou não vencido → `ERR_STATE_TRANSITION`; sem instrumento → `ERR_PERMISSION` |
| `authorize_delinquency_commercialization` | Admin + base (instrumento) | autorização para a Ação Co-Owner do débito, no exercício atual; **não** altera custódia | Owner, débito não vencido/sem saldo, exercício ≠ atual → `ERR_STATE_TRANSITION`/`ERR_CAPACITY_UNAVAILABLE` |
| `confirm_rental` (ramo novo) | Admin + base | com `delinquency_authorization_id` em vez de `offer_id`: custódia `spe_pool → use_right/delinquency`, `consume` do bucket, reserva `rental_external`, `rental_contract`, snapshot, settlements, `amortization` | autorização não efetiva; noite fora do exercício; regras D3 (`ERR_WINDOW_NOT_OPEN`, `ERR_STAY_LENGTH`, `ERR_USE_RIGHT_BALANCE`, `ERR_BOOKING_CONFLICT`, `ERR_CAPACITY_UNAVAILABLE`); débito já quitado |
| job `close_delinquency_authorization` | sistema | materializa `exercise_ended` e qualquer encerramento já provado; idempotente | — |

Guard (domínio, ponto único no executor): para commands do escopo, restrição efetiva da party agente →
`ERR_DELINQUENCY_RESTRICTED` (D4). No banco: os dois predicados TECH-024 ganham o fato `delinquency_restriction` com
`applied_at ≥ sent_at/offered_at` e escopo `club` (motivo `requester_membership`/`holder_membership`/`membership`,
nova evidência `delinquency_restriction`), mantendo ordem fixa e monotonicidade.

### 5.3. Apuração da venda (D5, D6, D7) (revisto no §11)

`remessa = bruto − retido` · `comissão = HALF_UP(remessa × taxa do snapshot)` (função da W25, reusada) ·
`líquido = remessa − comissão` · `amortização = min(líquido, saldo do débito)` → settlement da natureza do débito,
beneficiário = credor · `excedente = líquido − amortização` → `titular_net` do Co-Owner (se ≥ 1) · comissão →
`rental` (se ≥ 1). Soma dos settlements = remessa. Se a amortização zera o débito: `delinquency_authorization` e
`delinquency_restriction` do débito encerradas no mesmo commit e `delinquency.regularized` no outbox. Nenhum
`credit_lot`, `credit_entry`, `fee_charge` nem custódia `luxtory/*` na operação (conferido no COMMIT).

### 5.4. Travas e concorrência (TECH-053, sem classe nova) (revisto no §11)

- `apply_delinquency_restriction`: Membership da party (3, `FOR UPDATE` quando existir) e Ações da party na Second
  Home (4) — serializa contra todo command `club` (que toma 3 `FOR SHARE`) e contra o uso próprio Co-Owner (4). Owner
  sem Ação: ação concorrente iniciada antes do commit da restrição é anterior a ela (R2); documentado e testado.
- `confirm_rental` delinquência: Ação devedora (4) → noites (5) → balances/custódias (6) em ordem; a sequência do
  `debt_entry` impede amortização dupla concorrente.
- `register_debt` (pagamento/correção): Ação (4) quando Co-Owner; sequência do ledger em todos os casos.

### 5.5. Capability, API e telas

- K10 `delinquency` (sem linha em Production): fecha `register_debt`, restrição, autorização e o ramo do
  `confirm_rental`; rotas Admin respondem 503 com K10 fechada (lição da W25/E4).
- OpenAPI antes do handler: `POST /v1/admin/debts`, `POST /v1/admin/debts/{id}/entries` (D1-a),
  `POST /v1/admin/debts/{id}/restrictions`, `POST /v1/admin/debts/{id}/commercialization-authorizations` e o corpo
  alternativo de `POST /v1/admin/rental-offers/{id}/confirm` → preferir rota própria
  `POST /v1/admin/delinquency-authorizations/{id}/confirm-rental` que chama o mesmo command.
- Telas Admin (`lx-app-*`, mobile-first, ADR-0009): lista/detalhe do débito com as ações acima e a confirmação de venda
  reaproveitando o formulário da W25. Titular: só notificações e mensagens de recusa (D9).

## 6. Etapas e checkpoints

| Etapa | Conteúdo | Saída |
|---|---|---|
| **E0** (esta) | diagnóstico, decisões, plano; roadmap W26 ✅ e W27 🔄 | **C0** |
| **E0b** | após D1–D9: `03` v3.22 (D1, emitido pelo fundador), ADR-0038 (modelo de débito, D2, D5–D7), specs `billing` e `booking` (§ W27), STRIDE `payments`/`booking`, OpenAPI | C0b |
| **E1** | migration 79: `debt`, `debt_entry`, `delinquency_restriction`, K10, guard, predicados W21/W25 redefinidos (corpo literal + ramo; `down` literal); commands `register_debt`, `apply_delinquency_restriction`; API; testes db | C1 |
| **E2** | migration 80: `delinquency_authorization`, ramo do `confirm_rental` (`booking_open`, `date_occupancy_open`, `use_right_ledger` consume, `rental_contract` com âncora XOR, `settlement_write`, completude, `booking_invariant_breaches`); command de autorização; job + cron diário; testes db e concorrência | C2 |
| **E3** | telas Admin, consumidores `delinquency.restricted`/`delinquency.regularized`, E2E 390/1440 | C3 |
| **E4** | auditoria final, `verify`, E2E completo, `trace --expect REQ-090`, reversão 79/80 provada, runbook de publicação fechada | C4 |

Sequencial; sem subagentes paralelos (mesmas funções e migrations).

## 7. Matriz de testes e critérios de aceite (revisto no §11)

PostgreSQL real salvo indicação. Cada teste cita os IDs.

| ID | Caso | Camada |
|---|---|---|
| T90-1 | `[REQ-090][TECH-062]` débito registrado sem restrição: reserva, depósito, Request, Direct, Luxplus e oferta seguem permitidos | db |
| T90-2 | `[REQ-090]` restrição `own_use` recusa nova reserva com `ERR_DELINQUENCY_RESTRICTED`; `club` recusa os seis commands; cancelar, retirar, recusar seguem | db + unit |
| T90-3 | `[REQ-090][TECH-110]` reservas confirmadas, ocupações, `use_right_ledger`, rotação e Créditos idênticos antes/depois da restrição e da venda | db |
| T90-4 | `[TECH-024][CONC-*]` restrição encerra Request pendente (solicitante e detentor) liberando Garantia e revertendo Fee; oferta de locação do restringido fica fechada | db |
| T90-5 | `[REQ-090]` autorização recusada: Owner, débito não vencido, débito quitado, exercício seguinte | db |
| T90-6 | `[REQ-090][BR-293]` venda recusada: noite do exercício seguinte, bucket esgotado, noite ocupada, regras D3 | db |
| T90-7 | `[TECH-062][TECH-023]` venda: custódia `use_right/delinquency` + `consume` + `rental_external`; nenhum `credit_lot`, `credit_entry`, `luxtory/inventory`, Fee | db |
| T90-8 | `[BR-295][BR-296]` apuração: líquido < saldo (só amortização), = saldo (quitação), > saldo (excedente `titular_net`); soma = remessa; HALF_UP | db + unit |
| T90-9 | `[BR-297]` quitação por venda e por pagamento (D1) encerra autorização e restrição no mesmo commit; ação seguinte permitida; outbox `delinquency.regularized` | db |
| T90-10 | `[TECH-090]` job materializa `exercise_ended` e é idempotente; validade não depende dele (autorização vencida recusa sem job) | db |
| T90-11 | concorrência: duas vendas sobre o mesmo débito → saldo nunca negativo; restrição × reserva Co-Owner; restrição × `send_request` | db |
| T90-12 | autorização/RLS: Titular não lê `debt*`, restrição nem autorização; papel `authenticated` sem escrita; Admin sem MFA recusado; K10 fechada → 503 | db + contrato |
| T90-13 | `[TECH-001]` sem `rental_commission_rate` ou política vigente → `ERR_PARAMETER_MISSING`/`ERR_POLICY_MISSING` | db |
| T90-14 | ausência de PII nos logs/auditoria; `document_ref`/`instrument_ref` não pessoais | unit |
| E2E-1 | Admin registra débito, aplica restrição, autoriza e confirma venda (390 touch e 1440, axe 0, sem overflow 320–1920) | E2E |
| E2E-2 | Titular restringido vê a causa da recusa e a notificação | E2E |

Regressão obrigatória: INV-1…INV-6 após todo teste db; suítes W12–W26 intactas (em especial
`tests/transversal/r3-*.db.test.ts`, W21/W22 Request e W25 locação); `inventory.db.test.ts:268` (P-13) continua
verde. Goal: `npm run verify && npm run test:e2e` e `npm run trace -- --expect REQ-090`.

## 8. Riscos

1. **Redefinição de funções W21/W25** (predicados, `booking_open`, `settlement_write`, `use_right_ledger`): padrão já
   usado na W25, com corpo literal + ramo e `down` literal; mitigado por suítes de regressão e prova de reversão.
2. **Amortização apurada × caixa** (D5-a): canal pode não repassar; tratado por novo débito.
3. **Owner sem trava na restrição** (§5.4): janela mínima; efeito equivalente a ação anterior (R2).
4. **Operação real** depende de instrumento contratual com a cláusula da BR-291, natureza/valor dos débitos, política
   `rental_external`, `rental_commission_rate`, canal contratado (P-4, P-5, P-6) e D2 (backup) — pré-requisitos de
   operação, não de desenvolvimento. A W27 entrega infraestrutura **fechada** (K10 sem linha); isso não autoriza
   comercialização real.
5. **Escopo**: transferência com débito (W28), conformidade (W29) e conciliação/selo (W30) ficam fora.

## 9. Impacto previsto

- **Migrations:** 2 (79 E1, 80 E2), reversíveis; Production passaria de 78 para 80 só com autorização.
- **Código:** `src/features/billing/{domain,application,infrastructure,presentation}` (débito, restrição, autorização,
  apuração); `booking/application/confirm-rental.ts` (ramo); `platform/application/commands/executor.ts` (guard);
  `platform` jobs + `vercel.json` (1 cron); `src/app` (rotas Admin finas).
- **Documentos:** `03` v3.22 (pelo fundador, D1), ADR-0038, specs `billing`/`booking`, `openapi.yaml`/`asyncapi.yaml`,
  STRIDE, `docs/how-to/operacao.md`, CHANGELOG.
- **W25/W26:** nenhuma regra muda; W25 ganha ramo paralelo no mesmo command; testes transversais do R3 passam a ser
  regressão obrigatória.

## 10. Veredito C0 (revisto no §11)

**HOLD para a E1**, por um único motivo bloqueante: **D1** (quitação fora da comercialização) exige decisão do
fundador e emissão do `03` v3.22. Com D1 decidida e D2–D9 ratificadas (ou ajustadas), o plano está pronto: **GO para a
E0b** documental e, após o C0b, para a E1.

## 11. Revisão crítica focalizada do C0 (2026-12-10)

Revisão pedida pelo fundador antes da ratificação de D1–D9. Prevalece sobre os itens marcados "(revisto no §11)".
**Consolidado no §12**, que corrige o limite da venda (C1), o momento do settlement (C2), o teto do pagamento e da
correção (C3), as evidências (C4, sem SHA-256) e as travas da regularização (C5).
Nada foi implementado; nenhum canônico foi alterado; a minuta do §11.7 **não é vigente**.

### 11.1. Evidências conferidas

- `confirm_rental` (`booking/application/confirm-rental.ts`, store e migration `20261205175833`): a âncora é a
  transição `confirmed` da `rental_offer` (classe 2, estado gravado `open`, predicado TECH-024, Membership do ofertante
  `active`, política e comissão iguais às aceitas na oferta). No Co-Owner, cede a reserva própria (`releaseCeded`) e
  ocupa a **mesma** custódia `reserved_right` registrada na oferta; no Owner, ocupa `owner`. `assert_rental_complete`
  recusa qualquer custódia aberta/fechada, `use_right_ledger`, `credit_lot`, `credit_entry` (salvo `release`) ou
  `fee_charge` na operação (`rental_confirmation_side_effect`) e exige exatamente `titular_net` + `rental` somando a
  remessa. `rental_contract.offer_id` é `NOT NULL`, `UNIQUE` e FK.
- O `consume` do `use_right_ledger` só aceita a reserva de uso próprio da mesma operação (`booking_consumption_binding`);
  o saldo nunca negativo e o bucket da própria noite/exercício já são do banco (INV-4/INV-5).
- **TECH-045:** "Uso próprio Co-Owner: mínimo 1 e máximo 14 noites […] Outros canais não usam esse limite."
- **TECH-042:** janelas por posição da Ação, abertura cumulativa a partir de 15/09 do ano anterior (ou da formalização,
  se posterior); "posições pertencem à Ação".
- A W8 não registra instrumento societário/contratual algum (nenhuma coluna ou tabela de instrumento em `ownership`).
- Noites `spe_pool` não são alvo de Request (capacidade do detentor é `owner`/`reserved_right`), de complemento
  (unidades `reserved_right` do solicitante), de Direct/Luxplus (`luxtory/inventory`) nem de oferta de locação
  (`owner` ou reserva própria). A venda por inadimplência sobre `spe_pool` não tem objeto pendente da TECH-024 a encerrar.
- `app.settlement` tem categorias fechadas; nenhuma representa destinação de receita a débito. A TECH-083 diz
  "distinguindo **ao menos**" — a lista é piso, não teto.
- Luxtory2.0: nenhuma solução verificável de evidência de pagamento ou de dívida (só o booleano já rejeitado).

### 11.2. Diagnóstico das recomendações da auditoria

| # | Recomendação | Decisão | Justificativa |
|---|---|---|---|
| 1 | D1: comparar `register_debt` ampliado × command explícito de pagamento | **Aceita → Alternativa A adaptada** | Ver §11.3. Pagamento é ato de natureza, evidência e efeito (quitação) distintos; as duas alternativas exigem o `03` v3.22, logo a "lista fechada" não favorece B |
| 2 | Não presumir que pagamento declarado = comprovado | **Aceita** | Pagamento só com evidência estruturada vinculada a arquivo por SHA-256 e referência única (§11.3 D8); o limite honesto é declarado: o sistema prova vínculo, autoria e não reutilização, não o fato bancário |
| 3 | D2: menor adaptação do `confirm_rental` sem relaxar o fluxo voluntário | **Aceita** | Mesmo command, entrada discriminada (`offer_id` xor `delinquency_authorization_id`); ramo voluntário literal; `rental_contract` com âncora XOR (§11.6) |
| 4 | Abrir `use_right/delinquency` só no compromisso efetivo | **Aceita (já era D2-a)** | Reforçada com `parent_custody_id`, `authorization_ref`, consumo e ocupação da mesma operação, conferidos no COMMIT |
| 5 | D5: separar apuração, destinação, recebimento, aplicação e quitação | **Aceita; D5-a original rejeitada** | Amortizar na confirmação permitiria quitação prematura. Unificações seguras: (1+2) na confirmação e (3+4) no registro do recebimento; (5) derivada e gravada no commit que zera o saldo (§11.4) |
| 6 | Provar o cenário R$ 10 mil × 2 vendas de R$ 8 mil | **Aceita** | Prova por trava de classe 4 **e** cadeia de saldos com sucessor único e `CHECK` (§11.5); a sequência sozinha não bastaria |
| 7 | D3: não aplicar limites sem base | **Aceita parcialmente** | Permanência 1–14 e adjacência **retiradas** (TECH-045 exclui outros canais). Janela da Ação **mantida** como definição de quando o Direito de Uso daquela Ação existe para ser exercido (TECH-042), não como limite novo — submetida ao fundador |
| 8 | D4: separar reservas × Club; não bloquear encerramento, retirada, recusa e regularização | **Aceita** | Lista fechada no §11.3 |
| 9 | D6: não reutilizar a comissão da W25 por conveniência | **Aceita; D6 original rejeitada** | A `rental_commission_rate` remunera a locação voluntária autorizada pelo Titular (BR-253/BR-260, D1 da W25); a BR-295 fala em "débitos e custos", não em comissão. Custo comprovado na W27 = retenção do canal registrada no contrato. Custo adicional "como débito" retirado |
| 10 | D7: granularidade diante de parciais, múltiplos e concorrência | **Adaptada** | Débito único por obrigação registrada (pode consolidar itens do mesmo documento); restrição 1:1 com débito; no máximo **uma** autorização efetiva por Ação, 1:1 com débito — sem imputação pelo operador |
| 11 | D8: vencimento não prova exigibilidade; referência arbitrária não basta | **Aceita** | Evidências estruturadas com hash do documento, cláusula e atestação; sem quatro olhos (TECH-051) |
| 12 | D9: experiência mínima com transparência | **Aceita** | Notificações (REQ-097), causa da recusa (REQ-098), consumo por inadimplência rotulado na leitura de saldo já existente, auditoria de todo evento |
| 13 | Nova categoria de settlement se necessária | **Aceita** | `delinquency_debt` (§11.4); amortização não é receita Luxtory nem despesa genérica |
| 14 | Reexaminar migrations e testes | **Aceita** | 2 migrations e 4 tabelas mantidas por necessidade; testes db 14 → 18 pelo desdobramento recebimento/aplicação e pela prova de concorrência (§11.8) |

### 11.3. Matriz D1–D9 revisada (recomendação final)

| # | Recomendação final | Base |
|---|---|---|
| **D1** ⛔ | **Alternativa A adaptada.** `register_debt` registra **o que é devido**: constituição (imutável) e correção compensatória tipada (só reduz, com evidência, nunca abaixo das destinações pendentes, nunca reescreve). Novo `register_debt_payment` registra **o que foi pago**: recebimento comprovado, direto ou do repasse de uma venda por inadimplência, aplicado ao saldo; é o único que quita por pagamento. Exige `03` v3.22 (§11.7). B rejeitada: um nome para três classes de efeito (abrir, quitar, corrigir) concentra o efeito mais sensível — encerrar restrição — num command cujo nome não o revela; a auditoria e o guard por command perdem precisão | BR-297, REQ-090, TECH-051, TECH-092 |
| **D2** | Autorização não altera custódia. `spe_pool → use_right/delinquency` (com `parent_custody_id` = `spe_pool` da noite e `authorization_ref = delinquency_authorization:<id>`), `consume` e ocupação `rental_external` nascem no `confirm_rental`, mesma operação. P-13 segue aberta e sem efeito na W27 (§11.6) | TECH-022, TECH-023, TECH-024 |
| **D3** | Obrigatórios (BR-293): exercício atual, saldo remanescente por bucket (`alta`, `media`; `leap` só da Ação contemplada), reservas confirmadas intactas, noite selada e futura. Sem permanência/adjacência (TECH-045). **A ratificar:** janela da Ação aberta (TECH-042) — protege a prioridade dos demais Co-Owners no caso de formalização no curso do ano; em operação normal já está aberta durante todo o exercício | BR-293, BR-298, TECH-026, TECH-042, TECH-045 |
| **D4** | `own_use`: bloqueia só `create_own_use_booking` nas holdings da Second Home do débito. `club`: bloqueia `deposit_capacity`, `send_request`, `accept_request`, `create_direct`, `buy_luxplus`, `authorize_rental` da party. **Nunca bloqueia:** `cancel_own_use_booking`, `withdraw_request`, `reject_request`, `withdraw_rental_offer`, `nominate_guest` em reserva existente, leituras, uso de reservas confirmadas, nem os commands Admin de débito (pagamento/correção = regularização). Não há command de contestação no produto; contestação é tratada fora e refletida por correção | BR-290, TECH-050, TECH-051 |
| **D5** | Cinco estados distintos, duas unificações seguras (§11.4). Recebimento de repasse só **integral** por contrato na W27 (recebimento parcial recusado), para não inventar ordem entre débito e outros destinos | BR-295, TECH-062, TECH-083, `03` §15 |
| **D6** | Receita líquida = bruto − retenção do canal (custo comprovado no `rental_contract`). **Sem** `rental_commission_rate`, sem política `rental_external` aceita (o Titular não aceitou nada) e sem snapshot de parâmetro (nenhum é usado). Comissão Luxtory sobre a venda por inadimplência só com decisão expressa e base instrumental — fora da W27 | BR-295, TECH-001, TECH-031 |
| **D7** | `debt` = uma obrigação registrada (natureza fechada `administration_fee`, `membership`, `property_services`, `second_home_expenses`; credor explícito `luxtory` ou SPE da Second Home). Restrição 1:1 com débito (a party fica restrita enquanto houver uma efetiva). Autorização 1:1 com débito e **no máximo uma efetiva por Ação** (índice parcial único). Parciais pelo ledger | BR-292, TECH-083 |
| **D8** | Instrumento (restrição e autorização): tipo `societario`/`contratual`, identificador não pessoal, data/versão, cláusula e **SHA-256 do documento assinado** (calculado no navegador; o arquivo não é enviado). Débito: documento de cobrança com SHA-256, valor, vencimento e atestação de exigibilidade (constituído pelo instrumento, sem suspensão ou contestação conhecida). Pagamento: tipo `bank_statement`/`channel_remittance_statement`, referência, data e SHA-256, `UNIQUE` por referência e por hash (a mesma prova nunca quita dois débitos). Admin com MFA; sem quatro olhos. Limite declarado: o banco prova integridade, autoria e não reutilização; o fato bancário só será verificável por máquina com PSP (TECH-081) | BR-291, BR-292, TECH-051, TECH-092 |
| **D9** | Titular: notificações `delinquency.restricted` (escopos e data) e `delinquency.regularized`; causa da recusa (`ERR_DELINQUENCY_RESTRICTED`); consumo por inadimplência rotulado na leitura de saldo existente. Sem portal de débitos, sem valores na notificação, sem notificação por venda (fora do REQ-097) | REQ-097, REQ-098 |

### 11.4. Apuração econômica × quitação

| Estado | Onde | Efeito no saldo devedor |
|---|---|---|
| 1. Apuração | `confirm_rental`: `rental_contract` (bruto, retenção) | nenhum |
| 2. Destinação | mesmo commit: settlement `delinquency_debt` (beneficiário = credor; nulo = Luxtory) + `debt_entry destination`; excedente → `titular_net` | reduz só a **margem de destinação**; o saldo permanece |
| 3. Recebimento comprovado | `register_debt_payment` com evidência (D8) | — |
| 4. Aplicação | mesmo commit: `debt_entry payment` | reduz o saldo |
| 5. Quitação | derivada (`saldo = 0`), gravada no commit da entrada que zera: autorização `debt_settled`, restrições levantadas, outbox `delinquency.regularized` | — |

Unificações: **1+2** (mesma operação; nada é pago); **3+4** (o sistema só registra recebimento para aplicá-lo — não
existe razão de caixa, `03` §15). **5 nunca se une a 1/2:** `destination` não altera o saldo, por `CHECK` no ledger;
logo nenhuma confirmação de venda quita.

Repasse recebido de uma venda: aplica `min(destinado na venda, saldo)`; a parte destinada não mais necessária (débito
quitado por outro meio) é liberada (`destination_release`) e apurada como `titular_net` do Co-Owner na mesma
operação (BR-296). Canal que não repassa: a destinação fica pendente (conservador — impede nova venda além do saldo);
o débito segue pagável diretamente. Liberação por inadimplência do canal fica **fora da W27** (pendência registrada).

Categoria nova `delinquency_debt` ("destinação a débito por inadimplência"): ampliação mínima do `CHECK` de
`settlement` e do grupo de beneficiário (credor SPE = party da SPE; Luxtory = nulo). Conforme a TECH-083 ("ao menos";
categorias separadas, nunca consolidadas como receita). Sem ela, a destinação seria rotulada como receita
(`administration_fee`) ou despesa (`second_home_expenses`) — rejeitado.

### 11.5. Concorrência e limite de recuperação

`debt_entry(debt_id, seq)` com PK; cada linha grava `outstanding_after` e `pending_after` e o gatilho exige que
`seq = anterior + 1` e que os valores "antes" sejam os da linha anterior (cadeia com sucessor único). `CHECK`:
`outstanding_after ≥ 0`, `pending_after ≥ 0`; `destination` exige `valor ≤ outstanding − pending` e `valor ≥ 1`;
`payment` exige `valor ≤ outstanding`.

Cenário: débito R$ 10.000; vendas V1 e V2, líquido R$ 8.000 cada, concorrentes.

1. **Trava (TECH-053 classe 4):** as duas tomam `FOR UPDATE` a Ação devedora (a autorização é da Ação). V2 espera.
   V1 lê margem 10.000, destina 8.000 (`pending` 8.000), `titular_net` 0, COMMIT. V2 obtém a trava, relê (READ
   COMMITTED, leitura posterior à trava) margem 2.000, destina 2.000 e apura `titular_net` 6.000.
2. **Sem a trava (defesa em profundidade, caminho que a esqueça):** V1 e V2 calculam `seq = 2` sobre a mesma linha 1;
   a inserção de V2 espera o commit de V1 e falha com `unique_violation`; a transação inteira de V2 (custódias,
   consumo, reserva, contrato, settlements) é desfeita; retry com a mesma `Idempotency-Key` refaz sobre `seq = 2` e
   destina 2.000.
3. **Prova:** a cadeia é linear (sucessor único); cada `destination` reduz a margem pelo próprio valor; a margem final
   é `10.000 − Σ destinações pendentes − Σ pagamentos ≥ 0` pelo `CHECK`. Logo Σ destinações nunca excede o saldo. A
   completude no COMMIT confere `settlement delinquency_debt = destination` da operação e `titular_net = líquido −
   destinação`; a consulta de invariante recalcula a cadeia por soma e compara com os valores gravados.

Pagamento direto × venda concorrente: o pagamento também toma a Ação (4) quando Co-Owner; no Owner (sem venda) só a
cadeia. Margem 0 recusa nova venda (`ERR_STATE_TRANSITION`): a venda só ocorre enquanto for necessária.

### 11.6. Fluxo mínimo do `confirm_rental` por inadimplência e integridade do banco

Rota fina `POST /v1/admin/delinquency-authorizations/{id}/confirm-rental` (o caminho identifica a âncora; mesmo
command e executor). Ordem: Admin + base → K9 e K10 → autorização (leitura) → Ação devedora (4) → noites (5) →
predicado da autorização (efetiva, exercício atual, débito com margem) → validação D3 por noite → apuração (bruto −
retenção) → custódia `spe_pool → use_right/delinquency` por noite (6) → `consume` por noite → reserva
`rental_external` (party nula, holding e Ação da autorização) → ocupações sobre as custódias novas → `rental_contract`
com `delinquency_authorization_id` → `debt_entry destination` → settlements `delinquency_debt` e `titular_net` →
COMMIT → outbox.

Requisitos no banco (conferidos no COMMIT e no invariante):

- `rental_contract`: `offer_id` passa a anulável com `CHECK (num_nonnulls(offer_id, delinquency_authorization_id) = 1)`;
  o gatilho vincula cada âncora à operação; o ramo de oferta de `assert_rental_complete` fica **literal** (garantias
  voluntárias inalteradas, inclusive "sem custódia nem Direito de Uso").
- Ramo delinquência: custódia aberta pela operação com `basis = 'delinquency'`, Ação da autorização, pai `spe_pool`
  ativo, `authorization_ref` da autorização; um `consume` por noite no bucket da noite; ocupação `rental_external`
  sobre essa custódia; nenhuma `credit_lot`, `credit_entry`, `fee_charge`, custódia `luxtory/*`, cessão ou snapshot
  de parâmetro; exercício da noite = exercício da autorização = exercício local corrente; soma dos settlements =
  remessa.
- Nenhuma custódia `delinquency` sem ocupação ativa da mesma operação no fim da transação.

Ciclo de vida: **expiração** (fim do exercício) e **quitação** só impedem novas vendas; reservas `rental_external`
já confirmadas seguem até `completed` pelo avanço existente (R2), e a custódia permanece como histórico da noite
usada (como `reserved_right` após uso próprio). **Cancelamento** de locação confirmada não existe para nenhum canal
(P-11); quando existir, exigirá a saída de `use_right/delinquency` (P-13) e a liberação da destinação. **Ocupação
ativa** nunca é afetada por quitação, restrição ou expiração.

### 11.7. Minuta mínima para o `03` v3.22 (proposta; NÃO vigente)

1. **TECH-051**, linha Admin + base registrada: acrescentar `register_debt_payment`. Parágrafo novo: "`register_debt`
   registra a constituição do débito e sua correção compensatória, que só reduz valor indevidamente registrado, com
   evidência, sem reescrever o histórico. `register_debt_payment` registra recebimento comprovado, direto ou do
   repasse de comercialização por inadimplência, e o aplica ao saldo."
2. **TECH-062**, acréscimo: "A autorização não altera custódia. `spe_pool → use_right/delinquency`, consumo e ocupação
   `rental_external` ocorrem na confirmação. A confirmação apura e destina a receita líquida ao débito sem reduzir o
   saldo; somente recebimento comprovado ou correção reduzem o saldo. A soma das destinações pendentes nunca excede o
   saldo. Saldo zero encerra autorização e restrição no mesmo commit."
3. **TECH-083**, lista: acrescentar "destinação a débito por inadimplência".

Sem mudança em TECH-022 (P-13 permanece), TECH-053, TECH-090, `01` ou `02`.

### 11.8. Impacto revisado

- **Schema:** `debt`, `debt_entry`, `delinquency_restriction`, `delinquency_authorization`; `rental_contract`
  (âncora XOR); `settlement` (+`delinquency_debt`); capability `delinquency` (K10). Redefinições (corpo literal + ramo,
  `down` literal): `luxchange_request_closure_reason`, `rental_offer_closure_reason` (+ evidência nas transições),
  `date_custody_open`, `date_occupancy_open`, `booking_open`, gatilho do `use_right_ledger` (ramo `consume`),
  `rental_contract_write`, `assert_rental_complete`, `settlement_write`, `booking_invariant_breaches`.
- **Commands:** `register_debt`, `register_debt_payment` (após v3.22), `apply_delinquency_restriction`,
  `authorize_delinquency_commercialization`, variante do `confirm_rental`; job `close_delinquency_authorization` + 1
  cron diário. Guard único no executor.
- **Migrations:** 2 (E1: dívida, restrição, guard e predicados; E2: autorização e venda). Separar não reduz risco.
- **Testes PostgreSQL (18) + unit + 2 E2E**, priorizados:

| ID | Prova |
|---|---|
| T1 | débito sem restrição não bloqueia nenhum mecanismo nem uso próprio |
| T2 | restrição/autorização sem instrumento completo, com débito não vencido ou sem saldo → recusa; nenhuma autorização existe sem o command (nenhum seed/default) |
| T3 | escopos `own_use`/`club` bloqueiam só o seu conjunto; a lista "nunca bloqueia" do D4 segue |
| T4 | TECH-024: restrição `club` encerra Requests (solicitante e detentor) com Garantia e Fee; oferta voluntária fica fechada |
| T5 | reservas, ocupações, ledger, janelas/rotação e Créditos idênticos após restrição, venda e quitação |
| T6 | venda recusada: Owner, exercício seguinte, bucket `alta` e `media` esgotados, noite ocupada, janela (se D3 ratificada), autorização encerrada, margem 0 |
| T7 | venda de mais de 14 noites aceita (TECH-045: sem limite adicional) |
| T8 | efeitos: custódia com pai e `authorization_ref`, consumo por noite, `rental_external`; sem Créditos, Inventário, Fee |
| T9 | apuração: líquido < margem, = margem, > margem; soma = remessa; suíte W25 voluntária inalterada |
| T10 | confirmação nunca reduz saldo nem quita: restrição continua efetiva |
| T11 | repasse integral aplica e quita no mesmo commit (autorização, restrição, outbox); repasse parcial recusado |
| T12 | pagamento direto parcial mantém restrição; total quita; acima do saldo recusado; evidência repetida recusada |
| T13 | quitação direta com destinação pendente: repasse posterior libera a destinação como `titular_net` |
| T14 | correção só reduz, não abaixo do pendente, encerra com `debt_corrected` |
| T15 | **R$ 10 mil × 2 × R$ 8 mil**: 8.000 + 2.000; variante sem trava → `unique_violation` e retry |
| T16 | venda × pagamento; restrição × reserva Co-Owner; restrição × `send_request` |
| T17 | virada do exercício: autorização não efetiva sem job; job idempotente materializa |
| T18 | RLS/autorização: Titular não lê `debt*`; `authenticated` sem escrita; Admin sem MFA recusado; K9/K10 fechadas; sem PII em log/auditoria |

INV-1…INV-6 já rodam após todo teste db (não duplicar). E2E-1 (Admin: débito → restrição → autorização → venda →
pagamento, 390 touch/1440, axe 0) e E2E-2 (Titular: recusa e notificação).

### 11.9. Pendências para ratificação

- **D1** (A adaptada) e a minuta §11.7 → emissão do `03` v3.22 pelo fundador.
- **D3** janela da Ação: manter (recomendado) ou retirar.
- **D5** recebimento parcial de repasse recusado na W27; liberação por inadimplência do canal fora da W27.
- **D6** sem comissão Luxtory na venda por inadimplência (recomendado).
- **D7** naturezas, credor explícito e "uma autorização efetiva por Ação".
- **D8** evidências por SHA-256 do documento (sem upload) e atestação.
- Operação real (não desenvolvimento): instrumento com cláusula da BR-291 por Second Home, documentos de cobrança,
  canal contratado e repasse, P-4/P-5/P-6, D2 (backup). Capabilities seguem fechadas.

### 11.10. Veredito do C0 revisado

**GO para a E0b documental** assim que o fundador ratificar D1–D9 (com ou sem ajustes) e autorizar a redação dos
artefatos. A E0b inclui a minuta do `03` v3.22 **como proposta**, que só passa a vigente quando emitida pelo
fundador. **HOLD para a E1** até a vigência do v3.22 e o C0b.

## 12. Consolidação final do C0 e E0b documental (2026-12-10)

Fecha o C0. Prevalece sobre o §11 nos pontos listados em 12.1; o restante do §11 continua válido. Nada foi
implementado; a minuta do 12.8 **não é vigente**. Sem novas rodadas: o que segue depende só das ratificações do 12.11.

### 12.1. Avaliação das orientações da auditoria e correções ao §11

| Orientação | Decisão | Justificativa |
|---|---|---|
| D1 `register_debt` × `register_debt_payment`, compensação auditável | **Aceita** | Igual ao §11.3 |
| D2 custódia só na venda confirmada; W25 intacta | **Aceita** | Igual ao §11.3/§11.6 |
| D3 janela da Ação como decisão de produto; sem 14 noites | **Aceita** | A janela não decorre da BR-293; fica para ratificação (R3) |
| D4 dois escopos; nunca bloquear encerramento ou regularização | **Aceita** | Igual ao §11.3; a guarda `club` roda no portão de Membership (classe 3) e a `own_use` sob a trava da Ação (classe 4) que o `create_own_use_booking` já toma |
| D5 dinheiro pendente não é pagamento | **Aceita, com a correção C2** | Settlement da venda só no recebimento (ver C2) |
| D6 sem comissão W25 automática | **Aceita** | Igual ao §11.3 |
| D7 uma autorização efetiva por Ação, sem prioridade arbitrária | **Adaptada** | O sistema nunca ordena débitos; o vínculo autorização ↔ débito é ato do Admin com base no instrumento (L4) |
| D8 SHA-256 não prova autenticidade nem recebimento | **Aceita, com a correção C4** | SHA-256 sai da W27 |
| D9 interface mínima | **Aceita** | Igual ao §11.3 |
| Verificação 1 (limite) | **Aceita, com a correção C1** | O §11.5 admitia a 2ª venda de R$ 8 mil com margem R$ 2 mil — vende capacidade além do necessário (BR-293) |
| Verificação 3 (settlement zero) | **Aceita (C2)** | Excedente zero nunca gera linha |
| Verificação 5 (limitação operacional) | **Aceita (12.6)** | Ativação da K10 condicionada |

Correções que este §12 introduz:

- **C1 — limite estrito.** A venda só é confirmada se `líquido ≤ saldo − destinações pendentes` (a margem). Toda a
  receita líquida da venda é destinada ao débito; a venda nunca gera excedente por si. Venda com líquido acima da
  margem é recusada com `ERR_CAPACITY_UNAVAILABLE` (a capacidade além do necessário não está disponível à
  comercialização, BR-293; erro já existente na TECH-056). Substitui "excedente → `titular_net`" na confirmação.
- **C2 — settlement no recebimento, não na confirmação.** `app.settlement` é imutável, sem reversão e com
  `amount_minor ≥ 1`. Categorizar na confirmação creditaria ao credor dinheiro não recebido (receita fictícia) ou
  exigiria reversão quando um pagamento direto se interpusesse. Na confirmação: só `rental_contract` e
  `debt_entry destination`. No recebimento do repasse: `debt_entry payment` (aplicado) e `destination_release` (sobra) e,
  no mesmo commit, settlements `delinquency_debt` = aplicado e `titular_net` = sobra, cada um **só se > 0**.
- **C3 — pagamento e correção limitados ao saldo, não à margem.** Ambos aceitam `valor ≤ saldo`; destinações pendentes
  podem então exceder o saldo e são liberadas no recebimento. Nova destinação continua exigindo `valor ≤ saldo −
  pendentes`. Corrige a frase "a soma das destinações pendentes nunca excede o saldo" (§11.7), incompatível com o T13.
- **C4 — evidências em três níveis (12.5)**, sem hash calculado no navegador.
- **C5 — travas da regularização.** `apply_delinquency_restriction`, `register_debt_payment` e a correção de
  `register_debt` tomam classe 3 (Membership da party devedora) e depois 4 (Ação do débito), para serializar com as
  duas guardas do D4.

### 12.2. Verificação 1 — limite econômico (BR-293, BR-296)

Capacidade: só noites `spe_pool` futuras e seladas do exercício corrente, até o saldo de Direito de Uso da Ação por
bucket, sem tocar reservas confirmadas (D3). Valor: C1. Juntas, garantem que nenhuma noite é comercializada se o débito
já está coberto pelas destinações pendentes, e que nenhuma venda leva o total destinado acima do saldo.

Débito R$ 10.000; propostas P1 e P2, líquido R$ 8.000 cada:

| Passo | Saldo | Pendente | Margem | Resultado |
|---|---|---|---|---|
| P1 confirmada | 10.000 | 8.000 | 2.000 | destina 8.000; nenhum settlement ainda |
| P2 | 10.000 | 8.000 | 2.000 | **recusada** (8.000 > 2.000), `ERR_CAPACITY_UNAVAILABLE`; nada gravado |
| P3 de até 2.000 | 10.000 | 10.000 | 0 | admitida; margem 0 recusa qualquer outra |
| repasse P1 (8.000) | 2.000 | 2.000 | 0 | settlement `delinquency_debt` 8.000 |
| repasse P3 (2.000) | 0 | 0 | — | settlement `delinquency_debt` 2.000; quitação |

O excedente da BR-296 só nasce quando o débito é reduzido por outro meio antes do repasse (12.3, caso Q).
Consequência aceita: se nenhuma venda couber na margem residual, o resíduo é pago diretamente ou a restrição continua —
a BR-293 diz PODE, não DEVE. A alternativa de admitir uma única noite indivisível acima da margem fica para ratificação
(R1).

### 12.3. Verificação 2 — concorrência (TECH-053)

| Command | Travas, na ordem |
|---|---|
| `confirm_rental` (inadimplência) | 4 Ação devedora → 5 noites → 6 custódias/saldo de Direito de Uso |
| `register_debt_payment`, correção, `apply_delinquency_restriction` | 3 Membership da party devedora → 4 Ação do débito |
| `create_own_use_booking` (existente) | … → 4 Ação → … (guarda `own_use` lida sob a 4) |
| `send_request`, `create_direct`, `buy_luxplus`, `authorize_rental`, `deposit_capacity`, `accept_request` (existentes) | 3 no portão de Membership (guarda `club` lida ali) → … |

Nenhum command pede uma classe menor depois de uma maior; a venda nunca pede a 3. Logo não há ciclo de espera.

- **Venda × venda:** 12.2; a 2ª espera a 4 e relê a margem. Defesa em profundidade: sem a trava, as duas gravariam o
  mesmo `seq` da cadeia; a 2ª falha com `unique_violation`, tudo é desfeito e o retry relê a margem (recusa no exemplo).
- **Venda × pagamento direto:** serializados pela 4. Pagamento antes: a venda relê saldo ou autorização encerrada e
  recusa se o líquido exceder a nova margem. Venda antes: o pagamento aceita `valor ≤ saldo` (C3).
- **Caso Q — quitação direta com locação confirmada e repasse pendente:** débito 10.000; P1 destina 8.000; o Co-Owner
  paga 10.000 diretamente → saldo 0, pendente 8.000; no mesmo commit, autorização `debt_settled`, restrições
  levantadas, outbox `delinquency.regularized`. A reserva `rental_external` segue até `completed` (nenhum efeito sobre
  ocupação). Quando o canal repassa: `register_debt_payment` do repasse aplica `min(8.000, 0) = 0`, libera 8.000
  (`destination_release`) e grava só `titular_net` 8.000 ao Co-Owner — nenhum `delinquency_debt`. Se pagou 2.000:
  saldo 8.000 = pendente, restrição continua até o repasse quitar.
- **Restrição/quitação × guardas:** pela classe 3 (Club) e 4 (uso próprio); um `send_request` concorrente com a
  quitação vê o estado anterior ou o posterior, nunca parcial.

### 12.4. Verificação 3 — settlement e custódia

- **`delinquency_debt`:** beneficiário = credor do débito: SPE → `spe.party_id` da Second Home do débito; Luxtory →
  `NULL`. O grupo de beneficiário aceita os dois só para essa categoria, e o gatilho confere que o beneficiário é o
  credor gravado no débito. É categoria própria (TECH-083 "ao menos"): não se confunde com `administration_fee` ou
  outra receita Luxtory, nem com despesa. Só nasce no `register_debt_payment` de repasse, com valor = entrada aplicada;
  pagamento direto não gera settlement (a apuração da obrigação de origem não pertence à W27).
- **`titular_net`:** só da sobra liberada, beneficiário = party da Ação; valor zero não gera linha (`CHECK ≥ 1` e
  completude: soma dos settlements da operação = repasse registrado).
- **Fluxo voluntário W25:** ramo de oferta de `assert_rental_complete` literal; rota, handler, constraints e
  invariantes da oferta inalterados; a suíte W25 roda sem alteração (T9).
- **Ramo inadimplência, verificações próprias:** autorização efetiva (K10, base registrada, exercício corrente), C1,
  D3 por noite, custódia `use_right/delinquency` com pai `spe_pool` e `authorization_ref`, `consume` por noite, ocupação
  `rental_external`; nenhuma settlement, `credit_lot`, `credit_entry`, `fee_charge`, cessão ou snapshot de parâmetro na
  confirmação.

### 12.5. Verificação 4 — evidências

| Nível | O que é | Na W27 |
|---|---|---|
| Referência documental | identifica um documento existente fora do sistema | instrumento (tipo, identificador não pessoal, data/versão, cláusula); documento de cobrança (identificador, valor, vencimento) |
| Atestação administrativa | Admin com MFA declara ter conferido o documento; autoria, `operation_id` e auditoria | restrição, autorização, débito, correção e **pagamento** |
| Comprovação financeira real | conciliação por máquina com banco ou PSP | **inexistente** (PSP não contratado, P-2; sem integração bancária) |

`register_debt_payment` exige referência financeira estruturada (`bank_statement` ou `channel_remittance_statement`,
identificador da transação, data, valor) e atestação; `UNIQUE (tipo, referência normalizada)` impede reutilizar a mesma
transação. A quitação é **atestada**, não provada por máquina, e a leitura Admin rotula assim (R2). Sem upload, hash,
armazenamento ou mecanismo financeiro novos.

### 12.6. Verificação 5 — limitações operacionais e bloqueio da ativação

| # | Situação | Tratamento na W27 | Depende de |
|---|---|---|---|
| L1 | Repasse parcial ou valor divergente | recusado; destinação fica pendente | procedimento a definir |
| L2 | Canal não repassa | destinação pendente bloqueia margem; débito segue pagável diretamente; após quitação, sem efeito econômico | liberação por inadimplência do canal (fora) |
| L3 | Cancelamento/reversão de locação confirmada | inexistente para todo canal | P-11, P-13 |
| L4 | Débitos de credores diferentes na mesma Ação | uma autorização por vez, escolhida pelo Admin com base no instrumento; o sistema não ordena | instrumento |
| L5 | Prova financeira por máquina | atestação (12.5) | PSP (TECH-081) |

**A K10 (`delinquency`) continua fechada após o merge** e só pode ser ativada com: instrumento com a cláusula da BR-291,
canal contratado com relatório de repasse, e procedimento operacional aprovado pelo fundador para L1–L3. Sem isso, a
W27 entrega e prova o mecanismo, mas nenhuma restrição ou venda por inadimplência é feita em Production. A K10 cobre
restrição e venda; ativar só a restrição antes exigiria separar a capability — não proposto, por falta de necessidade
concreta.

### 12.7. Decisões D1–D9 — redação final

- **D1.** `register_debt` registra a constituição de débito vencido e exigível (imutável) e sua correção compensatória
  (só reduz, até o saldo, com referência e atestação). `register_debt_payment` registra recebimento atestado, direto ou
  de repasse, e o aplica ao saldo. Os dois exigem o `03` v3.22.
- **D2.** A autorização não altera custódia. `spe_pool → use_right/delinquency`, `consume` e ocupação `rental_external`
  nascem na confirmação da venda, pela variante do `confirm_rental` com âncora própria
  (`delinquency_authorization_id`); o fluxo voluntário W25 fica literal.
- **D3.** Venda só sobre noites `spe_pool` futuras e seladas do exercício corrente, até o saldo da Ação por bucket, sem
  reservas confirmadas afetadas; sem limite de permanência ou adjacência. Janela da Ação aberta: decisão de produto
  (R3, recomendada).
- **D4.** Escopos `own_use` e `club` conforme §11.3; cancelamento, retirada, recusa, indicação de convidado em reserva
  existente, leituras e regularização nunca são bloqueados.
- **D5.** Apuração e destinação na confirmação (saldo intocado); recebimento e aplicação no registro do repasse ou do
  pagamento; settlement só no recebimento; quitação no commit que zera o saldo. Repasse só integral.
- **D6.** Receita líquida = bruto − retenção do canal; sem comissão Luxtory, política ou snapshot de parâmetro.
- **D7.** Débito com natureza fechada e credor explícito (Luxtory ou SPE); restrição 1:1 com débito; no máximo uma
  autorização efetiva por Ação, 1:1 com débito; o sistema não prioriza débitos.
- **D8.** Referência documental + atestação administrativa; sem SHA-256; referência financeira única por pagamento;
  quitação atestada.
- **D9.** Notificações `delinquency.restricted` e `delinquency.regularized`, causa da recusa e consumo rotulado na leitura
  de saldo existente; sem portal de débitos.
- **Limite (C1).** Venda só se o líquido couber na margem; toda a receita da venda é destinada ao débito.

### 12.8. Minuta do `03` v3.22 (proposta; NÃO vigente; substitui o §11.7)

1. **TECH-051**, linha "Admin + base registrada": acrescentar `register_debt_payment`. Parágrafo novo após a tabela:
   "`register_debt` registra a constituição de débito vencido e exigível e sua correção compensatória, que só reduz
   valor indevidamente registrado, sem reescrever o histórico. `register_debt_payment` registra recebimento atestado
   pelo Admin, direto ou do repasse de comercialização por inadimplência, e o aplica ao saldo."
2. **TECH-062**, após "Usa `use_right/delinquency`…": "A autorização não altera custódia; custódia, consumo e ocupação
   `rental_external` ocorrem na confirmação da venda. A venda só é confirmada se sua receita líquida não exceder o
   saldo do débito menos as destinações pendentes; a confirmação destina essa receita sem reduzir o saldo. Só
   recebimento registrado ou correção reduzem o saldo. No recebimento do repasse, o valor aplicado ao débito e o
   excedente do Co-Owner são apurados; valor zero não gera settlement."
3. **TECH-083**, lista: acrescentar "destinação a débito por inadimplência".

Sem mudança em `01`, `02`, TECH-022 (P-13 aberta), TECH-053, TECH-056 e TECH-090.

### 12.9. Impacto (delta sobre o §11.8)

Schema, commands, migrations (2) e número de testes (18) mantidos. Testes alterados: **T9** líquido < margem e =
margem aceitos, > margem recusado, nenhum settlement na confirmação, suíte W25 inalterada; **T11** repasse integral grava
`delinquency_debt` e quita, sem `titular_net` zero; **T12** referência financeira repetida recusada; **T13** caso Q
(`titular_net` = destinação inteira, sem `delinquency_debt`); **T14** correção até o saldo; **T15** P2 recusada, e a
variante sem trava falha por `unique_violation` e recusa no retry.

Artefatos da E0b: ADR-0038 (Proposed), `docs/specs/billing.md` §9, `docs/specs/booking.md` §16,
`docs/security/threats/payments.md` §W27 e linha 27 do roadmap. **OpenAPI/AsyncAPI ficam na E1/E2**, antes de cada
handler (API-First): as rotas dependem do `03` v3.22 e de R1/R2; publicar agora um contrato sem servidor não é
verificável pelos testes de contrato. A lista exata de rotas e eventos está na spec (`billing.md` §9.5).

### 12.10. Etapas

E0b (este documento, sem commit) → ratificação R1–R4 → emissão do `03` v3.22 pelo fundador → C0b → E1 (débito,
restrição, guardas) → E2 (autorização, venda, recebimento) → E3 (telas, notificações) → C4. K10 segue 12.6.

### 12.11. Questões materiais para ratificação

- **R1 — limite estrito (C1).** Recomendado. Alternativa: admitir uma única noite acima da margem quando nenhuma noite
  couber nela.
- **R2 — quitação por atestação administrativa** (12.5), sem conciliação por máquina até o PSP.
- **R3 — janela da Ação aberta** como requisito da venda (D3). Recomendado.
- **R4 — minuta do 12.8** para emissão do `03` v3.22.

### 12.12. Veredito

**GO** para ratificação expressa de R1–R4. **HOLD** da E1 até o `03` v3.22 vigente e o C0b. **HOLD** da ativação da
K10 até as condições do 12.6.

## 13. Ratificação R1–R4 e checkpoint C0b (2026-12-10)

O fundador ratificou R1–R4 (§12.11) com condições. Neste §13, "R1–R4" são as ratificações; não confundir com as regras
R1–R13 do §3. Prevalece sobre o §12. Nada implementado; nenhuma migration; Production intocada.

### 13.1. Decisões incorporadas

| Ratificação | Condição do fundador | Incorporação |
|---|---|---|
| **R1** limite estrito | sem venda acima da margem; valor com base comercial verificável | TECH-062 v3.22; ADR-0038 §4; `booking.md` §16. Base verificável: bruto e retenção de canal habilitado, com `UNIQUE (channel, external_reference)` compartilhado com a W25 (a mesma reserva do canal nunca sustenta duas confirmações), e conferência no recebimento (repasse = líquido do contrato; divergência recusada, L1) |
| **R2** quitação atestada | atestação ≠ conciliação; vínculo à referência; sem aplicação duplicada; K10 fechada até procedimento | TECH-051 v3.22 ("Atestação não é conciliação financeira independente"); referência financeira `UNIQUE`; repasse uma vez por contrato; K10 condicionada a procedimento para **pagamentos**, repasses parciais, não recebimento e cancelamentos (amplia o §12.6) |
| **R3** janela da Ação | janela aberta, exercício, saldos sazonais, reservas confirmadas, prioridade temporal; sem 14 noites | TECH-062 v3.22 ("Limites incluem a janela da Ação (TECH-042) […]; o limite de permanência da TECH-045 não se aplica"); D3 deixa de ser "a ratificar" |
| **R4** `03` v3.22 | mínimo em TECH-051, TECH-062, TECH-083 | Preparado em `docs/specs/canonical/03-technical-spec.md` (cabeçalho com histórico da v3.21 preservado; 13 linhas acrescentadas, 3 substituídas). Sem TECH nova, sem erro novo, sem mudança em `01`/`02` |

Ajustes de C0b, decorrentes das condições (sem ampliar escopo):

- **A1 — credor explícito.** `debt.creditor ∈ {luxtory, spe}`; `creditor_party_id = spe.party_id` só quando `spe`.
  Beneficiário do `delinquency_debt` conferido contra o débito: `NULL` só para `luxtory` (convenção TECH-083 da receita
  Luxtory), nunca ambíguo com despesa sem beneficiário.
- **A2 — repasse uma vez por contrato** (`UNIQUE` no recebimento por `rental_contract`).
- **A3 — correção que zera o saldo** encerra como `debt_corrected`, sem constituir quitação (`debt_settled` só por
  pagamento).
- **A4 — nenhuma entrada de valor zero** no ledger (a aplicação nula do caso Q grava só `destination_release`).

### 13.2. Confirmações pedidas

| # | Confirmação | Onde fica garantida | Prova |
|---|---|---|---|
| 1 | Destinação pendente não reduz o saldo, mas reduz a margem | TECH-062 v3.22; `CHECK` do `debt_entry destination` (`outstanding_after = outstanding_before`; `valor ≤ outstanding − pending`) | T9, T10, T15 |
| 2 | Quitação só por recebimento atestado e aplicado, nunca pela confirmação | TECH-051/062 v3.22; `debt_settled` só no commit de `payment` que zera; correção = `debt_corrected` (A3) | T10, T11, T12, T14 |
| 3 | Settlements com natureza e beneficiário explícitos (SPE, Luxtory, Co-Owner) | TECH-062/083 v3.22; A1; `titular_net` = party da Ação; gatilho confere beneficiário × débito | T11, T13 |
| 4 | Recebimento tardio após quitação direta não duplica amortização e preserva a reserva | §12.3 caso Q; aplicação `min(destinado, saldo = 0) = 0`, liberação integral como `titular_net`; A2 impede segundo registro; reserva segue até `completed` | T13, T5 |
| 5 | Variante preserva constraints e garantias da W25 | âncora XOR; ramo de oferta de `assert_rental_complete` e demais funções com corpo literal + ramo; `UNIQUE (channel, external_reference)` comum | T8, T9 + suíte W25 inalterada |
| 6 | Venda, pagamento direto e regularização respeitam travas e idempotência | §12.3 (4 → 5 → 6; 3 → 4; nenhuma classe menor após maior); `Idempotency-Key` e `operation_id` em todos (TECH-054); cadeia com sucessor único | T15, T16 |
| 7 | Nenhum Crédito, Fee indevido ou Inventário | TECH-062 ("não gera Créditos nem entra no Inventário"; v3.22: "sem Fee nem comissão de locação"); completude no COMMIT recusa `credit_lot`, `credit_entry`, `fee_charge` e custódia `luxtory/*`; pagamento não gera Fee | T8 |

Nenhuma confirmação revelou incompatibilidade com `01` → `02` → `03`.

### 13.3. Incompatibilidade material encontrada: teste do registro × TECH-051

**Evidência.** `tests/features/platform/application/registry.test.ts` lê a tabela da TECH-051 do próprio `03` e exige
que o registro crítico seja exatamente ela, com `toHaveLength(29)`. Com a v3.22 preparada, a execução local
(`vitest run` dos três testes que leem o `03`) dá **2 falhas** — `register_debt_payment` está na tabela e não no
`commandRegistry` — e 31 aprovações (`errors.test.ts` e `communication.test.ts` verdes). Logo, a v3.22 não pode ser
versionada sozinha num PR só documental sem deixar a CI vermelha.

| Alternativa | Efeito | Decisão |
|---|---|---|
| **Opção A** — no mesmo PR da E0b: `admin('register_debt_payment', 'billing')` em `registry.ts` e `29 → 30` no teste | registro inerte (sem handler, rota, migration ou capability), igual a `register_debt` desde a W0; CI verde | **Recomendada**; exige sua autorização expressa, porque toca `src/` |
| Opção B — versionar a v3.22 no PR da E1 | inverte a ordem ratificada (E1 só após v3.22 vigente) | rejeitada |
| Opção C — versionar sem ajustar | CI vermelha | rejeitada |

Nada em `src/` ou nos testes foi alterado nesta etapa.

### 13.4. OpenAPI/AsyncAPI

Ficam para a E1/E2. Obrigatoriedade registrada em `billing.md` §9.5: cada rota e evento entra no
`openapi.yaml`/`asyncapi.yaml` no mesmo PR e antes do handler correspondente; nenhum handler é concluído sem contrato e
teste de contrato (`tests/support/openapi.ts`). Justificativa: as rotas não têm servidor antes da E1, e um contrato
sem handler não é verificável pelos testes de contrato.

### 13.5. Validação do C0b

- **Coerência:** plano §13 → §12 → §11 com precedência explícita no cabeçalho; ADR-0038 `Accepted` e indexada no
  `docs/adr/README.md`; specs e STRIDE sem "a ratificar" nem SHA-256 como evidência; `03` v3.22 coerente com ADR §4–§5,
  `billing.md` §9 e `booking.md` §16.
- **Rastreabilidade:** REQ-090, BR-290–BR-298, TECH-042, TECH-051, TECH-062, TECH-083 citados no plano, na ADR e nas
  specs; testes T1–T18 (§11.8 + deltas do §12.9) e ameaças T-2701–T-2709 apontam para as mesmas provas.
- **Formatação:** Prettier verde nos 8 arquivos.
- **Testes que leem o `03`:** 2 falhas esperadas até a opção A (§13.3); terminologia e erros verdes.

### 13.6. Veredito

**GO para versionar a E0b** (commit, push, PR draft e merge documental), **condicionado à autorização da opção A**
(§13.3); sem ela, **HOLD** do versionamento do `03` v3.22. **HOLD** da E1 até o merge da E0b e o C0b aprovado.
**HOLD** da ativação da K10 até procedimento operacional aprovado (§13.1, R2).

### 13.7. Opção A e PR draft da E0b (2026-12-10)

O fundador autorizou a opção A e o PR draft da E0b; **merge, E1 e ativação da K10 não autorizados**. Aplicado:
`admin('register_debt_payment', 'billing')` em `registry.ts`, logo após `register_debt`, e `toHaveLength(30)` no
`registry.test.ts`; nenhum handler, rota, migration, capability ou contrato. O `CLAUDE.md` passa a citar o `03` v3.22,
com nota W27 ao lado das notas W21 e W25. Os testes que leem o `03` ficam verdes (registro, erros, terminologia, guard
de sistema: 35/35). O PR fica parado antes do merge para auditoria independente.
