# Threat Model: payments — pagamento, Fee, estorno, settlement e webhook (W19)

- **Date**: 2026-11-22
- **Author(s)**: agente de engenharia (revisão: fundador + auditoria independente)
- **Status**: Draft (PR draft da W19)
- **Scope**: `app.payment`, `app.fee_charge`, `app.fee_charge_reversal`, `app.refund`, `app.settlement`,
  `app.webhook_inbox`, K5 `payments`; port `PaymentGateway` e fake; `POST /v1/webhooks/psp/{provider}`; job
  `reconciliation`; `/admin/financeiro`
- **Linked spec**: `docs/specs/billing.md`
- **Linked ADR(s)**: ADR-0035, ADR-0033, ADR-0032, ADR-0024

## 1. Overview

A W19 cria a primeira superfície que move dinheiro e o primeiro endpoint chamado por terceiro (PSP). Entrega a
infraestrutura com a K5 fechada e sem PSP real: nenhuma cobrança é possível em Production.

## 2. Assets

- Integridade dos valores cobrados, estornados e apurados (dinheiro em unidade mínima + moeda).
- Unicidade dos efeitos (uma cobrança, um Fee, um estorno ativo, um settlement por chave).
- Estado financeiro monotônico.
- Segredo do webhook; credenciais futuras do PSP.
- Separação das categorias econômicas (REQ-094) e confidencialidade dos valores por party.

## 3. Trust boundaries

PSP → endpoint de webhook (Internet, não autenticado na borda) → servidor → PostgreSQL. Navegador → servidor (sessão,
delegação). Servidor → PSP (saída). O papel `luxtory_app` é tratado como potencialmente comprometido (ADR-0024 §3).

## 4. STRIDE

| Ameaça | Cenário | Mitigação |
|---|---|---|
| **S** Spoofing | Terceiro forja webhook "aprovado"; usuário paga em nome de outra party | HMAC do provedor sobre `timestamp.corpo` verificado antes de qualquer acesso ao banco, comparação em tempo constante; provedor da rota = provedor configurado; pagamento só por quem representa a party (`app.lock_own_use_representation`); Fee exige pagador = party que age |
| **T** Tampering | Alterar valor, regredir estado, reusar pagamento em outra operação, estornar acima do pago, apurar Fee revertido | K5; colunas imutáveis por gatilho; transições monotônicas no banco; `fee_charge` único por operação e por pagamento; valor do Fee recalculado no banco com as versões do snapshot; Σ estornos não falhos ≤ valor; reversão × settlement mutuamente exclusivos sob a trava do pagamento; append-only |
| **R** Repudiation | PSP ou operador nega um evento; Admin nega um estorno | `webhook_inbox` com id do evento, hash do corpo e resultado; toda escrita econômica aponta para a operação (ator, papel, instante) com auditoria do executor |
| **I** Information disclosure | Payload do PSP com dado pessoal em log/banco; valores por party expostos | Inbox guarda só hash, tipo e resultado; logs com ids técnicos e códigos (TECH-100); RLS sem leitura por `anon`/`authenticated`; relatório só para Admin, agregado por categoria |
| **D** Denial of service | Inundação do webhook; job lento | Limite de corpo (64 KiB) e rejeição por assinatura antes do banco; inbox deduplica; job com orçamento de tempo e itens independentes; travas em ordem total com `lock_timeout` |
| **E** Elevation of privilege | Escrita direta pelo papel da aplicação; categoria de settlement indefinida; fake em Production | K5 sem linha; commands permitidos por tabela no banco; só `luxchange_fee` habilitada; `PAYMENT_GATEWAY=fake` invalida o ambiente em Production |

## 5. Abuse cases

- **Replay de webhook**: mesmo evento → `UNIQUE(provider, event_id)`; evento antigo reassinado fora da tolerância →
  401; evento legítimo atrasado → transição monotônica não regride.
- **Duplo clique no pagamento**: mesma chave → mesmo pagamento; chave nova → outro pagamento, mas só um vincula Fee
  (`UNIQUE(operation_id)`); o órfão é estornado pela conciliação.
- **Corrida vínculo × estorno**: ambos travam o pagamento; com estorno, o vínculo é recusado; com vínculo, o estorno
  órfão é recusado.
- **Termos alterados após a cotação**: o banco recalcula o Fee com o snapshot; valor diferente → recusa → estorno.

### W24/E2 — Luxplus (2026-12-03)

