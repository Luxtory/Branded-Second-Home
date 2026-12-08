/** Textos do slice admin (pt-BR, único locale — CLAUDE.md → i18n). */
export const messages = {
  brand: 'Luxtory',
  shell: {
    skipLink: 'Pular para o conteúdo',
    home: 'Luxtory — início da administração',
    nav: 'Navegação da administração',
    menu: 'Menu da administração',
    openMenu: 'Abrir menu',
    closeMenu: 'Fechar menu',
    rolesLabel: 'Papéis ativos',
  },
  nav: {
    home: 'Início',
    catalog: 'Catálogo',
    interests: 'Interesses',
    parties: 'Pessoas e empresas',
    bookings: 'Reservas',
    rentals: 'Locações externas',
    prl: 'PRL',
    parameters: 'Parâmetros econômicos',
    policies: 'Políticas comerciais',
    finance: 'Financeiro',
  },
  home: {
    title: 'Administração',
    lead: 'Área da equipe Luxtory. As telas de operação chegam com cada módulo.',
    sessionTitle: 'Sua sessão',
    rolesLabel: 'Papéis ativos',
    mfaLabel: 'Segundo fator',
    mfaValue: 'Confirmado',
    modulesTitle: 'Módulos',
    modulesEmpty:
      'Ainda não há módulos de operação. Cada um aparece aqui e na navegação quando for liberado.',
    modulesLabel: 'Módulos disponíveis',
    modules: {
      catalog: {
        includesLabel: 'Inclui',
        includes: 'Brand Partners, Home Concepts, Home Editions e Second Homes',
      },
      interests: {
        includesLabel: 'Inclui',
        includes:
          'Manifestações de interesse por Home Edition, localização pretendida e modalidade',
      },
      parties: {
        includesLabel: 'Inclui',
        includes: 'Pessoas físicas e jurídicas (CPF/CNPJ mascarado) e convites de representantes',
      },
      bookings: {
        includesLabel: 'Inclui',
        includes:
          'Reservas de uso próprio: comparecimento, exceções, apurações, recuperação e solicitações de autorização',
      },
      rentals: {
        includesLabel: 'Inclui',
        includes: 'Ofertas de Titulares para locação externa e confirmação com base registrada',
      },
      prl: {
        includesLabel: 'Inclui',
        includes:
          'Preço de Referência Luxtory por noite: publicação inicial, alteração pelo Super Admin e histórico de versões',
      },
      parameters: {
        includesLabel: 'Inclui',
        includes:
          'Multiplicador e validade dos Créditos, percentual e mínimo do Luxchange Fee, prazo da Request e valor-base do Membership',
      },
      policies: {
        includesLabel: 'Inclui',
        includes:
          'Prazos e efeitos de cancelamento, não comparecimento e exceção de Luxchange Request, Luxchange Direct, Luxplus e locação externa',
      },
      finance: {
        includesLabel: 'Inclui',
        includes:
          'Apuração por categoria e beneficiário, sem total consolidado, e estado da conciliação de pagamentos',
      },
    },
  },
  roles: {
    admin: 'Admin',
    super_admin: 'Super Admin',
  },
  forbidden: {
    marker: 'Acesso negado',
    title: 'Esta área é restrita à equipe administrativa da Luxtory.',
    body: 'Sua conta não tem papel administrativo ativo. Se isso for um engano, procure o responsável pela operação.',
  },
  metadata: {
    title: 'Administração — Luxtory',
  },
} as const;
