# Project: Luxtory Branded Second Home

> Project memory. Auto-loaded by Claude Code at startup.
> Keep concise and up to date. Extensive content goes in `docs/` and is referenced from here.
> For global principles (Spec-Driven Development, Modular Monolith, DDD, Docs as Code,
> ADRs, API-First, Diátaxis, Security by Design, DevSecOps), see `~/.claude/CLAUDE.md`.
> This file only lists what is project-specific or overrides the global.

> **How to instantiate this template:**
> 1. Replace `<project-name>` in the title.
> 2. Fill in `## Stack` with your actual tech and pinned versions.
> 3. Fill in `## Commands` with the commands of your chosen stack.
> 4. Adjust `## Architecture rules` (validators, ORM/DB, secret manager,
>    access control mechanism) to your stack's idioms.
> 5. Adjust `## Conventions > i18n` if your project does not target your default locales.
> 6. Review `## Anti-patterns` and adapt language-specific items (e.g. `any`/`Any`).
> 7. Remove this instantiation block once filled in.
>
> **Status (2026-09-24):** instantiated for Luxtory — title, `## Stack`, `## Architecture rules`,
> i18n and docs language filled. `## Commands` is filled in W0 (scaffold), when the scripts exist.
> This block is kept on purpose: see "Instance constraints" (nothing existing is deleted).

---

## Canonical documents (source of truth)

Luxtory's business, product and technical definitions live in three **frozen** documents.
Hierarchy: **01 → 02 → 03 → Software** — a lower level never redefines a higher one; on
conflict, 01 prevails (BR-380, REQ-104).

| Doc | Path | Defines | IDs |
|---|---|---|---|
| 01 — Business Model & Business Rules v10.9 | `docs/specs/canonical/01-business-model-business-rules.md` | what the business is; structural rules | 192 `BR-xxx` |
| 02 — Product Spec v4.7 | `docs/specs/canonical/02-product-spec.md` | functional behavior, invariants, product decisions | 67 `REQ-xxx` · 6 `INV-n` · 12 `PD-xxx` |
| 03 — Technical Spec v3.22 | `docs/specs/canonical/03-technical-spec.md` | how to build: data model, locks, ledgers, API, QA | 52 `TECH-xxx` · `ADR-001…008` |

> **W21 (C0 aprovado pelo fundador em 2026-11-24):** `01` v10.9 (esclarecimento da oferta sob condição, §18/§34), `02`
> v4.7 (PD-012, complemento por datas) e `03` v3.20 (TECH-073); plano em
> [`w21-luxchange-request-envio.md`](docs/plan/w21-luxchange-request-envio.md). Nenhuma capability é ativada por eles.
>
> **W25 (D5-a ratificada pelo fundador em 2026-12-04):** `03` v3.21 acrescenta à TECH-024 só o esclarecimento "Oferta
> sem compromisso econômico" (`rental_offer`); `01` e `02` inalterados; plano em
> [`w25-locacao-externa.md`](docs/plan/w25-locacao-externa.md). Nenhuma capability é ativada por ele.
>
> **W27 (R1–R4 ratificadas pelo fundador em 2026-12-10):** `03` v3.22 acrescenta à TECH-051 `register_debt_payment` e
> à TECH-062 os limites, o recebimento atestado e a quitação da inadimplência; TECH-083 cita o débito; `01` e `02`
> inalterados; plano em [`w27-inadimplencia.md`](docs/plan/w27-inadimplencia.md). Nenhuma capability é ativada por ele.

- **Never edit them.** Changes only via a new version issued by Luxtory, followed by impact
  analysis and traceability update.
- **They are the spec.** Module specs (`docs/specs/<module>.md`), tests and commits cite the IDs
  they implement (e.g. `[REQ-034]`, `[INV-1]`). Reference the canonical text; do not paraphrase
  it into other docs.
- **Nothing is presumed (TECH-001, BR-352).** A missing value, rate, deadline or rule gets no
  technical default: the dependent function is blocked with an explicit error
  (`ERR_PARAMETER_MISSING`, `ERR_POLICY_MISSING`, `ERR_PRL_MISSING`).
- **Scope** = the 02 (including the §15 edge cases). **Out of scope** = 03 §15. New
  functionality enters the 02 first.