| Ameaça | Mitigação | Prova |
| --- | --- | --- |
| T-2401 Tampering — conciliação estorna compra Luxplus confirmada (pagamento sem Fee lido como órfão) | Dois vínculos legítimos no Billing: Fee não revertido ou settlement `luxplus` (`settlement.payment_id`); `lockPayment`, `paymentsNeedingRefund`, `reconciliationSummary` e o command `reconciliation` o reconhecem; `refund_open` também recusa (migration 76) | `luxplus-flow.db.test.ts` (conciliação após a compra; command direto → `ERR_STATE_TRANSITION`) |
| T-2402 Tampering — pagamento de outra party, autor, tentativa, finalidade, valor ou versão confirma a compra | `matchesLuxplusPayment` e `recordLuxplusSettlement` sob a trava do pagamento; `settlement_write` e a constraint diferida conferem de novo | IDOR e conflito de chave; D3 com total igual |
| T-2403 Repudiation/Tampering — nova cobrança após resposta perdida ou repetição | Mesma chave → mesma tentativa; consulta ao PSP pela chave local; conciliação nunca cria cobrança | resposta perdida; PSP sem registro |
| T-2404 Tampering — confirmação e estorno concorrentes | Classe 8: o estorno vencedor impede o settlement (`payment_refunded`); a compra vencedora torna o estorno inválido | duas ordens com trava de cerca |


- Servidor comprometido com a credencial do `luxtory_app`, após a ativação da K5, pode gravar `approved` sem o PSP ter
  aprovado (o banco não fala com o PSP). Mitigação futura: conciliação com o PSP real compara cada `approved` com a
  consulta do provedor. Antes da ativação, nenhuma escrita é possível. **Condição obrigatória para ativar a K5 (fundador, 2026-11-23):** validação confiável da aprovação pelo PSP real. Como o banco não fala com o PSP, um servidor comprometido com a credencial do `luxtory_app` poderia gravar `approved` sem aprovação real; antes da ativação, o adaptador do PSP contratado precisa confirmar cada aprovação na fonte do provedor (webhook autenticado pelo protocolo dele e/ou consulta servidor-a-servidor) e a conciliação precisa comparar todo `approved` com o provedor, alertando divergência. Nada disso é implementado na W19 (sem integração fictícia); é critério de aceite da wave que integrar o PSP.
- O PRL total do Fee só fica amarrado às noites do snapshot na W20/W21.
- Sem limitador por IP no webhook (o PSP não tem origem fixa garantida); a assinatura barra o custo de banco.

### W27 — inadimplência: débito, restrição, venda e recebimento (E0b/C0b, 2026-12-10, R1–R4 ratificadas; não implementada)

Escopo: `debt`, `debt_entry`, `delinquency_restriction`, `delinquency_authorization`, settlement `delinquency_debt`,
variante do `confirm_rental`, K10; rotas Admin de [`billing.md`](../../specs/billing.md) §9.5. Decisão:
[ADR-0038](../../adr/0038-inadimplencia-debito-destinacao-e-venda.md). Superfície nova: só Admin; o Titular ganha
recusa e notificação.

| Ameaça | Mitigação | Prova planejada |
| --- | --- | --- |
| T-2701 Spoofing/Elevation — conta Admin tomada restringe Titular ou vende Direito de Uso | MFA, base registrada, auditoria do executor; K10 fechada até as condições do plano §12.6 | T18 |
| T-2702 Elevation — autorização ou restrição presumida por seed, fixture ou default | Só existem por command com instrumento referenciado; nenhum seed; predicado efetivo exige débito com saldo | T2 |
| T-2703 Tampering — venda além do necessário ou duas vendas concorrentes sobre a mesma margem | Limite líquido ≤ saldo − pendentes; trava 4; cadeia `debt_entry` com sucessor único e `CHECK ≥ 0` | T9, T15 |
| T-2704 Tampering — quitação por dinheiro pendente | `destination` não altera o saldo (`CHECK`); só `payment`/`correction` reduzem; settlement só no recebimento | T10, T11 |
| T-2705 Tampering/Repudiation — pagamento fictício ou mesma transação quitando dois débitos | Atestação do Admin com referência financeira estruturada; `UNIQUE (tipo, referência normalizada)`; repasse uma vez por contrato; leitura "quitação atestada" | T11, T12 |
| T-2706 Tampering — receita fictícia ou excedente zero | `delinquency_debt` só com valor aplicado; `titular_net` só da sobra; `amount_minor ≥ 1`; soma = repasse | T11, T13 |
| T-2707 Elevation — variante usada para contornar garantias do fluxo voluntário W25 | Âncora XOR; ramo de oferta de `assert_rental_complete` literal; ramo novo com verificações próprias | T8, T9 (suíte W25 inalterada) |
| T-2708 Information disclosure — débito ou valores visíveis ao Titular ou em log | RLS sem leitura `authenticated`; notificações sem valores; referências sem dado pessoal; logs com ids e códigos | T18 |
| T-2709 Denial of service — restrição bloqueando regularização ou atos de encerramento | Lista fechada "nunca bloqueia" (ADR-0038 §3) | T3 |

Riscos residuais (aceitos só com ratificação do fundador):

- **Quitação atestada (R2):** um Admin mal-intencionado pode atestar pagamento inexistente; não há conciliação por
  máquina até o PSP (P-2). Mitigação: auditoria por ator e referência única; revisão operacional fora do sistema.
- **L1–L3:** repasse parcial ou divergente, canal inadimplente e cancelamento de locação não têm tratamento no sistema;
  por isso a K10 só é ativada com procedimento aprovado para pagamentos, repasses parciais, não recebimento e
  cancelamentos (plano §12.6 e §13).
