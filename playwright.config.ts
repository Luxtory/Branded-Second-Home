import { defineConfig, devices } from '@playwright/test';

const PORT = 3100;
const baseURL = `http://127.0.0.1:${PORT}`;
// Mesmo build com o portão Brand Partners fechado (tests/e2e/brand-partners.spec.ts → CLOSED_SITE).
const CLOSED_PORT = 3101;
// B2C fechado em Production, B2B aberto: prova dos portões independentes da página Sobre.
const CLOSED_PUBLIC_PORT = 3102;
const SERVER_START_TIMEOUT_MS = 120_000;
const SERVER_STOP_TIMEOUT_MS = 30_000;
const IGNORED = '**/activate-ultronpx.mjs';
// Smoke Playwright WebKit (ADR-0009): motor do Safari em emulação de iPhone — não equivale a Safari/iOS real (esse fica
// na QA de release). Liga com PLAYWRIGHT_WEBKIT=1: a CI instala as dependências de sistema; localmente elas exigem
// `sudo npx playwright install-deps webkit`.
const WEBKIT_SMOKE = process.env.PLAYWRIGHT_WEBKIT === '1';
const WEBKIT_SPECS = '**/*.webkit.spec.ts';
const SETUP_SPECS = '**/*.setup.ts';
const SEED_SPECS = '**/*.seed.ts';
// Specs que ligam e desligam K1/K2 (`app.capability_activation`, estado global do banco descartável): nunca dois ao
// mesmo tempo — o `finally` de um fecharia a capability no meio do fluxo do outro (W13 E4b).
const OWN_USE_SPECS = '**/own-use-*.spec.ts';
// W20: o depósito publica multiplicador e validade globais e liga K4/K6 no banco descartável; roda depois de todos os
// outros projetos (o E2E da W16 exige esses parâmetros "Ausentes" e o da W17 liga/desliga a K4).
const LUXCHANGE_SPECS = '**/luxchange-*.spec.ts';
// W24: o Luxplus liga K5/K8 e publica o desconto global no mesmo banco descartável; roda no mesmo projeto serial.
const LUXPLUS_SPECS = '**/luxplus-*.spec.ts';
// W25/E3: a locação externa liga a K9 e publica política e comissão globais no mesmo banco descartável; mesmo projeto serial.
const RENTAL_SPECS = '**/rental-*.spec.ts';

// E2E sobre o build de produção (npm run test:e2e = next build && playwright test), com o Chrome do sistema. O
// servidor sobe o PostgreSQL embutido com as migrations e a autenticação de teste (tests/support/e2e-server.mjs).
export default defineConfig({
  testDir: 'tests/e2e',
  testIgnore: [IGNORED],
  forbidOnly: Boolean(process.env.CI),
  reporter: [['list'], ['json', { outputFile: 'reports/playwright.json' }]],
  use: { baseURL, trace: 'retain-on-failure' },
  projects: [
    // Estado compartilhado preparado antes dos testes paralelos (TOTP dos usuários de teste; ver auth.setup.ts).
    { name: 'setup', testMatch: [SETUP_SPECS], use: { channel: 'chrome' } },
    // Catálogo do Discovery semeado pela API do Admin, depois do TOTP cadastrado (serial; ver catalog.seed.ts).
    { name: 'seed', testMatch: [SEED_SPECS], dependencies: ['setup'], use: { channel: 'chrome' } },
    {
      name: 'chrome',
      testIgnore: [
        IGNORED,
        WEBKIT_SPECS,
        OWN_USE_SPECS,
        LUXCHANGE_SPECS,
        LUXPLUS_SPECS,
        RENTAL_SPECS,
      ],
      dependencies: ['seed'],
      use: { channel: 'chrome' },
    },
    // Um worker só para este projeto (os demais seguem em paralelo): os specs de K1/K2 rodam um de cada vez.
    {
      name: 'chrome-own-use',
      testMatch: [OWN_USE_SPECS],
      testIgnore: [IGNORED],
      dependencies: ['seed'],
      workers: 1,
      use: { channel: 'chrome' },
    },
    {
      name: 'chrome-luxchange',
      testMatch: [LUXCHANGE_SPECS, LUXPLUS_SPECS, RENTAL_SPECS],
      testIgnore: [IGNORED],
      dependencies: ['chrome', 'chrome-own-use'],
      workers: 1,
      use: { channel: 'chrome' },
    },
    ...(WEBKIT_SMOKE
      ? [
          {
            name: 'webkit',
            testMatch: [WEBKIT_SPECS],
            dependencies: ['seed'],
            use: { ...devices['iPhone 13'] },
          },
        ]
      : []),
  ],
  webServer: [
    {
      command: `npx next start --port ${CLOSED_PUBLIC_PORT} --hostname 127.0.0.1`,
      url: `http://127.0.0.1:${CLOSED_PUBLIC_PORT}/favicon.ico`,
      // Production com a SHP1 aberta: prova a indexação da página publicada (spec catalog §20.1).
      env: {
        VERCEL_ENV: 'production',
        PUBLIC_SITE: '',
        BRAND_PARTNERS_SITE: 'open',
        SECOND_HOME_PARTNERS_SITE: 'open',
      },
      reuseExistingServer: false,
      timeout: SERVER_START_TIMEOUT_MS,
      gracefulShutdown: { signal: 'SIGTERM', timeout: SERVER_STOP_TIMEOUT_MS },
    },
    {
      command: `node tests/support/e2e-server.mjs ${PORT}`,
      url: `${baseURL}/v1/health`,
      reuseExistingServer: false,
      timeout: SERVER_START_TIMEOUT_MS,
      // SIGTERM para o servidor de E2E parar o `next start` e o PostgreSQL (e apagar a pasta de dados).
      gracefulShutdown: { signal: 'SIGTERM', timeout: SERVER_STOP_TIMEOUT_MS },
    },
    {
      // `BRAND_PARTNERS_SITE=closed`, sem banco: só para provar que o 404 fechado não carrega a BP1 (spec catalog §14.1).
      command: `npx next start --port ${CLOSED_PORT} --hostname 127.0.0.1`,
      url: `http://127.0.0.1:${CLOSED_PORT}/favicon.ico`,
      // Também `SECOND_HOME_PARTNERS_SITE=closed`: o 404 fechado não carrega a SHP1 (spec catalog §20.1).
      env: { BRAND_PARTNERS_SITE: 'closed', SECOND_HOME_PARTNERS_SITE: 'closed' },
      reuseExistingServer: false,
      timeout: SERVER_START_TIMEOUT_MS,
      gracefulShutdown: { signal: 'SIGTERM', timeout: SERVER_STOP_TIMEOUT_MS },
    },
  ],
});