- **Guardrails** = 03 §13 — read before every wave. **Terminology** = 02 §1: a Co-Owner holds an
  **Ação** with **Direito de Uso**; never "cota" (or derivatives) and never "diária(s)" for
  Co-Owner (REQ-100); no promise of guaranteed return, appreciation, liquidity or income (REQ-101).
- **Ontology** (01 §1–§4 and BR-377, 02 §1, 03 §3): **Home Concept → Home Edition → Second Home**, in every layer —
  canonicals, specs, ADRs, DB, code, APIs, Admin, tests and both journeys' communication. Technical names:
  `home_concept`/`home_edition`/`second_home` (DB, contracts), `HomeConcept`/`HomeEdition`/`SecondHome` (code); derived
  names follow (`second_home_id`, `second_home_date`, `register_second_home`…). A Home Edition is a specific, replicable
  configuration of a Second Home: it has **no** location, modality, ownership structure or commercial conditions (they
  belong to each Second Home). It is prepared as a `draft` (material definition editable), then materially
  `finalized` — after which the material definition never changes (a material change is a new Home Edition) and it may
  originate Second Homes; public `visibility` is separate, requires finalization, and withdrawing from the public never
  reopens the material definition. The commercial interest always starts from a Home Edition (`home_edition_id`, `desired_location`).
  Never Residence, residência or residencial to name or frame the product; "identidade da marca", never "Brand DNA";
  "imóvel de lazer" only descriptively and "casa" only as narrative language.
- **Gate (target, 03 §12):** 67/67 REQ · 12/12 PD · 6/6 INV covered by tests (12 PD since `02` v4.7, PD-012, W21). 67 REQ is the normative count of
  `02` v4.5 (REQ-105, SHP1); 66 REQ was the count of `02` v4.4 (REQ-084, W13), issued with the merge of the W13 E0 docs PR; traceability is updated, but executed
  coverage of REQ-084 is pending the W13 implementation stages.

## Instance constraints (Luxtory)

- **Never delete, move or rename existing files.** The template's "Start a new project"
  instructions in `README.md` (e.g. `rm LICENSE NOTICE.md SUPPORT.md README.md`) do **not**
  apply to this repository.
- **Existing content is only extended** (additions, or filling `<placeholders>` /
  `[CUSTOMIZE]` markers) — existing information is never removed.
  **Exception authorized by the founder (2026-09-30, extended to Brand Partners on 2026-10-01):** communication that
  diverges from its journey's Framework (B2C or Brand Partners) is replaced, not extended; the trail stays in the
  registers of `docs/specs/communication/` and in Git (ADR-0012, ADR-0013).
  **Exception authorized by the founder (2026-10-19), exclusively for the ontology correction (W4.2):** active files
  and folders may be renamed (`home-concept`, `home-edition`, `second-home`, with `git mv`), and active content that
  carries the previous ontology is replaced, not extended — Residence Concept → Home Concept; Residence Edition → Home
  Edition; Residence as product or entity → Second Home; Brand DNA → identidade da marca; the approved derivatives.
  Preserved: applied migrations, past CHANGELOG entries, dated or superseded decisions and records, Git history, and
  justified legal or external references (versioned allowlist of the terminology test).
- **`docs/plan/implementation-waves.md`**: when deriving the Luxtory plan with `/waves`, keep the
  current content verbatim at the end of the file as "Anexo A — plano do template (concluído)".
- **Platform and cost:** [ADR-0002](docs/adr/0002-plataforma-e-adaptacoes-economicas.md) —
  Vercel + Supabase + Upstash; no paid KMS, immutable storage or PITR before go-live
  (economic adaptations to TECH-100, TECH-092 and TECH-101).
- **Pending inputs** — do not invent; build behind replaceable seams:
  - PSP not contracted → `PaymentGateway` port + deterministic fake adapter (TECH-081);
  - brand guide pending → neutral, replaceable design tokens;
    Design System in place: `docs/specs/design-system.md` (official logo kit received 2026-09-25 —
    `src/design-system/brand/logo/manifest.json`; official photography and a Pure White logo still pending);
  - contact/qualification fields of the interest form are not enumerated in REQ-025 → await
    Luxtory's definition; **defined by 02 v4.3 (2026-10-19):** REQ-022 sets name, phone and e-mail plus a structured
    pre-qualification; their design and implementation belong to W6;
  - commercial policies (PD-009), unset parameters and PRL are **operation** prerequisites
    (03 §16), not development blockers.
