# Changelog

> **Template file.** This is a starter `CHANGELOG.md` for **your own
> project's** releases — not the changelog of the `claude_bootstrap`
> template. The bootstrap's own version notes are delivered by the
> purchase channel where you got the download.

All notable user-facing changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- W25 — Locação externa (REQ-012, REQ-041, REQ-042, REQ-043, REQ-071, REQ-072, REQ-097; PD-009; TECH-024 `03` v3.21).
  O Titular oferta capacidade própria para locação pelo canal Luxtory: o Owner escolhe noites contínuas no calendário;
  o Co-Owner oferta uma reserva de uso próprio inteira. Antes de ofertar, o Titular aceita a política comercial e a
  comissão publicadas. Ele acompanha a situação calculada pelo servidor (aberta, retirada, encerrada ou locação
  confirmada) e retira a oferta até a confirmação. A oferta não é reserva, não muda custódia e não entra no Inventário
  Luxtory. Um ato incompatível (uso próprio, cancelamento, depósito, aceite, Membership) encerra a oferta no mesmo
  commit, sem ser recusado.
  O Admin confirma a locação em "Locações externas" com o código do canal, a referência opaca da reserva externa (nunca
  dado do locatário), a base registrada, o bruto e o retido. No mesmo commit, o servidor grava a reserva
  `rental_external`, as ocupações, o contrato, o snapshot e a apuração `HALF_UP` da comissão sobre o repasse, com o
  líquido devido ao Titular como obrigação apurada. No Co-Owner, a reserva cedida segue consumida do Direito de Uso,
  sem Créditos. A mesma transação encerra as Requests concorrentes, com Garantia liberada, Taxa revertida e estorno.
  O Titular recebe o aviso da confirmação na Central.
  API: `POST /v1/rental-offers`, `/v1/rental-offers/{offerId}/withdraw` e `/v1/admin/rental-offers/{offerId}/confirm`.
  O Admin publica a taxa global `rental_commission_rate` na faixa [0, 1). As migrations `20261205010546` e
  `20261205175833` entregam a K9 `rental_external` (sem linha), as invariantes e o avanço temporal das reservas
  `rental_external` e `luxplus`; este último corrige a lacuna da W24. Infraestrutura desativada: K9 sem linha, sem
  política, comissão ou locação real. Cancelamento, no-show e correção de locação confirmada dependem da P-11.

- W24 — Luxplus na Área do Titular (REQ-066, REQ-070, REQ-096, REQ-097; CONC-7). O membro paga em dinheiro por noites
  do Inventário Luxtory, a partir de uma noite e sem limite de 14, sem consumir Direito de Uso nem Créditos. A revisão
  mostra o PRL total, o desconto publicado e o preço, todos calculados pelo servidor. O membro retoma a mesma
  tentativa e confirma depois da aprovação do pagamento. A reserva aparece em Reservas com o recibo e o aviso de
  confirmação na Central. Compra confirmada nunca é estornada pela conciliação; pagamento aprovado sem compra é
  devolvido. API: `POST /v1/luxplus/purchases/preview`, `/v1/luxplus/purchases/payment` e `/v1/luxplus/purchases`.
  O Admin publica o desconto `luxplus_discount_rate` na faixa [0, 1), com `0` aceito só nessa chave. A migration
  `20261203182031` entrega a K8 `luxplus`, a intenção do pagamento, o vínculo `settlement.payment_id`, reserva e
  ocupações atômicas e as invariantes. Infraestrutura desativada: K5 e K8 sem linha, sem PSP real nem operação econômica.

- W23/E3 — Luxchange Direct na Área do Titular (REQ-065, REQ-096, REQ-097). O membro escolhe noites
  do Inventário Luxtory, revisa Créditos e Taxa de intercâmbio separadamente, retoma a mesma tentativa
  e confirma após a aprovação do pagamento. A reserva aparece em Reservas, o débito na Carteira e o aviso
  de confirmação na Central. O estado do estorno acompanha o Billing. Base W23/E1–E2: pagamento vinculado à
  intenção Direct, consumo FEFO, reserva, ocupações, snapshot, Fee e settlement no mesmo commit (migration
  `20261129175502`). Infraestrutura desativada: K4, K5 e K7 sem linha, sem PSP real nem operação econômica.

- W22 — Aceite e recusa da Request Luxchange (REQ-061, REQ-063, REQ-064, REQ-096; PD-006, PD-012; ADR-0037).
  O detentor revisa as datas e os Créditos a receber em Recebidas e decide pela solicitação. No aceite, a mesma
  transação confirma a reserva do solicitante, registra as cessões, consome a Garantia e o complemento aplicáveis,
  origina os lotes de Créditos e encerra as concorrentes. Na recusa e nos demais encerramentos pré-aceite, os
  compromissos são liberados e a devolução integral da Taxa de intermediação acompanha o estado real do estorno.
  A Carteira distingue os Créditos da cessão dos Créditos do complemento, e o detalhe da Request mostra a reserva
  do solicitante. API: `POST /v1/luxchange/requests/{requestId}/accept` e `/{requestId}/reject`.
  As migrations 73 e 74 entregam as transições e conferências da W22 e usam o instante do ledger para decidir a
  validade na liberação da Garantia. Capabilities fechadas.

