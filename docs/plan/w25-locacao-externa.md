# W25 — Locação externa

**Status (2026-12-04):** D1–D5 ratificadas pelo fundador (D1 com taxa global e zero permitido; D5-a com a exceção da
TECH-024, incorporada no `03` v3.21). **E1 implementada em branch (checkpoint C1, §11)**: migration 77, `authorize_rental`,
`withdraw_rental_offer`, leitura segura e OpenAPI. E2 não autorizada. Nenhuma alteração de Production nem capability ativa.
**Status (2026-12-05):** C1 aprovado (`306c22c`, CI `47543183055`). **E2 implementada em branch (checkpoint C2, §12)**:
migration 78, `confirm_rental`, encerramento das Requests concorrentes e correção autorizada do avanço Luxplus (§7). E3
não autorizada. Production intacta, capabilities fechadas.
**Status (2026-12-05, E3):** C2 aprovado (`9c3bc2c`, CI `47557055932`). **E3 implementada em branch (checkpoint C3,
§13)**: telas do Titular e do Admin, consumidor de `booking.rental_confirmed` e estornos pós-COMMIT pela action do Admin.
Sem migration, endpoint ou job novo. E4 não autorizada. Production intacta, capabilities fechadas.
**Status (2026-12-07, E4):** E4 autorizada; auditoria final, regressões e encerramento técnico no checkpoint C4 (§14).
Um defeito corrigido (rota REST Admin com K9 fechada respondia 500, não 503). Sem migration, endpoint ou job novo.
Production intacta, capabilities fechadas; merge, deploy e ativação só com autorização expressa.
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
| A8 (C0c) | A D1 previa taxa por Second Home, mas as chaves econômicas são **globais**: `set-parameter.ts` só aceita Second Home para `guest_rules`, `ECONOMIC_PARAMETER_UNITS` lista chaves globais e `postgres-economic-terms-store.ts` lê `app.parameter_at(key, NULL, at)`. A política também é global (`UNIQUE (mechanism, effective_from)`; `publish_policy` sem Second Home). | ADR-0032 §6; W24 D1 (`luxplus_discount_rate` global). | Taxa global única (D1); chave criada já na migration 77, porque a oferta vincula a versão. |
| A9 (C0c) | Com taxa `0` publicada, o settlement `rental` seria `0`; com repasse mínimo, o líquido pode arredondar para `0`. As duas situações violam `billing_settlement_amount CHECK (amount_minor BETWEEN 1 AND …)`. | `20261123032330_billing_payments.sql:244`. | `rental` só é gravado quando a comissão ≥ 1; líquido < 1 → recusa (D1). |
| A10 (C0c) | A rotina interna `closeLocked` encerra uma Request por vez (Garantia classe 7, depois Fee classe 8). Chamada em laço para várias Requests, violaria a ordem da TECH-053. | `close-request.ts` (`closeLocked`); `create-direct.ts` (lotes e pagamentos em lote). | Interface pública com travas em lote (D5-b). |
| A11 (E1) | `releaseHold()` volta a executar `LockSequence.claim('credit_lot')` (`claimLots`). Pré-travar as classes 7 e 8 e depois chamar `releaseHold` por Request lança `LockOrderViolation` (classe 7 depois da 8) ou, com chaves menores, viola a ordem crescente da classe. | `credit-ledger.ts` (`releaseHold` → `claimLots`). | E2: primitiva pequena de liberação em lote no `credits`, que reivindica a classe 7 uma vez para a união dos lotes, grava os movimentos `release` e só então avança à classe 8; Billing existente, sem ledger ou job novo. |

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
- `rental`, sem beneficiário: a comissão, gravada só quando ≥ 1 unidade mínima (taxa `0` publicada → nenhuma linha
  `rental`; A9);
- `titular_net`, com beneficiário = party ofertante: o líquido. Líquido < 1 → recusa `ERR_VALIDATION`.

A soma das linhas é exatamente o repasse, que nunca excede o bruto. Por isso o settlement **nunca supera** o recurso
devido, e `assertRentalFunded` (líquido ≤ bruto) vale por construção.

**Obrigação apurada ≠ dinheiro recebido.** O repasse é o valor que o canal **deve** à Luxtory pela estadia, segundo o
extrato declarado. Os settlements são obrigações apuradas no ato da confirmação (TECH-083). O produto não registra o
recebimento do canal, a conciliação nem o pagamento ao Titular (`03` §15). Esses passos são operacionais, e a
divergência entre devido e recebido só é corrigível com a P-11 (§7).

**Escopo da taxa (A8): global única, como `luxplus_discount_rate`.**
- Uma chave nova `rental_commission_rate` em `ECONOMIC_PARAMETER_UNITS`, com a mesma unidade `[0, 1)` da W24, lida por
  `app.parameter_at(key, NULL, at)` e publicada por `set_parameter` com `second_home_id = null`.
- Nenhuma extensão do Pricing.
- **Necessidade comercial × preferência técnica:**
  - Nenhum documento canônico exige taxa por Second Home (TECH-030 só prevê "taxas/comissões de locação"), e a
    política `rental_external`, que já define os efeitos econômicos, é global. Taxa por Second Home seria necessidade
    comercial apenas se o fundador declarar condições distintas por Second Home ou por Brand Partner.
  - Nesse caso, a menor extensão (B) seria: aceitar Second Home para essa chave em `set_parameter`, ler
    `parameter_at(key, second_home_id, at)` só para ela, sem herança do global, e gravar a versão no snapshot. Isso toca
    o leitor de termos usado pelas W21–W24, por isso **não** é recomendado sem essa declaração.
- **A E1 depende desta definição:** a oferta vincula a versão da taxa (D3). A chave entra na migration 77 e a ausência
  de versão vigente recusa a oferta (`ERR_PARAMETER_MISSING`). A E1 **não** depende da base da comissão, da semântica de
  bruto e retido nem de valor publicado (os testes publicam versões nas fixtures).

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
- (3) uma taxa **global** única cobrindo gestão e comissão Luxtory, faixa `[0, 1)`, ausente →
  `ERR_PARAMETER_MISSING`, `0` só se publicado, valor publicado pelo runbook (P-5), nunca fixado pelo plano;