- **Release order:** R1 public site (Discovery + Interesse) → R2 own use (calendar, Direito de
  Uso) → R3 Luxtory Club (Créditos, Luxchange, Luxplus, external rental) → R4 delinquency,
  transfer, conformity and hardening.

## Stack

> List language, framework, and pinned version of every critical component.
> Pinned versions reduce API drift and make Claude Code's suggestions accurate.

- **Backend**: TypeScript (strict) — Next.js App Router server code, single app (versions pinned in W0)
- **Frontend**: Next.js App Router + React (same app)
- **DB**: Supabase PostgreSQL (`sa-east-1`) — Kysely (query builder, no schema generation);
  SQL migrations with dbmate in `migrations/`
- **Cache**: Upstash Redis — rate limiting only (never decides state)
- **IaC**: none for now — Vercel/Supabase/Upstash configured in their consoles; `infra/` reserved
- **CI/CD**: GitHub Actions (`.github/workflows/ci.yml`) + Vercel Git integration
- **Cloud / hosting**: Vercel (`gru1`) + Supabase Auth/PostgreSQL/private Storage (`sa-east-1`) + Upstash
- **Jobs**: Vercel Cron → protected endpoints invoking the same domain commands (TECH-090)
- Rationale and economic adaptations: [ADR-0002](docs/adr/0002-plataforma-e-adaptacoes-economicas.md)

## Design System

Source of truth for every user-facing UI (**LUXTORY = LUXURY + STORY**). Read before building any screen:

- Contract: [`docs/specs/design-system.md`](docs/specs/design-system.md) · usage: [`docs/reference/design-system.md`](docs/reference/design-system.md) ·
  decision: [ADR-0003](docs/adr/0003-design-system-camada-compartilhada.md)
- Code: `src/design-system/` — tokens in `tokens/tokens.json` (single source; `tokens.css` is generated),
  CSS `lx-*` in `styles/` (import `styles/index.css`), free OFL fonts in `fonts/`, Lab in `lab/index.html`.
- Tests (until W0 wires CI): `node --test src/design-system/scripts/*.test.mjs` (contrast, hardcodes, fonts,
  terminology, tokens sync, Lab).
- Never hardcode color/font/duration/easing/z-index; never recolor or redraw the logo. Logos: official kit in
  `src/design-system/brand/logo/` — reference files via `manifest.json` keys, always as `<img>` (never inline SVG).
- **Mobile-first with functional parity on every surface** ([ADR-0009](docs/adr/0009-superficies-de-produto-mobile-first.md)):
  every function reachable and completable from 320 px; width media queries only `min-width` (no `max-width`);
  no unintended horizontal overflow of the document. Exceptions only as an explicit product decision recorded in
  the feature spec. Product surfaces compose `lx-app-*` / `lx-page-header`; components are consumer-driven.

## Communication (public pages)

Source of truth for what every **public page** communicates — positioning, narrative, personality, tone, proof and
CTAs ([ADR-0011](docs/adr/0011-camada-de-comunicacao-publica.md),
[ADR-0012](docs/adr/0012-framework-b2c-fonte-canonica-da-comunicacao-b2c.md),
[ADR-0013](docs/adr/0013-framework-brand-partners-fonte-canonica.md)). Read before specifying or building any public
page:

- Contract: [`docs/specs/communication.md`](docs/specs/communication.md) — precedence, F/D/H/P/FW-B2C/FW-BP
  classification, page brief, workflow and PR checklist.
- **B2C:** the canonical source is `docs/specs/communication/framework-b2c.md` — the Luxtory B2C Framework, frozen
  (verbatim, sha256-pinned; changes only via a new Luxtory version). Its application — canonical limits L1–L9,
  objection answers by ID, page map and register — is `b2c.md`; cross-journey guardrails in `luxtory.md` §4.