- W21 — Request Luxchange: envio (REQ-062; PD-005, PD-007, PD-012; TECH-073; ADR-0037). O Titular pede noites contínuas
  da Second Home de outro membro com Créditos em Garantia e, se quiser, com datas próprias comprometidas (Créditos
  potenciais, que só viram Créditos no aceite), paga a Taxa de intermediação antes do envio e acompanha ou retira a
  solicitação; encerrada antes do aceite, a Garantia volta, as datas são liberadas e a Taxa é devolvida integralmente —
  também quando as datas próprias cobrem tudo e nenhuma Garantia é retida.
  Área do Titular: `/titular/luxchange/solicitacoes` (lista, recebidas só leitura, nova solicitação com calendário
  "Solicitável/Indisponível/Passada", prévia com Créditos necessários, Garantia, Créditos potenciais ainda não
  originados, excedente, Taxa e prazo, os termos da política comercial com o aceite da versão apresentada,
  detalhe com o estado real do pagamento e da devolução); Carteira, depósito, reserva e calendário mostram as datas
  comprometidas; quatro avisos na central. API: `POST /v1/luxchange/requests/preview`, `/fee-payment`,
  `/v1/luxchange/requests` e `/{id}/withdraw`. Encerramentos por evento depois da varredura do outbox, com o job diário
  `expire_requests` como recuperação. Limite de taxa na leitura da capacidade e no pagamento da Taxa (limitador
  existente; limites a configurar na ativação). Infraestrutura desativada: K4, K5, K6 e K7 fechadas; aceite e recusa só
  na W22. Limitação conhecida de acessibilidade: com texto a 200% em 320 px, o título "Solicitações" faz a página rolar
  2 px na horizontal (registrada para correção antes de declarar conformidade plena).

- Second Home Partners (REQ-105, catalog §20.9). A seção “Uma estadia. Três formas de reservar.” do Luxtory Club
  mostra Luxchange Request, Luxchange Direct e Luxplus logo depois de “Mais liberdade para seus clientes”.