- (4) nenhum tributo deduzido no produto.

**Se a Luxtory precisar reter tributo no produto, a E2 fica em HOLD** até a regra ser definida.

### D2 — Canal e referência externa (P-6)

A confirmação recebe quatro campos, todos obrigatórios:
- `channel`: código normalizado `^[a-z0-9][a-z0-9_-]{1,39}$`;
- `external_reference`: identificador opaco da reserva no canal, `^[A-Za-z0-9._:/#-]{1,120}$`. Sem espaço nem `@`, o
  formato **reduz** o risco de nome e e-mail, mas não garante ausência de dado pessoal: um número de documento passaria.
  A proteção real é estrutural (nenhum campo para o locatário, P-6), somada à instrução do runbook e da tela Admin e à
  auditoria;
- `authorization_ref`: base registrada, ≤ 255 caracteres, mesmo contrato de `set_parameter`/`publish_policy`, que
  aponta o acordo ou extrato que autoriza o canal;
- o bruto e o retido da D1.

Garantias:
- `UNIQUE (channel, external_reference)` em `rental_contract` impede confirmar duas vezes a mesma reserva externa,
  inclusive com chaves de idempotência diferentes.
- A unicidade é permanente: a reserva externa confirmada não volta a ser usada, nem após uma futura correção da P-11.
- **Papel:** Admin com MFA (TECH-050) e base registrada (TECH-051). `confirm_rental` não está entre os commands que
  exigem autorização independente de uso único (TECH-051).
- O responsável fica em `operation.actor_user_id` e na auditoria.

Sem catálogo e sem integração. A autorização do canal (BR-251/BR-258) é ato da Luxtory, registrado na própria
confirmação Admin pela `authorization_ref`. Um catálogo ou parâmetro de canais seria regra sem fonte no `02`, e a
TECH-030 restringe parâmetros a valores autorizados no `01`/`02`. Só se justificaria se o fundador exigir bloqueio
preventivo de canais.

### D3 — Termos vinculados na oferta

**O que a PD-009 exige:**
- política `rental_external` vigente;
- política exibida e aceita antes da confirmação;
- política vinculada à operação;
- sem política, a confirmação é bloqueada (REQ-082).

**O que é decisão adicional deste plano:**
- (a) a aceitação ocorrer **na oferta**. A confirmação é ato assíncrono do Admin, sem o Titular presente, então a
  oferta é o único momento em que o Titular aceita antes da confirmação sem fluxo novo de reaceite;
- (b) vincular também a versão de `rental_commission_rate`. A taxa é parâmetro, não política; vinculá-la segue a W24
  D3 e garante que o Titular nunca sofra dedução que não viu.

A oferta vincula a versão vigente da política e a da taxa, ambas exibidas e aceitas pelo Titular antes de ofertar.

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
- Rejeitado: gatilho do ato alheio gravando a oferta, que é escrita fora da ordem de travas (ADR-0037 rejeitou o
  mesmo para compromissos).

**D5-a e D5-a′ não são equivalentes.**

| | D5-a (recomendada) | D5-a′ (leitura literal) |
| --- | --- | --- |
| Encerramento | lógico e exposto no commit do fato; gravado pelo próximo command da oferta | gravado no commit da confirmação incompatível |
| Canônico | exige a exceção abaixo, emitida pela Luxtory | conforme o texto atual da TECH-024 |
| Commands W12–W24 | nenhum | `create_own_use_booking` (W12, Owner), `deposit_capacity` (W20), `accept_request` (W22, capacidade solicitada e complemento); verificar na E1 se `select_luxtory_capacity` escreve em noite ofertável |
| Predicado | necessário | **continua necessário**: cancelamento Co-Owner, Membership, holding, versões e período não são "confirmações" e não gravam o fechamento |
| Custo e risco | duas tabelas e uma visão novas | classe 2, varredura, `40001` e guardas nos três fluxos mais usados; todo command futuro incompatível herda o encargo |

A D5-a′ acrescenta só uma linha gravada para três causas, sem proteção adicional demonstrável (provas abaixo). Por
isso a D5-a é recomendada, **condicionada à exceção**. Sem a exceção, a menor alternativa consistente é a D5-a′,
alterando os três commands listados (a E1 volta a plano).

**Exceção canônica proposta (texto para a Luxtory emitir como esclarecimento da TECH-024 no `03`; o plano não a
cria):**

> *Oferta sem compromisso econômico.* Para `rental_offer`, que não altera custódia, ocupação nem reserva e não carrega
> Garantia, Fee, pagamento ou outro compromisso econômico, "fechar no mesmo commit" é satisfeito quando o fato
> incompatível é registrado nesse commit e, a partir dele, a oferta é exposta e tratada como fechada por predicado
> monotônico sobre fatos só-inserção com instante `≥ offered_at`. O estado fechado, com motivo e evidência, é
> persistido pelo próximo command da própria oferta. Nenhuma leitura autorizada, command ou invariante trata como
> efetiva uma oferta cujo predicado indique encerramento. A exceção não se aplica a Request, a compromisso do
> complemento nem a objeto com efeito econômico.

**Provas conceituais da D5-a (cada uma vira teste na E1):**
1. **Leitura direta não expõe oferta encerrada como efetiva.**
   - A coluna gravada (`recorded_state`) não é concedida a `authenticated`, como a concessão por coluna já usada em
     `app.parameter`.
   - Titular e Admin leem só a visão `security_invoker`, sob a RLS da base, que expõe `status` derivado.
   - Teste: `SELECT` da coluna gravada por `authenticated` → negado.
2. **O índice único não bloqueia indevidamente.**
   - O índice cobre `rental_offer_night (second_home_id, stay_date) WHERE released_at IS NULL`.
   - `authorize_rental` trava a ocupante (classe 2). Se o predicado indicar encerramento, grava `closed`, libera as
     noites e insere a nova oferta na mesma transação. Se a ocupante ainda for efetiva, a recusa
     `ERR_CAPACITY_UNAVAILABLE` é correta.
   - Quem precisa da vaga a libera; nada depende de job.