- **Brand Partners:** the canonical source is `docs/specs/communication/framework-brand-partners.md` — the Luxtory
  Brand Partners Framework, frozen (verbatim, sha256-pinned). Its application — canonical limits L1–L10, objection
  answers by ID, page map and register — is `brand-partners.md`. `P-BP-01` is resolved by 02 v4.2 (REQ-028);
  the BP1 functional contract is in `docs/specs/catalog.md` §14. The planned portal remains outside BP1 (REQ-029).
- Mentor, personality and tone come from each journey's Framework; `luxtory.md` keeps only cross-journey guardrails
  (§4), facts (§5) and naming (§6). The generic `framework-mestre.md` is superseded and applies to no journey.
- Facts come only from 01/02/03, cited by ID; only **approved** decisions are used; hypotheses and pending items are
  never stated as facts. The B2C and Brand Partners journeys never link to each other.
- The 5Ps are journey architecture, not a page template; the only fixed convention is PICTURE = Hero on Homes that
  use the full arc. The Design System still owns every UI decision; the Lab's copy is demo content, never a source.
- Page briefs live in the spec of the wave that builds the page; copy lives in the slice's i18n.

## NOTES.md — living document (mandatory)

`NOTES.md` at the repo root is the project's living working memory. Bootstrap
it from the shipped skeleton: `cp NOTES.example.md NOTES.md` (it is gitignored
by default — local working memory, not repo history). **Always check it and
always keep it updated:**

- **Read it at the start of every session**, before doing anything else — it holds the current project status, the wave roadmap table, active decisions, technical discoveries/gotchas, and pending follow-ups.
- **Update it as the project changes, not only at session end.** Whenever you make a discovery (toolchain gotcha, API quirk, workaround), take or revise a decision, change project status (wave completed, PR merged, milestone reached), or find anything worth recording for future sessions — write it to `NOTES.md` in the appropriate section right away.
- Treat divergence between `NOTES.md` and reality as a bug: if you notice it is stale (status, pendências, roadmap table), fix it in the same session.
- Before ending a session or closing a wave, do a final pass: status table, decisions, gotchas, pendências, and "next steps" must reflect the real current state.
- **Wave lifecycle**: the roadmap table mirrors `docs/plan/implementation-waves.md`
  (source of truth, derived with `/waves`). Each wave ships a Goal command — a wave can
  run as a goal loop and is closed with `/verify` (see `docs/how-to/loops.md`).
  When you mark a wave ✅ in NOTES.md, the
  Stop hook forces this final continuity pass and then suggests `/compact` to the user;
  the PreCompact/SessionStart hooks snapshot git state and restore continuity after the
  compaction automatically — write NOTES.md so it stands alone after that.

## Commands

> Single source of truth for project commands. Definition of Done references this section.
> Use the idiomatic command for your stack (e.g. `pytest`, `go test`, `cargo test`,
> `npm test`, `mvn test`). Keep them runnable as-is from project root.

- Dev: `npm run dev` (PostgreSQL local persistente, quando o app usar banco: `npm run db:start`)
- Test: `npm test` (Vitest `unit` + `db` com PostgreSQL real + contratos, e testes do Design System)
- E2E: `npm run test:e2e` (`next build` + Playwright/axe com o Chrome do sistema)
- Lint: `npm run lint` (ESLint + `prettier --check`)
- Typecheck: `npm run typecheck` (omit if language is dynamically typed without checker)
- Coverage: `npm run coverage` (must fail if below the minimum defined in Architecture rules)
- Migrations: `npm run db:new -- <nome_snake_case>` · `npm run db:check` (up → down → up em PostgreSQL real)
- Trace: `npm run trace -- --expect <IDs>` (IDs cobertos por testes aprovados) · `npm run trace -- --gate` (03 §12)
- Verify (gate local de toda wave): `npm run verify` = lint + typecheck + coverage + DS + db:check + build
- Deploy staging: push da branch → Preview da Vercel (`git push -u origin <branch>`)
- Deploy prod: **CI only** (`.github/workflows/ci.yml`, jobs `migrate` → `deploy` em push para `main`).
  Local production deploys are forbidden — remote backend / pipeline enforces this.

> Luxtory: the commands above are filled in W0 (scaffold), when the scripts exist.

## Workflow

