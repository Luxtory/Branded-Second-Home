# Reserva de uso próprio (W12)

> **W20 (ADR-0036):** a reserva de uso próprio Co-Owner cedida pelo depósito Luxchange termina `cancelled` pela
> transição própria `cession` (só `deposit_capacity`, reserva inteira, sem classe nem restituição); contrato em
> [`luxchange.md`](luxchange.md) §5.1. Os commands e efeitos deste módulo não mudam. Na leitura, a natureza `cession` da
> última transição vira a situação **"Cedida ao Luxchange"** (Titular e Admin; nunca "Cancelada"), com a seção "Cessão
> ao Luxchange" no detalhe do Titular ([`luxchange.md`](luxchange.md) §5.4).

## 1. Fontes e escopo

Fontes: 01 BR-052, BR-103–BR-112, BR-151, BR-162, BR-163, BR-165, BR-166; 02 REQ-030–REQ-035, REQ-037, REQ-039, REQ-042,
REQ-097, REQ-098, REQ-100, PD-002, INV-1, §15 itens 1, 2 e 4; 03 ADR-003, TECH-021–TECH-023, TECH-026, TECH-027,
TECH-040, TECH-042, TECH-043, TECH-045, TECH-050–TECH-056, TECH-110, §13. Esta spec aplica essas regras; não substitui o
texto canônico. Decisão: [ADR-0026](../adr/0026-reserva-de-uso-proprio-autorizacao-no-banco-e-ativacao.md); plano:
[`docs/plan/w12-reserva-de-uso-proprio.md`](../plan/w12-reserva-de-uso-proprio.md); ameaças:
[`booking`](../security/threats/booking.md).

Dona: REQ-034, REQ-035, REQ-037, PD-002, INV-1 (com TECH-023, TECH-045, TECH-051 `create_own_use_booking`, TECH-055
estado `confirmed`; EC-1, EC-2, EC-4 na parte de reserva; CONC-1, CONC-2, CONC-3). Fora: cancelamento, no-show,
`restore`, liberação de ocupação, `advance_booking_states` e `correct_use_right` (W13); seleção Luxtory e convidados
(W14); fechar ofertas e Requests concorrentes (TECH-024, W17+); `reserved_right` devolvido (W21/W22, D4); transferência
(W28); reconciliação (W30); telas Admin de reserva. W13: §10.

## 2. Modelo

- `app.booking` (`03` §3.1): `channel` (lista fechada dos seis canais; só `own_use` aceito na W12), `holding_id` (a
  holding da época, imutável: identifica quem reservou mesmo depois de uma transferência), `stake_id` (Co-Owner) ou nulo
  (Owner), período `[checkin_date, checkout_date)` (ADR-003, PD-002), `state` (lista do TECH-055; nasce `confirmed`),
  `opened_by_operation` (uma reserva por operação) e `confirmed_at` — instante de aceite pelo mecanismo de reserva
  (`clock_timestamp()` na validação da linha), nunca o instante físico do COMMIT nem garantia de visibilidade. Sem
  UPDATE nem DELETE na W12; política e cancelamento chegam com a W13.
- `app.date_occupancy.booking_id` ganha a FK para a reserva da mesma Second Home.
- `app.capability_activation` (`own_use_booking`): ativação privilegiada, só o dono do schema escreve; nasce vazia.

## 3. Command `create_own_use_booking`

Entrada: `second_home_id`, `checkin_date`, `checkout_date`; a party representada vem do ator (TECH-050). Autoridade
Titular, sem Membership (TECH-051, REQ-034). Uma única entrada: a Server Action da Área do Titular (emenda D6 do
roadmap; uma rota REST seria adaptador fino sobre o mesmo handler quando houver consumidor fora da web).

Ordem (TECH-054/TECH-053): guard → idempotência → `BEGIN` → ativação (fechada: rollback, sem recusa gravada) → noites
(0 → `ERR_STAY_LENGTH`) → representação revalidada e travada (`FOR SHARE` na delegação; holding vigente) → Co-Owner com
mais de 14 noites → `ERR_STAY_LENGTH` → trava da Ação (classe 4) → travas das noites em ordem crescente (classe 5) →
revalidação → reserva → por noite, em ordem crescente: Co-Owner fecha `spe_pool`, abre `reserved_right` e consome;
ocupação `own_use` → auditoria → `COMMIT` → outbox.

Regras: noites seladas e futuras (`now < checkin_at`, TECH-043); custódia `spe_pool` (Co-Owner) ou `owner` (Owner) livre;
Co-Owner com janela aberta para cada exercício e para o 29/02 (abre na base, TECH-042), saldo do bucket e do exercício
de cada noite (REQ-030, TECH-027) e permanência: a sequência de noites consecutivas da Ação com `own_use` ativa que toca
a reserva tem no máximo 14 (BR-111, BR-112 — uma reserva que preenche o intervalo entre duas soma as três; o 29/02 conta,
REQ-031). Owner: sem janela, rotação, saldo nem limite de permanência (REQ-035, REQ-037).

Horizonte (P-14, D3): só noites seladas existem como capacidade — exercício corrente e seguinte (ADR-0024). Para o Owner
é limite técnico transitório, não regra de produto: a tela diz "calendário aberto até DD/MM/AAAA", nunca uma proibição.

Recusas (REQ-098, TECH-056), na ordem: `ERR_VALIDATION` · `ERR_PERMISSION` · indisponível (ativação ausente, banco) ·
`ERR_STAY_LENGTH` (0 noites; Co-Owner > 14) · `ERR_CAPACITY_UNAVAILABLE` (não selada, passada, custódia inelegível) ·
`ERR_BOOKING_CONFLICT` (noite reservada) · `ERR_WINDOW_NOT_OPEN` · `ERR_USE_RIGHT_BALANCE` (o 29/02 de quem não foi
contemplado cai aqui) · `ERR_STAY_LENGTH` (adjacência). Constraints: `stay_*` → `ERR_STAY_LENGTH`; `window_*` →
`ERR_WINDOW_NOT_OPEN`; `permission_*` → `ERR_PERMISSION`; `custody_*` → `ERR_CAPACITY_UNAVAILABLE`;
`uq_occupancy_active` → `ERR_BOOKING_CONFLICT`; `balance_*` → `ERR_USE_RIGHT_BALANCE`; `booking_*` (vínculo, ativação)
não é recusa funcional — só bug ou forja chegam lá.

Resultado: `booking_id`, datas, noites, `confirmed_at`, consumo por categoria (nulo no Owner). Evento
`booking.own_use_confirmed` (AsyncAPI) com a party que reservou; o consumidor registra a notificação para ela.

## 4. Banco (ADR-0026)

O banco recusa, mesmo por SQL direto do papel da aplicação: qualquer escrita sem a ativação; reserva de outro command,
canal, party sem delegação, holding de outra party ou Second Home; noite passada, não selada, 0 noites ou Co-Owner > 14;
janela fechada; consumo, transição ou ocupação sem a reserva da mesma operação, Ação e noite; reserva incompleta no
COMMIT; adjacência > 14; consumo repetido pela operação; ocupação sobre `reserved_right` aberta por outra operação (D4);
`restore`, liberação, correção, outras transições e escrita em reserva, ledger ou saldo. Condições temporais no instante
de cada escrita (T3); o COMMIT não é reavaliado.

## 5. Idempotência e resultado incerto (D6)

A chave nasce na prévia e acompanha o formulário (padrão W7): duplo clique e reenvio na mesma página devolvem o mesmo
resultado; recusa gravada troca a chave; datas alteradas voltam à prévia, que emite chave nova. O guard continua antes do
replay (executor intocado): com a representação perdida, a mesma chave devolve `ERR_PERMISSION`. A ativação é conferida
dentro da transação, então o replay de chave confirmada funciona mesmo depois de uma desativação.

