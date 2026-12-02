# W23 — Luxchange Direct

**Status:** C0b documental consolidado em 2026-11-29. E1 aguarda autorização expressa. → E1–E3 aprovadas
(C1 `21d377f`, C2 `bbff763`, C3 `db837ad`) → E4 executada em 2026-12-02 ([seção 9](#9-e4-e-checkpoint-c4)).
Publicação fechada depende de autorização expressa do fundador.
**Base:** `main` `772adcf335e2af0c3290068af2b28673c7443c6b`, W22 publicada, 74 migrations e capabilities fechadas.
**Rastreabilidade:** [roadmap W23](implementation-waves.md#wave-23--luxchange-direct), [spec do slice](../specs/luxchange.md#15-w23--luxchange-direct),
`01` §§17, 19–20, 23–24, `02` REQ-035, REQ-051, REQ-065/066/082/097, PD-009, `03` TECH-023/024/031–033/043/051–056/061/070–072/080–083/091,
CONC-8 e CONC-9. Precedentes: ADR-0033 (ledger), 0034 (política), 0035 (Billing), 0036 (Inventário) e 0037 (concorrência e capabilities).

## 1. Escopo e base

O Titular usa Créditos disponíveis e paga o Luxchange Fee para ocupar noites que já sejam Inventário Luxtory, sem
aceite de terceiro. O recorte da estadia é `[entrada, saída)`, inclusive em virada de mês ou exercício. Todas as noites
devem ser seladas, futuras, elegíveis e livres de ocupação incompatível. As origens admitidas são as da BR-161.
Uma noite basta. A W23 cobre períodos acima de 14 noites e noites futuras a menos de 14 dias do check-in.
Período misto recusa (TECH-061). O Direct preserva a custódia e não consome Direito de Uso nem gera cessão,
lote, complemento, Garantia, remuneração ao cedente ou desconto Luxplus.

O resolvedor existente usa PRL por noite, multiplicador, percentual e mínimo do Fee e política
`luxchange_direct` vigente, com valores exatos conforme TECH-031/033. O Fee é monetário. PRL, parâmetro ou
política indisponível é recusa explícita. A revisão identifica a política aceita, sem valor de exemplo como fallback.
K4 + K5 + K7 governam efeitos novos. A W23 usa dados sintéticos e PSP fake em teste. P-11 permanece dependência
normativa do cancelamento comercial do Club e D2 permanece gate operacional (ADR-0002). A W23 abrange confirmação,
leitura e avanço temporal pelos mecanismos existentes. Ativação, PSP real, políticas e parâmetros reais,
cancelamento comercial e implementação de Luxplus pertencem às etapas autorizadas próprias.

## 2. Decisões técnicas do C0b

### A. Vínculo financeiro imutável na linha do pagamento

**Mantido:** Billing em duas fases, `payment.id` como chave PSP, dinheiro e estados existentes.
**Ajustado:** uma coluna anulável `direct_intent` na tabela `app.payment`, com estrutura fechada e versão.
A coluna é preenchida no `INSERT` Direct e protegida pelo guard de abertura e imutabilidade existentes.
Sua presença discrimina o mecanismo, preservando finalidade financeira `luxchange_fee`. O contexto guarda
Second Home, período e revisão aceita (IDs das versões por noite, parâmetros e política e quantidade de Créditos
exibida). Ator, pagador, valor e moeda continuam nas colunas existentes. A representação canônica do conteúdo,
com datas, ordenação e quantidades normalizadas, integra o hash só no ramo Direct. O ramo legado mantém o
hash atual, inclusive para novos envios de Request. A revisão é recalculada no servidor antes da primeira cobrança.

O Fee Direct requer pagamento aprovado com intenção Direct. O banco compara a intenção armazenada à reserva do
`create_direct`, ator e party da operação e aos valores e versões do snapshot da transação. Usa-se igualdade
estrutural, sem depender de reconstruir no SQL o formato do hash legado. O Fee de Request e sua recuperação
imediata aceitam somente pagamento sem intenção Direct. Cobrança e recuperação do Direct validam mecanismo, ator,
party e tentativa antes de expor estado ou disparar conciliação. O ramo genérico mantém trava de pagamento,
unicidade, valor, moeda e ausência de estorno. Ver `billing/application/payments.ts`,
`billing/application/fee.ts`, migration 71 `20261123032330_billing_payments.sql` e `luxchange/application/request-flow.ts`.

**Descartado:** tabela de checkout, vínculo só por montante, alteração da finalidade ou recálculo do hash de Requests
legadas. Na E1, confirmar round-trip do JSONB e dos tipos com PostgreSQL e testar payload mutável, tentativa
trocada entre períodos com Fee igual e as duas direções de cruzamento Request/Direct.

### B. FEFO no banco e ordem entre consumo e liberação

**Mantido:** `consumeCredits()`, `allocateFefo()`, chaves de classe 7 e vínculo nativo do ledger com party,
validade e saldo. O gatilho vigente na migration 74 trava o lote e carimba o instante do movimento, mas a
comparação com o lote disponível anterior só é aplicada hoje à Garantia. Estender essa comparação pontualmente
para `create_direct` em `available → consumed`, sem o corte temporal da Garantia de Request.
O movimento do Direct exige snapshot próprio na transação e continua sujeito à representação, ao Membership,
à validade estrita `created_at < expires_at` e à proteção contra saldo negativo. O total exato é provado no C.

A classe 7 trava a união dos lotes elegíveis do pagador e das Garantias afetadas, uma única vez em ordem FEFO.
A seleção deve cobrir lotes válidos do pagador cujo saldo pode voltar a disponível em uma liberação ou reversão
concorrente, inclusive saldo zero com obrigação aberta. Reler saldos e validade após as travas. Reusar a seleção
e os adaptadores existentes, com extensão focal para o conjunto já travado. Consumir primeiro o valor integral
do Direct a partir do disponível. Liberar as Garantias depois. No banco, o ramo de liberação feita por Direct
exige transição concorrente válida e débito integral já registrado. O ramo de consumo recusa lançamento posterior
a liberação desse Direct. Isso evita completar o débito com saldo que a própria operação liberou. Se um lote
vencer durante a escrita, o relógio do banco prevalece, com rollback e desfecho financeiro seguro.

**Prova em E1:** trabalhar com lotes em empate, reversão/liberação concorrente e idempotência. A prova do
conjunto elegível e a revalidação após bloqueio são condições para C1. Se algum escritor de saldo ou originação
não estiver coberto pela coordenação existente, manter o C1 em HOLD e documentar a menor alteração necessária
antes de ampliar locks ou a superfície do ledger. Ver `credits/application/credit-ledger.ts`,
`credits/infrastructure/postgres-credit-store.ts` e `20261128024452_luxchange_guarantee_release_validity.sql`.

### C. Completude específica de `create_direct`

**Ajustado:** reaproveitar o padrão da prova diferida do snapshot da W20. O alvo é um verificador Direct chamado
pelo gatilho `economic_snapshot_operation_constraint` já existente, mantendo o ramo do depósito. Cada escritor
de efeito Direct exige o snapshot da transação corrente, reutilizando `economic_snapshot_in_current_transaction`.
`assert_operation_in_transaction` sozinho comprova estado `pending`; o snapshot comprova identidade da transação.
Resolver a abertura, ocupação e checagem de reserva por canal nos guards existentes. Validar também a transição
para `committed` de Direct sem snapshot no guard de `operation`, para impedir desfecho vazio. Na E1, comprovar que
antecipar a constraint ou tentar lançar efeito após fechar a operação nunca deixa fato parcial persistir.

O verificador, somente para `create_direct`, exige operação encerrada com sucesso e concordância dos seguintes fatos:

- Uma reserva da party que age, no período e Second Home da intenção, com `holding_id` e `stake_id` nulos.
- Uma ocupação ativa por noite do período no instante da confirmação, sem noite extra, sobre a custódia vigente do
  Inventário. Nenhum efeito de cessão, originação ou Direito de Uso.
- Snapshot da operação, PRL por noite com cobertura exata, versões e política Direct conforme o ponto de revalidação.
- Consumo exato em lotes válidos do solicitante, apenas `available → consumed` para o Direct. As liberações
  de Garantia das Requests concorrentes são verificadas pelos vínculos de origem já existentes.
- Um Fee do Direct com PRL igual à soma das noites do snapshot e pagamento aprovado da intenção, sem estorno.
  Um settlement `luxchange_fee` no mesmo valor e na mesma operação.
- Desfechos incompatíveis comprovados, com liberação, reversão e obrigação de estorno quando aplicáveis.

O Fee de `send_request` continua a lastrear o envio. Sua apuração ocorre no aceite W22, vinculada à Request.
O verificador Direct não é aplicado a Fee nem settlement de outro command. A verificação histórica do Direct
usa fatos registrados, evitando exigir que uma ocupação permaneça ativa após o ciclo de vida.
A E1 prova todos os pontos de entrada, inclusive débito, Fee, snapshot ou settlement isolado, com o papel
`luxtory_app`. Ajustar fixtures sintéticas de Billing/Créditos que persistem um Direct parcial, preservando
suas asserções de mecanismo. Uma migration reversível é a proposta inicial, com `down` protegido se houver fatos
que a definição anterior não consegue representar. Ver `20261123211619_luxchange_deposit.sql` (prova diferida),
`20261125012516_luxchange_request.sql` (política e Fee da Request) e `20261126164050_luxchange_request_accept.sql`
(reserva por party e apuração do aceite).

### D. Pagamento, retomada, mudanças de versão e conciliação

**Mantido:** TECH-080–083 e ADR-0035. Pré-validar, persistir `payment(pending)`, chamar PSP fora da transação,
confirmar o financeiro e executar o command de domínio com locks. A cobrança não ocupa noite nem retém Créditos.
Uma mesma tentativa identifica a linha do pagamento e o resultado do executor. Retomada autenticada com a mesma
chave consulta primeiro a identidade da tentativa e os resultados persistidos. Se o pagamento continua pendente,
responde em processamento e mantém a mesma tentativa. Outro conteúdo com a mesma chave dá conflito.
Webhook/consulta apenas resolvem o estado financeiro, com inbox deduplicado e transições monotônicas. Confirmação
do command ocorre no envio ou retomada autorizada, sem confirmação automática por webhook.

**Recomendação comercial para aprovação:** se qualquer versão vinculada da revisão divergir, exigir nova revisão,
inclusive em republicação que mantenha os totais. Antes da primeira cobrança, isso evita cobrar. Depois de
aprovação financeira, recusar o Direct e conciliar o pagamento sem desfecho, sem repricing automático ou cobrança
complementar. A alternativa mínima é aceitar uma republicação economicamente equivalente e com política de conteúdo idêntico
ainda vigente, mediante regra expressa de Luxtory. Isso exige demonstrar equivalência de cada termo e identificar
no snapshot as versões realmente usadas. Comparar as versões é mais simples de auditar. A W23 não inventa
prazo comercial novo nem estende o congelamento de envio do PD-007 ao Direct.

Em falha definitiva pós-aprovação, a conciliação já pode ser acionada para o pagamento verificado da própria
tentativa. Para timeout, resposta perdida ou autorizações concorrentes, conferir resultado idempotente e vínculo
financeiro antes de tratar como falha definitiva. A classe 8 decide a corrida: Fee confirmado exclui estorno por
falta de desfecho; estorno registrado exclui vínculo de Fee e a confirmação reverte. Sem retorno do usuário,
o job existente consulta pendentes após a carência por `created_at` e busca aprovados sem desfecho após
`PAYMENT_OUTCOME_GRACE_SECONDS` contados de `resolved_at` (ADR-0035). Essa carência é um limiar de seleção do job,
sem garantia de entrega imediata, reserva de capacidade ou promessa de retomada. A configuração operacional fica
no runbook vigente. Estornos `pending`/falhos seguem recuperação existente e são exibidos segundo o estado do PSP.
Toda confirmação exibida exige commit. Nenhum job, tabela de estorno ou TTL novo.
Ver `billing/application/reconciliation.ts`, `billing/infrastructure/postgres-billing-store.ts`
e `billing/presentation/reconciliation-job.ts`.

## 3. Protocolo de concorrência

1. Em `READ COMMITTED`, descobrir Requests pendentes por noite, incluindo noites de complemento afetadas;
   travar IDs em ordem (classe 1). Classe 2 permanece disponível para ofertas conforme o contrato aplicável,
   sem implementar W25. Travar Membership da party pagadora (3) e Ações somente quando uma dependência real
   exigir classe 4. A ocupação Direct não precisa de Ação na Second Home de destino.
2. Travar noites por `(second_home_id, stay_date)` (5), com a mesma primitiva de Inventário e Request. Incluir
   as noites adicionais do encerramento que efetivamente necessitem de trava e determinar esse conjunto antes
   da classe 5. Revarrer em nova instrução. Se aparecer Request fora do conjunto travado ou houver ampliação
   do conjunto necessário, fazer rollback e retry limitado com a mesma chave. Nunca adquirir classe 1 a jusante.
3. Usar as extensões existentes de `LockSequence` entre 5 e 6 para reserva, política, parâmetros e PRL quando
   aplicáveis. Resolver e registrar versões sob essas travas, revalidar faixa e custódias (6), antes de classe
   7 e 8. Se o tempo mudar a elegibilidade entre leituras e a escrita, recusar de forma segura.
4. Trava única da união de lotes (7); trava única da união do pagamento Direct e dos pagamentos de Requests
   afetadas (8). Cada escritor usa apenas as travas já adquiridas ou sua reentrada. Ocupação, consumo, Fee,
   settlement e desfechos concorrentes completam no mesmo COMMIT. As chamadas PSP ocorrem fora da transação.
   Refunds pós-commit seguem Billing/outbox existente, sem notificação prematura.

Direct e Request têm origens mutuamente exclusivas no instante de revalidação. Em CONC-9, provar mudança real de
custódia e uma Request ainda pendente sobre noite agora no Inventário. Se a Request já confirmou a noite, a
ocupação bloqueia Direct. Se Direct confirma, comprova a ocupação incompatível para encerrar a Request que perdeu
elegibilidade, preservando causas independentes já reconhecidas, como expiração. Os guards de transição, liberação
e reversão do Fee reconhecem apenas a evidência causal do Direct e mantêm os pares da W21/W22. Direct × Direct e a
barreira para Luxplus usam o índice de ocupação ativa. Testar a barreira com fixture de ocupação Luxplus em W23;
a corrida dos dois commands completos pertence à W24. Nenhuma mudança na ordem do TECH-053.
Ver `platform/domain/lock-order.ts`, `luxchange/application/accept-request.ts` e ADR-0037 §14.

## 4. Etapas e checkpoints

| Etapa | Entrega e dependências | GO/HOLD |
| --- | --- | --- |
| **E1 — PostgreSQL** | Após autorização do fundador. Migration posterior à 74, estendendo guards e constraint diferida existentes. Testes em `tests/migrations/` e `tests/features/`, com papéis reais; preservar fixtures W17–W22 ou adaptá-las só para eliminar Direct parcial sintético. Exercitar locks com sessões independentes. | **C1 GO** com completude, FEFO, vínculo e corridas provados, regressões focais verdes, `db:check` e quatro invariantes vazias. HOLD se houver efeito parcial, race sem resolução ou necessidade de contrato novo. |
| **E2 — Contrato e command** | Depende de C1. OpenAPI e AsyncAPI antes dos adaptadores. `create-direct`, prévia e fluxo no slice Luxchange; interfaces públicas de Booking, Pricing, Créditos e Billing. Reusar guard, executor, reconciliação, fake e armazenamento. Atualizar STRIDE do slice nesta etapa. | **C2 GO** com idempotência, aprovação tardia, repetição/ordem inversa de webhook, mudança de revisão e compensação nos dois sentidos da corrida de pagamento. HOLD se o pagamento escapar do vínculo ou a recuperação duplicar efeito. |
| **E3 — Jornada e leitura** | Depende de C2. Rotas Next, RLS por party, i18n pt-BR e Design System. Calendário, revisão, estado de pagamento, detalhe de reserva, Carteira, avanço temporal e notificações deduplicadas. E2E focal com fake e banco descartável. | **C3 GO** com uma noite confirmada, retomada, perda e devolução em processamento, isolamento entre parties e paridade móvel. Toque a 390 px, axe a 390/1440 px e sem overflow de 320 a 1920 px. |
| **E4 — Evidência integral** | Depende de C3. `npm run verify`, `npm run test:e2e` e `npm run trace -- --expect REQ-065`. Rastreabilidade, CHANGELOG, runbook e PR draft. | **C4 GO técnico** com CI verde no SHA exato, reversibilidade local e capabilities fechadas. Publicação fechada depende de instrução própria. |

## 5. Matriz de provas adversariais

| Caso | Prova exigida |
| --- | --- |
| REQ-065, REQ-035, TECH-061 | Uma noite, mais de 14 noites e check-in futuro a menos de 14 dias. Período misto ou incompleto recusa sem cobrança; saída é exclusiva. |
| INV-1/2, CONC-9 | Direct × Direct na mesma noite; Request × Direct com mudança real de custódia; revarredura com concorrente tardia. Um vencedor, sem duplicação e com obrigações da Request resolvidas no mesmo commit. Barreira de ocupação demonstrada para W24. |
| INV-6, CONC-8 | Dois Directs com mesmas fontes de Crédito, incluindo noites distintas, suspensão de Membership, lote que vence sob trava, empate FEFO. Simular Garantia liberada por concorrente ou reversão que repõe saldo. Direct não usa liberação própria nem salta lote disponível anterior. |
| TECH-031, PD-009 | Snapshot sem noite ou versão, PRL ou parâmetro ausente e política revogada. Revisão alterada antes da cobrança recusa sem PSP; alteração pós-pagamento abre recuperação sem efeitos de reserva ou ledger. |
| TECH-080/082/083 | Cobrança aprovada sem retorno, carência prevista, webhook repetido/invertido, timeout, mesma chave e Fee igual em outro período, pagamento Request ↔ Direct. Corrida confirmação × estorno nas duas ordens, um único desfecho financeiro compatível. |
| Banco e preservação | `luxtory_app` tenta gravar efeito parcial, snapshot de outra transação, antecipar constraints ou completar após o fechamento. Quatro invariantes, AAL2/RBAC/RLS e capacidades protegidas, replay com mesmo resultado. Provas focais de PRL W16, ledger W17, política W18, Billing W19, depósito W20 e Request W21/W22. |
| UX | Calendário discrimina dias, revisão separa Créditos de Fee, não exibe reserva antes do commit ou estorno concluído antes do PSP. A retomada preserva a tentativa. |

## 6. Referências de experiência e decisão de entrada

A Luxtory2.0 em `c9f9a200` oferece referências para calendário com saída exclusiva, revisão com Créditos e Fee
separados e navegação ao detalhe. O T6.2 orienta o cenário de membro autenticado sobre Inventário real. A W23 usa o
adaptador fake através do fluxo normal e provas próprias de CONC-8/9. O legado de intervalo misto, atalho administrativo
de pagamento, troca por depósito e RPCs fica fora do contrato.
[Calendário legado](https://github.com/Luxtory/Luxtory2.0/blob/c9f9a200c98846b6e7817b139b1ad0312003504b/src/components/clube/luxchange/DestinoCalendarioSheet.tsx#L154-L222)
· [Revisão](https://github.com/Luxtory/Luxtory2.0/blob/c9f9a200c98846b6e7817b139b1ad0312003504b/src/components/clube/luxchange/LuxchangeCheckoutSheet.tsx#L284-L306)
· [T6.2](https://github.com/Luxtory/Luxtory2.0/blob/c9f9a200c98846b6e7817b139b1ad0312003504b/supabase/functions/e2e-full-test-suite/index.ts#L1489-L1565).

**GO técnico para o desenho, HOLD para E1.** O fundador precisa autorizar E1 e ratificar a regra de revisão da
seção 2D. Os riscos residuais de integridade e concorrência têm provas de entrada no C1/C2; sem evidência, o
respectivo checkpoint permanece em HOLD. P-11 e D2 seguem para o go-live. Este C0b encerra com documentação.

## 7. Execução da E2

C1 aprovado em `21d377f` (CI `46326103326`) e execução da E2 autorizada pelo fundador. A revisão vincula cada versão,
mesmo quando o total é preservado. A confirmação e a consulta do pagamento usam a chave e o corpo aceito. A consulta
reutiliza a rota de iniciação, com projeção do estado persistido e sem repetir a cobrança. Quando falta a referência
do PSP, a conciliação consulta a chave original do pagamento Direct. Esse ramo preserva a recuperação vigente da Request.
As rotas de API são exercitadas em banco descartável. A jornada e o consumo de notificações entram na E3.
A abertura consulta a idempotência dos commands na transação do pagamento. Colisão com command já registrado
recusa antes do PSP. Se outro command registrar a chave após a cobrança, a recusa do executor aciona a recuperação
do Direct pela intenção verificada, sob a trava de pagamento do Billing.

## 8. Execução da E3

C2 aprovado em `bbff763` pela CI `46512238859`. A E3 usa a Área do Titular, o mês de seleção já usado na Request,
a Carteira, a lista e o detalhe de reservas e a Central de Notificações. Prévia no servidor. A tela consulta a
tentativa persistida em leitura separada dos atos de pagar e confirmar, reutilizando a projeção do Billing para
evitar um POST que poderia iniciar cobrança. A revisão usa a política da versão mostrada. O C3 exercita os
estados reais com PSP fake e PostgreSQL descartável, as regras de saída exclusiva e o isolamento por party.

## 9. E4 e checkpoint C4

Fundador autorizou exclusivamente a E4 em 2026-12-02, sem merge, deploy, migration 75 em Production, ativação, PSP
real ou parâmetros reais. Base C3 `db837ad`, árvore `5e7dade`, CI `46702467071` com lint, typecheck, test, e2e e
security aprovados; `migrate` e `deploy` pulados. Main `772adcf` sem mudanças posteriores.

| Etapa | HEAD | CI | Entrega |
| --- | --- | --- | --- |
| E1 | `21d377f` | `46326103326` | migration 75, completude de `create_direct`, FEFO, vínculo financeiro e corridas |
| E2 | `bbff763` | `46512238859` | contratos, command, Billing, recuperação e conciliação |
| E3 | `db837ad` | `46702467071` | jornada do Titular, leituras, Carteira, reservas e notificações |
| E4 | PR #114 | CI do SHA final | auditoria, prova das capabilities fechadas, runbook e registros |

**Auditoria.** Cada caso da seção 5 tem prova nomeada nas suítes W23: vínculo e cruzamentos Request ↔ Direct,
completude e antecipação da constraint (E1); FEFO com empate, vencimento sob trava e liberação ou reversão
concorrente; Direct × Direct na mesma noite, saldo e pagamento; Request × Direct com revarredura e mudança real de
custódia; barreira de ocupação para Luxplus (E1/E2); idempotência, revisão alterada antes e depois do PSP, webhook
repetido ou invertido, corrida confirmação × estorno nas duas ordens e tentativa sem registro no PSP (E2); uma noite,
entrada em cinco dias, 16 noites, saída exclusiva, período misto recusado, retomada, reserva só após o commit e
estorno só após o PSP (E3). Segurança conferida no código: sessão do Titular com representação revalidada, RLS por
party nas leituras, payload da notificação restrito a IDs e datas, log sem dados pessoais e chave da tentativa na
URL sem efeito fora da sessão (`Referrer-Policy` restritiva).

**Lacuna corrigida.** Nenhuma prova exercitava o Direct no estado de uma publicação fechada. A E4 acrescenta um
cenário em `tests/features/luxchange/direct-flow.db.test.ts`: com K4, K5 e K7 sem linha, prévia e pagamento
respondem 503 sem chamada ao PSP, a confirmação sem tentativa responde 404 e nenhuma linha de pagamento, reserva,
lançamento, Fee, snapshot ou operação é gravada. Nenhuma mudança de código de produção, migration ou contrato.

**Gates locais.** Na árvore final (C3 + prova E4): lint (ESLint e Prettier), typecheck, Design System 56/56,
`db:check` com 75 migrations em up → down → up e build aprovados. As quatro suítes Direct passaram 43/43 (E1 19,
E2 21, notificação 1, leitura de reservas 2), com as quatro invariantes vazias após cada cenário E2, e
`trace --expect REQ-065,REQ-096,REQ-097,INV-2,INV-6,CONC-8,CONC-9` cobriu 7/7. A cobertura integral local aprovou
2.493/2.500 testes. As sete falhas foram de carga do WSL: seis timeouts e um job global de conciliação que, após
mais de 60 s entre cenários, devolveu um pagamento aprovado sem desfecho deixado por um cenário anterior. Os quatro
arquivos passaram isolados (89/89). A cobertura e o E2E integrais têm como evidência a CI do SHA final; o E2E não foi
repetido localmente porque a E4 não altera código de produção.

**Publicação fechada.** O merge executa a migration 75 e publica as rotas e telas com as chaves fechadas. Sem K4,
K5 e K7, nenhuma rota Direct grava pagamento, reserva ou ledger. Permanecem desativadas todas as capabilities, em
especial K4 `credits`, K5 `payments`, K6 `luxchange_deposit` e K7 `luxchange_exchange`. Validação mínima antes e
depois da publicação: [runbook W23](../how-to/operacao.md#preparar-a-w23-em-produção-luxchange-direct).

**Dependências do go-live econômico.** PSP real com aprovação validada na fonte e consulta que distinga ausência
definitiva de resposta atrasada; P-11 (cancelamento comercial); D2 (backup e restauração testados); política
`luxchange_direct`, PRL e parâmetros reais; limites Upstash; migration de ativação. Nenhuma delas bloqueia a
publicação fechada.

**Riscos residuais.**

- Uma tentativa sem registro no PSP permanece `pending`, sem nova cobrança, até o adaptador real distinguir ausência
  definitiva de resposta atrasada. Sem efeito com K5 fechada; critério de aceite da integração do PSP.
- O Direct ainda não tem cancelamento comercial pelo Titular: depende da P-11. Sem efeito antes da ativação.
- Depois de qualquer intenção Direct persistida, o `down` da 75 recusa por desenho; a reversão passa a ser só de
  código. Sem efeito enquanto K5 estiver fechada.
- Prévia e pagamento compartilham com a Request as cotas de leitura e envio. Considerar o volume conjunto ao definir
  os limites antes da ativação.
