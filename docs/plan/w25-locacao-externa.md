# W25 — Locação externa

**Status (2026-12-04):** E0 documental em revisão (C0). D1–D5 aguardam ratificação do fundador; **E1 não autorizada**.
Nenhuma migration, código funcional, endpoint, capability ou alteração de Production nesta etapa.
**Base:** `main` `492099aaa3f02039b7f98cbc5a62ca4e10bbea4b` (W24 publicada pelo #116; CI `47375905575`), 76 migrations
em Production (última `20261203182031`), capabilities sem linha, invariantes `booking`/`billing`/`credit`/`luxchange`
vazias e nenhuma reserva `rental_external` ou settlement (leitura de 2026-12-04).
**Rastreabilidade:** [roadmap W25](implementation-waves.md#wave-25--locação-externa), `01` §18, §26, §27 (BR-146,
BR-151, BR-161, BR-164 a BR-171, BR-250 a BR-261, BR-270, BR-352, BR-375, BR-376), `02` REQ-012, REQ-041, REQ-042,
REQ-043, REQ-051, REQ-071, REQ-072, REQ-073, REQ-082, REQ-095, REQ-101 a REQ-103, PD-009, PD-012, `03` TECH-001,
TECH-021 a TECH-025, TECH-030 a TECH-033, TECH-051, TECH-053, TECH-054, TECH-063, TECH-083, §13 e §15. Precedentes:
ADR-0034 (política), ADR-0035 (settlement), ADR-0036 (cessão integral), ADR-0037 §5–§6 (compromisso efetivo) e os
planos [W23](w23-luxchange-direct.md) e [W24](w24-luxplus.md).

## 1. Escopo recomendado

O Titular autoriza capacidade elegível para locação pelo canal Luxtory; o Admin confirma a locação com base
registrada; a receita líquida é apurada como obrigação ao Titular. A capacidade **não** entra no Inventário Luxtory
(REQ-041): não há custódia `luxtory`, Créditos ou receita Luxplus.

| Ato | Command (TECH-051) | Efeito |
| --- | --- | --- |
| Ofertar | `authorize_rental` (Titular, Membership elegível) | `rental_offer` aberta; **nenhuma** mudança de custódia, ocupação ou reserva (TECH-024). |
| Retirar | `withdraw_rental_offer` (ofertante, sem Membership) | oferta terminal; nada mais muda (REQ-043). |
| Confirmar | `confirm_rental` (Admin + base registrada) | reserva `rental_external`, ocupações, `rental_contract`, snapshot e settlement, no mesmo commit. |

**Capacidade elegível (BR-151, TECH-023).** Owner: noites `owner` seladas, futuras e sem ocupação — reserva de uso
próprio do Owner precisa ser cancelada antes (TECH-023). Co-Owner: uma reserva de uso próprio `confirmed` da própria
Ação sobre `use_right/reserved_right`, com todas as noites não iniciadas. Na confirmação Co-Owner a reserva sai por
`cession` com liberação `ceded` (TECH-023: "`ceded` só libera `own_use` Co-Owner sobre `reserved_right` da mesma Ação")
e a ocupação `rental_external` abre sobre a **mesma** custódia `reserved_right`: o dia segue consumido do Direito de Uso,
sem movimento no ledger e sem Créditos (REQ-072).

**Locatário (REQ-012, BR-261).** Não é `party`, `user`, `holding` nem titular de lote: `rental_contract` não tem
coluna de party nem dado pessoal (P-6). A ausência de vínculo é a garantia estrutural, provada por teste de esquema e
por invariante.

**Fora da W25:** cancelamento, no-show e correção de locação confirmada (⛔ P-11); repasse bancário, periodicidade e
contestação (`03` §15); integração com plataformas, calendários ou channel managers; dados do locatário e entidade
`guest` (⛔ P-6); preço de venda da locação (o `01`/`02` não o definem e a comercialização é da Luxtory, BR-251);
avanço temporal das reservas `rental_external` (como no Luxplus, fora de `BOOKING_ADVANCE_CHANNELS`); comercialização
por inadimplência (`use_right/delinquency`, W27); transferência (W28); testes transversais entre todos os pares (W26).

## 2. Decisões que exigem ratificação

| ID | Recomendação | Alternativa | Fundamento |
| --- | --- | --- | --- |
| **D1 — Deduções** | Dedução no produto = **somente parâmetros publicados de locação**, inicialmente uma chave `rental_commission_rate` em `app.parameter` (comissão/gestão Luxtory sobre o bruto), via `set_parameter`, faixa `[0, 1)`, ausente → `ERR_PARAMETER_MISSING`, `0` só publicado (padrão da D2 da W24). Settlement: `rental` (sem beneficiário) = `HALF_UP(bruto × taxa)` uma vez (TECH-033) e `titular_net` (beneficiário = party ofertante) = bruto − comissão. O bruto registrado é o valor devido pelo canal pela estadia. Tributos e custos próprios do canal **não** são calculados pelo produto nesta wave. | (a) Deduções itemizadas pelo Admin na confirmação; (b) settlement adiado até a definição completa. | BR-253/BR-260 citam gestão, comissões, tributos, taxas e custos, mas nenhum documento define base, alíquota ou forma; TECH-030/P-5 só preveem "taxas/comissões de locação" como parâmetros. (a) dá ao Admin valor econômico livre e exige categorias de settlement novas (TECH-083 não as lista). (b) deixa REQ-071/072 sem a parte econômica. **Se o fundador exigir tributos ou custos de canal deduzidos no produto, a E2 fica em HOLD até a definição** (BR-352). |
| **D2 — Canal e base registrada (P-6)** | `confirm_rental` recebe `channel` (rótulo do canal/operador autorizado, até 80 caracteres) e `external_reference` (identificador opaco da reserva no canal, até 255), ambos obrigatórios, sem dado pessoal, sem catálogo de canais e sem integração. A base registrada é essa referência + papel de staff vigente + auditoria. | Catálogo versionado de canais autorizados. | P-6 delimita "só a referência do canal, sem dado pessoal". Um catálogo seria regra nova sem fonte no `02`. |
| **D3 — Termos vinculados na oferta** | A oferta vincula a versão vigente da política `rental_external` (PD-009) e, com D1, a versão de `rental_commission_rate`; o Titular as vê antes de ofertar. Nova versão em vigor torna a oferta não efetiva; o Titular oferta de novo. Confirmação usa exatamente as versões vinculadas. | Confirmar com as versões vigentes na confirmação. | Mesma regra estrita ratificada no Direct (W23) e no Luxplus (W24 D3): comparar IDs é auditável; o Titular nunca é surpreendido por dedução que não viu. |
| **D4 — Granularidade** | Owner oferta um período contíguo `[entrada, saída)`, uma noite basta. Co-Owner oferta **uma reserva inteira**. A confirmação é sempre da oferta inteira. Uma noite tem no máximo uma oferta aberta. | Ofertas por noite e confirmação parcial. | ADR-0036 §2 (cessão integral): ceder parte da reserva quebraria ciclo e invariantes da W13, e as noites não locadas ficariam `reserved_right` sem ocupação, consumidas sem uso (reuso adiado, W22 Q3). Owner e Co-Owner com a mesma regra de confirmação integral (REQ-103). |
| **D5 — Encerramentos sem tocar commands existentes** | Nenhum command das W12–W24 muda. A oferta é **efetiva** ⇔ `state = 'open'` ∧ `app.rental_offer_closure_reason(id) IS NULL` (custódia registrada fechada, ocupação ou transição de reserva posterior à oferta, Membership fora de `active` desde a oferta, holding encerrada, período iniciado, versões de D3 substituídas, todos com instante `≥ offered_at`). Ato incompatível (uso próprio, depósito, aceite, cancelamento) nunca é recusado pela oferta e a torna não efetiva no mesmo commit; a materialização física ocorre na retirada, numa nova oferta das mesmas noites ou na leitura. `confirm_rental` não trava Requests (classe 1): a ocupação ou a transição `cession` que grava já é prova em `luxchange_request_closure_reason` (`occupancy`/`booking_transition` com instante `≥ sent_at`), o aceite passa a recusar no mesmo commit e o `close_ineligible_request` existente libera Garantia e reverte o Fee. | Encerrar ofertas e Requests sincronamente em cada command incompatível (como o Direct, W23). | ADR-0037 rejeitou encerramento síncrono nos commands das W12–W20 (ordem TECH-053) e o próprio TECH-024 §3 manda materializar a inelegibilidade provada; a W24 seguiu o mesmo caminho. A oferta não carrega Garantia, Fee ou pagamento, então não há recurso a liberar. Custo: a Garantia de uma Request concorrente é liberada no job, não no commit da locação — comportamento já vigente para uso próprio e depósito. **HOLD da E2** se a prova mostrar Request aceitável sobre noite locada; aí reaproveitar o encerramento da W23 por interface pública do `luxchange`. |

Sem ADR nova: este plano fundamenta D1–D5, como na W24. Se o fundador quiser registro arquitetural de D5, ele vira
emenda curta da ADR-0037 na E2, sem documento adicional.

## 3. Reuso real e mudanças necessárias

**Já existe e é reutilizado sem alteração:** `authorize_rental`, `withdraw_rental_offer` (autoridade `offerer`) e
`confirm_rental` no registro fechado (`platform/application/commands/registry.ts`); classe 2 `rental_offer` em
`LOCK_CLASSES`; canal `rental_external` em `booking` e `date_occupancy`; par TECH-023 de `rental_external` em
`app.occupancy_pair_valid`; política `rental_external` (eixos `capacity`, `money`, `remuneration`) com
`assertRentalFunded` (líquido ≤ bruto) e `publish_policy`; categorias `rental` e `titular_net` em `app.settlement`
(fechadas desde a W19); executor TECH-054, `LockSequence`, idempotência ADR-006, outbox e auditoria;
`requireEligibleMembership`, `lockRepresentation` e trava de reserva do depósito; transição `cession` + liberação
`ceded` (W20); guardas do complemento efetivo PD-012 (`luxchange_complement_transition_guard`/`_occupancy_guard`), que
já recusam cessão e ocupação sobre unidade comprometida; `luxchange_request_closure_reason` e `close_ineligible_request`;
`set_parameter`, `resolveEconomicTerms`, snapshot por noite e `money.ts`; Área do Titular, Admin e padrões `lx-app-*`.

**Novo, mínimo:**

| Camada | Mudança |
| --- | --- |
| Banco (E1, migration 77) | K9 `rental_external` no CHECK de `capability_activation` (sem linha); `rental_offer` (party, holding, Ação, Second Home, período, `booking_id` no Co-Owner, versões de D3, estado `open → withdrawn \| closed \| confirmed`, `offered_at`); `rental_offer_night` (noite, custódia registrada, índice único parcial de oferta aberta por noite); `rental_offer_transition` só-inserção (motivo e evidência); `app.rental_offer_closure_reason`; regras de escrita por command; RLS de leitura do Titular; ramos em `booking_invariant_breaches`. |
| Banco (E2, migration 78) | `rental_contract` 1:1 com a reserva (canal, referência externa, bruto, sem party); ramos de `confirm_rental` em `booking_open`, `date_occupancy_open`, transição `cession`/liberação `ceded`, escritores de snapshot, guard de `operation` e `settlement_write` (`rental`/`titular_net` só para `confirm_rental`); chave `rental_commission_rate` (D1); verificador diferido de completude no COMMIT; invariantes. |
| Aplicação | `booking/application`: `authorize-rental.ts`, `withdraw-rental-offer.ts`, `confirm-rental.ts` e leitura; Billing expõe a gravação de settlement de locação; Pricing, a resolução da chave. Nenhum import de internos de outro slice. |
| Contratos | OpenAPI antes dos handlers: `POST /v1/rental-offers`, `POST /v1/rental-offers/{id}/withdraw`, `POST /v1/admin/rental-offers/{id}/confirm`, `GET /v1/rental-offers` e `GET /v1/admin/rental-offers`. AsyncAPI: `booking.rental_confirmed`. |
| Docs | spec `booking` §13, `billing` §4.4, `pricing` (chave), STRIDE `booking`, CHANGELOG e runbook na E4. |

## 4. Protocolos e concorrência

- **`authorize_rental`:** K9 → ofertas abertas das noites descobertas e travadas (2, ordem de id) → Membership `FOR SHARE`
  (3) → representação → Ação (4, Co-Owner) → noites (5) → reserva (Co-Owner) → política/parâmetro compartilhados →
  revarredura das ofertas (oferta nova fora do conjunto → rollback e retry com a mesma chave) → materializa `closed` nas
  não efetivas, recusa se alguma ainda é efetiva → oferta + noites com custódia registrada → auditoria → outbox.
- **`withdraw_rental_offer`:** oferta (2) → delegação vigente da party ofertante → `withdrawn` se efetiva, ou `closed`
  com o motivo provado; terminal repetido = replay idempotente.
- **`confirm_rental`:** K9 → papel Admin + base (D2) → oferta (2) → Membership do ofertante `FOR SHARE` (3) → Ação (4)
  → noites (5) → reserva Co-Owner → versões vinculadas (D3) → revalidação integral (oferta efetiva, custódias registradas
  ativas, noites livres, período não iniciado) → custódias (6) → `cession` + `ceded` (Co-Owner) → reserva
  `rental_external` + ocupações → `rental_contract` → snapshot (política, taxa, bruto, líquido) → settlements →
  oferta `confirmed` → auditoria → `COMMIT` → outbox. Sem classes 1, 7 ou 8.

| Corrida | Barreira existente ou nova | Prova mínima |
| --- | --- | --- |
| oferta × oferta (mesmas noites) | classe 2 + índice único de oferta aberta por noite | um vencedor; o outro `ERR_CAPACITY_UNAVAILABLE` |
| oferta × uso próprio / depósito / aceite / cancelamento Co-Owner | nenhuma trava; predicado (D5) | o ato incompatível sempre vence; oferta não efetiva no mesmo commit, sem job |
| confirmação × retirada | classe 2 | um desfecho terminal; o segundo `ERR_STATE_TRANSITION` |
| confirmação × confirmação / retry | idempotência + classe 2 + `booking_one_per_operation` + `uq_occupancy_active` | uma locação, um settlement por categoria (`UNIQUE (operation_id, kind, beneficiary)`) |
| confirmação × uso próprio Owner, depósito, aceite, Direct, Luxplus | classe 5 + `uq_occupancy_active` + `uq_custody_active` | um vencedor nas duas ordens; nenhum efeito parcial |
| confirmação × cancelamento Co-Owner | trava da reserva + `cession` só de `confirmed` | um vencedor |
| confirmação × complemento efetivo (PD-012) | guardas existentes | recusa |
| confirmação × Request pendente | `luxchange_request_closure_reason` (D5) | aceite recusado após a locação; encerramento materializado com evidência; nunca duas confirmações |
| confirmação × suspensão de Membership | classe 3 `FOR SHARE` | antes → recusa; depois → locação preservada (efeito prospectivo, REQ-050) |
| confirmação × nova política ou taxa | travas de publicação + D3 | recusa, sem repricing |
| Owner sem Membership (TECH-063) | predicado + `authorize_rental` exige elegível | oferta antiga segue não efetiva após reativação; voltar exige nova oferta |

**Unicidade econômica (REQ-073, prova local; transversal na W26):** dia locado não origina Crédito (nenhum `credit_lot`
da operação); depósito de dia locado é impossível (ocupação ativa) e locação de dia depositado também (custódia
fechada); Luxplus/Direct nunca alcançam capacidade fora do Inventário.

## 5. Etapas e checkpoints

Quatro etapas, como nas W23/W24, mas cortadas por **dependência de decisão** em vez de camada: E1 só depende de D3–D5;
E2 de D1–D2.

| Etapa | Objetivo e alterações | Testes focais e regressões | GO / HOLD |
| --- | --- | --- | --- |
| **E1 — Oferta** | Migration 77 (§3), `authorize_rental`, `withdraw_rental_offer`, leitura, OpenAPI das três rotas da oferta. | `tests/migrations/rental-offer.db.test.ts` com `luxtory_app` e sessões concorrentes: elegibilidade Owner/Co-Owner, Membership, representação, período, cada motivo do predicado, corridas do §4 (linhas 1–2), K9 fechada → nada gravado, oferta não altera custódia/ocupação/reserva/ledger. Regressão focal W12, W13, W20–W24; `db:check` 77 up → down → up; rollback fixo dos testes antigos com a 77 no topo (gotcha da W24). | **GO** com oferta sem efeito sobre capacidade e ato incompatível nunca recusado. **HOLD** se algum command existente precisar mudar. |
| **E2 — Confirmação e economia** | Migration 78, `confirm_rental`, settlement (D1), contrato (D2), AsyncAPI, STRIDE. | `rental-confirm.db.test.ts`: efeito parcial impossível (antecipação da constraint, snapshot de outra transação), corridas do §4 (linhas 3–10), REQ-072 (nenhum movimento do Direito de Uso), REQ-012 (sem party no contrato), taxa ausente/`0`/`≥ 1`, bruto `≤ 0`, versões trocadas, Request concorrente (D5). Regressão: Request/Direct/Luxplus, Billing W19, cessão W20. | **GO** com um desfecho por oferta e Request concorrente nunca aceitável. **HOLD** sem D1/D2 ratificados ou com Request aceitável sobre noite locada. |
| **E3 — Telas** | Área do Titular: ofertar a partir do calendário (Owner) ou do detalhe da reserva (Co-Owner), revisão da política e da taxa, estado derivado e retirada. Admin: lista de ofertas efetivas e confirmação com canal, referência e bruto. `booking/presentation`, `lx-app-*`, i18n pt-BR; terminologia do `02` (REQ-100; sem promessa de renda, REQ-101). Notificação ao Titular **adiada** salvo reuso trivial do consumidor W24. | E2E focal: oferta, retirada, confirmação Admin, isolamento entre parties; axe 390/1440 px, sem overflow 320–1920 px, toque a 390 px. | **GO** com economia só no servidor. **HOLD** com dado de outra party ou valor calculado no cliente. |
| **E4 — Evidência** | `npm run verify`, `npm run test:e2e`, `npm run trace -- --expect REQ-012,REQ-041,REQ-042,REQ-043,REQ-071,REQ-072`; CHANGELOG, runbook de publicação fechada, PR draft. | Prova com K9 sem linha: nada gravado. | **GO técnico** com CI verde no SHA exato. Publicação só com instrução própria. |

**Estratégia de migration e reversão (planejada).** Duas migrations aditivas e reversíveis (77 e 78), sem tocar
migrations aplicadas; cada função redefinida carrega o corpo da versão anterior mais o ramo novo, e o `down` restaura o
corpo anterior exato. Nenhum dado existe para migrar (K9 fechada). `db:check` up → down → up em cada etapa; Production só
recebe as migrations pelo `migrate` da CI depois do merge autorizado.

## 6. Fronteiras

- **W26:** cobre todos os pares de mecanismos (REQ-073), REQ-102 e REQ-103; a W25 prova apenas os pares que cria.
- **W27:** `use_right/delinquency` já é par válido de `rental_external` no banco, mas a W25 recusa essa origem nos seus
  commands; a comercialização por inadimplência e o settlement que quita dívida são da W27.
- **W28:** holding encerrada torna a oferta não efetiva (D5); a transferência em si não é implementada.
- **P-11:** locação confirmada não tem cancelamento, no-show nem correção no software; política fica vinculada para
  quando o `03` ganhar o command. Dependência de go-live, não de implementação.
- **P-2:** a locação não usa PSP (o locatário paga no canal); settlement é obrigação apurada (TECH-083), sem `payment`.

## 7. Riscos residuais

- **Bruto declarado pelo Admin:** sem correção no software até P-11; mitigação por base registrada, auditoria,
  conferência operacional no runbook e taxa/líquido calculados só no servidor.
- **D1 incompleta:** se tributos ou custos de canal forem deduções obrigatórias, o líquido apurado não é o canônico —
  por isso a E2 depende de ratificação expressa.
- **Liberação da Garantia de Request concorrente no job** (D5), como já ocorre com uso próprio e depósito.
- **Migrations extensas** sobre funções centrais (`booking_open`, `date_occupancy_open`, `settlement_write`); mitigação
  por regressões focais W12–W24.
- **Operação externa:** sem dados do locatário (P-6), check-in e contato ficam fora do produto.

## 8. Referências da Luxtory2.0 (`c9f9a20`)

Nada transacional é aproveitável: a locação lá é só o canal declarativo `airbnb_operado` em `disponibilidade` (janela
`daterange`, sem custódia, sem lastro, vocabulário vedado pelo REQ-100). Aproveitável apenas como cuidado de comunicação: o guardrail
de copy que restringe menção a plataformas de terceiros (`src/content/marca/guardrails.ts`).

## 9. Prioridade para o MVP

A W25 é pré-requisito da W26 (fechamento do R3) e é o único mecanismo do Club que **não** depende do PSP (P-2). Ainda
assim, a operação depende de D1 (deduções), política `rental_external` publicada (P-4) e taxa publicada (P-5). Adiáveis
sem comprometer contratos: notificações, filtros do Admin, entidade `guest`, avanço temporal e cancelamento (P-11).
Não adiáveis: o predicado de oferta efetiva e a cessão Co-Owner com dia consumido, que são contratos de integridade.

## 10. Decisão de entrada

- **E1:** GO técnico condicionado à ratificação de D3, D4 e D5 e à autorização expressa do fundador.
- **E2:** HOLD até D1 e D2 ratificados (ou redefinidos) pelo fundador.
- **E3/E4:** dependem dos checkpoints anteriores.