3. **A reativação de Membership não ressuscita a oferta.**
   - O predicado é monotônico: todo motivo é fato só-inserção com instante `≥ offered_at` (histórico de Membership,
     ocupação, transição de reserva, custódia fechada, versão substituída, que nunca volta a viger) ou é o relógio
     (período iniciado).
   - A reativação acrescenta um fato, mas não apaga a suspensão. Voltar exige nova oferta ("ato expresso", TECH-063).
   - É a mesma prova que a TECH-024 exige para Requests ("fato registrado com instante `≥ sent_at`").
4. **Fatos e travas bastam para decidir de forma determinística.**
   - `authorize_rental`, `withdraw_rental_offer` e `confirm_rental` avaliam o predicado em nova instrução READ
     COMMITTED, depois de travar: oferta (2), Membership `FOR SHARE` (3), Ação (4), noites (5), reserva e escopos de
     política/parâmetro.
   - Todo escritor de fato de encerramento toma trava conflitante: uso próprio, depósito, aceite e cancelamento travam
     noite ou reserva; mudança de Membership trava a classe 3; publicação trava o escopo.
   - Fato anterior fica visível; fato posterior espera e então encontra a ocupação ou a custódia e se recusa (ou é
     prospectivo, como a suspensão).
   - Obrigação registrada para a W28: `transfer_holding` precisa travar Ação/holding.
5. **Não há janela de dupla confirmação.**
   - A confirmação exige `recorded_state = 'open'` e predicado nulo sob a classe 2 exclusiva, e grava `confirmed`
     (CHECK `open → confirmed`).
   - Reforços: `uq_occupancy_active`, `booking_one_per_operation`, `UNIQUE (channel, external_reference)` e
     idempotência.
   - O estado derivado nunca autoriza confirmação, só a impede.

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

**Interface pública mínima do `luxchange` (C0c).** Arquivo novo `luxchange/application/concurrent-request-closure.ts`,
exportado pelo `index.ts` como `concurrentRequestClosure`, em três passos que preservam a ordem da TECH-053:

| Passo | Quando | Faz |
| --- | --- | --- |
| `claim(context, período)` | antes da classe 2 | `direct_pending_requests` + `lockRequests` (classe 1); devolve as Requests travadas (tipo opaco) |
| `rescan(context, período, travadas)` | depois das noites (5) | `direct_rescan` → `40001` se houver Request fora do conjunto |
| `close(context, travadas)` | depois da ocupação gravada | trava em lote os lotes da Garantia de todas (classe 7) e os pagamentos dos Fees (classe 8, `lockPayments`); depois, por Request: `insertClosing`, `releaseHold`, `reverseLuxchangeFee`, `requestClosedEvent` e auditoria; devolve os `refund_id` para processamento após o COMMIT pelo mecanismo existente (TECH-080) |

- **Lote obrigatório (A10):** `closeLocked` trata uma Request por vez (classe 7, depois 8). Com duas ou mais, a
  sequência 7→8→7 violaria a TECH-053. Por isso o passo `close` trava em lote, como o Direct (`consumeDirectCredits`
  com `releasing` e `lockPayments` sobre todos).
- **Preservado sem alteração:** `create-direct.ts`, os handlers de encerramento e as funções SQL. As funções genéricas
  por período são chamadas, não copiadas.