- **Spec-Driven.** Every non-trivial feature starts with a spec in
  `docs/specs/<feature>.md` (goal, contracts, edge cases, acceptance criteria).
  Spec ships in the same PR as the implementation.
- **Wave planning.** Every non-trivial implementation starts by deriving a
  wave plan in `docs/plan/implementation-waves.md` from the spec (use `/waves`):
  numbered waves with explicit dependencies, each classified as sequential or
  parallelizable (parallel waves can run as subagents in isolated worktrees).
  The NOTES.md roadmap table mirrors this plan.
- **Subagents (Luxtory).** Parallelize only for a real time gain on independent tasks — never for simple or strongly
  sequential work. The main agent owns architecture, integration and commits, and exclusively edits migrations,
  `openapi.yaml`/`asyncapi.yaml`, the command registry, `package.json`, `vercel.json` and `CHANGELOG.md`. Never
  parallelize edits to the same files; parallel implementation only with non-overlapping ownership in isolated
  worktrees. During implementation prefer targeted tests; full gates at checkpoints and at wave close.
- **API-First.** REST contracts in `docs/api/openapi.yaml`, async/event
  contracts in `docs/api/asyncapi.yaml`. Update the contract BEFORE touching
  any handler.
- **Quick threat model (STRIDE)** whenever the attack surface changes
  (new public endpoint, third-party integration, new sensitive data).
- **Observability**: structured logs (JSON or equivalent) with a
  `correlation_id` on every request. Metrics exported to the project's
  observability stack. Unhandled errors reported automatically.
  No ad-hoc stdout debugging in production code.

## Folder structure

- `src/features/<feature>/` — one vertical slice per feature
  - `domain/` — entities, value objects, aggregates, repository interfaces
  - `application/` — use cases (commands/queries), DTOs, ports
  - `infrastructure/` — adapters (DB, cache, HTTP clients, queues),
    implementations of `domain/` interfaces
  - `presentation/` — entry points (HTTP handlers, UI components, CLI, workers)
  - Luxtory modules (03 TECH-011): `identity` · `catalog` · `ownership` · `calendar` ·
    `inventory` · `booking` · `luxchange` · `credits` · `pricing` · `billing` · `admin` · `platform`
- `src/app/` — Next.js routes only (presentation shell); delegate to `src/features/<module>/presentation`
- `src/design-system/` — shared presentation layer (tokens, CSS `lx-*`, fonts, Lab); no domain (ADR-0003)
- `docs/specs/` — feature specs (Spec-Driven)
- `docs/specs/canonical/` — frozen canonical documents 01/02/03 (see above)
- `docs/specs/communication/` — the frozen communication Frameworks (B2C, Brand Partners), their applications and the
  cross-journey base (see Communication)
- `docs/plan/` — implementation wave roadmap (`implementation-waves.md`, see `/waves`)
- `docs/adr/` — Architecture Decision Records (Michael Nygard format)
- `docs/api/` — OpenAPI / AsyncAPI contracts
- `docs/security/` — threat models and security-related docs
- `docs/tutorials/`, `docs/how-to/`, `docs/reference/`, `docs/explanation/` — Diátaxis
- `infra/` (or `terraform/`, `pulumi/`, etc.) — IaC; state directories are off-limits
- `migrations/` — DB migrations; applied migrations are immutable (create a new one)

> Adapt source layout to your language's idioms (e.g. `cmd/` + `internal/` for Go,
> `app/` + `lib/` for Rails) but preserve the slice + DDD layer separation.

## Architecture rules

- **Vertical Slice** per feature in `src/features/<feature>/`.
- **DDD layers** with inward dependency: `presentation` → `application`
  → `domain`. `infrastructure` implements `domain` interfaces. `domain`
  imports nothing from outside.
- **Boundaries are law.** Slices do not import each other's internals —
  communicate via public use cases or domain events.
- **Security by Design (project-specific)**: never log PII; secrets only
  via your stack's secret manager or env vars (never in code); input
  validation at every boundary using your stack's idiomatic validator;
  row-level access control at the DB layer when supported; least
  privilege on all service accounts and credentials.