- W20 — Depósito Luxchange (REQ-051, REQ-060; BR-151, BR-200–BR-203; TECH-022, TECH-023, TECH-043, TECH-051;
  ADR-0036). O Titular cede datas elegíveis da sua Second Home ao Inventário Luxtory e recebe, no mesmo commit, Créditos
  = Σ PRL das noites cedidas × multiplicador publicado, com validade e procedência rastreáveis; sem Fee. Owner: noites
  livres, consecutivas ou não. Co-Owner: reservas de uso próprio confirmadas, sempre inteiras ("Datas do seu Direito de
  Uso"); a reserva termina por cessão e o dia segue consumido do Direito de Uso. Antecedência mínima de 14 dias e
  Membership vigente; se PRL, multiplicador ou validade mudarem entre a revisão e a confirmação, nada é gravado e a tela
  pede nova revisão. Área do Titular: jornada `/titular/luxchange/deposito` (Second Home, calendário com Créditos por
  noite e o motivo de cada indisponibilidade, resumo com saldo atual e potencial, revisão vinculante, resultado lido do
  banco), link na Carteira e aviso "Depósito concluído" na central; `POST /v1/luxchange/deposits`. Nenhum valor em reais
  é mostrado ao Titular. Infraestrutura desativada: K6 `luxchange_deposit` e K4 `credits` fechadas; nenhum PRL ou
  parâmetro real publicado. Auditoria independente: a nova chave K7 `luxchange_exchange` (fechada) impede que a K4 ligada
  para o depósito abra originação por aceite ou movimentos de Request/Direct antes das W21–W23; fatos do depósito só na
  transação do próprio snapshot; a reserva cedida aparece como "Cedida ao Luxchange" (Titular e Admin), nunca como
  cancelada; o calendário mostra as três temporadas da W16 (Super Alta, Alta, Média/Baixa) e permite ir direto a mês e
  exercício; a revisão identifica a Second Home, o vínculo e os Créditos de cada data, e a confirmação confere cada
  data, o total e a validade revisados (troca de valores entre noites com a mesma soma pede nova revisão). Antecedência
  de 14 dias (336 horas antes do check-in) também na tela aberta: a data que passa do prazo sai da seleção, com o motivo
  "Esta data exige pelo menos 14 dias de antecedência para depósito."; reserva Co-Owner só inteira dentro do prazo.

- W19 — Pagamentos, Luxchange Fee e settlement (REQ-094; ADR-006, ADR-008, TECH-025, TECH-080–083, TECH-090, TECH-101;
  ADR-0035). Decisão do fundador de 2026-11-22: o Luxchange Fee de referência passa de 10% para 12% do PRL total do
  período, mínimo de R$ 120 por operação preservado (`01` v10.8 §24, `03` v3.19 TECH-030); o valor continua parâmetro
  publicado, nunca padrão no código. Infraestrutura desativada: pagamento em duas fases (registro pendente antes do
  PSP, vínculo pelo command de domínio), estados monotônicos, Fee único por operação conferido pelo banco com o
  snapshot, reversão integral pré-aceite, estornos sem duplicidade, settlement fechado por categoria e beneficiário,
  webhook `POST /v1/webhooks/psp/{provider}` autenticado e deduplicado, job `reconciliation` com alerta
  `payment_without_outcome` e tela Admin "Financeiro" (`/admin/financeiro`) sem total consolidado. Sem PSP contratado e
  com a K5 fechada, nenhuma cobrança é possível.

- W18 — Políticas comerciais (REQ-082, REQ-104, PD-009, PD-010; TECH-030, TECH-032, TECH-051; ADR-0034). Políticas
  versionadas por mecanismo do Luxtory Club (Luxchange Request, Luxchange Direct, Luxplus, locação externa) com esquema
  fechado validado na entrada, no domínio e no banco: faixas de cancelamento por antecedência, no-show e exceção, com
  efeitos explícitos em Créditos, Luxchange Fee, valor pago e remuneração; a capacidade sempre volta à origem
  imediatamente anterior (BR-163) e nenhuma política cria valor. Admin: tela "Políticas comerciais"
  (`/admin/politicas`) com a situação de cada mecanismo (ausente, vigente ou agendada), a política como o Titular a
  verá, histórico imutável e publicação revisada com consequências explícitas; `POST /v1/admin/policies`. Sem política
  vigente, nenhum compromisso desses mecanismos confirma (`ERR_POLICY_MISSING`). Nenhuma política real publicada;
  nada ativado.

- W17 — Créditos e Carteira (REQ-053, REQ-054, PD-008, INV-6; ADR-007, TECH-025, TECH-031, TECH-044, TECH-070–072;
  ADR-0033). Lotes de Créditos com ledger imutável no banco (buckets escritos só pelo gatilho do ledger, originação
  com snapshot da validade, validade calendárica em UTC independente de job), consumo FEFO, Garantia, liberação,
  `reverse_credit` (Admin + base registrada, sem tela) e job diário `expire_credit_lots`. Área do Titular: Carteira
  (`/titular/carteira`) só leitura — saldo por estado (Disponível ou Indisponível por Membership, Em Garantia,
  Consumido, Expirado), lotes na ordem de uso com origem, quantidade, originação e validade, e extrato com data, tipo,
  quantidade, lote e operação, filtro por tipo e 20 movimentos por página; sem formato monetário, resgate, venda,
  cessão ou transferência. Seção "Créditos Luxchange" na Área só com lote visível. K4 `credits` fechada: nada é
  originado nem gasto até a ativação autorizada (W20).

- W16 — PRL e parâmetros econômicos (REQ-013, REQ-052; TECH-030, TECH-031, TECH-033; ADR-0032). Admin: tela "PRL"
  com o calendário do mês no centro e um painel ao lado — consulta da noite (temporada e grupo de Direito de Uso,
  preço vigente, versões futuras e histórico imutável com autoridade, base e vigência; resumo do mês com a situação
  agora separada das alterações programadas) e definição de preços em lote:
  noites individuais, do mês ou por temporada — Super Alta (janela de Carnaval), Alta (janeiro, julho, dezembro) ou
  Média/Baixa, cada uma com a sua cor no calendário —, acumuladas entre meses; preço comum para as noites sem preço
  próprio, preço próprio por noite que o comum nunca sobrescreve (substituição só explícita, com a contagem) e painel
  compacto com a lista noite a noite sob demanda; seletores de mês e exercício (só meses do calendário) e noites
  selecionadas junto ao calendário, por mês, removíveis, com "Limpar seleção"; revisão com PRL total e prévia de
  Créditos antes de confirmar —, com preços
  iniciais por Admin ou Super Admin e alteração só pelo Super Admin, sempre com efeito para o futuro. Tela "Parâmetros
  econômicos" (Admin), em cartões: multiplicador e validade dos Créditos, percentual e mínimo do Luxchange Fee, prazo
  da Request e valor-base anual do Membership, cada um ausente, vigente ou com versão futura, com histórico e nova
  versão. REST `POST /v1/admin/prl` e `POST /v1/admin/prl/changes`
  sobre os mesmos commands. Valores exatos (dinheiro em centavos, Créditos decimais, Fee com HALF_UP uma vez) e o
  contrato `EconomicTerms` para as próximas waves. Publicar PRL ou parâmetro não cobra ninguém nem ativa mecanismos do
  Club; nenhum valor real publicado sem autorização.
- W15 — Membership (REQ-011, REQ-050, PD-001; ADR-0031). Admin: seção "Membership" nos dados da pessoa ou empresa
  (situação Vigente, Suspenso, Encerrado ou sem Membership; histórico com data, situação anterior, base registrada e
  papel) e confirmação de cada mudança com a base: ativar, suspender, reativar e encerrar, conforme a TECH-055; só
  pessoa ou empresa com Second Home vigente ativa ou reativa. REST `POST /v1/admin/parties/{id}/membership/*` sobre os
  mesmos commands. Titular: situação do Membership na Área e na representação, com o aviso de que ela não altera
  propriedade, Direito de Uso nem compromissos já constituídos, e avisos de mudança na central de notificações. O
  executor verifica o Membership no instante da ação para os mecanismos do Club das próximas waves; uso próprio e
  convidados não dependem dele. Sem plano, valor, renovação ou cobrança; nenhum Membership real operado sem
  autorização.
- W14 — Seleção Luxtory, regras de convidados e declaração (REQ-016, REQ-036, REQ-092, parte de parâmetros do
  REQ-095; ADR-0030). Admin: tela "Seleção Luxtory" da Second Home Co-Owner (capacidade e uso por exercício e
  categoria, janela N+1, seleção de um intervalo de noites com finalidade, base registrada e confirmação; só a custódia,
  sem ocupação) e "Regras de convidados" (versão em vigor, histórico imutável com autoridade, base e vigência, publicação
  sem antecipar término definido). Titular: "Convidados nesta reserva" (regras vigentes e declaração de uso por
  convidados, sem dados nem quantidade de convidados). Detalhe Admin da reserva mostra as declarações. A seleção fica
  fechada até a ativação autorizada (K3 sem linha); entrada só por Server Actions (REST `/v1` adiado).

- Página pública `/Luxtory-Club` com etapas de participação, créditos, Request, Direct e serviços complementares
  (catalog §22). A abertura mostra o benefício dos créditos, a faixa de controle do imóvel antecede a comparação e o
  fechamento leva às condições de uso. A revisão explica a escolha por dia, a origem dos créditos e a simulação da
  taxa proposta. O menu conecta a Home à página e `/como-funciona` redireciona para ela.

### Changed

- Second Home Partners (REQ-105). Título de abertura discretamente maior dentro da escala fluida do Design System.

- Home da Luxtory: títulos dos serviços em duas linhas, foto do fechamento exibida inteira e textos de Membership e
  Luxchange revisados.
- A Home pública apresenta o Luxtory Club e a proposta de intercâmbio de estadias em imóveis de lazer de alto padrão.
  Patrimônio, Liberdade e Pertencimento orientam a narrativa e os convites levam à descrição do Club e às dúvidas.

- Second Home Partners (REQ-105, D-SHP-18): participação no faturamento enquanto o imóvel permanecer afiliado,
  conforme duração definida pelo fundador. Fechamento “A venda termina. Sua participação continua.” com a condição
  visível no mesmo bloco; benefício e FAQ alinhados. Três fotos por estágio carregam desde a abertura, com prioridade
  baixa e uma recuperação para o original em caso de falha do otimizador, inclusive antes da hidratação.

- Refinamento Second Home Partners (REQ-105): Hero com frases em blocos sucessivos; oportunidade com narrativa
  imaginativa e foto contextual do acervo; fechamentos centralizados na tipografia da Home; imóveis já comercializados
  e futuras vendas sujeitos à avaliação e adesão dos proprietários. Participação descrita como oportunidade de receita
  depois da venda, sem inventar duração vitalícia ou garantir aceleração de vendas.

- Second Home Partners (REQ-105): página única adaptada a incorporadoras, imobiliárias e corretores de imóveis de
  lazer de alto padrão, com receita recorrente em destaque, bloco específico para intermediadores, FAQ ampliado e
  copy de lançamento aprovada. Mesmas três imagens por estágio. Formulário exige perfil e somente os campos
  correspondentes; empresa é opcional para corretor. E-mail interno identifica o perfil; envio continua sem persistência.
  A preparação editorial não habilita a operação do Club nem altera o portão de produção.

### Added

- Workflow do autorizador independente da reserva de uso próprio (W13 E5, spec `booking` §10.16): disparo manual no
  GitHub, aprovação obrigatória num Environment restrito à `main`, programa mínimo que só imprime o código do resultado,
  e runbook do aprovador (`docs/how-to/autorizador-de-reservas.md`). **Inerte:** o Environment real, o revisor e a senha
  do papel autorizador são configuração futura do fundador; nenhum ato do ciclo executa com a K2 fechada.

- Ciclo da reserva de uso próprio nas telas (W13 E4b, spec `booking` §10.15): na Área do Titular, lista por situação
  (em andamento, em exceção ou em apuração, próximas e histórico), detalhe com a situação gravada, e cancelamento com
  prévia pela consequência — o que volta ao Direito de Uso desta Ação ou ao calendário do Owner, o que deixa a reserva,
  o prazo de 15 dias no horário da Second Home e o detalhe noite a noite — antes de confirmar; condições alteradas durante a
  revisão nunca são confirmadas. Avisos da central com título curto e "O que mudou" para os seis eventos de reserva. No
  Admin, a seção Reservas com filas (comparecimento, exceções e apurações, capacidade recuperável, próximas), detalhe
  auditado e os atos — exceção, resolução, no-show, invalidação, recuperação e solicitação de autorização independente
  com limite por papel —, cada um com a consequência antes do formulário. Correções do Design System: menu do App Shell,
  campos de escolha e avisos com texto ampliado e alvo do link de volta. **Continua fechado:** os atos só executam com a ativação
  do ciclo, ainda não autorizada.
- Second Home Partners (REQ-105): seção editorial “Onde a parceria pode acontecer” entre Benefícios e Soluções,
  com três cards para imóveis sob demanda em condomínios parceiros, empreendimentos em desenvolvimento e entregues;
  avaliação condicionada, imagens ilustrativas e copy aprovada preservada.
- Second Home Partners (SHP1, REQ-105, spec `catalog` §20, ADR-0028): página `/second-home-partner` para incorporadoras
  de empreendimentos de lazer, com três benefícios — diferenciação comercial, marketing e vendas e participação nos
  resultados (nas receitas de gestão das locações do empreendimento e, como possibilidade, no Luxtory Club), sem
  percentuais nem valores —, soluções para os proprietários (Luxchange e Luxplus, planejados no Luxtory Club e ainda
  não disponíveis, e locação de temporada com gestão da Luxtory, independente do Club), perguntas da incorporadora
  (vendas e ociosidade, participação, operação, decisão dos proprietários e qualquer fase) e formulário próprio de
  contato, separado do Brand Partners. **Fechada em Production** até a
  autorização do fundador.
- Reserva de uso próprio (W12, spec `booking`, ADR-0026): na Área do Titular, Owner e Co-Owner reservam noites de uso
  próprio num período contínuo — o Co-Owner dentro da própria janela e do saldo do Direito de Uso por categoria, em
  permanências de até 14 noites seguidas, somando as reservas adjacentes; o Owner sobre a própria capacidade, sem janela,
  rotação nem limite. A confirmação revalida tudo e notifica quem reservou. Telas na Área do Titular: calendário com
  seletor de período (campos de data e calendário sincronizados, prévia do servidor antes de confirmar, Direito de Uso
  desta Ação e o 29/02 como noite adicional para a Ação contemplada), lista e detalhe das reservas com tipo e situação, e
  central de notificações. **Ainda fechada:** só abre depois do cancelamento (W13) e de autorização do fundador, por uma
  ativação no banco. Enquanto fechada, calendário, disponibilidade, prévia e reservas seguem consultáveis, com aviso de
  que novas reservas ainda não estão abertas e sem botão de confirmar.
- Sorteio auditável da ordem inicial (W9, spec `ownership` §16, ADR-0022): toda formalização Co-Owner tem a ordem
  inicial das Ações definida por sorteio verificável — compromisso SHA-256 da seed e rodada futura da rede pública
  drand quicknet gravados antes do beacon, rodada verificada pela assinatura, algoritmo `fy-v1` e resultado por Ação.
  A evidência aparece no Admin e, para os titulares, na Área do Titular, com a própria Ação destacada e sem identificar
  outros Co-Owners; qualquer pessoa pode reproduzir o resultado. O resultado gera notificação aos titulares. Beacon fora
  do ar deixa o sorteio pendente, sem resultado parcial.

- Formalização (W8, spec `ownership` §15, `calendar`, ADR-0021): no Admin, formalização da Second Home a partir de
  sua Home Edition de origem, com localização concreta e modalidade definitiva. Owner tem um único adquirente e
  titularidade integral; Co-Owner tem SPE S.A. fechada, uma das quatro configurações imutáveis, Ações equivalentes
  para pessoas ou empresas distintas e grants iniciais equivalentes de Direito de Uso. Primeiro exercício parcial
  usa alocação explicitamente registrada, validada pelo calendário civil e Carnaval, sem proporcionalidade presumida.
  Registro de administração profissional e início da operação com base civil definitiva, sem abrir reservas.
  A superfície de escrita permanece fechada em Production até autorização de ativação posterior.

- Representações (W7, spec `identity` §13, ADR-0020): no Admin, "Pessoas e empresas" — cadastro de pessoa física ou
  jurídica por CPF ou CNPJ (numérico ou alfanumérico), cifrado e nunca exibido em claro (documento completo só em
  leitura deliberada e auditada), busca por CPF/CNPJ e convite de representantes em dois passos; quem é convidado só
  representa a pessoa ou empresa depois de entrar e ativar o convite, e a revogação vale na hora. Nova Área do Titular
  (`/titular`), com login por código, primeiro acesso pelo código do convite e "Suas representações", com o documento
  mascarado. A autorização de Investor passa a identificar o Investor pelo CPF/CNPJ de uma pessoa ou empresa já
  cadastrada.

### Changed

- Design System: `lx-siblings--trio` fica empilhado abaixo do `lg`, como o contrato do componente define — a regra
  `auto-fill` do `md` deixava o terceiro item sozinho numa linha de dois (2 + 1) entre 768 e 1023 px. Vale para
  Second Home Partners, Sobre e Como funciona do Brand Partners.
- Brand Partners (`D-BP-33`, `catalog` §14.12): headlines com mais protagonismo em `/brand-partner` e
  `/brand-partner/como-funciona` — o título de abertura das duas páginas passa a ser o maior texto da jornada (até
  56 px no desktop e 40 px no celular) e os títulos de seção ficam logo abaixo (até 44 px), em até duas linhas do
  tablet em diante. Copy, fotografia, composição, formulário e demais textos preservados. Revisão `01` v10.4 emitida
  com esta publicação, sem nova regra, funcionalidade ou disponibilidade operacional.
- Brand Partners (`D-BP-32`, `catalog` §14.11): Heros de abertura com enquadramento mobile mais curto, percurso com
  explicações mais largas e áreas abertas de interesse/aquisição e realização na etapa 06; Owner/Co-Owner e direitos
  preservados. Copy mais concisa sobre estilo de vida, direção de produto, licenciamento e responsabilidades, sem
  promessa de gratuidade geral. Ajustes de composição exclusivos da jornada, com as fontes e os tokens existentes.
- Brand Partners (`D-BP-31`, `catalog` §14.10): proposta de valor para a marca, Discovery orientando Home Concepts,
  licenciamento com incorporadoras antes da Home Edition definitiva e percurso B2B em sete etapas. Governança,
  direitos Owner/Co-Owner, formulário e Design System preservados. Revisão normativa mínima do `01` v10.4 preparada
  para aprovação do diff; emissão e publicação dependem de autorização específica.

- Ontologia Home Concept → Home Edition → Second Home (W4.2, `01` v10.2, ADR-0019): a Home Edition passa a ser uma
  configuração específica e replicável de Second Home — nome, descrição, tipologia, configuração dos espaços, área
  projetada, suítes, capacidade, ambientes, amenidades, características, imagens, renders e plantas —, sem localização,
  modalidade nem condições comerciais. No Admin, preparação editável, finalização da definição material (uma vez, sem
  volta), publicação e retirada do público separadas, correção editorial auditada e média projetada de investimento
  (uma vigente, sem modalidade). Nova página pública da Home Edition, sem formulário; Home Concept e Coleção mostram as
  Home Editions publicadas e o filtro de média projetada numa etapa. Interesse passa a partir da Home Edition, com
  localização pretendida. Copy B2C, Brand Partners e Sobre com "Branded Second Homes", Second Home e "identidade da
  marca" (`D-B2C-27`, `D-BP-28`, `D-LX-11`). No Como funciona, a jornada passa da Home Edition a "Interesse e
  estruturação" antes do Design & Build.

- Sobre: parágrafos da história ocupam toda a coluna disponível, com reflow natural no mobile.
- Sobre: apresentação idêntica no B2C e B2B, edição concisa autorizada para até quatro linhas por bloco e Hero
  enquadrado na primeira tela, com remoção do espaçamento duplicado e medidas de leitura confortáveis.
- B2C (`D-B2C-24`): linha fina centralizada antes de cada bloco de fechamento editorial, com separação discreta.
- B2C (`D-B2C-23`): fechamentos ampliados para a escala da frase "o lifestyle com o qual você se identifica."
  da Home (24–36 px), mantendo Newsreader itálico.
- B2C (`D-B2C-22`): card de alternativas com fontes menores e uniformes, três opções lado a lado e seleção em
  Warm Sand. Fechamentos editoriais menores e em Newsreader itálico, com proporções e contraste preservados.
- Brand Partners, alinhamento final (`D-BP-26`): card da fórmula centrado somente nos quatro parágrafos laterais, sem incluir eyebrow e headline.
- Brand Partners, "Uma nova lógica" (`D-BP-25`): fórmula na redação solicitada, em card de cantos retos com fundo
  Dark Moroccan Blue, texto Warm Sand em itálico, + em linha própria e régua antes do resultado. Card centrado
  verticalmente ao texto lateral; restante da seção e ordem no celular preservados.
- Brand Partners (BR-373): o Co-Owner passa a ser descrito como "participação societária na SPE proprietária da
  residência", com Direito de Uso, nas duas ocorrências públicas.
- Brand Partners, go-live (`D-BP-24`): o Co-Owner passa a ser descrito como "participação na SPE proprietária da
  residência", com Direito de Uso, nas duas ocorrências públicas; junto ao formulário, a informação de privacidade
  (finalidade exclusiva, conteúdo encaminhado à equipe responsável e não armazenado no banco, sem uso para marketing
  sem autorização). Demais textos, layout, imagens e B2C sem mudança.
- Brand Partners BP1.1 (spec catalog §14.9; `D-BP-15`, `D-BP-16`): `/brand-partner` e `/brand-partner/como-funciona` com
  a copy do Decision & Approval Pack — valor para quem vive e para a marca já no Hero, "Para a sua marca" (da marca vista
  à marca vivida) antes de "Para quem vive" (Patrimônio, Liberdade e Pertencimento), mecanismo do Brand DNA à Second
  Home, governança, Luxtory Club descrito só como modelo previsto, condições e qualificação. Navegação visível no
  desktop com Contato como ação; lugares de fotografia M1–M5 com placeholders identificados até o ensaio aprovado.
  Framework Brand Partners na versão de 2026-10-12 (Home Concept, Home Edition, Second Home; ADR-0016). Rotas, portão,
  formulário e endpoint sem mudança; Production segue fechada. Auditoria de concisão antes do merge: blocos de texto
  com até 4 linhas visuais a 390, 768 e 1440 px, só por divisões em parágrafos (nenhum conteúdo cortado). Lugares de
  fotografia M1–M5 com as fotografias provisórias que o B2C já publica (`D-BP-17`), até o ensaio próprio. Hero da Home
  sem o lead da cena e a mesma escala tipográfica do B2C para o mesmo papel de texto (`D-BP-18`).
- Brand Partners, refinamento comercial pós-merge (`D-BP-20`, spec catalog §14.9): na Home, "O dilema da expansão"
  passa a mostrar a lacuna da Brand Experience sem antecipar a solução, e "Uma nova lógica" é a primeira seção a nomear
  Branded Second Home e Home Concept; "Para a sua marca" sem a nota de limite; no Como funciona, o Luxchange descrito
  como converter dias elegíveis da Second Home em créditos. Diagrama de "Para quem vive" no tamanho da Home B2C, com
  o topo no 01 e os pilares ao lado; títulos no papel de headline da superfície (contraste AA). B2C sem mudança.
  Ajustes do fundador (`D-BP-21`): "Uma nova lógica" em equação de valor (momento + identidade = vínculo) e o Luxchange
  na redação do fundador.
  Hierarquia tipográfica única do B2B (`D-BP-22`): o mesmo papel com a mesma tipografia em todas as seções (headings
  internos em `display-s`); "Uma nova lógica" sem fotografia, com a fórmula de somar à direita do texto.
  Correções do fundador (`D-BP-23`): a fórmula como conta vertical, com as três linhas na mesma tipografia e + e =
  visíveis, ao lado do texto corrido; o Hero da Home como teto tipográfico de todo o Brand Partners.

### Added

- Solicitação de conversa na página da Home Edition (W6, spec `ownership` §14, ADR-0018): seção "Solicitar uma
  conversa" depois de "Para quem", em 4 etapas (Sua Second Home · Investimento · Decisão · Contato), com modalidade
  desejada, localização pretendida, dias aproximados só para Co-Owner, pré-qualificação (faixa autodeclarada de recursos
  para iniciar; comparação com a média projetada apresentada só para Owner; unidade de decisão; horizonte com
  "Imediatamente" separado de "Nos próximos 30 dias") e contato (nome, telefone, e-mail). O envio não é aquisição nem agendamento; o sucesso só confirma o
  recebimento da solicitação. Aviso de Privacidade da jornada em `/privacidade` (pendente). No Admin, drill-down Home
  Edition → interesse → Second Home desejada, pré-qualificação e contato, com cada leitura auditada. A coleta segue
  fechada em Production até os gates de go-live.
- Interesse (W5, spec `ownership`): `POST /v1/interests` registra a manifestação de interesse num Concept publicado —
  com ou sem Edition, como Owner ou Co-Owner, com a região e, em Co-Owner, a necessidade aproximada de dias —, sem conta,
  com `Idempotency-Key`, rate limit distribuído e falha fechada. Interesse não constitui aquisição e nunca cria Ação,
  Direito de Uso ou prerrogativa (REQ-023, REQ-025). Fechado em Production até a ativação pelo fundador.
- Admin: visão "Interesses" (`/admin/interesses`) agrupada por Concept, região e modalidade, com os dias exatos
  informados em Co-Owner (BR-062), e leitura auditada.
- Página institucional Sobre a Luxtory em `/sobre` e `/brand-partner/sobre`, com conteúdo/i18n compartilhados,
  copy aprovada integral, fotografia original local, navegação e CTAs por jornada, metadados e portões preservados.
- Brand Partners público (BP1, REQ-028, TECH-057; spec catalog §14): `/brand-partner` (PICTURE → PROBLEM → PROMISE →
  PROOF → PUSH) e `/brand-partner/como-funciona` (PROOF → PUSH) com a Copy + Especificação Visual FINAL do fundador
  (`D-BP-14`), navegação B2B própria, Hero tipográfico (sem fotografia B2B autorizada) e o formulário "Vamos começar
  pela sua marca." — Nome, Marca, E-mail, Mensagem e Site da marca (opcional), estados acessíveis, sucesso só com o
  aceite confirmado do provedor. `POST /v1/brand-partner-contacts`: origem exata, corpo ≤ 32 KiB, schema fechado,
  honeypot, limite distribuído por origem de rede e global (Upstash, falha fechada), envio pelo Resend com
  `Idempotency-Key`, nenhuma persistência do contato e nenhum dado pessoal nos logs. Portão `BRAND_PARTNERS_SITE`,
  independente de `PUBLIC_SITE` (fechado em Production até o go-live); Preview não indexável.

- Coleção final (`/colecao`, Wave 4.1, Fase C; `D-B2C-21`): Hero tipográfico com a busca como protagonista, facetas
  Lifestyle · Localização · Estilo · Pessoas · Faixa de valor (Owner ou Co-Owner com o mesmo peso, depois De/Até) e mais
  filtros; resultados em dois grupos — com e ainda sem Home Edition, ou, com Localização, na região e "outros que
  combinam"; um card por Home Concept com as Home Editions dentro e o valor de referência por base; destaque editorial;
  filtros em tela cheia no celular; barra de busca fixa no desktop; URL compartilhável; estados sem resultado, vazio e
  indisponível.
- Coleção — dados e Admin (Wave 4.1, Fase B; spec catalog §13.12): vocabulários controlados de lifestyle e estilo
  arquitetônico; classificação (lifestyle 1–3, estilo 1–2), resumo, pessoas, suítes e área na versão do Concept; capa
  oficial com envio, pré-visualização, aprovação e retirada — master sanitizado e larguras WebP sem metadados no
  Supabase Storage privado, só metadados no banco (ADR-0015) — entregue pelo próprio domínio só quando aprovada; curadoria (posição e destaque editorial); valores de referência da Edition por
  base — Owner (a Second Home inteira) e Co-Owner (uma Ação), com vigência e encerramento. A página pública da Coleção
  ainda não usa esses dados (Fase C).
- Como funciona (`/como-funciona`) na Especificação Visual e Copy do fundador: Hero fotográfico com o índice dos três
  capítulos, a jornada do lifestyle ao Luxtory Club, Patrimônio, Liberdade (com as quatro configurações Co-Owner),
  Gestão, Luxtory Club e Pertencimento respondendo às perguntas do leitor com Owner e Co-Owner no mesmo peso, condições
  sempre visíveis, "Faz sentido para a sua vida?" e o CTA por disponibilidade sobre a fotografia de fechamento
  (`D-B2C-20`); o mesmo header da Home; scrim uniforme no Hero e no CTA final (`lx-hero--uniform`, token
  `scrim.display-alpha`); complementos do Core com esse consumidor (Answer Rows, Figures, índice de capítulos do Hero).
- Wave 4 — Discovery público no Core Design System (CP2): Home conforme a Especificação Visual Final do fundador
  (Cinematic Hero, Problem/Triad Comparison, Panel Switch das alternativas, Text + Diagram e Triad Statement, Editorial
  Splits com imagens conceituais do Kaizen, Owner | Co-Owner com o mesmo peso, PUSH com o CTA por disponibilidade sobre
  a fotografia de fechamento, FAQ), copy do GATE-COPY-W4 (`D-B2C-19`); Como funciona, Coleção, Concept e 404 nas
  receitas do Core; header, menu e rodapé do site no Core.
- Core Design System Luxtory (CP1, `docs/specs/design-system.md` §13): superfícies `white`/`wash`/`sand`/`blue`/`deep`
  (`data-surface`), papéis de tipo `type.*`, ritmo, layout, motion e foco como tokens; primitives e componentes
  reexpressos e patterns oficiais (Cinematic Hero, Problem/Triad Comparison, Triad Statement, Editorial e Panel
  Comparison, Numbered Editorial List, Editorial Split) atrás do flag `data-lx="core"` — nenhuma página do produto o
  liga ainda; diagramas originais adaptados em `public/diagrams/core/`; Lab do Core (Public, Auth, Admin) e contratos
  de teste (matriz papel × superfície, radius/sombra, contexto sem foundations, flag, assinatura dos diagramas).
- Design System Luxtory (LUXURY + STORY): tokens DTCG (`src/design-system/tokens/tokens.json`), grounds
  paper/wash/night, three free OFL fonts (Newsreader, Hanken Grotesk, Courier Prime), CSS components `lx-*` for R1
  (Scene, Scene Marker, Frame, Sequence, Evidence, Button, Link, Field, Choice Group, Message, States, Header,
  Mobile Nav, Footer, Coleção, Concept Credit, Logo slot), Design System Lab, zero-dependency checks
  (contrast WCAG 2.2 AA, hardcodes, fonts, terminology). Spec `docs/specs/design-system.md`, ADR-0003.
- Official Luxtory logo kit (horizontal, vertical, icon × Moroccan Blue / Warm Sand) organized via
  `src/design-system/brand/logo/manifest.json` (sha256-pinned, `brand.test.mjs`), wired into header, menu, footer and Lab.
- W0 — fundação: app Next.js 16 (App Router, TypeScript strict) com `GET /v1/health` e `GET /v1/version`
  (`x-correlation-id` em toda resposta), página 404 em pt-BR com o Design System, favicon do kit oficial e Design
  System Lab interno em
  `/lab` (fora de produção). Harness de testes com PostgreSQL 17 real (ADR-0005), E2E com axe, `npm run verify`,
  `npm run trace` e CI/CD com produção só pela CI (ADR-0004). ADRs 0004–0006.
- W1 — núcleo de commands: pipeline único e idempotente (TECH-054) com `operation`, auditoria só de inserção sem
  dado pessoal bruto, outbox com entrega ao menos uma vez e notificações dentro do app; registro fechado de commands
  (TECH-051); códigos de erro TECH-056 com causa funcional em pt-BR (REQ-098) no contrato OpenAPI; job `outbox` em
  `GET /api/jobs/{job}` (Vercel Cron, `CRON_SECRET`); papel de aplicação `luxtory_app` com TLS verify-full; runbook
  `docs/how-to/operacao.md`. ADR-0007 (sem staging antes do lançamento — decisão D3 adiada).
- W2 — acesso administrativo: login da equipe Luxtory por código enviado por e-mail (`/entrar`) com segundo fator
  TOTP obrigatório (`/entrar/mfa`, AAL2) e estrutura do Admin (`/admin`); papéis Admin e Super Admin sem hierarquia,
  atribuídos e revogados só pelo runbook, com auditoria; guard que nega por padrão (TECH-050/051);
  `authorization_grant` revogável e `POST /v1/admin/authorization-grants` com CSRF por origem (REQ-014); leituras
  sob RLS e leitura administrativa auditada. Auth real só em Production (ADR-0008; reavaliação da D3 no ADR-0007).
- W2B — fundação de UI de produto (ADR-0009): regra global mobile-first com paridade funcional; App Shell das áreas
  logadas (barra com o logo oficial e gaveta no celular, navegação lateral a partir de 64rem), cabeçalho e seções de
  página; logo servido pela chave do manifest (`/brand/logo/<chave>`). O Admin é o primeiro consumidor. Layout
  focado para login, segundo fator, acesso negado, indisponível e erro inesperado (com "Tentar de novo").
- W3 — Catálogo no Admin (ADR-0010): Brand Partner (autorização de exposição e encerramento), Residence Concept com
  versões e aprovação como controle editorial, Edition (região, modalidade e condições comerciais registradas),
  autorização de Investor (sem dado pessoal, revogável) e Residence — cujo registro é a aprovação comercial e fixa a
  versão vigente do Concept. Telas mobile-first no App Shell (lista de registros, cabeçalho com contexto e ações,
  ação destrutiva discreta) e API `POST /v1/admin/*` (9 operações) com o mesmo pipeline auditado e o papel Admin
  exercido; checagem de terminologia nos textos registrados.

### Changed
- Proxy (CSP/nonce): a exclusão do prefixo `brand` vale só para os arquivos do kit de logos (`/brand/logo/`); as
  páginas `/brand-partner/**` recebem a CSP com nonce.
- Menu do site (`MobileNav` do Core): ativar um link fecha o menu antes de navegar.
- ...
- Cadastro do segundo fator (`/entrar/mfa`) guiado em três passos: aplicativo autenticador (links oficiais), QR Code
  com chave manual opcional e botão "Copiar chave", e o código de 6 dígitos do aplicativo — diferente do código do
  e-mail. Segurança inalterada (TOTP padrão, AAL2).
- Login (`/entrar`): botão "Reenviar código" no passo do código, com aviso de envio e, se o limite de envio for
  atingido, o pedido para aguardar antes de tentar de novo — o formulário do código continua na tela.
- Checagem de terminologia do catálogo (Admin): passa a recusar também disponibilidade ou uso garantidos, irrestritos
  ou ilimitados (REQ-101; Framework B2C §14, ADR-0012). As varreduras de `src/` e do Design System usam os mesmos
  padrões do catálogo.
- Checagem de terminologia do catálogo (Admin): passa a recusar também receita, vendas, demanda, escala, royalty ou
  remuneração garantidas ou asseguradas (REQ-101, BR-374; Framework Brand Partners §8, ADR-0013), com as mesmas
  varreduras de `src/` e do Design System.

### Deprecated
- ...

### Removed
- ...

### Fixed
- B2C: disponibilidade prevista do Club, prestadores de gestão/manutenção, locações por canais autorizados e exceção do
  Owner após encerramento do Membership (D-B2C-29); Luxplus sem pressupor insuficiência de Créditos. Narrativa e UI preservadas.

- Brand Partners — formulário "Vamos começar pela sua marca.": durante o envio os campos ficam somente leitura e o
  botão "Enviar mensagem" desabilitado; um aceite (202) não apaga mais edições feitas enquanto a requisição estava em
  curso (spec catalog §14.8).

### Security
- Sorteio inicial — T-910 (spec `ownership` §16.8, ADR-0023): a revelação passa a exigir a evidência do COMMIT do
  compromisso registrada pelo próprio servidor (`track_commit_timestamp`), com recusa segura quando a configuração está
  desligada ou o carimbo indisponível. A ativação real do sorteio continua bloqueada até a configuração ser habilitada
  em Production com autorização.
- Brand Partners — portão `BRAND_PARTNERS_SITE`: fechado, o 404 de `/brand-partner` e `/brand-partner/como-funciona`
  não leva mais a copy, as props do formulário nem os metadados (title, description, Open Graph, Twitter) da BP1 no
  HTML/RSC; o portão passa a valer também nas páginas e no `generateMetadata` (REQ-028, spec catalog §14.1/§14.8).

---

## [0.1.0] - YYYY-MM-DD

Initial release.

[Unreleased]: https://github.com/<owner>/<repo>/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/<owner>/<repo>/releases/tag/v0.1.0