- O banco recebe só a inclusão de `confirm_rental` nas listas de origem (§3).
- Teste obrigatório: duas Requests concorrentes, com e sem Garantia (`G = 0`), encerradas na mesma locação.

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
| Banco (E1, migration 77) | K9 `rental_external` no CHECK de `capability_activation` (sem linha); `rental_offer` (party, holding, Ação, Second Home, período, `booking_id` no Co-Owner, versões da D3, `recorded_state` `open → withdrawn \| closed \| confirmed` não concedido a `authenticated`, `offered_at`); `rental_offer_night` (noite, custódia registrada, `released_at`, índice único parcial `WHERE released_at IS NULL`); chave global `rental_commission_rate` em `parameter_key_check` (unidade `[0, 1)` da W24; A8); `rental_offer_transition` só-inserção (motivo e evidência); `app.rental_offer_closure_reason` e visão `security_invoker` com `status` derivado (única leitura autorizada); regras de escrita por command; RLS de leitura do Titular; ramos em `booking_invariant_breaches`. |
| Banco (E2, migration 78) | `rental_contract` 1:1 com a reserva (canal, referência, `authorization_ref`, bruto, retido, sem party; `UNIQUE (channel, external_reference)`). Ramos de `confirm_rental` em `booking_open`, `date_occupancy_open`, `cession`/`ceded`, escritores de snapshot, guard de `operation` e `settlement_write`. Inclusão de `confirm_rental` nas listas de origem do encerramento pré-aceite (transição de fechamento, liberação de Garantia, reversão do Fee e estorno), como a W23 fez com `create_direct`. Chave da taxa no snapshot (`economic_snapshot_parameter`). Transição `rental_external` só `advance`. Completude diferida no COMMIT; invariantes. |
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
| **E1 — Oferta** | Migration 77, `authorize_rental`, `withdraw_rental_offer`, leitura, OpenAPI da oferta. | `rental-offer.db.test.ts` com `luxtory_app` e sessões concorrentes: elegibilidade Owner/Co-Owner; complemento não recusa a oferta; cada motivo do predicado com instante `≥ offered_at`; estado derivado `closed` no commit de uso próprio, depósito, aceite e cancelamento **sem nenhuma alteração** nesses commands; oferta não altera custódia, ocupação, reserva ou ledger; oferta × oferta; retirada × retirada; K9 fechada → nada gravado; nenhuma escrita em leitura; as cinco provas da D5-a (coluna gravada negada a `authenticated`, vaga do índice liberada pela nova oferta, suspensão seguida de reativação mantém `closed`, fato concorrente nas duas ordens, nenhuma confirmação com predicado não nulo); taxa global ausente → `ERR_PARAMETER_MISSING`. Regressão focal W12, W13, W20–W24; `db:check` 77 up → down → up. | **GO** com oferta sem efeito sobre capacidade e ato incompatível nunca recusado. **HOLD** se algum command existente precisar mudar ou se o fundador escolher D5-a′. |
| **E2 — Confirmação e economia** | Migration 78, `confirm_rental`, D1, D2, avanço, AsyncAPI, STRIDE. | `rental-confirm.db.test.ts`: efeito parcial impossível (antecipação da constraint, snapshot de outra transação); D1 (repasse, `HALF_UP`, soma = repasse ≤ bruto, taxa ausente/`0`/`≥ 1`, taxa `0` sem linha `rental`, líquido < 1 recusado, retido ≥ bruto); D2 (formato, unicidade com chaves diferentes); D3 (versão trocada e versão futura); corridas do §4 nas duas ordens; Request concorrente encerrada no commit com Garantia liberada, Fee revertido e estorno `pending`; duas Requests (uma com `G = 0`) na mesma locação sem violar a `LockSequence`; `40001` da revarredura; completude recusa Request pendente; REQ-072; REQ-012; só `advance` em `rental_external`. Regressão: Request, Direct, Luxplus, Billing W19, cessão W20. | **GO** com um desfecho por oferta e nenhuma Request pendente ou aceitável sobre noite locada. **HOLD** sem D1/D2 ratificados. |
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
- **Lacuna pré-existente da W24 (A4), confirmada no C0c:**
  - **Causa:** `BOOKING_ADVANCE_CHANNELS` (`own_use`, `luxchange_request`, `luxchange_direct`) não contém `luxplus`.
    `advanceCandidates` filtra por essa lista e `findAdvanceBooking` também; logo, nem o job nem um avanço pontual
    encontram reserva Luxplus.
  - **Impacto:** a reserva Luxplus fica `confirmed` depois do check-in e do check-out. O estado mínimo da REQ-096 fica
    errado e a leitura do Titular mostra "Confirmada" indefinidamente. Não há efeito em Créditos, pagamento ou
    settlement. Produção não é afetada hoje: K8 está fechada e não há reserva `luxplus`.
  - **Escopo da correção:** acrescentar `luxplus` (e, na W25, `rental_external`) à constante. O banco já aceita só
    `advance` no Luxplus (`booking_luxplus_transition_guard`). A reserva Luxplus tem o mesmo formato da Direct
    (`party_id`, sem holding), que já avança.
  - **Teste focal:** reserva Luxplus `confirmed → in_use → completed` pelo job, com relógio controlado; replay
    idempotente; o no-show continua só `own_use`.
  - **Regressão:** baixa, porque só amplia o conjunto varrido. Rodar as suítes de ciclo de vida W12, W22, W23 e W24.
  - **Recomendação:** corrigir na E2 da W25, no mesmo commit da extensão para `rental_external`, **só com autorização
    específica do fundador**; caso contrário, em branch própria.
  - **Bloqueio:** a K8 (Luxplus) não deve ser ativada em Production antes da correção.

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

- **Ratificação:** GO para submeter D1–D5 revisadas (C0c) ao fundador.
- **Dependências reais da E1:**
  - D1 só quanto ao **escopo** da taxa (global recomendado);
  - D3;
  - D4;
  - D5 (a ou a′);
  - para D5-a, a exceção da TECH-024 ratificada e emitida pela Luxtory no `03`;
  - autorização expressa.
  - A E1 **não** depende da fórmula da D1, da D2 nem de valores publicados.
- **E1:** **HOLD** até essas dependências. Com D5-a e a exceção emitida → GO técnico. Com D5-a′ → replanejamento dos
  três commands antes do GO.
- **E2:** HOLD até D1 (os quatro itens) e D2 ratificados; correção do avanço Luxplus só com autorização específica.
- **E3/E4:** dependem dos checkpoints anteriores.

## 11. E1 — implementação e checkpoint C1 (2026-12-04)

**Ratificação (fundador, 2026-12-04):** D1 (taxa global `rental_commission_rate`, zero permitido só quando publicado), D2
(para a E2), D3, D4, D5-a com a exceção da TECH-024 (incorporada como `03` v3.21, texto do §2) e D5-b (para a E2).

**Escopo entregue:** migration 77 (`20261205010546_rental_offer`), `authorize_rental`, `withdraw_rental_offer`, leitura
segura (`listRentalOffers`, `rentalOfferTerms`), OpenAPI `authorizeRental`/`withdrawRentalOffer` e
`ERR_RENTAL_TERMS_CHANGED`. Nenhum command das W12–W24 mudou; a única função existente redefinida é
`booking_invariant_breaches` (dois ramos ao fim; o `down` restaura o corpo da 76).

**Onde a implementação preferiu uma solução menor do que o §3 (análise crítica pedida):**

| Planejado | Implementado | Por quê |
| --- | --- | --- |
| `rental_offer_night.released_at` + índice único parcial | `EXCLUDE USING gist (second_home_id, daterange(checkin, checkout)) WHERE recorded_state = 'open'` em `rental_offer`; `rental_offer_night` só-inserção | Uma coluna mutável (o estado gravado) em vez de duas que precisariam andar juntas; a vaga é liberada pela própria transição; o perdedor da corrida recebe `rental_offer_night_open` → `ERR_CAPACITY_UNAVAILABLE`. |
| Visão `security_invoker` com `status` derivado | Concessão por coluna a `authenticated` sem `recorded_state`; estado efetivo calculado pelo servidor no mesmo instantâneo (`withUserThenServerRead`, padrão W12/W24) | A visão exigiria executar o predicado como `authenticated`: ou as tabelas de fatos ficariam escondidas pela RLS (predicado falharia aberto), ou o predicado seria `SECURITY DEFINER` chamável com qualquer id. O desenho adotado não tem nenhuma das duas superfícies. |
| `GET /v1/rental-offers` e `GET /v1/admin/rental-offers` | Leituras de servidor para as telas (E3); nenhuma rota GET nova | Não há API GET de dados do Titular no produto: as telas leem no servidor. Rota sem consumidor seria superfície nova sem benefício na E1. A lista Admin entra com a confirmação (E2). |
| Unidade `[0, 1)` da W24 | Tipo próprio `commission` (mesma forma canônica), CHECK `parameter_commission_value` | Zero ratificado só nesta chave; `discount` continua exclusivo do Luxplus e `fraction` continua sem zero (TS, Admin e PostgreSQL equivalentes). |
| — | Autoridade `offerer` no guard (ramo de delegação por `party`, como solicitante/detentor) | Estava no registro desde a W2, mas o guard a negava. |
| CHECK `open → withdrawn \| closed \| confirmed` | `open → withdrawn \| closed` | `confirmed` só existe com a confirmação (E2 amplia o CHECK). |

