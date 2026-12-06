import { sql } from 'kysely';
import type { VerifiedSession } from '@/features/identity';
import { withUserThenServerRead, type Database } from '@/features/platform';
import { createPostgresEconomicTermsStore, type PolicyConfig } from '@/features/pricing';
import {
  RENTAL_COMMISSION_KEY,
  RENTAL_POLICY_MECHANISM,
  type RentalOfferState,
} from '../application/rental-offer';

/** Oferta como o Titular a vê: identidade e período pela RLS; estado efetivo pelo servidor (D5-a). */
export interface RentalOfferView {
  readonly offerId: string;
  readonly secondHomeId: string;
  readonly checkin: string;
  readonly checkout: string;
  readonly bookingId: string | null;
  readonly policyId: string;
  readonly commissionRateParameterId: string;
  readonly offeredAt: string;
  /** W25/E2: `confirmed` é terminal gravado pela própria confirmação (o predicado só deriva `closed` de `open`). */
  readonly state: RentalOfferState | 'confirmed';
  /** Motivo do encerramento (retirada ou fato provado); `null` enquanto efetiva. */
  readonly reason: string | null;
}

export interface RentalOfferTermsView {
  readonly policy: {
    readonly policyId: string;
    readonly config: PolicyConfig;
    readonly effectiveFrom: string;
  } | null;
  readonly commission: { readonly parameterId: string; readonly rate: string } | null;
}

/**
 * Ofertas da party representada (W25/E1; TECH-052; D5-a, prova 1): a primeira fase roda como `authenticated` e só vê, pela
 * RLS, as ofertas das parties que o usuário representa — sem o estado gravado, que não é concedido ao papel. A segunda
 * fase, no mesmo instantâneo e só leitura, deriva o estado efetivo pelo predicado do banco. Nenhuma leitura escreve.
 * `null` = party não representada.
 */
export function listRentalOffers(
  session: VerifiedSession,
  db: Database,
  partyId: string,
): Promise<readonly RentalOfferView[] | null> {
  return withUserThenServerRead(
    db,
    { sub: session.userId, role: 'authenticated' },
    async (tx) => {
      const party = await tx
        .selectFrom('app.party')
        .select('id')
        .where('id', '=', partyId)
        .executeTakeFirst();
      if (party === undefined) return null;
      const { rows } = await sql<{
        id: string;
        second_home_id: string;
        checkin: string;
        checkout: string;
        booking_id: string | null;
        policy_id: string;
        commission_parameter_id: string;
        offered_at: string;
      }>`SELECT id, second_home_id, checkin::text AS checkin, checkout::text AS checkout, booking_id, policy_id,
                commission_parameter_id,
                to_char(offered_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS offered_at
           FROM app.rental_offer WHERE offerer_party_id = ${partyId}::uuid
          ORDER BY checkin, id`.execute(tx);
      return rows;
    },
    async (tx, rows) => {
      const views: RentalOfferView[] = [];
      for (const row of rows) {
        const { rows: effective } = await sql<{
          state: RentalOfferView['state'];
          reason: string | null;
        }>`
          SELECT state, reason FROM app.rental_offer_effective_state(${row.id}::uuid)`.execute(tx);
        views.push({
          offerId: row.id,
          secondHomeId: row.second_home_id,
          checkin: row.checkin,
          checkout: row.checkout,
          bookingId: row.booking_id,
          policyId: row.policy_id,
          commissionRateParameterId: row.commission_parameter_id,
          offeredAt: row.offered_at,
          state: effective[0]!.state,
          reason: effective[0]!.reason,
        });
      }
      return views;
    },
  );
}

/**
 * Termos vigentes para exibir e aceitar antes de ofertar (D3, PD-009): versão da política `rental_external` e da
 * comissão global no instante do banco. Estado global, sem dado de party; ausência → `null` (a oferta recusará com
 * `ERR_POLICY_MISSING`/`ERR_PARAMETER_MISSING`, nada é presumido).
 */
export function rentalOfferTerms(db: Database): Promise<RentalOfferTermsView> {
  const terms = createPostgresEconomicTermsStore();
  return db
    .transaction()
    .setAccessMode('read only')
    .execute(async (tx) => {
      const at = await terms.databaseInstant(tx);
      const policy = await terms.policyAt(tx, RENTAL_POLICY_MECHANISM, at);
      const commission = (await terms.parametersAt(tx, [RENTAL_COMMISSION_KEY], at)).get(
        RENTAL_COMMISSION_KEY,
      );
      return {
        policy:
          policy === null
            ? null
            : {
                policyId: policy.policyId,
                config: policy.config,
                effectiveFrom: policy.effectiveFrom,
              },
        commission:
          commission === undefined ? null : { parameterId: commission.id, rate: commission.value },
      };
    });
}