**Resultado incerto (corrigido na auditoria do PR #78, 2026-11-02).** A recuperação é só a idempotência do executor,
presa à chave da operação e à autoridade vigente: resposta perdida, indisponibilidade ou funcionalidade fechada mantêm a
chave no formulário, e o reenvio é replay da mesma reserva (redireciona ao detalhe) ou recusa do guard antes do replay
(representação revogada → `ERR_PERMISSION`). Recusa gravada troca a chave. Não há consulta por Second Home e datas: a
versão anterior a fazia e, com um usuário representando duas holdings, apresentava como "já confirmada" a reserva de
outra holding numa tentativa que colidiu (reproduzido em `own-use-booking.db.test.ts`, "resultado incerto: só a
idempotência do executor"). Tradução pura em `presentation/own-use-outcome.ts`. Nenhum caminho cria uma segunda reserva:
mesma chave → replay ou recusa antes de executar; chave nova → `ERR_BOOKING_CONFLICT`; no banco, ocupação única e consumo
único.

**Limite: perda completa do estado da página.** A chave vive só no formulário. Se ela se perde (aba fechada, recarga,
outro aparelho), não há replay automático garantido, e nada a recupera por coincidência de datas nem por estado
persistido novo. A consulta substitui o replay: a página nova lê o banco, então uma reserva que chegou a ser confirmada já
aparece no calendário como reserva do Owner/desta Ação (o toque mostra tipo, período e situação), em `/titular/reservas`
e no detalhe, e a prévia sobre as mesmas noites diz "Já há reserva … em …" e não oferece confirmação. Uma tentativa
nova, numa aba antiga, só pode receber `ERR_BOOKING_CONFLICT` ("Uma ou mais noites já foram reservadas."), sem segunda
reserva. Se a primeira não chegou a gravar, as noites seguem livres e a prévia oferece a confirmação de novo. Prova: E2E
de confirmação (`own-use-booking.spec.ts`): a página reaberta, sem a chave, mostra a reserva e a prévia com o motivo.

## 6. Leitura do Titular (TECH-052)

Linhas por RLS (holding vigente representada); campos por privilégio de coluna: `booking` (id, Second Home, canal,
datas, estado, `confirmed_at`), `use_right_balance` (a própria Ação), `second_home_date` (noites seladas), `date_custody`
(`holder_kind` e fechamento) e `date_occupancy` (noite e liberação) — disponibilidade como fato, sem Ação nem reserva de
terceiros —, e `notification` (a party representada).

**Reserva pertence à holding da época (E5b, 2026-11-01).** A política de `booking` é
`EXISTS (holding h WHERE h.id = booking.holding_id)` sob a RLS da W8 em `app.holding` (delegação ativa e vigente do
usuário + holding vigente): o Titular lê só as reservas da holding que representa agora — nunca as de outra Ação da mesma
Second Home, as de um titular anterior da Ação (transferência) nem reservas sem Ação da Second Home do Owner; o ex-titular
perde o acesso quando a holding termina. `channel` entrou no `GRANT` de coluna por decisão do fundador (opção 1):
revela só o tipo das próprias reservas. Holding, Ação e operação seguem sem `GRANT` (nem para filtrar). Provas:
`own-use-booking.db.test.ts` ("o canal persistido aparece só nas reservas da própria holding…": canal, id forjado, SQL
direto como `authenticated`, filtro por coluna sem `GRANT`, transferência de Co-Owner e de Owner).

**Transferência e dependência da W28 (BR-344 a BR-346, REQ-093).** A W12 não transfere; a política acima só decide
leitura. A mudança de holding não toca reserva, ocupação nem consumo (BR-344: a reserva não se extingue): o teste de
transferência confere reserva `confirmed`, noites ocupadas e consumo da operação intactos, e o calendário do adquirente
mostra essas noites como indisponíveis — sem expor a reserva nem dados do transmitente. O saldo remanescente já é líquido
do consumido (BR-345), e as posições de rotação seguem na Ação (BR-346), sem mudança na W12. Fica para a W28 (registrado
no roadmap): quem vê e exerce, depois da transferência, as reservas futuras que sobrevivem (REQ-093), sem expor dados
pessoais do transmitente ao adquirente; até lá, nenhuma tela da W12 promete esse acesso.

**Calendário (E5b).** Uma única transação só de leitura, `REPEATABLE READ` (`withUserThenServerRead`): primeiro, como
`authenticated` e com as claims do usuário, a RLS prova a holding; depois, no mesmo snapshot, o papel da aplicação lê só
o que a RLS não alcança (janela, ativação). A página lê sob essa RLS as noites seladas, a custódia aberta, a ocupação ativa, as reservas e os
saldos da holding e entrega a situação de cada noite já resolvida no servidor (`started` · `mine` · `unavailable` ·
`closed` · `leap-other` · `available`). A janela da Ação vem da mesma função de domínio do command, com os fatos da
formalização e do sorteio lidos pelo servidor só depois de a RLS provar a representação; a saída é só a janela desta Ação.
O 29/02 aparece como noite adicional apenas com saldo `leap` > 0 da Ação, janela aberta e custódia elegível.

**Reservas fechadas (ADR-0026, auditoria do PR #78).** A fonte da apresentação é a própria ativação privilegiada
(`BookingStore.isActivated`), lida pelo servidor no mesmo snapshot (`bookingOpen`); a interface nunca decide. Sem a
ativação, calendário, disponibilidade, prévia e reservas seguem consultáveis; um aviso informa que novas reservas ainda
não estão abertas e nenhuma confirmação é oferecida ("Noites livres. Novas reservas ainda não estão abertas."). A prévia
devolve `bookingOpen` a cada pedido, então uma mudança da ativação aparece na próxima prévia ou recarga. O command
continua conferindo a ativação dentro da transação (fechada → nada gravado).

**Prévia (E5b).** Server Action `previewOwnUseBookingAction`: a RLS prova a holding e o servidor confere as regras do
command (`previewOwnUseBooking`, mesmas portas e funções de domínio) no mesmo snapshot `REPEATABLE READ` só de leitura
(`withUserThenServerRead`), sem travas nem escrita, reunindo todos os motivos; intervalo limitado a 800 noites; a chave de
idempotência nasce só numa prévia válida com as reservas abertas. A reserva já existente da própria holding é motivo
específico ("Já há reserva do Owner/desta Ação em …"), não "indisponível". Nunca decide: a confirmação revalida tudo no
banco. O snapshot dá consistência (autorização e fatos do mesmo instante), não vigência: uma revogação posterior a ele não
é vista pela prévia, e o command confere a representação de novo no instante da confirmação. Risco e custo: STRIDE
T-1208.

## 7. Telas (E5b, depois da revisão E5a)

Calendário por holding (meses com categoria, 29/02, disponível · sua reserva · indisponível · ainda não reservável ·
passada; saldo por categoria e abertura da janela no Co-Owner; "calendário aberto até"), formulário com datas nativas →
prévia calculada no servidor → confirmação; lista de reservas e detalhe; central de notificações só leitura. Componente
`lx-calendar` no Design System. Mobile-first a partir de 320 px (ADR-0009). Terminologia: "noites", "Direito de Uso"
(Co-Owner), "uso próprio" (Owner); nunca "diária(s)" nem "cota" (REQ-100).

Seletor de período (checkpoint E5a; modelo híbrido, linguagem visual, grade de 44 px, Owner sem classificação sazonal e
legenda condicional aprovados pelo fundador em 2026-10-31; refinamentos da v2.1 aguardam a revisão visual final antes da
E5b): os campos de data nativos continuam a entrada canônica do formulário, e o calendário interativo, sincronizado com
eles, escolhe entrada (1º toque) e saída (2º toque). Um período contínuo por reserva (D5). A noite da data de saída não é
usada (PD-002), então uma noite indisponível pode ser a data de saída; com a entrada escolhida, datas posteriores que não
servem de saída ficam sem ação e explicam o limite. Conflitos (noite indisponível, passada, fora do calendário, janela não
aberta, 29/02 sem o direito, saldo, permanência) são explicados no resumo com o que fazer, nunca ajustados
automaticamente; período impossível não mostra saldo projetado; "Confirmar reserva" só habilita depois de uma prévia
válida do servidor para as mesmas datas; sem preço por noite. Sem JavaScript, só os campos de data funcionam — o fluxo
completo sem JavaScript não é prometido. Datas civis da Second Home: a E5b recebe "hoje" e as noites do servidor, no fuso
da Second Home, e nunca deriva a data civil do fuso do navegador. Contrato visual e de teclado: `lx-calendar` em
`docs/reference/design-system.md`.

### Apresentação de reservas e canais (decisão de interface, checkpoint E5a v2.4)

Separação conceitual preservada: **disponibilidade** (a noite está livre ou não — `date_custody`/`date_occupancy`, sem
dizer de quem), **reserva** (`app.booking` da holding que o usuário representa, com período e estado) e **canal**
(`booking.channel`, TECH-023). O calendário nunca deduz o tipo de uma reserva pela cor, pela categoria sazonal ou pela
custódia: mostra canal e estado persistidos.

- **Calendário**: uma só aparência para as reservas da holding representada — "Reserva desta Ação" (Co-Owner) ou
  "Reserva do Owner": quem usa a tela representa uma party (`identity` §14), então "sua" seria impreciso. Nenhuma cor por
  canal. Tocar ou dar Enter num desses dias mostra, na linha de retorno, o tipo, o período e a situação (ex.: "Reserva
  desta Ação · Uso próprio · Direito de Uso · entrada 07/02, saída 10/02 (3 noites) · Confirmada"); a E5b acrescenta o
  link para o detalhe da reserva. Reservas de terceiros aparecem só como "Noite indisponível" — sem identidade, mecanismo,
  operação ou valores (as permissões da W12 já não os expõem).
- **Lista de reservas** (E5b): cada reserva com tipo, período, noites e situação; filtro por tipo só quando houver mais de
  um canal operando.
- **Não confirmado não é reserva**: solicitação pendente, oferta, depósito, autorização comercial ou disponibilidade
  comercial nunca aparecem como reserva confirmada.
- **Rótulos por canal** (apresentação; nomes do `02`). A W12 produz e exibe só `own_use`; cada canal ganha seu rótulo e
  sua regra de autorização de leitura na wave que o implementar — nunca exibido antes de operar:

  | Canal persistido | Rótulo | Exibido como reserva da holding |
  |---|---|---|
  | `own_use` | "Uso próprio · Direito de Uso" (Co-Owner) · "Uso próprio" (Owner) | W12 |
  | `luxchange_request` | "Luxchange · Request" | wave do Luxchange, se a party representada for a solicitante |
  | `luxchange_direct` | "Luxchange · Direct" | idem |
  | `luxplus` | "Luxplus" | wave do Luxplus, se a party representada for a hóspede |
  | `rental_external` | "Locação externa" | wave da locação, para a Ação ofertante |
  | `luxtory_use` | — | nunca: para o Titular é "Noite indisponível" |

  Estados: `confirmed` → "Confirmada" (único produzido na W12); `in_use`, `completed`, `no_show` e `in_exception` ganham
  rótulo na wave que os produzir. Uma reserva cancelada sai da indicação de reserva ativa no calendário, mas permanece
  no histórico (lista e detalhe); a disponibilidade das noites reflete o estado canônico atualizado (custódia e ocupação
  que a W13 definir), nunca presumida livre. A W12 não antecipa essas transições.
- **Dependência aberta (não decidida na E5a)**: a permissão de coluna do Titular em `app.booking` (TECH-052) não inclui
  `channel`. Exibir o tipo persistido exige acrescentar `channel` a esse `GRANT` — as linhas já são restritas pela RLS às
  holdings que o usuário representa, então o canal só revela o tipo das próprias reservas. É mudança de privilégio e de
  migration: só com aprovação do fundador. Sem ela, a E5b mostra período e situação, sem o tipo.
- **29/02** (BR-090 a BR-095, REQ-031, PD-004): para a Ação contemplada no exercício, "29/02/2028 · 1 noite adicional",
  losango no dia, "29/02: noite adicional" na legenda e a nota "O 29/02/2028 foi atribuído a esta Ação neste ano bissexto e
  não desconta do saldo anual de Alta/Super Alta nem de Média/Baixa"; na prévia, "29/02/2028 · noite adicional — não
  desconta do saldo anual". Sem termo de produto novo. Para outra Ação, "não atribuído a esta Ação em 2028" (pode ser a
  saída); para o Owner, noite comum.

### Telas implementadas (E5b)

`/titular/calendario/[holdingId]` (Direito de Uso ou uso próprio, seletor híbrido, prévia do servidor, confirmação pela
Server Action), `/titular/reservas` (tipo, período, noites e situação), `/titular/reservas/[bookingId]` (detalhe, 404
sem oráculo) e `/titular/notificacoes` (central só leitura). Entrada pela Área do Titular ("Uso próprio": Second Homes
que o usuário representa). Componente `OwnUseCalendar` (cliente) sobre o contrato `lx-calendar`; textos em
`presentation/i18n/own-use-pt-br.ts`. Sem a ativação (ADR-0026), a página informa que novas reservas ainda não estão
abertas e não oferece confirmação (§6, "Reservas fechadas"); se a ativação cair entre a prévia e o envio, o command
recusa e a action volta "As reservas de uso próprio ainda não estão abertas." com a mesma chave. Provas no E2E
`tests/e2e/own-use-booking.spec.ts`: Owner e Co-Owner com as reservas fechadas; e confirmação bem-sucedida com a ativação
ligada só no banco descartável do teste (`setE2eOwnUseBooking`) → detalhe, notificação, lista, calendário com a própria
reserva e prévia com o motivo específico → ativação desligada, aviso de volta e nenhuma confirmação. No Co-Owner, o
mesmo teste das reservas fechadas liga a ativação só nesse banco e confirma uma noite: detalhe "Uso próprio · Direito de
Uso", saldo da categoria da noite uma noite menor no Direito de Uso desta Ação, a outra categoria intacta (REQ-030), noite
como reserva desta Ação e prévia com o motivo.

## 8. Aceite

`[INV-1][CONC-1]` reservas concorrentes na mesma noite → exatamente uma, a outra `ERR_BOOKING_CONFLICT` · `[CONC-2]`
saldo contra saldo · `[CONC-3][TECH-045]` adjacência concorrente, inclusive por dois representantes da mesma party ·
`[PD-002]` de 10 a 12/03 consome 10 e 11/03 · `[TECH-110]` 1 noite aceita, 0 recusada · `[REQ-034][EC-1][EC-2]` noite a
noite; adjacentes > 14 recusadas, inclusive preenchendo o intervalo · `[REQ-031][EC-4]` o 29/02 conta para permanência ·
`[REQ-035]` limite só no Co-Owner · `[REQ-037]` Owner sem janela nem rotação · `[TECH-053]` travas em ordem, duas conexões
· `[TECH-050]` representação revogada ou expirada no ponto de decisão → `ERR_PERMISSION` · `[TECH-052]` isolamento entre
Titulares · `[REQ-097]` notificação à party que reservou · escrita direta sem ativação recusada pelo banco · E2E com axe 0.

## 9. Oportunidade futura (sem wave, sem semântica antecipada)

Seleção de múltiplos períodos numa única ação (o legado Luxtory2.0 tinha dias avulsos e criação atômica). Se adotada,
entra antes como decisão de produto (atômica ou parcial), reutilizando o command de um período. Lições do legado que não
se copiam: saldo pelo ano do primeiro período (contraria EC-1), limites com valor padrão técnico (TECH-001), limite de 14
por período sem considerar reservas adjacentes, dia passado por `CURRENT_DATE` (não pelo check-in das 14:00 locais) e
campo de convidado na reserva (P-6, W14).

## 10. W13 — cancelamento, no-show, recuperação, exceção e invalidação

### 10.1. Fontes e escopo

Fontes: 01 BR-123, BR-160–BR-163, BR-280–BR-284; 02 v4.4 REQ-080, REQ-081, REQ-083, REQ-084, REQ-096–REQ-098, PD-010,
§15 itens 10, 12 e 16; 03 v3.16 TECH-022, TECH-023, TECH-026, TECH-040, TECH-043, TECH-046, TECH-051–TECH-056,
TECH-060, TECH-090, TECH-091, TECH-110, §7, §13. Decisão: [ADR-0027](../adr/0027-ciclo-da-reserva-de-uso-proprio-e-autorizacao-independente.md);
plano: [`docs/plan/w13-cancelamento-no-show-recuperacao-e-excecao.md`](../plan/w13-cancelamento-no-show-recuperacao-e-excecao.md);
ameaças: [`booking`](../security/threats/booking.md) (W13). Esta seção aplica os canônicos; não os substitui.

Dona: REQ-080, REQ-081, REQ-083, REQ-084, PD-010; EC-10, EC-12, EC-16; commands `cancel_own_use_booking`,
`declare_no_show`, `open_exception`, `resolve_exception`, `recover_future_capacity`, `correct_use_right` (emenda D2 da
W11); jobs `advance_booking_states` e `flag_no_show_candidates`. Fora: ativação das reservas (migration própria, depois
da W13 em Production e de autorização específica); `reserved_right` devolvido (W21/W22); mecanismos do Club (W18+);
transferência (W28); selo e reconciliação (W30); correção de expiração (fechada, emenda do roadmap); rotas REST (adiadas).

### 10.2. Estados e transições (TECH-055)

| Transição | Quem | Condição no instante do banco |
|---|---|---|
| `confirmed → in_use` | sistema (`advance_booking_states`) | `at ≥ 1º checkin_at` |
| `in_use → completed` | sistema | `at ≥ checkout_at` (10:00 locais do `checkout_date`, fuso IANA); job atrasado faz `confirmed → in_use → completed` na mesma execução |
| `confirmed`/`in_use → cancelled` | Titular | ≥ 1 noite não iniciada; termos esperados = termos calculados |
| `in_exception → cancelled` | Titular | P-A: regras normais; P-B: Co-Owner só tempestivo, Owner a qualquer tempo |
| `confirmed`/`in_use → no_show` | Admin + autorização `no_show` | `1º checkin_at ≤ at < checkout_at` |
| `confirmed`/`in_use → in_exception` | Admin | `at < checkout_at`; tipo P-A (motivo da PD-010) ou P-B (apuração do REQ-084) |
| `in_exception → confirmed`/`completed` | Admin | resolução única; `confirmed` só com `at < checkout_at` e `completed` só com `at ≥ checkout_at` (P-A e P-B sem comprovação) |
| `in_exception → cancelled` | Admin + autorização | P-A: `exception_cancellation`; P-B: `invalidation` |

Histórico em `app.booking_state_transition` (só-inserção, cadeia linear provada no banco) e estado projetado em
`app.booking` por gatilho (ADR-0027 §2). Uma exceção aberta por reserva; `in_exception` ⇔ exatamente uma aberta.

### 10.3. Matriz econômica

"Não iniciada" = `at < checkin_at` da noite, no instante de cada escrita (TECH-043). Noite iniciada ou passada nunca muda.

| Evento | Co-Owner | Owner |
|---|---|---|
| Cancelamento tempestivo (Titular) | `cancelled`, `timely`; libera todas; `reserved_right → spe_pool`; `restore` por noite (bucket e exercício da noite) | `cancelled`, sem classe; libera; `owner` |
| Cancelamento tardio (Titular) | `cancelled`, `late`; libera as não iniciadas; elas `→ forfeited_right`; consumo mantido | `cancelled`; libera as não iniciadas; `owner` (REQ-081) |
| No-show (Admin) | `no_show`; libera as não iniciadas; elas `→ forfeited_right`; consumo mantido | `no_show`; libera as não iniciadas; `owner` |
| P-A aberta / resolvida `confirmed` ou `completed` | só estado; ocupação e custódia inalteradas | idem |
| P-A resolvida `cancelled` (Admin) | classificação no instante (REQ-080): tempestiva = efeitos da BR-280; tardia = não iniciadas `→ forfeited_right`, consumo mantido; nenhuma entrada no Inventário | libera as não iniciadas; `owner` |
| Recuperação (Admin) | `forfeited_right` futura `→ luxtory/inventory/recovered_future_capacity`, com `authorization_ref`; sem `restore`, Crédito ou remuneração (BR-284); origem P-A exige atestação de disponibilidade e compatibilidade com a situação do bloqueio | não se aplica |
| P-B: invalidação | `correct_use_right`: `cancelled`; não iniciadas: libera, `reserved_right → spe_pool`, `correction` (`quantity` = a do consumo; `consumed − quantity`) | `resolve_exception`: `cancelled`; libera as não iniciadas; `owner` |
| P-B: sem comprovação | `confirmed` ou `completed` (§10.2) | idem |

Nada nesta matriz cria Crédito, indenização, compensação, restituição não prevista ou entrada automática no Inventário
Luxtory (PD-010, BR-123, BR-284).

### 10.4. Prazo de 15 dias (decisão funcional expressa do fundador, 2026-11-03)

Tempestivo ⇔ `cancelled_at ≤ checkin_at − 360 h`, inclusive. `checkin_at` é o instante gravado na selagem da primeira
noite (14:00 locais, fuso IANA); 360 h = 15 × 24 h sobre instantes (TECH-040; precedente TECH-044); `cancelled_at` é o
instante do banco na escrita da transição (T3). Implementação: `interval '360 hours'` (nunca `'15 days'`, que usa o fuso
da sessão) e `Temporal.Instant.subtract({ hours: 360 })`; função SQL pura com o instante como parâmetro e gêmea
TypeScript com equivalência testada. Exibição no fuso da Second Home ("até DD/MM às HH:MM"); em fusos com horário de
verão pode aparecer 13:00 ou 15:00; no Brasil, sempre 14:00.

### 10.5. Commands

- **`cancel_own_use_booking`** (Titular, sem Membership; Server Action). Autorizado por representação, command, K2,
  prazo e guard no banco; não exige autorização independente. Entrada: reserva e termos esperados da prévia
  (classificação no Co-Owner e primeira noite afetada). Ordem: guard → idempotência → `BEGIN` → K2 → representação
  (`FOR SHARE`) → classe 4 (Co-Owner) → classe 5 (noites, crescente) → transição (trava a reserva) → por noite:
  liberação, custódia, `restore` → auditoria → `COMMIT` → outbox. Termos diferentes dos esperados →
  `ERR_CANCELLATION_TERMS_CHANGED`, sem efeito; a prévia emite chave nova. Sem noite não iniciada → `ERR_STATE_TRANSITION`.
  Cancelamento só da reserva inteira. Durante exceção, grava a resolução (`titular_cancellation`) na mesma transação.
- **`declare_no_show`** (Admin + base registrada + autorização `no_show`). Janela `[1º checkin_at, checkout_at)`;
  evidência mínima: referência a registro verificável de não comparecimento (administração profissional ou party),
  atestada pelo Admin. Reserva de uma noite ou ausência constatada na última noite: zero noites afetadas, só o estado.
- **`open_exception`** (Admin + base): P-A com motivo da lista fechada da PD-010 (manutenção emergencial, segurança,
  sinistro, caso fortuito, força maior) ou P-B (apuração do REQ-084, com referência do incidente). Notifica a party; na
  P-A, com o prazo local de 360 h.
- **`resolve_exception`** (Admin + base): `confirmed` (`at < checkout_at`) ou `completed` (`at ≥ checkout_at`), sem efeito
  sobre saldo ou custódia; `cancelled` só com autorização
  (P-A `exception_cancellation`; P-B Owner `invalidation`). P-B Co-Owner `cancelled` → recusado (usa `correct_use_right`).
- **`recover_future_capacity`** (Admin + base + autorização `recovery`): só as custódias gravadas na autorização, ainda
  futuras e ativas; emitida depois do no-show ou do cancelamento tardio commitado, nunca em conjunto.
- **`correct_use_right`** (Admin + base + autorização `invalidation`; só P-B de Co-Owner): uma operação resolve a
  apuração, libera, devolve a custódia e corrige cada consumo das noites não iniciadas. Correção de expiração recusada.

Recusas (REQ-098, TECH-056): `ERR_VALIDATION` · `ERR_PERMISSION` · indisponível (K2 ausente) · `ERR_STATE_TRANSITION`
(transição fora da TECH-055, janela do no-show, sem noite afetada, tardio em P-B) · `ERR_CANCELLATION_TERMS_CHANGED` ·
`ERR_CAPACITY_UNAVAILABLE` (custódia fora da regra) · autorização ausente, expirada, revogada, usada ou fora do escopo →
`ERR_PERMISSION`. Constraints do banco mapeadas por prefixo, como na W12.

### 10.6. Banco

| Escrita do `luxtory_app` | Regra |
|---|---|
| `booking_state_transition` (INSERT) | operação pendente do command certo; papel, delegação/`staff_role`; `previous = last_transition_id`; par TECH-055; tempo; K2 |
| Liberação de ocupação (UPDATE de `released_at`, `release_reason`, `released_by_operation`) | transição `cancelled`/`no_show` da mesma operação; motivo coerente (`cancelled`, `no_show`, `exception`, `invalidation`); noite não iniciada; instante do banco; uma vez |
| `reserved_right → spe_pool` | cancelamento tempestivo (Titular ou P-A) da reserva que abriu a custódia, ou invalidação Co-Owner |
| `reserved_right → forfeited_right` | cancelamento tardio (Titular ou P-A) ou no-show; noite não iniciada; ocupação liberada na mesma operação |
| `forfeited_right → recovered_future_capacity` | `recover_future_capacity` com uso de autorização `recovery` que grava essa custódia |
| `restore` | cancelamento tempestivo; aponta o `consume` da operação de criação, mesma noite |
| `correction` | invalidação Co-Owner; aponta o `consume` da noite; uma reversão por consumo (índice único sobre `restore`/`correction`) |
| `booking_exception`, `…_resolution`, `booking_no_show_candidate`, `booking_authorization_request`, `booking_authorization_use` (INSERT) | só pela operação do command dono; uso de autorização validado pelo gatilho |

`app.capability_activation`: `CHECK` aceita `own_use_lifecycle`; nenhuma linha. Sem `UPDATE` em `app.booking`; sem
`EXECUTE` em funções de autorização ou de projeção.

### 10.7. Autorização independente

Fluxo: o Admin registra a solicitação (id opaco) → o fundador dispara o workflow no GitHub Environment com o id e aprova
→ o papel `luxtory_booking_authorizer` chama `app.authorize_booking_action`, que deriva o escopo dos fatos, confere o
esperado e grava a autorização → o Admin executa o command; o banco exige o uso na mesma operação. Escopo, emissão,
validade e execução por finalidade: tabela do ADR-0027 §4. A solicitação registrada não prova legitimidade: o aprovador
verifica os fundamentos por fontes próprias (ADR-0027 §4; roteiro no runbook do autorizador). Criar o Environment, a senha e qualquer acesso a Production
são decisões futuras do fundador, fora da W13.

### 10.8. Chaves, jobs e notificações

- K1 `own_use_booking` (criação) e K2 `own_use_lifecycle` (os seis commands acima); contenção em três degraus (ADR-0027
  §5). Jobs fora da K2.
- `advance_booking_states` e `flag_no_show_candidates`: `SYSTEM_COMMANDS`, `/api/jobs/[job]`, cron diário 17:00 UTC
  (Hobby: uma vez por dia, ±59 min). A cadência é do runbook (TECH-001); nenhum command depende do estado do job.
- Notificações pelo outbox (TECH-091), à party da reserva: cancelamento, exceção aberta e resolvida, invalidação,
  no-show e correção. Recuperação não notifica (BR-284). Contratos AsyncAPI no início da E2, antes do primeiro handler
  que emite evento.

### 10.9. Telas

- Titular: detalhe da reserva → "Cancelar reserva" → prévia (classificação, prazo local, noites afetadas, efeito por
  categoria; Owner: "as noites voltam ao calendário do Owner"; em exceção, a situação e o que muda) → confirmação →
  resultado. Estados no vocabulário da REQ-096 ("Em exceção" como "Em apuração" na P-B). Copy "desta Ação"/"do Owner".
- Admin: `/admin/reservas` (lista por Second Home e estado; "A verificar comparecimento" com o prazo do checkout;
  apurações com o prazo do 1º check-in) e `/admin/reservas/[id]` (noites com custódia e ocupação, histórico, ações com
  prévia, base registrada e solicitação de autorização). MFA; leituras auditadas. Revisão renderizada (E4a) antes da
  integração.

### 10.10. Aceite

`[REQ-080]` 15 dias (360 h) devolve o saldo noite a noite; 14 mantém o consumo; classificação gravada não muda ·
`[REQ-080]` E2E: a consequência aparece antes de confirmar; termos alterados → recusa sem efeito · `[EC-10]` início
parcial: só as não iniciadas viram `forfeited_right` e são recuperáveis · `[REQ-081]` Owner: nenhum movimento de ledger,
custódia `owner`, nada no Inventário · `[TECH-060]` `forfeited_right` não reservável, depositável nem locável ·
`[PD-010][REQ-083][EC-12]` P-A sem restituição não prevista, Crédito ou compensação; resolução auditada; tardia em
`forfeited_right` sem entrada automática · `[REQ-084][EC-16]` invalidação Owner e Co-Owner com autorização; noites
iniciadas inalteradas; sem comprovação → `confirmed`/`completed` conforme o período; Co-Owner tardio e no-show suspensos na
apuração; Owner cancela sem efeito retroativo · `[TECH-110]` correção nunca altera concessão, não duplica `restore`, não
alcança `forfeited_right`; correção de expiração recusada · `[TECH-046]` no-show recusado antes do 1º check-in e em
`checkout_at`; aceito em `checkout_at − 1 µs`, na última noite e em reserva de uma noite · `[TECH-055]` matriz de
transições inválidas · cadeia: duas raízes, anterior desatualizada, bifurcação e anterior de outra reserva recusadas;
transições concorrentes → exatamente uma · resolução `completed` antes de `checkout_at` e `confirmed` depois recusadas ·
cancelamento do Titular aceito sem autorização independente (com representação, K2 e prazo) · P-B forjada com K2: só
suspende tardio do Co-Owner e no-show; Owner e tempestivo seguem; saldo, custódia e ocupação inalterados · autorização: os critérios do plano W13 (§ "Autorização independente") ·
K2 ausente → os seis commands recusados; jobs limitados pelo instante · tabela de ativação com 0 linhas · prazo: −1 µs e
exato tempestivos, +1 µs tardio, fusos com e sem horário de verão · consultas de invariantes vazias após todo teste `db` ·
E2E com axe 0 a 390 e 1440 px, sem overflow de 320 a 1920 px, fluxo por toque a 390 px.

### 10.11. E1 — implementação no banco (2026-11-04, ambiente isolado)

Autorizada pelo fundador em 2026-11-03 só em ambiente isolado; nada em Production. Migrations (dono: agente principal):
`20261104030100_booking_lifecycle_and_independent_authorization` (K2 no `CHECK`, instantes puros, transições, projeção,
guarda, exceção, resolução, candidatos, solicitação/autorização/revogação/uso, papel `luxtory_booking_authorizer`,
regras por transição, efeitos completos no COMMIT, invariantes), `20261104030102_inventory_own_use_lifecycle` (motivos e
regra da liberação; custódia `reserved_right → spe_pool | forfeited_right` e `forfeited_right → recovered_future_capacity`),
`20261104030104_calendar_own_use_restore_and_correction` (`restore`/`correction` presos ao evento, reversão única,
`consumed − quantity` na projeção, invariantes do ledger) e `20261104030106_booking_activation_readiness`
(`app.assert_own_use_activation_ready()`). `db:check` up → down → up; o `down` recusa descartar fatos.

Detalhes de implementação (não mudam decisão; ADR-0027, "Notas de implementação da E1"):

- **Natureza do evento** em `booking_state_transition.kind`: `advance` (job), `cancellation` (Titular), `no_show`,
  `exception_opening`, `exception_resolution` (P-A, qualquer desfecho; P-B sem comprovação) e `invalidation` (P-B
  cancelada: `correct_use_right` no Co-Owner, `resolve_exception` no Owner). O `CHECK` amarra natureza e par da TECH-055;
  a classe e a primeira noite afetada só existem nos eventos que as têm; a base registrada só nos atos Admin. Motivo da
  liberação por natureza: `cancelled`, `no_show`, `exception`, `invalidation`.
- **Termos (D7):** o Titular grava na transição a classe e a primeira noite afetada esperadas; o gatilho calcula no
  instante e recusa a diferença (`cancellation_terms_changed`). Nos atos Admin o banco grava os termos calculados, e a
  classe da P-A de Co-Owner tem de ser igual à da autorização.
- **Efeitos completos no COMMIT:** para `cancelled`/`no_show`, exatamente as noites não iniciadas no instante da
  transição são liberadas pela operação, com o motivo do evento; no Co-Owner cada `reserved_right` aberta pela criação é
  sucedida por `spe_pool` (tempestivo, invalidação) ou `forfeited_right` (tardio, no-show), com `restore` (tempestivo) ou
  `correction` (invalidação) do consumo da criação; no Owner nada se move. A recuperação move exatamente as custódias
  autorizadas ainda futuras no instante do uso. O uso de autorização sem o ato da mesma operação é recusado.
- **Uma operação, um evento:** índice único de `operation_id` fora do avanço do sistema (o job atrasado grava dois avanços).
- **Solicitação:** command Admin não crítico `request_booking_authorization` (sem efeito econômico; fora da K2, como a
  ADR-0027 §5 lista só os seis commands). Referência de aprovação no formato `github-run:<id>:<tentativa>`; referência de
  incidente da P-B com charset restrito (sem dado pessoal).
- **`correction`:** mantém a forma da W11 (`stay_date` nulo, `refers_to_id` no `consume`, `quantity` igual); a de
  expiração continua recusada a todos (`use_right_correction_not_enabled`), a de concessão pela regra da W11.
- **Recusas para a E2 mapear (prefixos):** `conflict_booking_*` → `ERR_STATE_TRANSITION`; `permission_*` (incluindo
  `permission_authorization_missing|scope|revoked|used|expired`) → `ERR_PERMISSION`; `custody_*` →
  `ERR_CAPACITY_UNAVAILABLE`; `cancellation_terms_changed` → `ERR_CANCELLATION_TERMS_CHANGED` (prefixo novo);
  `booking_lifecycle_not_activated` → indisponível (K2 ausente), como `booking_not_activated` na W12. Nomes sem prefixo
  funcional (`booking_write_binding`, `booking_operation_provenance`, `booking_closure_*`, `booking_exception_*`) são
  erros de programação ou forjamento, não recusa funcional.
- **Testes (PostgreSQL real, `luxtory_app` com os privilégios reais):** `tests/migrations/booking-lifecycle.db.test.ts`
  e `tests/migrations/booking-authorization.db.test.ts`; fixtures em `tests/features/booking/lifecycle-support.ts`
  (reserva e exceção históricas gravadas pelo dono com o gatilho temporal desligado só na transação de fixture; o papel
  autorizador por `SET ROLE` e um teste com login real). Expectativas da W10–W12 ajustadas só onde a W13 muda o
  comportamento.

#### 10.11.1. Auditoria do PR #82 (2026-11-04) — complementos da E1

- **Ordem obrigatória de travas para os handlers da E2** (TECH-053; a mesma da W12, que a E1 só estende). Leitura da
  K2 (`app.capability_activation`, modo compartilhado) → autoridade: Titular, delegação ativa `FOR SHARE`; Admin, trava
  compartilhada `app.staff_role:<id>` → classe 4 `app.stake:<id>` (Co-Owner) → classe 5
  `app.second_home_date:<casa>:<data>` de todas as noites da reserva, em ordem crescente → uso da autorização (Admin)
  → transição (trava consultiva `app.booking:<id>`, tomada pelo gatilho) → por noite, em ordem crescente: liberação,
  custódia, `restore`/`correction` (classe 6) → auditoria → COMMIT → outbox. Recuperação: autoridade → classe 4 →
  classe 5 das noites das custódias → uso → custódias em ordem crescente. Abertura e resolução sem efeito: autoridade →
  transição. Autorizador: só `app.booking:<id>`. Jobs: uma transação por reserva (o gatilho trava Ação e reserva);
  nunca reservas de Ações diferentes na mesma transação. Provado com o command real da W12 (testes "ordem de travas" e
  "noites liberadas"): na mesma Ação, criação e cancelamento se serializam sem deadlock; com a classe 5, a outra Ação
  reserva as noites logo depois do COMMIT; sem ela, a leitura concorrente recusa (`ERR_BOOKING_CONFLICT`), nunca dupla
  ocupação.
- **Solicitação na E2** (`request_booking_authorization`, TECH-051 "demais operações do REQ-095"): fora da lista fechada
  de commands críticos e da K2, mas com guard Admin com MFA, base registrada, `audit_log`, idempotência e o mesmo
  limitador dos commands Admin; o escopo esperado é derivado no servidor pelos fatos (nunca datas vindas do cliente); o
  id opaco é gerado no servidor e é a única saída; sem evento de outbox. Provado no banco: a solicitação não cria
  autorização, não muda estado, saldo, custódia nem ocupação, e o id dela não vale como autorização.
- **`search_path` (vulnerabilidade achada e corrigida na E1).** Com `SET search_path = ''`, o PostgreSQL ainda busca o
  schema temporário da sessão primeiro para nomes de tipo; o papel autorizador (privilégio TEMP, padrão de PUBLIC)
  criou `pg_temp.uuid` com `CHECK` chamando função própria e, dentro de `app.authorize_booking_action`, ela rodou como o
  dono (`postgres`). Correção: toda função criada ou redefinida pela W13 usa `SET search_path = pg_catalog, pg_temp`
  (o schema temporário explicitamente por último, como recomenda a documentação do PostgreSQL); a prontidão exige isso
  nas `SECURITY DEFINER` acionáveis pelo autorizador ou pelo papel da aplicação. Regressões: autorizador e
  `luxtory_app` com `text`, `uuid`, `date`, `timestamptz`, `jsonb` e `name` sombreados não executam nada como o dono.
- **Testes independentes da data real:** os cenários da W13 selam também o exercício anterior (o do `open_exercise`
  quando era o corrente; só a regra de horizonte fica de fora, na transação de fixture do dono) e a reserva histórica
  registra consumo de exercício já encerrado com o gatilho de consumo desligado só na fixture. Regressão da virada do
  ano: exercício anterior inteiro selado, noites passadas sempre existentes e reserva que cruza a próxima virada com o
  efeito de cada noite no bucket do próprio exercício.
- **2ª auditoria do PR #82 (2026-11-04).** (1) A prontidão exige `search_path = pg_catalog, pg_temp` em toda `SECURITY
  DEFINER`; a única exceção é uma lista finita e auditada das cinco legadas com `''` (assinatura + md5 do corpo
  revisado + configuração exata): `auth_account_by_email`, `auth_account_labels` (executadas pelo `luxtory_app`) e
  `brand_partner_is_public`, `catalog_term_is_public`, `home_concept_is_public` (executadas pelo `anon`). Cada uma é
  justificada por inspeção e por teste com seis tipos sombreados pelo papel que a executa. Teste negativo: função nova
  com `''`, `public`, `pg_temp` primeiro ou sem `search_path`, e legada com corpo alterado, são recusadas.
  (2) **Aquisição determinística das travas na E2:** a ordem das chaves é calculada antes e cada chave é travada numa
  instrução própria (laço no handler); não reproduzir o padrão de uma única consulta com `LATERAL` sobre subconsulta
  ordenada, que depende da ordem de avaliação do SQL.
- **4ª auditoria e preflight do PR #82 (2026-11-04).** (1) A prontidão confere a ACL das cinco funções privilegiadas,
  beneficiário a beneficiário (inclusive PUBLIC): o `luxtory_app` é membro de `anon` e `authenticated` com SET e sem
  herança, então um EXECUTE concedido a esses papéis escapava de `has_function_privilege('luxtory_app', …)` e era
  alcançável por `SET ROLE`. (2) Em Production as migrations rodam como o `postgres` da Supabase, que não é
  superusuário: citar SUPERUSER, REPLICATION ou BYPASSRLS num `ALTER ROLE` exige superusuário, mesmo para negá-los. O
  papel autorizador é criado e reafirmado só com atributos permitidos, e uma verificação falha fechada se ele tiver um
  desses três. Provado por emulação (dono não superusuário com os atributos lidos de Production): a versão anterior
  falhava com `42501`; a corrigida aplica up → down → up e passa na prontidão.
- **5ª auditoria do PR #82 (2026-11-04) — fronteira do autorizador.** A prontidão também recusa: qualquer associação
  entrante no papel autorizador além do vínculo administrativo do dono (ADMIN, sem SET e sem herança, criado pelo
  PostgreSQL 16+ para o dono não superusuário); qualquer cadeia de `luxtory_app`, `anon` ou `authenticated` até o
  autorizador ou até o dono do schema; GRANT OPTION de EXECUTE nas cinco funções privilegiadas fora do dono; e dono
  dessas funções diferente do dono do schema. Provado em PostgreSQL 17: SET, INHERIT, ADMIN (autoconcessão), cadeia por
  papel intermediário, `anon` membro, `luxtory_app` membro do dono e GRANT OPTION davam ao `luxtory_app` a função de
  autorização e passavam na prontidão; agora são recusados, e o vínculo administrativo legítimo continua aceito.

### 10.12. E2 — commands, contratos e recusas (plano v2 aprovado pelo fundador em 2026-11-05)

Decisões aprovadas (D1–D12), sem mudança de regra canônica, migration ou ativação:

- **D1 — Recusas do banco.** `42501` só vira recusa funcional pela combinação SQLSTATE + nome exato de uma lista fechada
  (`permission_representation`, `permission_staff_role`, `permission_authorization_missing|scope|revoked|used|expired`
  → `ERR_PERMISSION`). `booking_not_activated` (K1) e `booking_lifecycle_not_activated` (K2) viram o desfecho tipado
  "capability fechada": sem operação, recusa gravada ou evento, e a chave de idempotência continua livre. Todo outro
  `42501` (sem nome ou com nome técnico) segue falha técnica. Um teste estático classifica todo `42501` nomeado das
  migrations. Classe 23: inalterada, mais o nome exato `cancellation_terms_changed`.
- **D2 — `ERR_CANCELLATION_TERMS_CHANGED`** (D7 da W13): código de produto depois dos gerais (`PRODUCT_ERROR_CODES`),
  recusa de command, HTTP 409, mensagem pt-BR, enum do OpenAPI; os mínimos do TECH-056 e as causas do REQ-098 ficam
  intactos.
- **D3 — Módulos.** O motor de fechamento e os commands `cancel_own_use_booking`, `declare_no_show`, `open_exception`,
  `resolve_exception` e `request_booking_authorization` ficam no `booking`; `correct_use_right` é definido no `calendar`
  e `recover_future_capacity` no `inventory`, cada um com os próprios ports, montados pelo `booking` (direção de
  dependência existente; nenhuma aresta nova entre slices). Registro fechado inalterado.
- **D4 — Autorização resolvida pelo servidor:** a única viva (não usada, não revogada, `now < valid_until`) para reserva,
  finalidade e exceção; o Admin não informa id de autorização.
- **D5 — Limitador:** fora da E2 (não há entrada). Gate **G-E4-1**, abaixo.
- **D6 — Travas:** `LOCK_CLASSES` continua o espelho da TECH-053; a ordem do ADR-0027 §2 é uma extensão separada com a
  trava `booking` entre a classe 5 e a classe 6. Cada trava consultiva numa instrução própria, na ordem calculada antes
  (também na criação da W12, mesmas chaves e ordem).
- **D7 — Eventos:** matriz abaixo; `dedup_key = <tipo>:<id da transição>`.
- **D8 — Fronteira:** E2 = domínio, commands, adaptadores e testes; Server Actions e telas na E4b; jobs e consumidores
  na E3; PR draft sem merge.
- **D9 — Datas locais** nos documentos (E1 mergeada em 2026-11-04).
- **D10 — Precisão:** instantes do ciclo da reserva em microssegundos inteiros (resolução do `timestamptz`), lidos do
  banco sem `Date`; 360 h = `360 × 3.600.000.000` µs. Os efeitos usam só o que o banco devolve na transição (instante,
  classe, primeira noite afetada); o relógio do servidor serve só para recusar cedo — o banco é a autoridade.
- **D11 — Privacidade:** a base registrada (`basis`) e a referência do incidente (`incident_ref`) são **referências não
  pessoais** a registros verificáveis (protocolo, ticket, documento interno), nunca nome, documento, contato ou relato
  pessoal. Ficam só nas linhas de domínio da E1 e na auditoria; nunca em logs, outbox, resultado de command ou mensagem
  de erro. O hash de idempotência segue SHA-256 do input (sem chave HMAC nova: a base já está em texto na linha de
  domínio). Risco de inserção indevida de dado pessoal: **não ratificado**, decisão pendente antes da ativação.
- **D12 — K2:** os seis commands exigem a K2 (`own_use_lifecycle`) no handler e no banco; `request_booking_authorization`
  é operação Admin não crítica fora da K2, com MFA, `staff_role` revalidado, base, auditoria e idempotência.

**Matriz operação/desfecho → evento** (contratos em `docs/api/asyncapi.yaml`; destinatário = party da `holding_id` da
reserva, fixada no COMMIT):

| Operação → desfecho | Evento |
|---|---|
| `cancel_own_use_booking` (confirmada, em uso ou em exceção) | `booking.own_use_cancelled` (`cause = titular`; em exceção, com `exception_id`) |
| `resolve_exception → cancelled`, exceção operacional | `booking.own_use_cancelled` (`cause = exception`) |
| `declare_no_show` | `booking.own_use_no_show_declared` |
| `open_exception` | `booking.own_use_exception_opened` |
| `resolve_exception → confirmed`/`completed` | `booking.own_use_exception_resolved` |
| `resolve_exception → cancelled`, apuração de Owner; `correct_use_right` | `booking.own_use_invalidated` |
| `recover_future_capacity`, `request_booking_authorization`, recusa, capability fechada | nenhum |

Unicidade: cada operação grava no máximo uma transição (índice único de `operation_id` fora do avanço) e emite no máximo
um evento; o id da transição é PK gravada na mesma transação; replay não reexecuta o handler e o retry desfaz a
tentativa — duas linhas com a mesma chave só poderiam ser o mesmo evento.

**G-E4-1 — limitador obrigatório antes de expor a solicitação (E4).** A E4 não expõe `request_booking_authorization`
sem: limitador depois do guard e antes da idempotência; chave pseudônima sem segredo novo (SHA-256 de
`luxtory:booking-authorization-request:<staff_role_id>`); limites explícitos no runbook (TECH-001; parâmetro ausente →
recusa); falha do limitador → recusa (falha fechada, como na TECH-057); excesso → `ERR_RATE_LIMITED` sem operação nem
chave de idempotência gravadas; **o limitador não quebra a semântica de replay**: a mesma chave de um pedido já
concluído devolve o resultado gravado (a consulta de idempotência vem antes de consumir cota, ou o replay não consome
cota), e uma recusa por limite não grava resposta na chave, que continua utilizável. Teste de aceite na E4b: limite
estourado sem nada gravado; limitador indisponível → recusa; replay de chave concluída com a cota esgotada → resultado
gravado.

#### 10.12.1. Implementação da E2 (2026-11-05, PR draft; sem merge, Production, migration ou ativação)

Sem mudança de decisão. Escolhas de implementação dentro dos contratos:

- **Arquivos.** Motor e commands em `src/features/booking/application/` (`own-use-closing.ts`,
  `cancel-own-use-booking.ts`, `declare-no-show.ts`, `own-use-exceptions.ts`, `request-booking-authorization.ts`, e as
  portas da reserva `own-use-invalidation.ts`/`own-use-recovery.ts`); `correct_use_right` em
  `src/features/calendar/application/correct-use-right.ts` e `recover_future_capacity` em
  `src/features/inventory/application/recover-future-capacity.ts`; composição em
  `src/features/booking/presentation/own-use-lifecycle-handlers.ts` (sem Server Action: E4).
- **Entradas.** Todas levam `second_home_id` e `booking_id` (o guard do Titular confere a holding na casa; o servidor
  confere que a reserva é da casa). Reserva inexistente: `ERR_PERMISSION` para o Titular (igual à de outra party,
  T-1309) e `ERR_NOT_FOUND` para o Admin (ADR-0010 §10). `resolve_exception` e `correct_use_right` levam o
  `exception_id` que o Admin viu (outra exceção → `ERR_STATE_TRANSITION`). Base e `incident_ref` passam por
  `isNonPersonalReference` (forma de e-mail, CPF, CNPJ, telefone ou caractere de controle → `ERR_VALIDATION`).
- **Travas.** Os handlers tomam também a trava da reserva (`booking`, ADR-0027 §2) antes de reler o estado, para que a
  revalidação veja a transição concorrente que venceu; os gatilhos a retomam de forma reentrante.
- **Solicitação.** Condições de emissão conferidas antes de gravar (fora delas a solicitação seria inútil):
  `ERR_STATE_TRANSITION` (estado, janela do no-show, exceção do tipo errado, sem noite não iniciada),
  `ERR_CAPACITY_UNAVAILABLE` (nada a recuperar) e `ERR_VALIDATION` (recuperação de origem P-A sem atestação).
- **Recuperação.** Não grava transição: a base registrada fica na auditoria (imutável), ligada à solicitação pela
  `authorization_ref` da custódia (achado A9; sem migration).
- **Testes (PostgreSQL real, executor e guards de produção).** `database-refusals.db.test.ts` (D1 na W12),
  `own-use-lifecycle-parity.db.test.ts` (gêmeas × SQL em µs), `own-use-cancellation.db.test.ts`,
  `own-use-admin-acts.db.test.ts` e `own-use-lifecycle-concurrency.db.test.ts`; unidade em
  `own-use-lifecycle.test.ts`, catálogo de erros, executor e `isNonPersonalReference`. Cada evento é validado contra o
  AsyncAPI (`tests/support/asyncapi.ts`).

### 10.13. Bloqueio B-A3 — origem P-A na recuperação (2026-11-05)

**Bloqueio formal (decisão do fundador, 2026-11-05):** nenhuma ativação de reserva (K1, K2), recuperação (`recover_future_capacity`) ou autorização independente (senha, Environment ou uso do papel `luxtory_booking_authorizer`) antes de a correção da origem P-A na recuperação estar integrada na `main`, aplicada pela CI e validada.

**Defeito** (auditoria independente do #83; reproduzido em PostgreSQL descartável com os privilégios reais).
`app.authorize_booking_action` (E1) reconhece a origem P-A da recuperação só por `t.kind = 'exception_resolution'` — a
exceção operacional cancelada pelo Admin. O cancelamento tardio do Titular durante uma exceção operacional aberta
(transição `cancellation` a partir de `in_exception`, resolução `titular_cancellation`) gera as mesmas `forfeited_right`
futuras, e a autorização `recovery` foi emitida com `availability_attested = false`; as noites foram ao Inventário
Luxtory. Descumpre A3 (plano W13), o ADR-0027 §3–§4, o §10.3 desta spec e a spec `inventory` ("origem em exceção
operacional exige atestação … indisponibilidade do imóvel nunca autoriza monetização"), com fundamento na BR-123.
Nenhuma fonte distingue quem cancela: as "regras normais" do Titular (D5) tratam de prazo e classe (REQ-080). O
`requestFacts` da E2 repete o critério.

**Correção (E2b, PR separado).** Origem P-A ⇔ a transição que abriu a `forfeited_right` resolveu uma exceção
`operational` (`booking_exception_resolution.transition_id` → `booking_exception.exception_type`), quem quer que tenha
cancelado. Migration incremental com `CREATE OR REPLACE` da função, sem tocar migration aplicada; o `requestFacts` repete
o critério só para recusar cedo — a garantia é do banco.

**Alcance antes da correção:** nenhum em Production — K1 e K2 com 0 linhas, papel autorizador sem senha nem Environment,
nenhuma Server Action da solicitação (conferido somente por leitura em 2026-11-05: 0 reservas, solicitações,
autorizações e operações do ciclo).

#### 10.13.1. Implementação da E2b (2026-11-05, PR draft; sem merge nem Production)

- **Migration** `20261105174225_booking_recovery_operational_exception_origin`: `CREATE OR REPLACE` de
  `app.authorize_booking_action` com o corpo da E1 e só o critério de origem trocado por
  `bool_or(EXISTS (… booking_exception_resolution z JOIN booking_exception x … WHERE z.transition_id = t.id AND
  x.exception_type = 'operational'))`. Mantidos: assinatura, `SECURITY DEFINER`, `SET search_path = pg_catalog,
  pg_temp` (T-1312), dono e ACL (só EXECUTE do papel autorizador, sem PUBLIC) — a redefinição não mexe em privilégios e a
  prontidão continua passando. Exclusões por construção: no-show nunca parte de `in_exception`; a apuração (P-B) tem
  outro tipo e, nela, o Co-Owner só cancela tempestivamente (sem `forfeited_right`).
- **`down`:** recusado com K1/K2 presentes ou com reserva, solicitação ou autorização existentes (a reversão reabriria o
  defeito); sem eles — o banco vazio do `db:check` — devolve exatamente o corpo da E1.
- **Espelho:** `requestFacts` usa o mesmo critério só para recusar cedo (`ERR_VALIDATION`); a garantia é do autorizador.
- **Testes:** `tests/migrations/booking-authorization.db.test.ts` (solicitação gravada direto no banco: Titular tardio em
  P-A sem atestação → `authorization_attestation_missing`; com atestação → autorizada e recuperada; controle do
  cancelamento tardio comum sem atestação; atributos da função; guarda do `down` e retorno ao corpo da E1) e
  `tests/features/booking/own-use-admin-acts.db.test.ts` (pelo handler: recusa antecipada sem nada gravado; servidor
  forçado a errar a origem → o autorizador real recusa; com atestação, solicitação e recuperação com replay idêntico;
  controle comum). Controles preexistentes: P-A cancelada pelo Admin exige atestação; no-show recupera sem ela.
- **Bloqueio B-A3** segue até este PR estar integrado na `main`, aplicado pela CI e validado.
- **Situação (2026-11-05):** a correção foi mergeada pelo #84 (squash `afa2d12`); a CI da `main` (42091427441) aplicou só a migration `20261105174225_booking_recovery_operational_exception_origin` (60/0) e a validação somente leitura em Production confirmou o critério novo em `app.authorize_booking_action` (md5 do corpo igual ao do repositório), `SECURITY DEFINER`, `search_path = pg_catalog, pg_temp`, dono e ACL preservados e `app.assert_own_use_activation_ready()` sem erro, com ativação 0 e nenhuma reserva, solicitação ou autorização. B-A3 **resolvido tecnicamente**; não autoriza ativação.

### 10.14. E3 — jobs e consumidores de notificação (autorizada em 2026-11-05; PR draft, sem merge nem Production) → concluída (#88 → `dbb4ac6`, 2026-11-05)

Sem migration nem mudança de regra: o banco da E1 já confere os dois jobs (avanço só por `advance_booking_states` com
papel `system`, duas transições na mesma operação quando atrasado; candidato só por `flag_no_show_candidates`, uma linha
por reserva). Jobs fora da K2 (ADR-0027 §5).

- **`advance_booking_states`:** `confirmed → in_use` a partir do 1º check-in; `in_use → completed` a partir do check-out;
  atrasada, `confirmed → in_use → completed` na mesma operação. Reserva em exceção ou terminal nunca avança. Sem evento,
  sem ledger, custódia ou ocupação.
- **`flag_no_show_candidates`:** reserva `confirmed`/`in_use` com a janela `[1º check-in, check-out)` aberta, registrada uma
  vez; trava `app.booking:<id>` (a mesma das transições) antes de reler estado, janela e registro. Nunca declara no-show:
  o `declare_no_show` (Admin + autorização independente) e a lista "A verificar comparecimento" (consulta na hora,
  ADR-0027 §7) não dependem do registro.
- **Execução:** uma transação por reserva pelo executor de produção (guard de sistema); candidatos e instantes pelo
  relógio do banco; chave idempotente `<job>:<booking_id>:<last_transition_id | root>` — repetição ou corrida com o mesmo
  estado é replay sem operação nova, e qualquer mudança de estado gera transição e, portanto, chave nova (retomada sem
  recusa presa). Varredura sem candidato não grava nada. Contagens `candidates`, `processed`, `skipped`, `failed`,
  `deferred` (+ `transitions` no avanço); falha de item só no log estruturado. Candidatos ordenados pelo fim da janela
  (o mais próximo do check-out primeiro).
- **Cadência (runbook, TECH-001):** avanço 1×/dia na hora 17 UTC; candidatos 2×/dia, horas 05 e 17 UTC (Vercel Hobby:
  qualquer minuto da hora marcada, entrega best effort, pode faltar ou repetir, sem nova tentativa). Dois disparos a 12 h
  cobrem por desenho toda janela ≥ 13 h — a de 1 noite tem 19–21 h em qualquer fuso, com ou sem horário de verão —, salvo
  falha da plataforma; um único disparo às 17 UTC deixaria, por exemplo, Manaus (UTC−4) sem disparo na janela. O avanço
  1×/dia pode sair no dia seguinte fora do Brasil; só atrasa a exibição. Cobertura temporal para ativação comercial em
  outros fusos: decisão antes da ativação.
- **Consumidores** dos cinco eventos (AsyncAPI): um por tipo, validação zod igual ao contrato, campos escolhidos (nunca o
  payload inteiro; nunca `basis`, `incident_ref` ou dado pessoal), destinatário = `recipient_party_id` gravado no COMMIT,
  tipo da notificação = tipo do evento, uma notificação por evento, destinatário e tipo (recibo por consumidor e chave
  única). Nulos omitidos com a distinção explícita: `modality` (`owner`/`co_owner`) onde o contrato a define, `cause`,
  `cancellation_class`, `exception_type`, `reason`, `timely_until`, `outcome` e contagens por categoria preservados. Copy e
  telas: E4.

#### 10.14.1. Implementação da E3 (2026-11-05, PR draft; sem merge, deploy, Production ou ativação)

Sem mudança de decisão, migration ou regra canônica.

- **Arquivos.** Regra pura `advanceSteps` em `domain/own-use-lifecycle.ts`; handlers em
  `application/advance-booking-states.ts` e `application/flag-no-show-candidates.ts`; varredura comum em
  `application/own-use-lifecycle-jobs.ts`; consultas pelo relógio do banco em `infrastructure/postgres-booking-job-store.ts`;
  composição em `presentation/lifecycle-jobs.ts` (exportada por `jobs.ts`); consumidores em
  `application/own-use-lifecycle-consumers.ts`. Platform: duas entradas em `SYSTEM_COMMANDS` e no `JobRegistry`.
- **Chave por estado, não por execução.** `<job>:<reserva>:<folha da cadeia | root>`: Vercel pode repetir ou perder um
  disparo; repetição e corrida sobre o mesmo estado são replay (nenhuma operação nova, nenhuma recusa gravada), e toda
  mudança de estado grava transição e muda a chave — sem a recusa presa que uma chave fixa por reserva produziria e sem
  as operações extras de uma chave por execução (precedente do `close_exercise`, aqui desnecessário).
- **Travas.** Avanço: Ação (se houver) → reserva, como os commands da E2 (sem noites: não há efeito por noite).
  Candidatos: só `app.booking:<id>` — evita a corrida com o `declare_no_show` e o `23505` da PK em execuções
  concorrentes, que viraria falha técnica.
- **Cadência.** `vercel.json`: avanço `11 17 * * *`; candidatos `29 5 * * *` e `29 17 * * *` (mesmo caminho, permitido
  pela Vercel). O teste `lifecycle-cron-coverage.test.ts` lê o `vercel.json` e prova, no modelo do Hobby, a cobertura da
  janela de 1 noite em São Paulo, Manaus, Nova York, Lisboa, Tóquio e Auckland o ano inteiro (com horário de verão), e
  demonstra os limites: um único disparo às 17 UTC perderia Manaus; o avanço pode sair no dia seguinte fora do Brasil.
  "Garantido" supõe a entrega da plataforma (best effort, sem nova tentativa).
- **Notificações.** Tipo = tipo do evento; dados planos (a central guarda `string | number`): `cause`,
  `cancellation_class`, `exception_type`, `reason`, `timely_until`, `outcome`, contagens e `restored_*`/`corrected_*` por
  categoria; `modality` derivada só onde o contrato fixa o nulo do Owner (cancelamento, no-show, invalidação). A central
  mostra o aviso genérico com link para a reserva até a copy da E4.
- **Referência do legado (Luxtory2.0), só conceitos.** Aproveitado: contagens e falha por item com log estruturado,
  retomada de atraso, navegação contextual da notificação (link da reserva). Não replicado: `UPDATE` de status por
  `CURRENT_DATE` (aqui transições só-inserção pelo instante do banco), funções `SECURITY DEFINER` com `service_role`
  (aqui o executor com o papel da aplicação e guard de sistema), notificação por `user_id` resolvida na entrega e texto
  gravado (aqui party fixada no evento e dados estruturados), mensagem de erro no log (aqui só o nome) e execução
  monolítica de vários jobs (aqui um job por rota).
- **Testes.** Unidade: `own-use-lifecycle.test.ts` (fronteiras em µs do avanço), `own-use-lifecycle-jobs.test.ts`
  (varredura, contagens, orçamento, chave), `own-use-lifecycle-consumers.test.ts` (mapeamento, paridade de recusa com o
  AsyncAPI, registro de produção), `lifecycle-cron-coverage.test.ts`, `registry.test.ts`, `jobs.test.ts` (enum do
  `runJob`). PostgreSQL real: `own-use-lifecycle-jobs.db.test.ts` (duas transições na mesma operação, exceção e terminal,
  repetição sem operação nova, concorrência job × job/cancelamento/exceção/no-show, ordem dos jobs, K1/K2 fechadas,
  banco vazio sem operação, nenhum rastro econômico ou evento, entrega real dos cinco eventos com falha parcial,
  redespacho e payload inválido).

### 10.15. E4b — telas, Server Actions e G-E4-1 (autorizada em 2026-11-06; PR draft, sem merge, deploy ou ativação)

Referência visual: revisão renderizada E4a v2.1, aprovada pelo fundador em 2026-11-06 (hierarquia pela consequência,
coluna larga da decisão com a reserva ao lado, revisão obrigatória de termos alterados, divulgação progressiva, lista por
situação, notificações com título curto). Sem regra canônica nova, sem migration, sem mudança de contrato de evento.

**Rotas.** Titular: `/titular/reservas` (seções), `/titular/reservas/[bookingId]` (detalhe),
`/titular/reservas/[bookingId]/cancelamento` (prévia e confirmação), `/titular/notificacoes`. Admin (papel `admin`, AAL2
pelo gate): `/admin/reservas`, `/admin/reservas/[bookingId]` e uma página por ato — `excecao` (`open_exception`),
`resolucao` (`resolve_exception`), `no-show` (`declare_no_show`), `invalidacao` (`correct_use_right`, apuração de
Co-Owner), `recuperacao` (`recover_future_capacity`) e `autorizacao` (`request_booking_authorization`). Só Server Actions
(D6); as rotas REST continuam adiadas.

**Leituras.** Titular: a RLS da W12 prova a reserva (holding representada); os campos fora do `GRANT` de coluna —
exceção aberta (`exception_type`, `reason`, `opened_at`), `cancellation_class`, instante do cancelamento, noites com
`checkin_at` — vêm do servidor pelo `withUserThenServerRead`, na mesma transação `repeatable read` e só leitura (mesmo
instantâneo da prova). Retorno mínimo para a tela; nunca `incident_ref`, base registrada, autorização, solicitação,
custódia ou dado de outra holding. Reserva invisível pela RLS (outra party, representação revogada ou expirada, holding
transferida) → 404 sem oráculo; banco indisponível → estado indisponível existente (falha fechada). Admin: leituras
auditadas (`admin_read`, objetos `booking_directory` e `booking`, só ids), base registrada e referência do incidente
visíveis só ao Admin.

**Situação e seções.** A situação exibida é sempre o estado gravado (`app.booking.state`, projeção da última transição)
no vocabulário da REQ-096, com "Em exceção operacional" (P-A) e "Em apuração" (P-B) pelo `exception_type` da exceção
aberta. O relógio nunca cria "Em uso" ou "Concluída": com o job atrasado (Hobby, best effort), uma estadia já começada
continua "Confirmada". Seções da lista: Histórico = estado terminal (só por transição registrada); Em exceção ou em
apuração = `in_exception`; Em andamento = `in_use` ou `confirmed` com o 1º check-in passado; Próximas = `confirmed` com o
1º check-in futuro. A prévia não depende do job: "noite iniciada" é sempre `at ≥ checkin_at`.

**Prévia e confirmação (D7).** A prévia é calculada no servidor ao abrir a página, pela mesma função do command
(`cancellationTerms`), com o instante do servidor e os instantes de check-in gravados (fuso IANA da Second Home). A chave
de idempotência nasce com a prévia acionável (K2 presente, ≥ 1 noite não iniciada, cancelamento não suspenso). A
confirmação envia a classe esperada e a primeira noite afetada; termos diferentes → `ERR_CANCELLATION_TERMS_CHANGED`,
nada gravado, e a página da recusa não tem ação destrutiva: só revisar (nova prévia, chave nova). Os termos enviados vêm
do navegador e não provam a prévia anterior (nenhum estado do servidor autentica o que foi mostrado): a action não os
devolve, e a página não afirma estado anterior nem causa. Mostra "A confirmação não corresponde às condições atuais.
Nada foi cancelado." e as "Condições atuais" do servidor no instante da página: o prazo de 15 dias (Co-Owner: "Terminou
…" ou "Termina …"), as noites que já começaram e a partir de qual noite cancela; e "Revisar as condições atuais". O E2E
adultera o campo oculto (recusa sem efeito) e forja `antes`/`primeira` na URL: a página não muda. As fronteiras ±1 µs
de prazo e check-in ficam na prévia pura, e provam a regra temporal atual, não a prévia anterior. Na apuração, o
Co-Owner fora do prazo recebe `ERR_STATE_TRANSITION` e vê a
suspensão. Matriz: Co-Owner dentro do prazo — não iniciadas voltam ao saldo; fora do prazo — deixam a reserva, consumo
mantido; Owner — não iniciadas voltam ao calendário do Owner, sem prazo nem categorias; exceção operacional — regras
normais, o cancelamento encerra a exceção; apuração — Co-Owner só dentro do prazo, Owner a qualquer tempo, o cancelamento
encerra a apuração. Resultado incerto: o reenvio com a mesma chave é replay do executor (nunca dois cancelamentos).

**Atos do Admin.** Cada página mostra a consequência antes do formulário. O guard do executor revalida AAL2 e o
`staff_role`; K2 no handler e no banco; a autorização independente aplicável é resolvida pelo servidor (D4) e exigida
pelo banco. Em "Resolver exceção", o aviso de autorização só aparece com o desfecho "Cancelar"; sem autorização viva, o
cancelamento não é oferecido (e o servidor recusa com `ERR_PERMISSION` se forjado). Em "Abrir exceção", os campos seguem
o tipo escolhido (contrato `open_exception`): P-A mostra o motivo da PD-010; P-B, a referência do incidente; antes da
escolha, nenhum dos dois. O campo do outro tipo não é renderizado nem enviado, e a Base registrada vale para os dois;
esconder não é controle (a action e o command validam de novo). Erro de escolha obrigatória (tipo, motivo, desfecho,
finalidade) e de atestação reflete o controle no momento: some ao marcar e volta ao desmarcar, com `aria-invalid` e
`aria-describedby` juntos; o resumo no topo descreve o último envio, como nos demais formulários. Texto visível sem
"party": "o Titular", "quem representa a reserva"; identificadores técnicos só no código.

**Base registrada e referência do incidente.** Erro de validação associado ao campo (`aria-invalid`,
`aria-describedby`), com a regra atual de `isNonPersonalReference` (M1 e T-1314 continuam pendentes). O valor nunca vai a
log, notificação, resultado de command ou mensagem de erro.

**G-E4-1 (gate do `request_booking_authorization`).** O limitador roda depois do guard e da consulta de idempotência e
antes da operação: replay de chave concluída devolve o resultado gravado sem consumir o limite; excesso → `ERR_RATE_LIMITED`
sem operação nem chave gravadas (a chave continua utilizável); limitador indisponível → recusa (falha fechada, como na
TECH-057). Chave pseudônima sem segredo novo: SHA-256 de `luxtory:booking-authorization-request:<staff_role_id>` (o
`staff_role` vem da decisão do guard). Limites por papel e global no runbook (TECH-001): parâmetro ausente → recusa.

**Notificações.** Título curto + Second Home + "O que mudou", só com os campos gravados pelo consumidor da E3 (19
variações: confirmação; cancelamento pelo Titular — Co-Owner dentro e fora do prazo, Owner, em exceção operacional e em
apuração; cancelamento pela Luxtory — dentro e fora do prazo, Owner; no-show — Co-Owner, Owner, sem noite futura;
exceção aberta — operacional de Co-Owner (com o prazo no fuso da Second Home) e de Owner, apuração; exceção encerrada —
confirmada, concluída, apuração sem comprovação; invalidação — Co-Owner e Owner). Sem marcação de leitura.

**Design System (consumer-driven).** R-DS-1: o botão de menu do App Shell não sai da barra com texto a 200%. R-DS-2: o
link de contexto do PageHeader com alvo ≥ 44 px. R-DS-3: o rótulo longo do `lx-choice` sem rolagem com texto a 200%.
Regressão nas superfícies que compartilham os componentes (Admin, Área do Titular, Lab).

#### 10.15.1. Implementação da E4b (2026-11-06, PR draft; sem merge, deploy, Production, migration ou ativação)

Sem mudança de regra canônica, contrato de evento, migration ou permissão. Escolhas de implementação:

- **Arquivos.** Regras puras em `application/`: `own-use-cancellation-preview.ts` (prévia: mesma `cancellationTerms` do
  command, noites iniciadas e afetadas, saldo depois; tipos `actionable`, `closed`, `suspended`, `nothing_left`,
  `not_cancellable`), `own-use-booking-sections.ts` (seção e situação da lista) e `own-use-admin-availability.ts` (atos do
  Admin com o motivo de cada indisponível; finalidades solicitáveis). Leituras em `presentation/`:
  `own-use-lifecycle-read.ts` (Titular, `withUserThenServerRead`) e `own-use-admin-read.ts` (Admin, auditadas, com o
  store da E2: `findBooking`, `period`, `openException`, `requestFacts`, `liveAuthorization`). Telas:
  `own-use-lifecycle-pages.tsx` (Titular), `own-use-admin-pages.tsx` (Admin), formulários de cliente
  `own-use-cancel-form.tsx` e `own-use-admin-form.tsx`, Server Actions `own-use-cancel-action.ts` e
  `own-use-admin-actions.ts`, textos em `i18n/own-use-lifecycle-pt-br.ts` e `i18n/own-use-admin-pt-br.ts`, avisos em
  `own-use-notification-copy.ts`; peças comuns em `own-use-ui.tsx` (só classes `lx-*`).
- **Rotas.** `src/app/titular/reservas/[bookingId]/cancelamento`, `src/app/admin/reservas`, `[bookingId]` e
  `[bookingId]/[acao]` (`excecao`, `resolucao`, `no-show`, `invalidacao`, `recuperacao`, `autorizacao`). Item
  "Reservas" no Admin (papel `admin`).
- **Desfechos da confirmação do Titular.** Confirmada → detalhe com "Reserva cancelada"; termos alterados → a mesma rota
  com `?condicoes=mudaram` (o que mudou, sem formulário; "Revisar as novas condições" abre prévia e chave novas);
  `ERR_STATE_TRANSITION` → detalhe com "Nada foi cancelado"; K2 ausente, indisponível, permissão → mensagem no formulário
  (indisponível mantém a chave: replay). Apuração com Co-Owner fora do prazo e estado terminal → a rota leva ao detalhe.
- **G-E4-1.** Gancho opcional `consumeQuota` no `CommandHandler` do executor da plataforma, chamado depois do guard e da
  consulta de idempotência e antes da operação (`limited` → `ERR_RATE_LIMITED`; `unavailable` → `ERR_UNAVAILABLE`;
  `parameter_missing` → `ERR_PARAMETER_MISSING`; sempre sem operação nem chave). Limite em
  `presentation/booking-authorization-quota.ts` com o `RateLimiter` existente (Upstash, ou em memória só local/CI),
  parâmetros `BOOKING_AUTHORIZATION_*` no runbook, sem default.
- **Design System.** R-DS-1 (`app.css`: logo encolhe na barra, botão de menu não), R-DS-2 (`page-header.css`: alvo do
  link de contexto por preenchimento compensado), R-DS-3 (`choice.css`: trilhas `minmax(0, 1fr)`; `choice.css` e
  `message.css`: `overflow-wrap: anywhere` — com texto a 200% em 320 px a data do aviso de autorização, mais larga que a
  coluna, alargava a trilha do `lx-form` e empurrava o `lx-choice` para fora da janela; só as trilhas faziam a palavra
  vazar do card); regressão `expectSharedComponentFixes` (caixa e texto do `lx-choice` e do `lx-message`, zoom aplicado
  por CSSOM e conferido) no Lab, no Admin e nas telas novas.
- **Testes.** Unidade: prévia (fronteira de 360 h em µs, matriz Owner/Co-Owner e P-A/P-B, paridade com o command),
  seções, disponibilidade dos atos, os 20 textos dos avisos (19 variações + confirmação), limite e executor. PostgreSQL
  real: leituras do Titular (RLS, mínimo, acesso cruzado, revogação, transferência, K2), Admin (auditoria, atos, autorização
  viva) e G-E4-1 pelo executor de produção. E2E (390 px com toque no Titular): Owner (termos alterados, cancelamento,
  apuração, solicitação + autorização + resolução, no-show em estadia começada, avisos) e Co-Owner (exceção operacional
  encerrada pelo cancelamento, fora do prazo, recuperação).
- **Fixtures E2E** (só banco descartável, dono do schema): K2, autorização pelo papel autorizador, estadia começada do
  Owner e reserva de Co-Owner dentro de 15 dias (a janela do cenário abre meses à frente), com o mesmo SQL do fixture
  histórico dos testes db. K1/K2 são estado global desse banco: os specs `own-use-*` rodam no projeto Playwright
  `chrome-own-use` com um worker (um de cada vez; os demais seguem em paralelo).
- **O que cada teste de aviso prova.** Pelos commands reais e pelo consumidor real do outbox (job `outbox`), os E2E do
  Owner e do Co-Owner geram e mostram na central: confirmação, cancelamento, apuração aberta, invalidação, no-show,
  exceção operacional aberta e cancelamento que encerra a exceção. As **19 variações + a confirmação** são verificadas
  na central real por um **fixture que persiste os registros** (`seedE2eNotifications`: um evento entregue em
  `app.outbox` e a linha em `app.notification` por variação, com os campos que o consumidor da E3 grava, só no banco
  descartável). Esse teste prova a leitura, o texto, o link e a ausência de marcação de leitura de cada variação. Ele
  **não** executa 19 fluxos completos de commands. A produção de cada variação pelos consumidores continua coberta
  pelos testes da E3, que a E4b não alterou: `own-use-lifecycle-consumers.test.ts`, `own-use-lifecycle-jobs.test.ts`,
  `own-use-lifecycle-jobs.db.test.ts`, `own-use-lifecycle.test.ts` e `lifecycle-cron-coverage.test.ts`.
- **Escalabilidade da listagem do Admin (ponto de avaliação antes de ampliar o volume operacional).** A consulta de
  `/admin/reservas` traz no máximo 200 reservas (`DIRECTORY_LIMIT * 4`), ordenadas pelo check-in, sem paginação e sem
  aviso de truncamento na tela. Cada linha calcula `app.booking_period_instants` duas vezes. Cada reserva cancelada ou
  com no-show e check-out futuro faz, em sequência no laço, `findBooking` e `requestFacts` (cerca de 4 consultas) para
  decidir se entra na fila de capacidade recuperável. Com as reservas desativadas (K1/K2), o volume atual é zero. Antes
  de ativar ou ampliar o volume operacional, reavaliar limite, paginação e a consulta por lote. A E4b não introduz
  paginação.

### 10.16. E5 — workflow do autorizador (autorizada em 2026-11-18; branch isolada, sandbox de teste e PR draft)

Sem decisão nova, migration, endpoint ou evento. Implementa o fluxo da §10.7 e a tabela do ADR-0027 §4 do lado do
GitHub; configuração real (Environment, revisor, senha) segue decisão futura do fundador (runbook
[`autorizador-de-reservas.md`](../how-to/autorizador-de-reservas.md)).

- **Workflow** `.github/workflows/booking-authorizer.yml`: só `workflow_dispatch` (entradas `action` ∈ {`authorize`,
  `revoke`} e `id`), `permissions: contents: read`, um job com `if: github.ref == 'refs/heads/main' &&
  github.event_name == 'workflow_dispatch'` e `environment: booking-authorizer`; actions fixadas pelos mesmos SHAs da
  `ci.yml`; checkout sem credencial persistida; sem cache; `npm ci --omit=dev --ignore-scripts`; nenhuma interpolação
  das entradas (nem em `run:` nem em `env:`); o único valor no `env:` do passo final é o secret
  `BOOKING_AUTHORIZER_DATABASE_URL` (mascarado). Sem `concurrency`: o `CONNECTION LIMIT 1` do papel já serializa (e um grupo de
  concorrência cancelaria a execução pendente de aprovação ao chegar outra).
- **Programa** `scripts/booking-authorizer.mjs` (só `pg` e módulos do Node): lê `action` e `id` do arquivo do evento
  `workflow_dispatch` (`GITHUB_EVENT_PATH`) e monta a referência `github-run:<GITHUB_RUN_ID>:<GITHUB_RUN_ATTEMPT>`; sem
  entrada legível → `input_missing`; recusa ação, id (UUID) ou referência fora do formato (`input_invalid`) antes de
  conectar; aceita só a conexão do papel autorizador (direto ou `<papel>.<project-ref>` do Supavisor),
  com senha, sem parâmetro além de `sslmode`, `verify-full` com a CA fixada do repositório (`disable` só em loopback);
  confere `current_user`/`session_user` no servidor antes da chamada; chama `app.authorize_booking_action` ou
  `app.revoke_booking_authorization` com parâmetros; imprime só `result=<código>` (constraint nomeada, `sqlstate_<código>`
  ou `connection_failed`) e, na emissão, `authorization_id=<uuid>` — nunca mensagem, conexão ou dado da reserva.
- **Senha:** `npm run db:password-verifier -- luxtory_booking_authorizer` (lista fechada de dois papéis).
- **Correção T-1321 (auditoria independente de 2026-11-18).** Na primeira versão, o id chegava ao programa por
  `env: AUTHORIZER_ID: ${{ inputs.id }}`, e o runner imprime o `env:` do passo no log público antes de executar: no run
  44218249933 o payload de teste apareceu literal no log (não executado). Corrigido sem dependência nova: o programa lê
  a entrada do arquivo do evento e o id do run das variáveis do runner, e o passo só recebe o secret. O evento do GitHub
  não é tratado como confidencial: a regra operacional continua sendo informar só ids opacos (runbook §2). As provas de
  plataforma de branches, Environment, aprovação e secrets valem sem repetição (regras inalteradas). Verificação na
  plataforma (run 44245182718, sandbox `57d067a`): aprovado por `Luxtory`, `result=input_invalid` (o programa leu o
  arquivo do evento real) e o log público sem nenhum fragmento do payload nem linha `AUTHORIZER_ID`.
- **Testes novos (E5):** `tests/scripts/booking-authorizer-workflow.test.ts` (contrato do YAML e equivalência da variante
  do sandbox), `tests/scripts/booking-authorizer.test.ts` (entradas, conexão, CA, códigos),
  `tests/scripts/booking-authorizer.db.test.ts` (o programa como processo, com login real: emissão, repetição, revogação,
  recusas da função, injeção, senha errada, papel impostor, saída sem dado sensível), `db-password-verifier.test.ts`
  (papel autorizador). O E2E do ciclo (`own-use-lifecycle.spec.ts`) passa a autorizar pelo programa real com login real
  (`authorizeE2eBookingAction`), fechando a cadeia solicitação na tela Admin → workflow → execução na tela. O login real
  nos testes db passa por `withAuthorizerLogin` (trava consultiva no banco de administração): o papel é global no
  servidor, tem `CONNECTION LIMIT 1` e os arquivos rodam em paralelo.
- **Sandbox** (`Luxtory/luxtory-e5-authorizer-sandbox`, público e descartável, autorizado pelo fundador): arquivos públicos
  copiados sem alteração (hashes de blob no README dele) e, no caminho do workflow, a variante
  `tests/fixtures/booking-authorizer-sandbox.yml` = workflow real + overlay (service container `postgres:17.10` fixado por
  digest e o passo `Sandbox:` que aplica as migrations do commit, confere a prontidão e grava o verificador sintético —
  `tests/support/booking-authorizer-sandbox-db.mjs`). Environment de teste `booking-authorizer`: revisor obrigatório
  `Luxtory`, branch policy só `main`, secrets sintéticos só no Environment (2 no Environment, 0 no repositório).
  **Identidade:** todos os disparos e o único revisor são a mesma conta `Luxtory`; não houve separação entre quem dispara
  e quem revisa, e `prevent_self_review` ficou desligado (ligado, o único revisor não aprova o próprio disparo) — nenhuma
  proteção de auto-revisão foi provada. O agente nunca chamou a API de aprovação; as três revisões foram feitas pelo
  fundador com a conta `Luxtory`, pela API oficial (o registro do GitHub não distingue interface de API). Os testes do
  Environment provam o gate funcional, não independência entre identidades (T-1320 e T-1323 seguem abertos).

**Runs do sandbox (2026-11-18).**

| Run | Ref | Prova | Resultado |
|---|---|---|---|
| 44218188775 | `outra-ref` (workflow intacto) | critério 2: o `if` | job `skipped`, 0 passos |
| 44218204517 | `adulterada` (sem o `if`, com sonda do secret) | critério 2: a regra do Environment | recusado: "Branch "adulterada" is not allowed to deploy to booking-authorizer due to environment protection rules", 0 passos |
| 44219499475 | `adulterada`, com os secrets já cadastrados | critério 2 com o secret existente | mesma recusa, 0 passos, log vazio |
| 44218219833 | `main` | critério 3: espera e rejeição | em espera (0 passos) até a revisão; **rejeitado** por `Luxtory` → job encerrado sem executar nenhum passo ("The deployment was rejected…") |
| 44218235412 | `main`, id aleatório | critério 3 e 5: aprovação, login real, recusa real da função | **aprovado** por `Luxtory` → banco descartável pronto (60 migrations, ativação 0), login com o secret do Environment, `result=authorization_request_unknown`, saída 1 (recusa intencional) |
| 44218249933 | `main`, id com SQL e shell | critério 4 e 5 na plataforma | **aprovado** por `Luxtory` → `result=input_invalid` antes de conectar, sem avaliação de shell; saída 1 (recusa intencional). **Defeito achado:** o payload apareceu literal no `env:` do passo impresso no log → corrigido (T-1321, acima) |
| 44245182718 | `main` (sandbox `57d067a`, com a correção T-1321), id com SQL e shell | critério 5 após a correção | **aprovado** por `Luxtory` → `result=input_invalid`; log sem o payload e sem `AUTHORIZER_ID`; secrets `***`; saída 1 (recusa intencional) |

**Cobertura dos critérios do plano W13 (autorização independente).**

| # | Evidência | Origem |
|---|---|---|
| 1 | contrato do YAML (gatilho, permissões, `if`, Environment, SHAs, sem cache, `env:`); **limitação:** a `main` não tem proteção nem ruleset — "mudança só por PR revisado" não é imposto pela plataforma (pré-requisito da configuração real) | nova (E5) |
| 2 | runs 44218188775, 44218204517 e 44219499475 | nova (E5, sandbox) |
| 3 | secrets só no Environment (2) e 0 no repositório (API); runs na `main` em espera sem passo executado até a revisão; rejeitado → nenhum passo; aprovado → o secret chega só ao passo final | nova (E5, sandbox) |
| 4 | YAML sem interpolação das entradas (só o secret em `${{ }}`); programa lê o evento e recusa antes de conectar, inclusive payload de SQL e shell e entrada ausente (unit, db com login real); função com schema fechado (`authorization_input`) | nova (E5) + E1 |
| 5 | saída só `result=`/`authorization_id=` com varredura (db: id da reserva, noites, party, senha, host); logs públicos dos dois runs aprovados sem a senha sintética (crua ou codificada), sem DSN com credencial, sem verificador e sem avaliação de shell; secrets mascarados (`***`). A entrada aparecia no `env:` impresso (T-1321) → corrigido: entrada fora do `env:`, provado pelo contrato do YAML, pelos testes do programa e pelo log do run 44245182718 | nova (E5) + E1 |
| 6, 7, 8, 9, 12, 13, 16 | `tests/migrations/booking-authorization.db.test.ts` e `booking-lifecycle.db.test.ts` | reaproveitada (E1/E2b) |
| 10 | E1 (privilégios, 42501, login real, `CONNECTION LIMIT 1`) + E5 (login real pelo programa; impostor recusado por `current_user`) | E1 + nova (E5) |
| 11 | E1 (PK, reuso recusado, rollback) + E2 (replay pela chave do executor) + E5 (re-execução do run → `authorization_request_already_authorized`) | E1/E2 + nova (E5) |
| 14 | E1/E2 (cancelamento do Titular sem autorização independente) | reaproveitada |
| 15 | runbook `autorizador-de-reservas.md` §1 (fontes por finalidade) | nova (E5) |

**Estado por critério (2026-11-18, revisão final).** *Código e CI*: implementado e coberto por teste verde na CI.
*Sandbox*: comportamento observado na plataforma. *Configuração real*: depende do Environment, da senha, do ruleset ou
da operação, que ainda não existem.

| # | Código e CI | Sandbox | Configuração real (pendente) |
|---|---|---|---|
| 1 | ✅ gatilho, permissões, `if`, Environment, SHAs | — | **não atendido:** "mudança só por PR revisado" exige ruleset (T-1320) e identidade revisora separada (T-1323) |
| 2 | ✅ `if` | ✅ outra ref e variante adulterada recusadas | regra de branch no Environment real |
| 3 | — | ✅ espera, rejeição sem passo, secret só após aprovação | Environment real com revisor e secret só nele |
| 4 | ✅ | ✅ payload recusado, sem avaliação de shell | — |
| 5 | ✅ | ✅ após a correção T-1321 | regra operacional: informar só id opaco |
| 6, 7, 8, 9, 11, 12, 13, 14, 16 | ✅ banco (E1/E2/E2b) e E5 (11) | — | — |
| 10 | ✅ privilégios e login real | ✅ login real pelo programa | senha definida e guardada só no Environment real |
| 15 | ✅ roteiro no runbook | — | execução humana pelo aprovador |

Independência entre quem opera e quem aprova (T-1323): **não atendida**; pré-requisito da ativação.

## 11. Declaração de convidados: `nominate_guest` (W14)

Plano: [`w14-selecao-luxtory-parametros-e-convidados.md`](../plan/w14-selecao-luxtory-parametros-e-convidados.md);
decisão: [ADR-0030](../adr/0030-selecao-luxtory-parametros-e-convidados.md) §4. Dona: REQ-092 (BR-330 a BR-332), sem
os dados do convidado (P-6).

- **O que é.** Declaração do Titular de que convidados poderão usar a própria reserva sob a versão aceita de
  `guest_rules` da Second Home. Não identifica nem conta convidados; não afirma que só uma pessoa usará a reserva. A
  entidade `guest` do `03` §3.1 espera a P-6.
- **Command `nominate_guest`** (Titular, sem Membership, TECH-051). Entrada: reserva e versão de `guest_rules` exibida.
  Exige reserva `own_use` da holding vigente da party representada, em `confirmed` ou `in_use`, antes do check-out
  (TECH-055); senão `ERR_STATE_TRANSITION`. Sem regras vigentes → `ERR_PARAMETER_MISSING`; versão aceita diferente da
  vigente no instante → `ERR_GUEST_RULES_CHANGED` (sem efeito; a tela mostra as regras atuais). Mesma versão já
  declarada na reserva → `ERR_STATE_TRANSITION`; regras novas permitem nova declaração (`app.guest_nomination`, única
  por reserva e versão).
- **Efeito.** Só a declaração (`app.guest_nomination`: reserva, versão, party, instante carimbado pelo banco). Não
  consome Direito de Uso, não cria direito, ocupação, reserva ou valor econômico e não substitui os canais autorizados;
  o Titular continua responsável (BR-332).
- **Concorrência.** Representação travada → trava da reserva (a do ciclo da W13: cancelamento e declaração se
  serializam) → trava compartilhada das regras → instante.
- **Leitura.** Titular: as declarações das reservas que já lê, sem party nem operação. Admin: no detalhe da reserva.
- **Entrada.** Server Action da Área do Titular (D5); a rota REST `POST /v1/bookings/{id}/guests` fica adiada.
- **E3/E4 (implementação).** `booking/application/nominate-guest.ts`, `infrastructure/postgres-guest-nomination-store.ts`,
  composição `presentation/guest-nomination-handlers.ts`. Recusas no handler (e no banco): `parameter_missing_guest_rules`
  → `ERR_PARAMETER_MISSING`; `guest_rules_changed` → `ERR_GUEST_RULES_CHANGED` (código de produto, 409). Tela
  `/titular/reservas/[bookingId]/convidados` (regras vigentes em parágrafos de texto; declaração por aceitação; regras
  mudadas → a página relê as atuais); seção "Convidados" no detalhe da reserva (confirmada ou em uso) e no detalhe Admin.

## 12. Compra Luxplus: `buy_luxplus` (W24/E2)

Plano: [`w24-luxplus.md`](../plan/w24-luxplus.md) (D1–D3 ratificados em 2026-12-03). Banco: migration 76
(`20261203182031_luxplus_integrity.sql`, E1). IDs: REQ-070, REQ-066, REQ-097, REQ-103, PD-009, BR-240–BR-245, TECH-053/054,
TECH-080–083, CONC-7.

- **Superfície.** `POST /v1/luxplus/purchases/preview` (revisão), `POST /v1/luxplus/purchases/payment` (inicia ou consulta
  a tentativa) e `POST /v1/luxplus/purchases` (confirma), com o mesmo corpo `{party_id, review}` e a mesma
  `Idempotency-Key` no pagamento e na confirmação. Evento `booking.luxplus_confirmed` no COMMIT (AsyncAPI); a notificação
  e as telas são da E3.
- **Revisão.** Representação vigente com holding vigente, K5 e K8, Membership elegível, todas as noites livres no
  Inventário Luxtory (mesmo predicado do Direct), PRL de cada noite, `luxplus_discount_rate` e política `luxplus`
  vigentes. `review.revision` = intenção imutável (`version`, Second Home, período, política, versão do desconto e PRL por
  noite); `amount_minor` vem de `app.luxplus_intent_price` — a única regra de preço, a mesma que o banco confere na
  abertura do pagamento e no settlement. `discount_minor` = PRL total − preço.
- **Pagamento (TECH-080).** `payment(pending)` com finalidade `luxplus` e a intenção, gravado depois de revalidar a
  revisão na mesma transação e antes do PSP; nada reserva noites. Hash = finalidade, party, valor, moeda, autor, chave e
  intenção canônica. Mesma chave com outro corpo → `ERR_IDEMPOTENCY_CONFLICT`; resposta perdida → consulta pela chave
  (`findChargeByKey`), nunca nova cobrança.
- **Command.** Delegação travada → K5/K8 → Membership `FOR SHARE` (classe 3) → noites (classe 5) → política, desconto e
  PRL compartilhados com a revisão estrita → custódias (classe 6) → snapshot, reserva `luxplus` da party, uma ocupação
  por noite → pagamento (classe 8) e settlement `luxplus` vinculado (`settlement.payment_id`) → COMMIT → outbox. Sem
  Créditos, Fee, Direito de Uso, custódia nova ou remuneração do cedente.
- **Estados da tentativa.** `payment_pending`, `awaiting_confirmation` (aprovado, ainda sem compra), `payment_failed`,
  `confirmed` (só com reserva e settlement comitados) e `financial_recovery` (`requested`, `pending`, `succeeded`,
  `failed`, com o código da recusa quando houver).
- **Recusas.** Versão divergente, mesmo com total igual (D3) → `ERR_LUXPLUS_TERMS_CHANGED` (409): antes do PSP sem cobrança;
  depois da aprovação a compra é recusada e a conciliação existente estorna, sem repricing nem cobrança complementar.
  Capacidade perdida → `ERR_CAPACITY_UNAVAILABLE`; Membership → `ERR_MEMBERSHIP_INELIGIBLE`; pagamento não vinculável →
  `ERR_PAYMENT_FAILED`; ausências → `ERR_PRL_MISSING`, `ERR_PARAMETER_MISSING`, `ERR_POLICY_MISSING`; K5/K8 fechadas → 503.
- **Implementação.** `booking/application/{luxplus-quote,buy-luxplus,luxplus-flow}.ts`,
  `infrastructure/postgres-luxplus-store.ts`, `presentation/{luxplus-production,luxplus-routes}.ts`. Prova:
  `tests/features/booking/luxplus-flow.db.test.ts`.
- **Fora da E2.** Cancelamento, no-show e estorno de compra confirmada (P-11); telas e notificação (E3).

### 12.1 Jornada do Titular e leitura (W24/E3)

- **Rotas.** `/titular/luxplus` (pessoa ou empresa representada → Second Homes com noites livres no Inventário Luxtory →
  calendário) e `/titular/luxplus/revisao` (revisão, pagamento, confirmação e recibo). Entrada na Área do Titular só com
  K5 e K8 ativas e ao menos uma representação; com o mecanismo fechado as rotas respondem "indisponível".
- **Seleção.** Calendário do Direct reutilizado (`InventoryPeriodCalendar`, rota de revisão e rótulos próprios): só noites
  seladas, futuras, livres no Inventário e com PRL vigente; saída exclusiva; de 1 noite até o limite técnico do PRL (366),
  sem o limite de 14 noites nem a antecedência do Direito de Uso. Nada é travado durante a revisão ou o pagamento.
- **Revisão.** Prévia do servidor: Second Home, entrada, saída, noites, PRL do período, desconto Luxplus publicado (0%
  inclusive), valor economizado e preço final em reais; termos da política `luxplus` vigente e aceite obrigatório. Sem
  desconto, PRL ou política vigente → "condições não publicadas", nunca desconto zero presumido. Créditos não aparecem
  como meio de pagamento; nenhuma taxa adicional.
- **Tentativa.** Chave derivada de nonce, ator e período (padrão do Direct), gravada no endereço antes do pedido de
  pagamento; a mesma chave serve à confirmação. A tentativa retomada reconstrói a revisão das versões imutáveis da
  intenção (PRL por noite e versão do desconto) e do valor do pagamento. Estados exibidos: pagamento em processamento;
  pagamento aprovado, aguardando confirmação; recusado; confirmada (só com o COMMIT); recuperação financeira solicitada,
  estorno em processamento, estorno concluído (só com o PSP) ou estorno falho.
- **Recibo e Booking.** Após o COMMIT: número da reserva, período, preço pago e desconto aplicado. Lista e detalhe de
  `/titular/reservas` incluem o canal `luxplus` ("Luxplus") pela RLS da party compradora, também sem holding no destino;
  o detalhe mostra "Compra Luxplus" (settlement e snapshot da operação). Sem cancelamento, convidados ou regra de uso
  próprio.
- **Notificação (REQ-097).** Consumidor `booking_luxplus_notification` do evento `booking.luxplus_confirmed`, no job
  `outbox` existente: um aviso "Reserva Luxplus confirmada" para a party do evento, só com reserva, Second Home e período.
- **Implementação.** `booking/presentation/{luxplus-pages,luxplus-checkout,luxplus-read,luxplus-format,luxplus-paths,
  luxplus-notification-copy}`, `booking/application/luxplus-consumers.ts`; leitura em `own-use-lifecycle-read.ts`. Provas:
  `tests/features/booking/luxplus-journey.db.test.ts`, `luxplus-format.test.ts` e `tests/e2e/luxplus-purchase.spec.ts`.

## 13. Oferta de locação externa: `authorize_rental` e `withdraw_rental_offer` (W25/E1)

Plano: [`w25-locacao-externa.md`](../plan/w25-locacao-externa.md) (D1–D5 ratificadas em 2026-12-04; §11). Banco: migration
77 (`20261205010546_rental_offer.sql`). IDs: REQ-041, REQ-042, REQ-043, REQ-071, PD-009, BR-164–BR-171, BR-250–BR-261,
TECH-023, TECH-024 (`03` v3.21), TECH-051, TECH-053/054, TECH-063, CONC-6.

- **Superfície.** `POST /v1/rental-offers` (`authorize_rental`, Titular com Membership elegível) e
  `POST /v1/rental-offers/{offerId}/withdraw` (`withdraw_rental_offer`, ofertante, sem Membership e sem K9), ambos com
  `Idempotency-Key`. Funcionalidade fechada pela K9 `rental_external` (sem linha). Sem evento, sem tela (E3).
- **Capacidade ofertável (D4).** Owner: noites `owner` livres de `[checkin, checkout)`. Co-Owner: uma reserva própria
  inteira, confirmada, de uso próprio, com as noites `reserved_right` da mesma Ação. Período não iniciado. Request
  pendente e complemento efetivo não recusam a oferta (TECH-024).
- **Termos (D3, PD-009).** `policy_id` e `commission_rate_parameter_id` exibidos e aceitos antes de ofertar precisam ser os
  vigentes no instante transacional; senão `ERR_RENTAL_TERMS_CHANGED`. Ausentes: `ERR_PARAMETER_MISSING` /
  `ERR_POLICY_MISSING`. A E1 vincula as versões; não calcula settlement.
- **Sem efeito (TECH-024).** Ofertar ou retirar nunca grava custódia, ocupação, reserva, transição de reserva, Direito de
  Uso, Créditos ou settlement (conferido no COMMIT por `rental_offer_side_effect`) e nunca recusa ato de outro mecanismo.
- **Estado efetivo (D5-a).** `app.rental_offer_effective_state`: o gravado, quando terminal; senão `closed` se
  `app.rental_offer_closure_reason` provar período iniciado, Membership fora de `active`, holding encerrada, custódia
  fechada, ocupação (Owner) ou transição da reserva (Co-Owner) com instante `≥ offered_at`, ou versão vinculada fora de
  vigência. O estado gravado só muda por `withdraw_rental_offer` ou por `authorize_rental` que precisa da vaga, sob a
  classe 2, com motivo e evidência decididos pelo banco. `authenticated` não lê o estado gravado.
- **Leituras.** `listRentalOffers` (RLS do ofertante e estado efetivo do servidor no mesmo instantâneo, só leitura) e
  `rentalOfferTerms` (versões vigentes para a revisão).
- **Recusas.** `ERR_PERMISSION`, `ERR_MEMBERSHIP_INELIGIBLE`, `ERR_CAPACITY_UNAVAILABLE` (inclusive vaga com oferta ainda
  efetiva), `ERR_RENTAL_TERMS_CHANGED`, `ERR_POLICY_MISSING`, `ERR_PARAMETER_MISSING`, `ERR_NOT_FOUND` (oferta de outra
  party), `ERR_STATE_TRANSITION` (já encerrada).

## 14. Confirmação da locação externa: `confirm_rental` (W25/E2)

Plano: [`w25-locacao-externa.md`](../plan/w25-locacao-externa.md) §12 (D1, D2, D5-b). Banco: migration 78
(`20261205175833_rental_confirmation.sql`). IDs: REQ-012, REQ-041, REQ-042, REQ-071, REQ-072, REQ-096, PD-006, PD-009,
PD-012, BR-250–BR-261, BR-352, TECH-023, TECH-024 (`03` v3.21), TECH-031, TECH-033, TECH-051, TECH-053/054, TECH-071,
TECH-080, TECH-083, CONC-6.

- **Superfície.** `POST /v1/admin/rental-offers/{offerId}/confirm` (`confirm_rental`, Admin com AAL2 e base registrada,
  `Idempotency-Key`). K9 `rental_external` sem linha → 503, nada gravado. Evento `booking.rental_confirmed` (só ids e
  período); o consumidor de notificação e as telas são da E3.
- **Entrada (D1, D2).** `second_home_id`, `channel` (código normalizado), `external_reference` (opaca, sem formato de
  e-mail, documento ou telefone), `authorization_ref` (base registrada), `gross_amount_minor` (bruto pago pelo locatário),
  `channel_retained_amount_minor` (retido pelo canal, menor que o bruto) e `currency` `BRL`. Nenhum campo do locatário.
- **Pré-condições.** Oferta efetiva no instante transacional (estado gravado `open` **e** predicado nulo, D5-a), Membership
  do ofertante `active` (`FOR SHARE`), versões da política e da comissão aceitas na oferta ainda vigentes (D3), nenhum
  complemento efetivo sobre as noites (PD-012). Nada disso é decidido pelo estado gravado sozinho.
- **Efeitos num único commit.** Transição `confirmed` da oferta (âncora: todo efeito exige a oferta confirmada pela
  mesma operação); Co-Owner: transição `cession` da reserva ofertada e liberação `ceded` das ocupações de uso próprio, sem
  movimento do Direito de Uso nem custódia nova (REQ-072); reserva `rental_external` com a holding (e a Ação) do
  ofertante, sem party; uma ocupação por noite sobre a custódia registrada na oferta; `rental_contract`; snapshot
  (política e comissão, nenhuma noite); settlements; encerramento das Requests concorrentes (D5-b).
- **Apuração (D1).** Repasse = bruto − retido; comissão = HALF_UP(repasse × `rental_commission_rate`), uma vez, na
  unidade mínima; líquido = repasse − comissão. `titular_net` (party ofertante) sempre; `rental` (Luxtory) só quando a
  comissão é ≥ 1. Líquido < 1 → `ERR_VALIDATION`. A soma é exatamente o repasse. O banco recalcula pelos fatos do
  contrato e pela versão do snapshot. Settlement é obrigação apurada, não dinheiro recebido nem repasse feito.
- **Requests concorrentes (D5-b).** `concurrentRequestClosure` do `luxchange`: `claim` (classe 1, antes da oferta),
  `rescan` (depois das noites; Request nova → `40001` e nova tentativa) e `close` (depois da ocupação: transições,
  Garantias em lote na classe 7 por `releaseHolds`, Fees revertidos e estornos `pending` na classe 8). Os estornos são
  processados depois do COMMIT pela conciliação existente.
- **Ordem efetiva das travas (TECH-053).** Requests (1) → oferta (2) → Membership (3) → Ação (4) → noites (5) → reserva
  → política e comissão (compartilhadas) → custódias (6, no gatilho da ocupação) → lotes (7) → pagamentos (8).
- **Recusas.** `ERR_VALIDATION`, `ERR_PERMISSION`, `ERR_NOT_FOUND`, `ERR_STATE_TRANSITION` (oferta não aberta;
  referência externa já usada no canal, mesmo com outra chave), `ERR_CAPACITY_UNAVAILABLE`, `ERR_MEMBERSHIP_INELIGIBLE`,
  `ERR_RENTAL_TERMS_CHANGED`, `ERR_POLICY_MISSING`, `ERR_PARAMETER_MISSING`, `ERR_IDEMPOTENCY_CONFLICT`.
- **Reserva confirmada.** Só avanço temporal (`rental_booking_transition`); o job `advance_booking_states` inclui
  `rental_external` e, desde esta etapa, `luxplus` (lacuna da W24, achado A4). No-show, cancelamento e correção: P-11.

## 15. Telas e notificação da locação externa (W25/E3)

Plano: [`w25-locacao-externa.md`](../plan/w25-locacao-externa.md) §13. Sem migration, endpoint, job, fila ou abstração
nova: as telas usam os commands da E1/E2 por Server Actions (mesmo executor, guard e idempotência das rotas REST) e o
outbox existente. IDs: REQ-041, REQ-042, REQ-043, REQ-071, REQ-072, REQ-097, REQ-100, REQ-101, PD-009, TECH-052,
TECH-080, TECH-091; ADR-0009.

- **Titular (`/titular/locacao`, `/titular/locacao/revisao`).** Seleção da pessoa ou empresa representada (padrão
  Luxplus); lista "Suas ofertas" com o estado efetivo do servidor (D5-a: Ofertada, Retirada, Encerrada com o motivo
  provado, Locação confirmada) e "Retirar oferta" nas ofertáveis. **Owner:** o calendário de período do Inventário
  (`InventoryPeriodCalendar`, reaproveitado da W23/W24) com as noites `owner` futuras, sem ocupação ativa e fora de
  oferta efetiva. **Co-Owner:** as próprias reservas de uso próprio confirmadas, não iniciadas e sem oferta efetiva,
  ofertadas inteiras (D4). A revisão mostra o período, a política `rental_external` (`PolicyTerms`) e a comissão vigente
  como percentual publicado — nenhum valor calculado —, exige os dois aceites (`PolicyAcceptance` + comissão) e envia as
  versões exibidas (D3). Termos trocados → `ERR_RENTAL_TERMS_CHANGED` com convite a revisar. A Área do Titular só
  anuncia a jornada com a K9 ativa e alguma representação; com a K9 fechada a rota responde "indisponível".
- **Admin (`/admin/locacoes`, `/admin/locacoes/{offerId}`; papel `admin`, AAL2).** Lista segura das ofertas efetivas:
  Second Home, modalidade e período — nenhum documento, nome ou contato do Titular. Leituras auditadas
  (`admin_read` `rental_offer_directory`/`rental_offer`). Formulário: código do canal, referência no canal, base
  registrada, total pago ao canal e valor retido (reais com até duas casas → unidade mínima exata; zero só no retido).
  Erro associado ao campo; recusa do servidor no topo. Depois do COMMIT, o detalhe relê do banco o contrato e os
  settlements: total, retido, repasse (comissão + líquido gravados), comissão, valor do Titular e Requests encerradas,
  com a nota "obrigação apurada, não recebimento". Com a K9 fechada, a lista avisa que nada pode ser confirmado.
- **Notificação.** Consumidor `booking_rental_notification` de `booking.rental_confirmed` → aviso à party ofertante
  (oferta, Second Home, período; nenhum valor, canal ou referência). Só existe evento depois do COMMIT; deduplicação da
  central e recibo do consumidor. As Requests encerradas pela confirmação continuam notificadas pelo consumidor do
  luxchange (W21), sem mudança.
- **Estornos.** A Server Action do Admin processa os `refund_ids` depois da resposta (`after`, só em commit novo), com o
  `processRefund` do Billing (chave do PSP = id do estorno, estado só para frente); a conciliação existente continua
  como rede de segurança, sem duplicar o estorno. A rota REST mantém o comportamento da E2 (conciliação).
- **Fora da E3.** Reserva `rental_external` na lista "Minhas reservas" do Titular (canais da W13 inalterados),
  cancelamento, no-show e correção (P-11), repasse bancário.

## 16. Venda por inadimplência: variante do `confirm_rental` (W27 — E0b/C0b, R1–R4 ratificadas; não implementada)

Contrato do débito, da autorização e do recebimento em [`billing.md`](billing.md) §9 (`03` v3.22, TECH-062); decisão em
[ADR-0038](../adr/0038-inadimplencia-debito-destinacao-e-venda.md). Fontes: BR-291, BR-293–BR-296, BR-298; REQ-090;
TECH-022–TECH-024, TECH-045, TECH-062.

- **Entrada.** `POST /v1/admin/delinquency-authorizations/{id}/confirm-rental`: noites, canal, referência no canal,
  total pago ao canal e valor retido (mesmos campos da §14, sem oferta). Mesmo command `confirm_rental`, âncora
  `delinquency_authorization_id`.
- **Ramo de oferta (§14) inalterado**, inclusive "sem custódia nem Direito de Uso" e `titular_net` + `rental` na
  confirmação.
- **Admite** só noites `spe_pool` futuras e seladas do exercício corrente da autorização, até o saldo de Direito de Uso
  da Ação por bucket, sem reserva confirmada, com a janela da Ação aberta (TECH-042); sem limite de permanência
  (TECH-045). **Limite:** líquido (total − retido) ≤ saldo do débito − destinações pendentes, senão
  `ERR_CAPACITY_UNAVAILABLE`. Canal habilitado e `UNIQUE (channel, external_reference)` compartilhado com a §14: a mesma
  reserva do canal nunca sustenta duas confirmações.
- **Efeitos na mesma operação:** custódia `spe_pool → use_right/delinquency` por noite (pai `spe_pool`,
  `authorization_ref = delinquency_authorization:<id>`), `consume` por noite, reserva `rental_external` sem party e
  ocupação sobre essas custódias, `rental_contract` e `debt_entry destination`. Nenhum settlement, Crédito, Fee,
  cessão, snapshot de parâmetro ou comissão.
- **Travas:** 4 Ação devedora → 5 noites → 6 custódias e saldo.
- **Ciclo de vida:** quitação e fim do exercício só impedem novas vendas; reservas confirmadas seguem até `completed`
  pelo avanço existente. Cancelamento inexistente (P-11).