**Provas da D5-a (testes em `tests/features/booking/rental-offer.db.test.ts`):** (1) `recorded_state` negado a
`authenticated` (`42501`) e outra party não lê nada; (2) a nova oferta registra o fechamento provado e ocupa a vaga sem
conflito de exclusão; (3) suspensão fecha e a reativação não ressuscita; (4) uso próprio, cancelamento, depósito e aceite
reais (inalterados) nunca são recusados e fecham a oferta no commit; nas duas ordens, nenhuma oferta efetiva sobre noite
ocupada; (5) `app.assert_rental_offer_effective` recusa oferta com estado gravado `open` e predicado não nulo.
Concorrência: oferta × oferta (barreira na trava da noite, revarredura `40001` e nova tentativa), retirada × retirada.

**Para a E2:** A11 (liberação de Garantia em lote); `confirm_rental` usa `app.assert_rental_offer_effective` sob a classe
2; ampliar o CHECK de `recorded_state` e o ramo de transição para `confirmed`.

**Veredito C1:** E1 GO técnico em branch; E2 depende de autorização expressa.


## 12. E2 — confirmação e apuração; checkpoint C2 (2026-12-05)

**Autorização (fundador, 2026-12-05):** E2 na branch W25 — migration 78, `confirm_rental`, contratos, cessão Co-Owner,
snapshot e settlements, encerramento das Requests concorrentes (D5-b), avanço `rental_external` e correção pontual do
avanço Luxplus (§7). Fora: merge, deploy, Production, K9/K8/K5, políticas ou comissões reais, integração, repasse, PSP,
P-11, E3+.

**Escopo entregue:** migration 78 (`20261205175833_rental_confirmation`), `confirm_rental` (Admin, AAL2, base
registrada), `POST /v1/admin/rental-offers/{offerId}/confirm` (OpenAPI `confirmRental`), evento
`booking.rental_confirmed` (AsyncAPI), `concurrentRequestClosure` (luxchange), `releaseHolds` (credits),
`recordRentalSettlements` (billing), `rentalApportionment` (pricing) e `luxplus`/`rental_external` em
`BOOKING_ADVANCE_CHANNELS`. Nenhum command das W12–W24 mudou; o Direct (`create-direct.ts`) não mudou.

**Funções existentes redefinidas na 78 (corpo da 77 + ramo `confirm_rental`; o `down` restaura o corpo literal, conferido
por comparação das 245 definições depois de up → down):** `rental_offer_transition_check`, `rental_offer_closing_complete`,
`booking_open`, `date_occupancy_open`, `date_occupancy_release`, `booking_state_transition_check`,
`assert_booking_closure_complete`, `assert_booking_complete`, `luxchange_request_transition_check`, `credit_entry_write`,
`fee_charge_reversal_write`, `refund_advance`, `assert_luxchange_request_closing_complete`,
`economic_snapshot_policy_write`, `economic_snapshot_operation_constraint`, `settlement_write`,
`booking_invariant_breaches`. Novos: `rental_contract`, `rental_offer_confirmed_write`, `rental_settlement_amounts`,
`assert_rental_complete`, `rental_breach`, `assert_rental_settlement`, `booking_rental_transition_guard`.

**Decisões de implementação (análise crítica pedida):**

| Orientação | Implementado | Por quê |
| --- | --- | --- |
| A11: liberar Garantias em lote | `releaseHolds` no `credits`, sobre o `lockAcceptanceLots` existente (W22): uma reivindicação da classe 7 para a união dos lotes, Garantia zero sem trava | Menor primitiva: reaproveita o método de travas do aceite; `releaseHold` e `settleRequestCredits` intactos. O teste unitário prova que o laço com `releaseHold` lança `LockOrderViolation` com lote compartilhado. |
| Momento de `insertClosing` | Depois da ocupação `rental_external` (e da cessão, Co-Owner); antes das classes 7 e 8 | O banco exige a transição antes da liberação e da reversão (`credit_entry_write`, `fee_charge_reversal_write`). A transição só retrava a Request já travada na classe 1 (`FOR UPDATE` reentrante): não volta na ordem. O motivo é provado pela ocupação ou cessão da própria operação, como no Direct. |
| Outras operações que reivindicam classes anteriores | Todas as travas dos gatilhos da confirmação (noites, Ação, reserva, política, comissão, custódia) são reentrantes e tomadas antes pelo command na ordem; Billing e settlements não travam classe | Conferido nos corpos das funções; a confirmação com três Requests e lote compartilhado comita sem `LockOrderViolation`. |
| Estado `confirmed` como fim | Transição `confirmed` gravada **antes** dos efeitos, sob as travas 1–5 e o predicado reavaliado; todo efeito exige `app.rental_offer_confirmed_write(operação)` | O predicado D5-a fecharia a oferta assim que a cessão ou a ocupação da própria confirmação existisse; a âncora resolve sem exceção no predicado e impede efeito sem oferta confirmada. |
| Snapshot grava bruto, retido, repasse, comissão e líquido (§2 D1) | Bruto e retido no `rental_contract` imutável (1:1 com a operação); comissão e líquido nos settlements; o banco recalcula a partir do contrato e da versão da taxa no snapshot | Sem duplicar valor derivado em outra tabela; snapshot genérico intacto (só a chave nova no CHECK). |
| K5 nos settlements | `rental`/`titular_net` exigem a K9, não a K5 | Não há pagamento; as Requests encerradas continuam dispensando chaves (ADR-0037 §10), provado com K4, K5 e K7 fechadas. |
| Complemento efetivo | Recusa no `booking_open` (todas as noites, antes de qualquer ocupação) e, no Co-Owner, pela guarda existente da cessão | A guarda de ocupação existente não cobre `rental_external`; checar todas as noites antes da primeira ocupação torna o resultado independente da ordem. |
| Lista Admin de ofertas (§11) | Adiada para a E3 com a tela | Leitura sem consumidor seria código morto nesta etapa. |
| Processamento dos estornos | `refund_ids` no resultado; a conciliação existente processa os `pending` | Nenhum job novo; a ação Admin da E3 pode disparar `processRefund` depois da resposta, como as ações da Request. |