- **Minimum coverage**: 80% in `domain/` and `application/`.
- **Critical commands (03)**: every economic or critical-state mutation carries an `operation_id`
  (TECH-002) and follows TECH-054 — authorize → idempotency → `BEGIN` → locks in the TECH-053
  total order → full revalidation → states/ledgers/snapshot/audit → `COMMIT` → outbox.
- **Writes server-side only**, via direct PostgreSQL connection; **reads protected by RLS**
  (ADR-002 of 03, TECH-052). Frontend, cache, jobs and external providers never decide
  availability, balance, price, authorization or economic effect (ADR-001 of 03).

## Anti-patterns (do not do)

- ❌ Domain logic in `presentation/` (HTTP handlers, UI components, CLI commands)
- ❌ DB driver / ORM client in `domain/` or `application/`
- ❌ Importing directly from another slice — use public use cases or domain events
- ❌ Generic catch-all error handlers swallowing errors without structured logging
- ❌ Dynamic / escape-hatch types (`any`, `Any`, `interface{}`, `dynamic`)
  without a justifying comment
- ❌ Manual DB changes via console — always versioned migration files
- ❌ Hardcoded user-facing strings — always go through the i18n layer
- ❌ Calling production deploy commands from a local machine
- ❌ Anything in the 03 §13 Guardrails (e.g. economics decided in the frontend, critical writes
  via PostgREST/`supabase-js`, a second mutable source of availability, rewriting economic or
  audit history, inventing a missing value)
- ❌ Floating point for money or Créditos — money is `bigint` minor units + currency, Créditos
  are exact `numeric` (TECH-033)
- ❌ "cota" or "diária(s)" for Co-Owner, or any promise of guaranteed return (REQ-100, REQ-101)
- ❌ Residence, residência, residencial or "Brand DNA" naming or framing the product, or bare `concept`/`edition`
  identifiers for the domain entities (BR-377) — use Home Concept, Home Edition, Second Home and identidade da marca
- ❌ Location, modality, ownership structure or commercial conditions on a Home Edition, a material change to a
  finalized Home Edition, or a projected average investment shown as price, offer or individual value (BR-031,
  BR-034, BR-036)

## Conventions

- **Conventional Commits**: `feat:`, `fix:`, `chore:`, `sec:`, `refactor:`,
  `test:`, `docs:` (`sec:` is a project extension for security-related changes).
- **Branches**: `feat/<slug>`, `fix/<slug>`, `sec/<slug>`
- **PRs**: open as draft first, CI green before requesting review.
  Spec/ADR ship in the same PR as the change.
- **i18n**: `pt-BR` is default, `pt-BR` is fallback (single locale — the 02 defines no other).
  All user-facing strings go through the i18n layer — never hardcoded in
  responses, templates, or components.
- **Code in English** (variables, functions, comments) — docs and specs
  in `pt-BR`. Exception: enum literals defined in the 03 (`spe_pool`, `reserved_right`,
  `forfeited_right`, `alta`, `media`, `leap`, …) are kept verbatim in the DB and in code.
- **Migrations**: use the project's migration tool. Always reversible
  (include `down` / rollback). Test rollback before opening PR.

## Files & paths to ignore

- Do not touch IaC state directories (e.g. `terraform/state/**`, `.pulumi/`)
- Do not edit applied `migrations/` (create a new migration instead)
- Do not modify dependency lockfiles manually (`*.lock`, `package-lock.json`,
  `poetry.lock`, `Cargo.lock`, etc.)
- Never run production deploys locally — CI only
- **`activate-ultronpx.mjs` (ultron)** — never edit, move, rename, format, lint, type-check or
  execute it, and never change the `ULTRONPX_PURCHASE_EMAIL` variable it reads. In W0, add the
  file to the ignore lists of Prettier, ESLint, TypeScript, coverage and any other tool; env
  validation must neither require nor strip that variable.
- `docs/specs/canonical/**` — frozen canonical documents (never edit)

## Domain glossary