**Ordem efetiva das travas (TECH-053):** Requests do período (1) → oferta (2) → Membership do ofertante `FOR SHARE` (3) →
Ação (4, Co-Owner) → noites (5) → reserva Co-Owner → revarredura (`40001`) → política e comissão (compartilhadas) →
predicado e termos → transição `confirmed` → custódias (6, gatilho da ocupação) → cessão e liberação `ceded` → snapshot →
reserva e ocupações → contrato → settlements → transições das Requests (linhas já na classe 1) → Garantias (7, uma vez) →
pagamentos dos Fees (8, uma vez) → reversões e estornos → auditoria, outbox, COMMIT.

**Pendências para a E3:** telas Titular/Admin (lista Admin de ofertas efetivas), consumidor de
`booking.rental_confirmed`, texto do relatório Financeiro por categoria habilitada e disparo imediato dos estornos.
**Pré-requisitos de ativação (inalterados):** P-4 (política publicada), P-5 (taxa publicada) e P-11 ou procedimento
operacional aprovado antes da K9; K8 só depois desta correção do avanço.

## 13. E3 — telas e notificações; checkpoint C3 (2026-12-05)

**Autorização (fundador, 2026-12-05):** E3 na branch W25 — telas do Titular (oferta Owner e Co-Owner, revisão e aceite
dos termos, lista com estado efetivo, retirada), telas do Admin (lista segura e confirmação), consumidor de
`booking.rental_confirmed`, preservação das notificações das Requests e verificação dos estornos pós-COMMIT. Fora:
migrations, endpoints, filas, jobs ou abstrações sem necessidade; merge, deploy, Production; K5/K8/K9; valores reais;
P-11; E4.

**Entregue (só `presentation` do booking + um consumidor):**
- **Titular:** `/titular/locacao` (pessoa ou empresa → ofertas com estado do servidor e "Retirar oferta"; Owner →
  Second Home → calendário; Co-Owner → reservas ofertáveis) e `/titular/locacao/revisao` (período, comissão vigente
  como percentual publicado, `PolicyTerms` `rental_external`, dois aceites). Seção na Área do Titular só com K9 ativa.
- **Admin:** item "Locações externas" (papel `admin`); `/admin/locacoes` (ofertas efetivas: Second Home, modalidade,
  período; aviso com K9 fechada) e `/admin/locacoes/{offerId}` (formulário com erro por campo; depois do COMMIT, a
  apuração relida do contrato e dos settlements). Leituras auditadas.
- **Notificação:** `booking_rental_notification` (party ofertante; ids e período) registrado no job `outbox`; texto na
  central de notificações.
- **Estornos:** a action do Admin processa os `refund_ids` depois da resposta (`after`, só commit novo) com o
  `processRefund` do Billing; a conciliação continua como rede de segurança.
- Spec booking §15, AsyncAPI (consumidor), STRIDE T-2512–T-2516.

**Orientações do pedido (análise crítica):**

| Sugestão | Decisão | Por quê |
| --- | --- | --- |
| Reaproveitar o calendário existente para o Owner | **Aceita, ajustada:** calendário de período do Inventário (`InventoryPeriodCalendar`, W23/W24) com as noites ofertáveis; o calendário de uso próprio (W12) não foi alterado | O componente já recebe datas, limite e rota de revisão por props (a W24 o reutilizou assim); o calendário W12 é acoplado à prévia do uso próprio e exigiria um modo novo. |
| Oferta Co-Owner no detalhe da reserva | **Ajustada:** lista "Reservas que podem ser ofertadas" na própria tela da locação | Mesma escolha (reserva inteira, D4) sem alterar a tela W13 do detalhe da reserva. |
| Lista Admin de ofertas | **Aceita** como leitura de servidor, sem `GET` novo | As telas leem no servidor (§11); rota sem consumidor seria superfície nova. |
| Exibir o resultado econômico devolvido pelo servidor | **Aceita, reforçada:** o detalhe relê contrato e settlements gravados (não o eco da action) | Sobrevive a recarga e replay; o repasse exibido é comissão + líquido gravados. |
| Consumidor de `booking.rental_confirmed` reaproveitando a outbox | **Aceita** | Mesmo padrão do Luxplus (W24); só payload validado, nenhum valor no aviso. |
| Processamento pós-commit dos estornos | **Aceita** na Server Action; REST mantém a conciliação (E2) | `processRefund` já é idempotente (chave do PSP = id do estorno, estado só para frente); nenhum job novo. |
| Texto do Financeiro por categoria (pendência anotada no C2) | **Sem mudança** | `rental` e `titular_net` já têm rótulos próprios desde a W19 ("Taxas e comissões de locação", "Valor líquido devido ao Titular"). |
| Luxtory2.0 como referência de UX | **Só padrão de interação** (lista com situação e retirada inline, retorno da ação) | O modelo de disponibilidade de lá não tem custódia nem lastro (§8); nada transacional reutilizado. |
| Remover `tmp-w25-366.db.test.ts` | **Bloqueado pela permissão** (`rm` negado à sessão) | Conteúdo conferido: prova focal de desempenho das 366 noites da E1, resultado já registrado no C1; descartável. Remoção manual. |

**Testes (E3):**
- `rental-journey.db.test.ts` (5): noites Owner ofertáveis pelos critérios do command e saída das ofertadas; isolamento
  (outra party → `null` em início, lista e revisão); reservas Co-Owner ofertáveis e revisão presa à reserva e ao período;
  lista Admin só com as chaves seguras, leituras auditadas (+4), apuração relida igual à do command; nenhum aviso antes
  do COMMIT nem com confirmação recusada; um aviso ao ofertante depois de duas varreduras, nada à outra party; estorno
  pós-COMMIT com dois `processRefund` concorrentes → um estorno, terceira passagem sem chamada ao PSP; aviso do
  encerramento da Request preservado; K9 fechada → nada ofertável.
- `rental-confirm-input.test.ts` (4): conversão exata reais → unidade mínima, recusa por campo (formato, dado pessoal,
  casas, retido ≥ bruto); consumidor notifica só a party ofertante e recusa payload fora do contrato.
- `rental-external.spec.ts` (E2E, projeto serial `chrome-luxchange`): K9 fechada sem anúncio; oferta Owner pelo
  calendário com os dois aceites; isolamento (404); retirada; Admin com recusa por campo e confirmação (apuração HALF_UP
  do servidor); estado confirmado e aviso depois do outbox; axe e overflow em 390 px e 1440 px.


**Riscos residuais (E3):**
- A reserva `rental_external` não aparece em "Minhas reservas" (canais da W13 inalterados); o Titular acompanha a
  locação pela lista de ofertas ("Locação confirmada") e pela notificação.
- A rota REST de confirmação deixa os estornos para a conciliação (comportamento da E2); só a action do Admin os
  processa logo após a resposta.
- Lista Admin limitada a 200 ofertas efetivas, sem paginação.
- Ativação da K9 continua dependente de P-4, P-5 e P-11 (ou procedimento operacional aprovado), como no C2.

## 14. E4 — auditoria final, regressões e encerramento técnico; checkpoint C4 (2026-12-07)

**Autorização (fundador, 2026-12-07):** E4 na branch W25, PR #117 em draft. Fora: migrations, endpoints, jobs, filas ou
abstrações sem defeito comprovado; refatoração das W12–W24; valores reais; K5/K8/K9; merge, deploy, Production; W26,
P-11 e PSP.

**Base auditada:** HEAD C3 `af997f2`, CI `47591328777` (lint, typecheck, security, test com coverage, `db:check` e
trace, e2e; `migrate`/`deploy` skipped).

**Defeito corrigido (único):**

| Item | Conteúdo |
| --- | --- |
| Causa | `confirm_rental` é o primeiro command **Admin** que lança `CapabilityNotActivatedError`. A rota do Titular mapeia esse erro para 503, mas `createAdminCommandRoute` o relançava, e `withRoute` respondia 500 `ERR_INTERNAL` com `log.error`. |
| Evidência | Teste novo `rental-confirm-route.db.test.ts` (rota real, Auth de teste, guard, executor, handler e PostgreSQL): vermelho com `expected 500 to be 503` antes da correção, verde depois. |
| Impacto | Com a K9 fechada (estado de Production após o merge), `POST /v1/admin/rental-offers/{offerId}/confirm` respondia 500 em vez do 503 declarado na spec `booking` §14 e no contrato `confirmRental`, e gerava log de erro. Nada era gravado: o executor desfaz a transação. A Server Action já tratava o caso. |
| Correção mínima | 4 linhas no `catch` de `createAdminCommandRoute`, iguais ao tratamento da rota do Titular: capability fechada → 503 `ERR_UNAVAILABLE` com `log.info`. Nenhuma outra rota REST Admin das W2–W24 alcança esse erro: o único outro command Admin que o lança, `select_luxtory_capacity`, só tem Server Action, que já o trata (conferido por busca). O comportamento delas não muda. |
| Alternativa descartada | Envolver só a rota da confirmação: duplicaria o tratamento já existente na rota do Titular. |
| Regressão | 28 arquivos de rotas/Admin (178 testes) e 27 arquivos de identity/confirmação/jornada (194 testes) verdes; typecheck, ESLint, Prettier e `next build` verdes. |

**Pontos da auditoria externa (análise crítica):**

| # | Ponto | Conclusão | Ação |
| --- | --- | --- | --- |
| A | Testes E2E | `rental-external.spec.ts` tem **1 teste** com 6 etapas (`test.step`). O "4/4" do C3 conta `auth.setup.ts` e `catalog.seed.ts`. O caminho Co-Owner da tela difere do Owner só pela lista de reservas (`RecordList` do DS) e pelo parâmetro `reserva` → campo oculto `booking_id`, repassado pelo mapa genérico de campos do formulário. Leitura (`rental-journey.db`), command, cessão e apuração Co-Owner estão provados no PostgreSQL. | Nenhuma. Um E2E Co-Owner exigiria a formalização Co-Owner completa (sorteio e jobs) e aumentaria o tempo e a exposição a instabilidade de datas, sem cobertura material nova. Registrado como limitação. |
| B | Elegibilidade exibida | A pré-seleção usa os mesmos critérios do command. Owner: custódia `owner`, noite futura, sem ocupação e sem oferta efetiva; o calendário só deixa escolher período contíguo de noites ofertáveis, até 366. Co-Owner: reserva `own_use` `confirmed` da própria holding, não iniciada e sem oferta efetiva. Duas diferenças: a tela não verifica o Membership, e o command recusa com `ERR_MEMBERSHIP_INELIGIBLE` e mensagem própria; nem a base `reserved_right` por noite, que a reserva de uso próprio Co-Owner sempre tem. Ninguém é recusado por engano: a diferença aparece só se o estado mudar entre a leitura e o envio. | Nenhuma (sem duplicar regra na apresentação). |
| C | Estornos | Os estornos `pending` são gravados no commit da confirmação. A action dispara `processRefund` depois da resposta, só em commit novo. A conciliação da W19 (`pendingRefunds`, sem filtro de origem) reprocessa todo estorno `pending`. A chave do PSP é o id do estorno e o estado só avança: provado com dois `processRefund` concorrentes → um estorno, e uma terceira passagem sem chamada ao PSP. Falha no disparo vira log e o estorno segue `pending`; um replay não dispara de novo. | Nenhuma (Billing intacto). |
| D | Lista Admin (200) | `LIMIT 200` sobre ofertas efetivas, por entrada e id: as mais próximas aparecem primeiro, sem aviso de corte. O predicado é avaliado por oferta com `recorded_state = 'open'`, então ofertas já encerradas de forma derivada e ainda não gravadas entram na varredura. O detalhe por URL continua acessível. | Nenhuma no MVP; risco de escala registrado (§14, riscos). |
| E | Jornada do Titular | REQ-097 é atendido pelo aviso `booking_rental_notification`. A lista de ofertas mostra "Locação confirmada". REQ-096 define estados mínimos da reserva, que a `rental_external` percorre pelo job, mas não exige exibir a reserva em "Minhas reservas". | Nenhuma; "Minhas reservas" inalterada. |
| F | Arquivo temporário | `tests/features/booking/tmp-w25-366.db.test.ts`: não rastreado, sem referência e sem histórico Git; prova de desempenho da E1, com resultado registrado no C1. `rm` **negado pela permissão da sessão**: não foi contornado. | Remoção manual: `rm /home/rjr-idb/luxtory-w25/tests/features/booking/tmp-w25-366.db.test.ts`. Até lá, quebra só o `prettier --check` local (a CI não o vê). |