- **Slice**: end-to-end feature unit (all DDD layers)
- **Bounded Context**: coherent group of slices with their own ubiquitous language
- **Aggregate**: transactional root of the domain
- **Use case**: command/query handler in `application/`
- **ADR**: Architecture Decision Record (`docs/adr/NNNN-title.md`)
- **Spec**: feature document (`docs/specs/<feature>.md`)
- **Threat model**: STRIDE document in `docs/security/threats/<feature>.md`
- **Luxtory business terms**: 01 §2 (canonical concepts) and 02 §1 (mandatory terminology).
  03 identifiers: Ação = `stake`, Titular's link to a Second Home = `holding`,
  Data da Second Home = `second_home_date`, Créditos em Garantia = `held`
- **Home Concept** (`home_concept`): replicable conceptual and identity system built by Luxtory from the Brand
  Partner's identidade da marca and lifestyle; versioned (`home_concept_version`)
- **Home Edition** (`home_edition`): specific, replicable configuration of a Second Home derived from a Home Concept;
  no location, modality, ownership structure or commercial conditions; may carry one current projected average
  investment (`home_edition_projected_investment`)
- **Second Home** (`second_home`): specific instance of a Home Edition for a concrete location; holds modality,
  ownership structure, Co-Owner configuration, commercial conditions, timezone, conformity and operational state
- **party** (`party`, W7): the real natural or legal person identified by CPF/CNPJ — the domain identity. **Not a
  synonym of Titular**: a party may exist only for an `investor_authorization`; ownership (Owner/Co-Owner) is a later
  relation (`holding`, W8). In the UI it is always "pessoa ou empresa" ("Pessoas e empresas"), never "party"/"parte".
- **party_delegation** (W7): which `user` (Supabase Auth account) may represent which `party` in the software — and
  only that; not ownership, SPE stake, Membership or unrestricted authority. Acting still requires
  `user → party_delegation vigente → party → applicable relation/authorization → command`. UI: "Suas representações".

## Checklist before starting a task

1. Does a spec exist in `docs/specs/`? If not, write it first (`/spec` interviews and drafts it).
2. Is there a wave plan in `docs/plan/implementation-waves.md`? If the task is a
   non-trivial implementation and there is none, derive it with `/waves` before coding.
3. Which slice / bounded context does this belong to? If creating a new one, justify.
4. Is there an architectural decision involved? If so, ADR in `docs/adr/`.
5. Is there a new or changed API contract? Update `docs/api/openapi.yaml`
   (or `asyncapi.yaml`) before the handler.
6. New attack surface? Quick threat model (STRIDE) and adjust authz,
   validation, rate limiting, and DB-level access control.
7. Which canonical IDs (BR/REQ/INV/PD/TECH) does this implement? Cite them in the spec,
   tests and commits.
8. Does it touch UI? Use the Design System (`docs/reference/design-system.md`) — tokens and `lx-*` classes only —
   and design mobile-first with functional parity (ADR-0009); new screens use the shared responsive E2E helper.
9. Is it a public page? Follow `docs/specs/communication.md`: find the page in the Protagonist's journey map,
   write the page brief in the wave spec, cite facts by ID and use only approved decisions.

## Definition of Done

Stack-agnostic — concrete commands live in `## Commands`. The criteria
below apply to any language or framework.

Before marking a PR as ready for review:

- [ ] Spec in `docs/specs/` updated (if feature is new or changed)
- [ ] ADR created (if there was an architectural decision)
- [ ] OpenAPI/AsyncAPI updated (if API contract changed)
- [ ] All tests passing (see `## Commands`)
- [ ] Lint + typecheck green (see `## Commands`)
- [ ] Change verified end-to-end with `/verify` (gates + behavioral check, not just green edits)
- [ ] Coverage ≥ 80% in `domain/` and `application/` (see `## Commands`)
- [ ] No secrets, credentials, or PII in logs, commits, or git history
- [ ] CHANGELOG.md updated (if user-facing)
- [ ] Threat model updated (if attack surface changed)
- [ ] Diátaxis docs updated (if it affects public usage of the feature)
- [ ] UI (if changed): mobile-first with functional parity (ADR-0009) — axe 0 at 390 and 1440 px, no unintended
      horizontal overflow from 320 to 1920 px, main flow run at 390 px with touch; any mobile exception recorded
      as a product decision in the spec
- [ ] Public page (if changed): page brief in the wave spec and the checklist of `docs/specs/communication.md` met
- [ ] Migration rollback tested (if any migration was added)