**Confronto com os requisitos:**
- REQ-012: `rental_contract` sem party nem dado pessoal; testes de esquema e invariante.
- REQ-041: nenhuma custódia `luxtory`, Crédito ou receita Luxplus.
- REQ-042: oferta não é reserva; ato incompatível fecha a oferta no commit; um desfecho por noite.
- REQ-043: retirada até a confirmação.
- REQ-071: Owner escolhe as noites; Membership exigido.
- REQ-072: cessão Co-Owner com dia consumido, sem Crédito.
- REQ-097: aviso só depois do COMMIT.
- PD-009: política e comissão aceitas na oferta e exigidas vigentes na confirmação.
- TECH-023/024: custódia registrada na oferta; estado derivado conforme a exceção do `03` v3.21.
- TECH-053/054: ordem 1→8 da `LockSequence`, revalidação e completude no COMMIT.
- TECH-080: estorno depois do COMMIT, conciliação como rede.
- TECH-083: settlements `rental`/`titular_net`.
- TECH-091: outbox.

Nada contradiz a implementação.

**Luxtory2.0:** reconfirmado o §8: nada transacional aproveitável.

**Evidências locais (HEAD da correção `5e131d6`, Node 22, PostgreSQL 17 embarcado):**
- typecheck, ESLint (`--max-warnings=0`) e Prettier sobre os arquivos rastreados: verdes.
- Design System 56/56; `next build` OK.
- `db:check`: 78 migrations, up → down → up.
- **Equivalência literal da reversão:** prova independente compara 2.861 itens do catálogo da 76 (hash de cada função, constraints, índices, policies, grants, triggers, colunas e views) antes do up e depois do down das 77/78. Resultado: 173 itens alterados pelas 77/78 e **0 diferenças** depois do down.
- Suíte focal: **898/898** testes em 100 arquivos (7 min, sem timeout). Cobre as suítes W25 e as regressões das W12–W24: preservação W14–W22, rollback W8, booking, Créditos, Inventário, Luxchange, Luxplus, seleção Luxtory, parâmetros e políticas, `features/luxchange`, Luxplus e avanço, uso próprio, Direito de Uso, Créditos e Billing. Inclui as invariantes de Booking, Billing, Créditos e Luxchange.
- `trace --expect REQ-012,REQ-041,REQ-042,REQ-043,REQ-071,REQ-072,REQ-097,PD-009,CONC-6`: 9/9.
- Varredura de segredos e e-mails no diff da W25: nada encontrado. O gitleaks, o `npm audit` e o Semgrep rodam na CI.
- Suíte completa, coverage, E2E com axe e segurança: CI do SHA final do PR, sem repetir localmente o que a CI oficial cobre.

**Production (só leitura, 2026-12-07):**
- 76 migrations, última `20261203182031`; `app.capability_activation` vazia.
- Nenhuma relação ou função `app.rental*`, nenhuma reserva `rental_external`, nenhuma política `rental_external`, nenhum
  parâmetro `rental_commission_rate` e nenhum settlement.
- Invariantes `booking`, `billing`, `credit`, `luxchange`, `inventory` e `use_right` com zero violações.
- Vercel Production `dpl_EvuFC8jH4…` em `492099a` (W24).

**Riscos residuais e limitações operacionais:**
- **P-11:** locação confirmada sem cancelamento, no-show ou correção; `titular_net` é obrigação apurada antes do
  recebimento do canal. A K9 só abre com a P-11 ou com procedimento operacional aprovado (runbook W25, item 5).
- **Valores declarados pelo Admin:** mitigados por base registrada, referência única, MFA, auditoria e apuração no
  servidor.
- **`external_reference`:** o formato reduz, mas não elimina, o risco de dado pessoal (P-6); a proteção é estrutural e
  procedimental.
- **Lista Admin:** limitada a 200 sem aviso de corte. O custo cresce com ofertas `open` gravadas e encerradas de forma
  derivada. Gatilho para paginação ou filtro por período: volume real perto do limite.
- **Cobertura:**
  - o caminho de tela Co-Owner não tem E2E (camadas abaixo provadas no PostgreSQL);
  - a rota REST de confirmação deixa os estornos para a conciliação.
- **Mudança de versão** da política ou da comissão invalida as ofertas abertas quando entra em vigor (D3); o runbook
  manda avisar os Titulares.
- **D2:** restauração testada antes de dados reais, como nas W21–W24.

**Veredito C4:** **GO técnico** para encerrar a W25 em branch, condicionado à CI verde no SHA final do PR #117.

- **Condições de merge:**
  - CI verde no SHA exato;
  - revisão do PR;
  - autorização expressa do fundador.
- **Condições de ativação comercial, separadas e posteriores:**
  - migrations em Production só pela CI;
  - P-4 e P-5 publicadas;
  - P-11 ou procedimento aprovado;
  - D2 verificada e invariantes em zero;
  - migration de ativação da K9 autorizada.
- Ver o [runbook W25](../how-to/operacao.md#preparar-a-w25-em-produção-locação-externa).
