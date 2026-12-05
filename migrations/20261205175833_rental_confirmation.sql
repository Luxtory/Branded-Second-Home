-- migrate:up
-- W25/E2 Confirmação da locação externa [REQ-012, REQ-041, REQ-042, REQ-071, REQ-072, REQ-096, PD-006, PD-009, PD-012;
-- BR-151, BR-250–BR-261, BR-352; TECH-001, TECH-023, TECH-024 (`03` v3.21), TECH-031, TECH-033, TECH-051, TECH-053/054,
-- TECH-071, TECH-080, TECH-083; CONC-6]. Plano: docs/plan/w25-locacao-externa.md (D1, D2, D5-b; §12).
-- `confirm_rental` (Admin + base registrada) grava, numa transação: a transição `confirmed` da oferta efetiva (âncora de
-- todo efeito), a cessão Co-Owner sem movimento do Direito de Uso, a reserva `rental_external` com as ocupações sobre a
-- custódia registrada na oferta, o `rental_contract` (canal, referência externa única, bruto e retido declarados, sem
-- dado do locatário), o snapshot (política e comissão aceitas na oferta), os settlements (`titular_net` e, se ≥ 1,
-- `rental`) e o encerramento das Requests concorrentes (liberação da Garantia, reversão do Fee e estorno `pending`).
-- A completude é conferida no COMMIT. Funções existentes redefinidas: corpo da migration 77 + ramo `confirm_rental` (o
-- `down` restaura o corpo anterior literal). Avanço temporal de `rental_external`: só `advance` (como Direct e Luxplus).

-- 1. Oferta `confirmed`, chave da comissão no snapshot ------------------------------------------------------------------

ALTER TABLE app.rental_offer
  DROP CONSTRAINT rental_offer_state,
  ADD CONSTRAINT rental_offer_state CHECK (recorded_state IN ('open', 'withdrawn', 'closed', 'confirmed'));
CREATE INDEX rental_offer_closed_by_idx ON app.rental_offer (closed_by_operation)
  WHERE closed_by_operation IS NOT NULL;

ALTER TABLE app.rental_offer_transition
  DROP CONSTRAINT rental_offer_transition_pair,
  ADD CONSTRAINT rental_offer_transition_pair CHECK (from_state = 'open' AND (
    (to_state = 'withdrawn' AND reason = 'withdrawn')
    OR (to_state = 'confirmed' AND reason = 'confirmed')
    OR (to_state = 'closed' AND reason IN ('period_started', 'membership', 'holding', 'capacity_unavailable',
                                           'terms_changed'))));

ALTER TABLE app.economic_snapshot_parameter
  DROP CONSTRAINT economic_snapshot_parameter_key_check,
  ADD CONSTRAINT economic_snapshot_parameter_key_check CHECK (parameter_key IN ('credit_multiplier',
    'credit_validity_months', 'luxchange_fee_rate', 'luxchange_fee_minimum', 'request_deadline_hours',
    'membership_base_annual_price', 'luxplus_discount_rate', 'rental_commission_rate'));

-- 2. Contrato da locação (D2; P-6: nenhum campo do locatário) -----------------------------------------------------------

CREATE TABLE app.rental_contract (
  id uuid PRIMARY KEY,
  operation_id uuid NOT NULL REFERENCES app.operation(id),
  offer_id uuid NOT NULL REFERENCES app.rental_offer(id),
  booking_id uuid NOT NULL,
  second_home_id uuid NOT NULL,
  channel text NOT NULL,
  external_reference text NOT NULL,
  authorization_ref text NOT NULL,
  gross_amount_minor bigint NOT NULL,
  channel_retained_amount_minor bigint NOT NULL,
  currency text NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT rental_contract_operation_unique UNIQUE (operation_id),
  CONSTRAINT rental_contract_offer_unique UNIQUE (offer_id),
  CONSTRAINT rental_contract_booking_unique UNIQUE (booking_id),
  CONSTRAINT rental_contract_booking FOREIGN KEY (booking_id, second_home_id)
    REFERENCES app.booking(id, second_home_id),
  CONSTRAINT rental_contract_channel CHECK (channel ~ '^[a-z0-9][a-z0-9_-]{1,39}$'),
  CONSTRAINT rental_contract_external_reference CHECK (external_reference ~ '^[A-Za-z0-9._:/#-]{1,120}$'),
  CONSTRAINT rental_contract_authorization_ref CHECK (length(btrim(authorization_ref)) BETWEEN 1 AND 255),
  CONSTRAINT rental_contract_gross CHECK (gross_amount_minor BETWEEN 1 AND 999999999999999),
  CONSTRAINT rental_contract_retained CHECK (
    channel_retained_amount_minor >= 0 AND channel_retained_amount_minor < gross_amount_minor),
  CONSTRAINT rental_contract_currency CHECK (currency = 'BRL'),
  -- D2: a mesma reserva externa nunca é confirmada duas vezes, nem com outra chave de idempotência; permanente.
  CONSTRAINT conflict_rental_contract_reference UNIQUE (channel, external_reference)
);

-- 3. Âncora e apuração --------------------------------------------------------------------------------------------------

-- Oferta confirmada pela operação na transação corrente: todo efeito da confirmação se vincula a ela.
CREATE FUNCTION app.rental_offer_confirmed_write(p_operation uuid) RETURNS app.rental_offer
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE o app.rental_offer;
BEGIN
  PERFORM app.assert_operation_in_transaction(p_operation);
  SELECT * INTO o FROM app.rental_offer WHERE closed_by_operation = p_operation AND recorded_state = 'confirmed';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a rental effect belongs to the offer confirmed by its operation'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_confirmation_binding';
  END IF;
  RETURN o;
END $$;

-- D1: repasse = bruto − retido; comissão = HALF_UP(repasse × taxa da versão no snapshot); líquido = repasse − comissão.
-- `round(numeric)` arredonda a metade para longe de zero (= HALF_UP para valores positivos). Sem contrato ou sem a taxa
-- no snapshot, nenhuma linha.
CREATE FUNCTION app.rental_settlement_amounts(p_operation uuid,
  OUT remittance_minor bigint, OUT commission_minor bigint, OUT net_minor bigint, OUT currency text)
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT k.gross_amount_minor - k.channel_retained_amount_minor,
         round((k.gross_amount_minor - k.channel_retained_amount_minor) * p.value::numeric)::bigint,
         (k.gross_amount_minor - k.channel_retained_amount_minor)
           - round((k.gross_amount_minor - k.channel_retained_amount_minor) * p.value::numeric)::bigint,
         k.currency
    FROM app.rental_contract k
    JOIN app.economic_snapshot_parameter sp
      ON sp.operation_id = k.operation_id AND sp.parameter_key = 'rental_commission_rate'
    JOIN app.parameter p ON p.id = sp.parameter_id
   WHERE k.operation_id = p_operation
$$;

-- Completude da confirmação (no COMMIT e no invariante): oferta, reserva, contrato, ocupações sobre a custódia registrada,
-- cessão Co-Owner sem Direito de Uso nem custódia, snapshot da D3, settlements da D1 e nenhuma Request pendente (D5-b).
CREATE FUNCTION app.assert_rental_complete(p_operation uuid, p_at_confirmation boolean) RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  op app.operation; o app.rental_offer; b app.booking; k app.rental_contract; v_nights integer;
  v_remittance bigint; v_commission bigint; v_net bigint; v_currency text;
BEGIN
  SELECT * INTO STRICT op FROM app.operation WHERE id = p_operation;
  IF op.command <> 'confirm_rental' THEN
    RETURN;
  END IF;
  SELECT * INTO o FROM app.rental_offer WHERE closed_by_operation = op.id AND recorded_state = 'confirmed';
  SELECT * INTO b FROM app.booking WHERE opened_by_operation = op.id;
  SELECT * INTO k FROM app.rental_contract WHERE operation_id = op.id;
  IF o.id IS NULL OR b.id IS NULL OR k.id IS NULL OR b.channel <> 'rental_external'
     OR (p_at_confirmation AND b.state <> 'confirmed') OR b.party_id IS NOT NULL
     OR (b.second_home_id, b.checkin_date, b.checkout_date, b.holding_id, b.stake_id)
        IS DISTINCT FROM (o.second_home_id, o.checkin, o.checkout, o.holding_id, o.stake_id)
     OR (k.offer_id, k.booking_id, k.second_home_id) IS DISTINCT FROM (o.id, b.id, o.second_home_id)
     OR (SELECT count(*) FROM app.rental_offer_transition t WHERE t.operation_id = op.id) <> 1 THEN
    RAISE EXCEPTION 'a rental confirmation has one confirmed offer, its booking and its contract'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_confirmation_booking';
  END IF;
  v_nights := o.checkout - o.checkin;
  IF (SELECT count(*) FROM app.date_occupancy x
        JOIN app.rental_offer_night n ON n.offer_id = o.id AND n.stay_date = x.stay_date AND n.custody_id = x.custody_id
       WHERE x.booking_id = b.id AND x.channel = 'rental_external' AND x.opened_by_operation = op.id
         AND x.stake_id IS NOT DISTINCT FROM o.stake_id AND (NOT p_at_confirmation OR x.released_at IS NULL)) <> v_nights
     OR (SELECT count(*) FROM app.date_occupancy x WHERE x.booking_id = b.id) <> v_nights
     OR EXISTS (SELECT 1 FROM app.date_occupancy x WHERE x.opened_by_operation = op.id AND x.booking_id <> b.id) THEN
    RAISE EXCEPTION 'every rented night is occupied once, over the custody recorded in the offer'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_confirmation_occupancy';
  END IF;
  IF o.booking_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM app.booking_state_transition t WHERE t.operation_id = op.id)
       OR EXISTS (SELECT 1 FROM app.date_occupancy x WHERE x.released_by_operation = op.id) THEN
      RAISE EXCEPTION 'an Owner rental cedes no booking'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_confirmation_cession';
    END IF;
  ELSIF (SELECT count(*) FROM app.booking_state_transition t WHERE t.operation_id = op.id) <> 1
     OR NOT EXISTS (SELECT 1 FROM app.booking_state_transition t
                     WHERE t.operation_id = op.id AND t.booking_id = o.booking_id AND t.kind = 'cession')
     OR (SELECT count(*) FROM app.date_occupancy x
          WHERE x.released_by_operation = op.id AND x.booking_id = o.booking_id AND x.channel = 'own_use'
            AND x.release_reason = 'ceded') <> v_nights
     OR EXISTS (SELECT 1 FROM app.date_occupancy x
                 WHERE x.released_by_operation = op.id AND x.booking_id IS DISTINCT FROM o.booking_id) THEN
    RAISE EXCEPTION 'a Co-Owner rental cedes the whole offered booking and releases its own use as ceded'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_confirmation_cession';
  END IF;
  -- REQ-041, REQ-072: fora do Inventário, sem custódia nova, sem movimento do Direito de Uso e sem Créditos (só a
  -- liberação das Garantias das Requests encerradas).
  IF EXISTS (SELECT 1 FROM app.date_custody c WHERE c.opened_by_operation = op.id OR c.closed_by_operation = op.id)
     OR EXISTS (SELECT 1 FROM app.use_right_ledger l WHERE l.operation_id = op.id)
     OR EXISTS (SELECT 1 FROM app.credit_lot l WHERE l.origin_operation_id = op.id)
     OR EXISTS (SELECT 1 FROM app.credit_entry e WHERE e.operation_id = op.id AND e.movement <> 'release')
     OR EXISTS (SELECT 1 FROM app.fee_charge f WHERE f.operation_id = op.id) THEN
    RAISE EXCEPTION 'a rental moves no custody, use right or Credits and charges no Fee'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_confirmation_side_effect';
  END IF;
  -- D3: a política e a comissão aceitas na oferta são as do snapshot (o gatilho do snapshot confere a vigência).
  IF NOT EXISTS (SELECT 1 FROM app.economic_snapshot s WHERE s.operation_id = op.id)
     OR (SELECT p.policy_id FROM app.economic_snapshot_policy p WHERE p.operation_id = op.id) IS DISTINCT FROM o.policy_id
     OR (SELECT count(*) FROM app.economic_snapshot_parameter p WHERE p.operation_id = op.id) <> 1
     OR (SELECT p.parameter_id FROM app.economic_snapshot_parameter p
          WHERE p.operation_id = op.id AND p.parameter_key = 'rental_commission_rate')
        IS DISTINCT FROM o.commission_parameter_id
     OR EXISTS (SELECT 1 FROM app.economic_snapshot_night n WHERE n.operation_id = op.id) THEN
    RAISE EXCEPTION 'a rental snapshot records the policy and commission accepted in the offer'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_confirmation_snapshot';
  END IF;
  SELECT a.remittance_minor, a.commission_minor, a.net_minor, a.currency
    INTO v_remittance, v_commission, v_net, v_currency FROM app.rental_settlement_amounts(op.id) a;
  IF v_net IS NULL OR v_net < 1
     OR (SELECT count(*) FROM app.settlement s WHERE s.operation_id = op.id)
        <> (CASE WHEN v_commission >= 1 THEN 2 ELSE 1 END)
     OR NOT EXISTS (SELECT 1 FROM app.settlement s
                     WHERE s.operation_id = op.id AND s.kind = 'titular_net'
                       AND s.beneficiary_party_id = o.offerer_party_id AND s.amount_minor = v_net
                       AND s.currency = v_currency)
     OR (v_commission >= 1 AND NOT EXISTS (SELECT 1 FROM app.settlement s
                     WHERE s.operation_id = op.id AND s.kind = 'rental' AND s.beneficiary_party_id IS NULL
                       AND s.amount_minor = v_commission AND s.currency = v_currency))
     OR (SELECT sum(s.amount_minor) FROM app.settlement s WHERE s.operation_id = op.id) <> v_remittance THEN
    RAISE EXCEPTION 'rental settlements split exactly the remittance into commission and Titular net'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_confirmation_settlement';
  END IF;
  IF p_at_confirmation AND EXISTS (
       SELECT 1 FROM app.direct_pending_requests(o.second_home_id, o.checkin, o.checkout)) THEN
    RAISE EXCEPTION 'a rental leaves no pending Request over its nights'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_confirmation_requests';
  END IF;
END $$;

CREATE FUNCTION app.rental_breach(p_operation uuid) RETURNS text
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.assert_rental_complete(p_operation, false);
  RETURN NULL;
EXCEPTION WHEN check_violation THEN
  RETURN SQLERRM;
END $$;

-- Settlement da locação (D1): só `confirm_rental`, depois do contrato e do snapshot, nos valores apurados pelo banco.
-- K9, não K5: não há pagamento; é obrigação apurada (TECH-083), não dinheiro recebido.
CREATE FUNCTION app.assert_rental_settlement(s app.settlement, op app.operation) RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE o app.rental_offer; v_commission bigint; v_net bigint; v_currency text;
BEGIN
  PERFORM app.assert_rental_external_active();
  IF op.command <> 'confirm_rental' OR s.kind NOT IN ('rental', 'titular_net') OR s.fee_charge_id IS NOT NULL
     OR s.payment_id IS NOT NULL THEN
    RAISE EXCEPTION 'only a rental confirmation settles rental commission and Titular net'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_settlement';
  END IF;
  o := app.rental_offer_confirmed_write(op.id);
  SELECT a.commission_minor, a.net_minor, a.currency INTO v_commission, v_net, v_currency
    FROM app.rental_settlement_amounts(op.id) a;
  IF NOT FOUND
     OR (s.kind = 'rental' AND (s.beneficiary_party_id IS NOT NULL OR s.amount_minor IS DISTINCT FROM v_commission))
     OR (s.kind = 'titular_net' AND (s.beneficiary_party_id IS DISTINCT FROM o.offerer_party_id
                                     OR s.amount_minor IS DISTINCT FROM v_net))
     OR s.currency IS DISTINCT FROM v_currency THEN
    RAISE EXCEPTION 'a rental settlement records the amount apportioned by the database for its beneficiary'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_settlement_amount';
  END IF;
END $$;

-- 4. Contrato e reserva: gatilhos ---------------------------------------------------------------------------------------

CREATE FUNCTION app.rental_contract_write() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE o app.rental_offer; b app.booking;
BEGIN
  PERFORM app.assert_rental_external_active();
  o := app.rental_offer_confirmed_write(NEW.operation_id);
  SELECT * INTO b FROM app.booking WHERE opened_by_operation = NEW.operation_id AND channel = 'rental_external';
  IF NOT FOUND OR NEW.offer_id IS DISTINCT FROM o.id OR NEW.booking_id IS DISTINCT FROM b.id
     OR NEW.second_home_id IS DISTINCT FROM o.second_home_id THEN
    RAISE EXCEPTION 'a rental contract binds the offer confirmed and the booking opened by its operation'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_contract_binding';
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER rental_contract_write BEFORE INSERT ON app.rental_contract
  FOR EACH ROW EXECUTE FUNCTION app.rental_contract_write();
CREATE TRIGGER rental_contract_no_change BEFORE UPDATE OR DELETE ON app.rental_contract
  FOR EACH ROW EXECUTE FUNCTION app.forbid_change();
CREATE TRIGGER rental_contract_no_truncate BEFORE TRUNCATE ON app.rental_contract
  FOR EACH STATEMENT EXECUTE FUNCTION app.forbid_change();

-- Reserva `rental_external`: só o avanço temporal (P-11: cancelamento, no-show e correção ficam fora da W25).
CREATE FUNCTION app.booking_rental_transition_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.kind <> 'advance' AND EXISTS (
    SELECT 1 FROM app.booking b WHERE b.id = NEW.booking_id AND b.channel = 'rental_external'
  ) THEN
    RAISE EXCEPTION 'only advance is enabled for an external rental'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_booking_transition';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER booking_rental_transition_guard BEFORE INSERT ON app.booking_state_transition
  FOR EACH ROW EXECUTE FUNCTION app.booking_rental_transition_guard();

-- 5. Funções existentes: corpo da migration 77 + ramo `confirm_rental` ---------------------------------------------------

CREATE OR REPLACE FUNCTION app.rental_offer_transition_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE op app.operation; o app.rental_offer; v_at timestamptz; v_reason text; v_kind text; v_evidence uuid;
  v_membership text; v_night date;
BEGIN
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  -- TECH-053 classe 2.
  SELECT * INTO o FROM app.rental_offer WHERE id = NEW.offer_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a transition belongs to an existing rental offer'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'rental_offer_transition_offer_id_fkey';
  END IF;
  IF o.recorded_state <> 'open' THEN
    RAISE EXCEPTION 'a rental offer closes once, from open'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_rental_offer_closed';
  END IF;
  v_at := clock_timestamp();
  SELECT c.reason, c.evidence_kind, c.evidence_id INTO v_reason, v_kind, v_evidence
    FROM app.rental_offer_closure_reason(o.id) c;
  IF op.command = 'withdraw_rental_offer' THEN
    IF op.role <> 'titular' OR op.actor_user_id IS NULL OR op.acting_party_id IS DISTINCT FROM o.offerer_party_id THEN
      RAISE EXCEPTION 'only the offerer withdraws the rental offer'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_closing_binding';
    END IF;
    PERFORM app.lock_own_use_representation(op.actor_user_id, o.offerer_party_id, v_at);
  ELSIF op.command = 'authorize_rental' THEN
    -- A nova oferta só registra o fechamento já provado de uma oferta que ocupa a vaga (D5-a, prova 2).
    IF op.role <> 'titular' OR op.actor_user_id IS NULL OR op.second_home_id IS DISTINCT FROM o.second_home_id THEN
      RAISE EXCEPTION 'a new offer records only the proven closing of an offer of the same Second Home'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_closing_binding';
    END IF;
    IF v_reason IS NULL THEN
      RAISE EXCEPTION 'the rental offer is still effective'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_still_effective';
    END IF;
  ELSIF op.command = 'confirm_rental' THEN
    -- W25/E2 (TECH-051): Admin com base registrada; o executor já conferiu papel e AAL2 (TECH-050).
    IF op.role <> 'admin' OR op.actor_user_id IS NULL OR op.second_home_id IS DISTINCT FROM o.second_home_id THEN
      RAISE EXCEPTION 'only an Admin confirms a rental offer of the operation Second Home'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_closing_binding';
    END IF;
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'rental confirmation requires READ COMMITTED to see facts committed before its locks'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_confirmation_isolation';
    END IF;
    PERFORM app.assert_rental_external_active();
    -- TECH-053, reentrantes quando o command já as tomou: Membership (3), Ação (4), noites (5), reserva, política e
    -- comissão (compartilhadas com a publicação). O predicado é reavaliado depois delas (D5-a, prova 4).
    SELECT m.state INTO v_membership FROM app.membership m WHERE m.party_id = o.offerer_party_id FOR SHARE;
    IF v_membership IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'the offerer has an eligible Membership'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_membership_ineligible';
    END IF;
    IF o.stake_id IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('app.stake:' || o.stake_id::text, 0));
    END IF;
    FOR v_night IN SELECT o.checkin + n FROM generate_series(0, o.checkout - o.checkin - 1) n LOOP
      PERFORM app.lock_night(o.second_home_id, v_night, false);
    END LOOP;
    IF o.booking_id IS NOT NULL THEN
      PERFORM app.lock_booking(o.booking_id, false);
    END IF;
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('app.commercial_policy:rental_external', 0));
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('app.parameter:rental_commission_rate:global', 0));
    SELECT c.reason INTO v_reason FROM app.rental_offer_closure_reason(o.id) c;
    IF v_reason IS NOT NULL THEN
      RAISE EXCEPTION 'the rental offer is not effective: %', v_reason
        USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_not_effective';
    END IF;
    NEW.from_state := 'open';
    NEW.to_state := 'confirmed';
    NEW.reason := 'confirmed';
    NEW.evidence_kind := 'actor';
    NEW.evidence_id := NULL;
    NEW.created_at := clock_timestamp();
    RETURN NEW;
  ELSE
    RAISE EXCEPTION 'command % does not close a rental offer in this wave', op.command
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_closing_binding';
  END IF;
  IF v_reason IS NULL THEN
    NEW.to_state := 'withdrawn';
    NEW.reason := 'withdrawn';
    NEW.evidence_kind := 'actor';
    NEW.evidence_id := NULL;
  ELSE
    NEW.to_state := 'closed';
    NEW.reason := v_reason;
    NEW.evidence_kind := v_kind;
    NEW.evidence_id := v_evidence;
  END IF;
  NEW.from_state := 'open';
  NEW.created_at := v_at;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.rental_offer_closing_complete()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE o app.rental_offer; op app.operation;
BEGIN
  SELECT * INTO STRICT o FROM app.rental_offer WHERE id = NEW.offer_id;
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  IF o.recorded_state <> NEW.to_state OR o.last_transition_id <> NEW.id THEN
    RAISE EXCEPTION 'the rental offer state follows its closing'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_projection';
  END IF;
  -- W25/E2: a confirmação é conferida inteira (reserva, contrato, snapshot, settlements e Requests) no COMMIT.
  IF NEW.to_state = 'confirmed' THEN
    PERFORM app.assert_rental_complete(op.id, true);
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM app.date_custody c WHERE c.opened_by_operation = op.id OR c.closed_by_operation = op.id)
     OR EXISTS (SELECT 1 FROM app.date_occupancy x WHERE x.opened_by_operation = op.id OR x.released_by_operation = op.id)
     OR EXISTS (SELECT 1 FROM app.booking b WHERE b.opened_by_operation = op.id)
     OR EXISTS (SELECT 1 FROM app.booking_state_transition t WHERE t.operation_id = op.id)
     OR EXISTS (SELECT 1 FROM app.use_right_ledger l WHERE l.operation_id = op.id)
     OR EXISTS (SELECT 1 FROM app.credit_entry e WHERE e.operation_id = op.id)
     OR EXISTS (SELECT 1 FROM app.settlement s WHERE s.operation_id = op.id) THEN
    RAISE EXCEPTION 'offering or withdrawing never touches capacity, use right, credits or settlement'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_side_effect';
  END IF;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION app.booking_open()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_at timestamptz := clock_timestamp();
  op app.operation;
  h app.holding;
  r app.luxchange_request;
  o app.rental_offer;
  v_nights integer;
  v_sealed integer;
  v_first_checkin timestamptz;
  v_night date;
BEGIN
  IF NEW.channel = 'luxchange_direct' THEN
    PERFORM app.assert_operation_in_transaction(NEW.opened_by_operation);
    PERFORM app.assert_direct_transaction(NEW.opened_by_operation);
    PERFORM app.assert_credits_active();
    PERFORM app.assert_payments_active();
    PERFORM app.assert_luxchange_exchange_active();
    SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.opened_by_operation;
    IF op.command <> 'create_direct' OR op.role <> 'titular' OR NEW.party_id IS NULL
       OR op.acting_party_id IS DISTINCT FROM NEW.party_id
       OR op.second_home_id IS DISTINCT FROM NEW.second_home_id
       OR NEW.state IS DISTINCT FROM 'confirmed' OR NEW.last_transition_id IS NOT NULL
       OR NEW.cancellation_class IS NOT NULL OR NEW.holding_id IS NOT NULL OR NEW.stake_id IS NOT NULL
       OR coalesce(NEW.checkout_date - NEW.checkin_date, 0) NOT BETWEEN 1 AND 366 THEN
      RAISE EXCEPTION 'only a Direct operation opens a confirmed booking for its acting party and home'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_booking';
    END IF;
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'Direct requires READ COMMITTED'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_isolation';
    END IF;
    PERFORM app.lock_own_use_representation(op.actor_user_id, NEW.party_id, v_at);
    PERFORM app.lock_direct_membership(NEW.party_id);
    FOR v_night IN SELECT NEW.checkin_date + n FROM generate_series(0, NEW.checkout_date - NEW.checkin_date - 1) n
    LOOP
      PERFORM app.lock_night(NEW.second_home_id, v_night, false);
    END LOOP;
    NEW.confirmed_at := app.assert_direct_snapshot_current(NEW);
    PERFORM app.lock_own_use_representation(op.actor_user_id, NEW.party_id, NEW.confirmed_at);
    RETURN NEW;
  END IF;
  -- W24 (REQ-070, TECH-053/054): reserva confirmada da party que age, noites travadas (classe 5) e revisão vigente
  -- no instante da confirmação. Sem Request (classe 1) e sem Créditos (classe 7).
  IF NEW.channel = 'luxplus' THEN
    PERFORM app.assert_operation_in_transaction(NEW.opened_by_operation);
    PERFORM app.assert_luxplus_transaction(NEW.opened_by_operation);
    PERFORM app.assert_payments_active();
    PERFORM app.assert_luxplus_active();
    SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.opened_by_operation;
    IF op.command <> 'buy_luxplus' OR op.role <> 'titular' OR NEW.party_id IS NULL
       OR op.acting_party_id IS DISTINCT FROM NEW.party_id
       OR op.second_home_id IS DISTINCT FROM NEW.second_home_id
       OR NEW.state IS DISTINCT FROM 'confirmed' OR NEW.last_transition_id IS NOT NULL
       OR NEW.cancellation_class IS NOT NULL OR NEW.holding_id IS NOT NULL OR NEW.stake_id IS NOT NULL
       OR coalesce(NEW.checkout_date - NEW.checkin_date, 0) NOT BETWEEN 1 AND 366 THEN
      RAISE EXCEPTION 'only a Luxplus operation opens a confirmed booking for its acting party and home'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_booking';
    END IF;
    PERFORM app.lock_own_use_representation(op.actor_user_id, NEW.party_id, v_at);
    PERFORM app.lock_luxplus_membership(NEW.party_id);
    FOR v_night IN SELECT NEW.checkin_date + n FROM generate_series(0, NEW.checkout_date - NEW.checkin_date - 1) n
    LOOP
      PERFORM app.lock_night(NEW.second_home_id, v_night, false);
    END LOOP;
    NEW.confirmed_at := app.assert_luxplus_snapshot_current(NEW);
    PERFORM app.lock_own_use_representation(op.actor_user_id, NEW.party_id, NEW.confirmed_at);
    RETURN NEW;
  END IF;
  -- W25/E2 (REQ-041, REQ-071; TECH-023, TECH-051): reserva da oferta confirmada pela operação, com a holding (e a Ação
  -- Co-Owner) do ofertante, sem party nem dado do locatário (REQ-012). Complemento efetivo sobre a noite recusa
  -- (PD-012): o compromisso vem antes da exposição sem compromisso.
  IF NEW.channel = 'rental_external' THEN
    PERFORM app.assert_rental_external_active();
    o := app.rental_offer_confirmed_write(NEW.opened_by_operation);
    SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.opened_by_operation;
    IF op.command <> 'confirm_rental' OR op.role <> 'admin'
       OR (NEW.second_home_id, NEW.checkin_date, NEW.checkout_date, NEW.holding_id)
          IS DISTINCT FROM (o.second_home_id, o.checkin, o.checkout, o.holding_id)
       OR NEW.stake_id IS DISTINCT FROM o.stake_id OR NEW.party_id IS NOT NULL
       OR NEW.state IS DISTINCT FROM 'confirmed' OR NEW.last_transition_id IS NOT NULL
       OR NEW.cancellation_class IS NOT NULL THEN
      RAISE EXCEPTION 'a rental booking is the confirmed offer period of the offerer holding'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_booking';
    END IF;
    FOR v_night IN SELECT NEW.checkin_date + n FROM generate_series(0, NEW.checkout_date - NEW.checkin_date - 1) n
    LOOP
      PERFORM app.lock_night(NEW.second_home_id, v_night, false);
      IF app.luxchange_complement_effective(NEW.second_home_id, v_night) IS NOT NULL THEN
        RAISE EXCEPTION 'the night is committed to a pending Request'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'custody_committed_to_request';
      END IF;
    END LOOP;
    NEW.confirmed_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.channel = 'luxchange_request' THEN
    PERFORM app.assert_luxchange_exchange_active();
    r := app.luxchange_request_accepted_write(NEW.opened_by_operation);
    IF (NEW.second_home_id, NEW.checkin_date, NEW.checkout_date, NEW.party_id)
       IS DISTINCT FROM (r.second_home_id, r.checkin, r.checkout, r.requester_party_id) THEN
      RAISE EXCEPTION 'the destination booking matches the home, stay and requester of the accepted Request'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_booking_binding';
    END IF;
    IF NEW.state IS DISTINCT FROM 'confirmed' OR NEW.last_transition_id IS NOT NULL
       OR NEW.cancellation_class IS NOT NULL THEN
      RAISE EXCEPTION 'a booking opens confirmed without a lifecycle transition'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_opens_confirmed';
    END IF;
    NEW.confirmed_at := v_at;
    RETURN NEW;
  END IF;
  PERFORM app.assert_own_use_booking_active();
  IF NEW.channel <> 'own_use' THEN
    RAISE EXCEPTION 'only own use bookings are enabled in W12'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'booking_channel_not_enabled';
  END IF;
  IF NEW.state <> 'confirmed' THEN
    RAISE EXCEPTION 'a booking opens confirmed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_opens_confirmed';
  END IF;
  PERFORM app.assert_operation_in_transaction(NEW.opened_by_operation);
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.opened_by_operation;
  IF op.command <> 'create_own_use_booking' OR op.role <> 'titular' OR op.acting_party_id IS NULL
     OR op.second_home_id IS DISTINCT FROM NEW.second_home_id THEN
    RAISE EXCEPTION 'only create_own_use_booking opens an own use booking'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_operation_provenance';
  END IF;
  PERFORM app.lock_own_use_representation(op.actor_user_id, op.acting_party_id, v_at);
  SELECT * INTO h FROM app.holding WHERE id = NEW.holding_id;
  IF NOT FOUND OR h.party_id <> op.acting_party_id OR h.second_home_id <> NEW.second_home_id
     OR h.valid_from > v_at OR (h.valid_until IS NOT NULL AND h.valid_until <= v_at)
     OR NEW.stake_id IS DISTINCT FROM h.stake_id THEN
    RAISE EXCEPTION 'the booking holding is the current holding of the represented party'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'permission_representation';
  END IF;
  -- TECH-053 classe 4: reservas concorrentes da mesma Ação se serializam no banco (saldo e permanência), mesmo num
  -- caminho que pule a trava da aplicação. Reentrante: o command já a tomou.
  IF h.role = 'co_owner' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('app.stake:' || h.stake_id::text, 0));
  END IF;
  v_nights := NEW.checkout_date - NEW.checkin_date;
  IF v_nights < 1 THEN
    RAISE EXCEPTION 'a booking has at least one night'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stay_minimum_one_night';
  END IF;
  -- BR-111, TECH-045: no máximo 14 noites consecutivas no uso próprio do Co-Owner; o Owner não tem esse limite (REQ-035).
  IF h.role = 'co_owner' AND v_nights > 14 THEN
    RAISE EXCEPTION 'a Co-Owner stay never exceeds 14 consecutive nights'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stay_length_maximum';
  END IF;
  SELECT count(*), max(d.checkin_at) FILTER (WHERE d.stay_date = NEW.checkin_date)
    INTO v_sealed, v_first_checkin
    FROM app.second_home_date d
   WHERE d.second_home_id = NEW.second_home_id
     AND d.stay_date >= NEW.checkin_date AND d.stay_date < NEW.checkout_date;
  IF v_sealed <> v_nights THEN
    RAISE EXCEPTION 'every night of an own use booking is sealed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'custody_booking_night_sealed';
  END IF;
  -- TECH-043: noite futura = `now < checkin_at`, aqui no instante da validação.
  IF v_first_checkin <= v_at THEN
    RAISE EXCEPTION 'an own use booking starts at a future night'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'custody_booking_night_future';
  END IF;
  -- REQ-034, TECH-042: janela aberta para cada exercício e para o 29/02 das noites (período que cruza exercício ou
  -- categoria é validado noite a noite).
  IF h.role = 'co_owner' AND EXISTS (
       SELECT 1
         FROM (SELECT DISTINCT d.exercise_year, d.is_leap_day
                 FROM app.second_home_date d
                WHERE d.second_home_id = NEW.second_home_id
                  AND d.stay_date >= NEW.checkin_date AND d.stay_date < NEW.checkout_date) n
        WHERE NOT coalesce(
          app.use_window_opens_at(NEW.second_home_id, h.stake_id, n.exercise_year, n.is_leap_day) <= v_at, false)) THEN
    RAISE EXCEPTION 'the use window of the stake is not open'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'window_not_open';
  END IF;
  NEW.confirmed_at := v_at;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.date_occupancy_open()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_custody app.date_custody;
  b app.booking;
  r app.luxchange_request;
  o app.rental_offer;
  v_app boolean := NOT app.acts_as_schema_owner();
  -- W25/E2: só a ocupação gravada por `confirm_rental` entra no ramo da locação; qualquer outra escrita `rental_external`
  -- segue o caminho anterior (portão da W10 para a aplicação).
  v_rental boolean := NEW.channel = 'rental_external' AND v_app AND EXISTS (
    SELECT 1 FROM app.operation x WHERE x.id = NEW.opened_by_operation AND x.command = 'confirm_rental');
BEGIN
  IF NEW.released_at IS NOT NULL OR NEW.release_reason IS NOT NULL OR NEW.released_by_operation IS NOT NULL THEN
    RAISE EXCEPTION 'an occupancy opens active'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'date_occupancy_opens_active';
  END IF;
  IF NEW.channel = 'luxchange_request' THEN
    r := app.luxchange_request_accepted_write(NEW.opened_by_operation);
    SELECT * INTO b FROM app.booking WHERE id = NEW.booking_id;
    IF NOT FOUND OR b.channel <> 'luxchange_request' OR b.state <> 'confirmed'
       OR b.opened_by_operation <> NEW.opened_by_operation OR b.second_home_id <> NEW.second_home_id
       OR NEW.stay_date < b.checkin_date OR NEW.stay_date >= b.checkout_date THEN
      RAISE EXCEPTION 'each destination occupancy belongs to the booking of this acceptance'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_occupancy_binding';
    END IF;
  ELSIF NEW.channel = 'luxchange_direct' THEN
    PERFORM app.assert_direct_transaction(NEW.opened_by_operation);
    SELECT * INTO b FROM app.booking WHERE id = NEW.booking_id;
    IF NOT FOUND OR b.channel <> NEW.channel OR b.state <> 'confirmed'
       OR b.opened_by_operation <> NEW.opened_by_operation OR b.second_home_id <> NEW.second_home_id
       OR NEW.stay_date < b.checkin_date OR NEW.stay_date >= b.checkout_date THEN
      RAISE EXCEPTION 'each Direct occupancy belongs to its booking and period'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_occupancies';
    END IF;
  ELSIF NEW.channel = 'luxplus' AND v_app THEN
    PERFORM app.assert_luxplus_transaction(NEW.opened_by_operation);
    SELECT * INTO b FROM app.booking WHERE id = NEW.booking_id;
    IF NOT FOUND OR b.channel <> NEW.channel OR b.state <> 'confirmed'
       OR b.opened_by_operation <> NEW.opened_by_operation OR b.second_home_id <> NEW.second_home_id
       OR NEW.stay_date < b.checkin_date OR NEW.stay_date >= b.checkout_date OR NEW.stake_id IS NOT NULL THEN
      RAISE EXCEPTION 'each Luxplus occupancy belongs to its booking and period'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_occupancies';
    END IF;
  ELSIF v_rental THEN
    -- W25/E2 (TECH-023): cada noite da reserva da oferta confirmada, sobre a custódia registrada na oferta (Owner ou
    -- `reserved_right` da mesma Ação); nunca `delinquency` (W27).
    o := app.rental_offer_confirmed_write(NEW.opened_by_operation);
    SELECT * INTO b FROM app.booking WHERE id = NEW.booking_id;
    IF NOT FOUND OR b.channel <> NEW.channel OR b.state <> 'confirmed'
       OR b.opened_by_operation <> NEW.opened_by_operation OR b.second_home_id <> NEW.second_home_id
       OR NEW.stay_date < b.checkin_date OR NEW.stay_date >= b.checkout_date
       OR NEW.stake_id IS DISTINCT FROM o.stake_id
       OR NOT EXISTS (SELECT 1 FROM app.rental_offer_night n
                       WHERE n.offer_id = o.id AND n.stay_date = NEW.stay_date AND n.custody_id = NEW.custody_id) THEN
      RAISE EXCEPTION 'each rental occupancy belongs to its booking, over the custody recorded in the offer'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_occupancies';
    END IF;
  ELSIF v_app THEN
    -- W12: a aplicação só grava a ocupação `own_use` da reserva da mesma operação, da mesma Ação e dentro do período.
    IF NEW.channel <> 'own_use' THEN
      PERFORM app.assert_inventory_transition_enabled();
    END IF;
    b := app.assert_own_use_write(NEW.opened_by_operation, NEW.second_home_id, NEW.stay_date);
    IF b.id <> NEW.booking_id OR b.stake_id IS DISTINCT FROM NEW.stake_id THEN
      RAISE EXCEPTION 'an own use occupancy belongs to the booking of the same operation and stake'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_occupancy_binding';
    END IF;
  END IF;
  PERFORM app.assert_operation_in_transaction(NEW.opened_by_operation);
  -- TECH-053: o command já travou a noite (classe 5); aqui só a custódia (classe 6), contra o fechamento concorrente.
  SELECT * INTO v_custody FROM app.date_custody WHERE id = NEW.custody_id FOR SHARE;
  IF NOT FOUND OR v_custody.closed_at IS NOT NULL
     OR v_custody.second_home_id <> NEW.second_home_id OR v_custody.stay_date <> NEW.stay_date THEN
    RAISE EXCEPTION 'an occupancy references the active custody of the same night'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'custody_occupancy_active';
  END IF;
  -- D4 (ADR-0026): `reserved_right` devolvido — aberto por outra operação — só recebe nova ocupação na wave que produzir
  -- validamente esse estado (W21/W22), com o teste da TECH-023.
  -- W25/E2: a locação Co-Owner ocupa a mesma custódia `reserved_right` da reserva cedida (REQ-072), conferida acima.
  IF v_app AND v_custody.holder_kind = 'use_right' AND NOT v_rental
     AND v_custody.opened_by_operation <> NEW.opened_by_operation THEN
    RAISE EXCEPTION 'own use over a returned reserved right is not enabled before its wave'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'custody_reserved_right_reuse';
  END IF;
  IF NEW.channel = 'luxchange_request'
     AND (v_custody.authorization_ref IS DISTINCT FROM 'request_destination:' || r.id
       OR NOT EXISTS (SELECT 1 FROM app.luxchange_request_night n WHERE n.request_id = r.id
                       AND n.second_home_id = NEW.second_home_id AND n.stay_date = NEW.stay_date
                       AND n.custody_id = v_custody.parent_custody_id)) THEN
    RAISE EXCEPTION 'a destination occupancy uses the successor of the requested custody'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_occupancy_custody';
  END IF;
  IF NEW.channel = 'luxchange_direct' AND NOT EXISTS (
    SELECT 1 FROM app.second_home_date d WHERE d.second_home_id = NEW.second_home_id
      AND d.stay_date = NEW.stay_date AND d.checkin_at > clock_timestamp()
  ) THEN
    RAISE EXCEPTION 'Direct occupies only future nights'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_future';
  END IF;
  IF NEW.channel = 'luxplus' AND v_app AND NOT EXISTS (
    SELECT 1 FROM app.second_home_date d WHERE d.second_home_id = NEW.second_home_id
      AND d.stay_date = NEW.stay_date AND d.checkin_at > clock_timestamp()
  ) THEN
    RAISE EXCEPTION 'Luxplus occupies only future nights'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_future';
  END IF;
  IF NOT app.occupancy_pair_valid(NEW, v_custody) THEN
    RAISE EXCEPTION 'occupancy and custody pair outside the TECH-023 matrix'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'custody_occupancy_matrix';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.date_occupancy_release()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE t app.booking_state_transition; v_command text; v_custody app.date_custody;
BEGIN
  IF OLD.released_at IS NOT NULL THEN
    RAISE EXCEPTION 'a released occupancy never changes'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'date_occupancy_released_once';
  END IF;
  SELECT command INTO v_command FROM app.operation WHERE id = NEW.released_by_operation;
  IF v_command = 'accept_request' OR NOT app.acts_as_schema_owner() THEN
    IF v_command = 'accept_request' THEN
      SELECT * INTO STRICT v_custody FROM app.date_custody WHERE id = OLD.custody_id;
      PERFORM app.luxchange_request_cession_ref(NEW.released_by_operation, v_custody);
      IF NEW.release_reason IS DISTINCT FROM 'ceded' OR OLD.channel <> 'own_use' OR OLD.stake_id IS NULL
         OR NOT EXISTS (SELECT 1 FROM app.booking_state_transition x
                         WHERE x.operation_id = NEW.released_by_operation AND x.booking_id = OLD.booking_id
                           AND x.kind = 'cession') THEN
        RAISE EXCEPTION 'only the occupancy of the ceded Co-Owner booking is released'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_cession_booking';
      END IF;
    ELSIF v_command = 'confirm_rental' THEN
      -- W25/E2 (REQ-072): a confirmação Co-Owner só libera com `ceded` o uso próprio da reserva ofertada que ela cedeu.
      IF NEW.release_reason IS DISTINCT FROM 'ceded' OR OLD.channel <> 'own_use' OR OLD.stake_id IS NULL
         OR OLD.booking_id IS DISTINCT FROM (app.rental_offer_confirmed_write(NEW.released_by_operation)).booking_id
         OR NOT EXISTS (SELECT 1 FROM app.booking_state_transition x
                         WHERE x.operation_id = NEW.released_by_operation AND x.booking_id = OLD.booking_id
                           AND x.kind = 'cession') THEN
        RAISE EXCEPTION 'a rental releases only the own use of the offered booking it ceded, as ceded'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_confirmation_cession';
      END IF;
    ELSIF v_command = 'deposit_capacity' THEN
      -- W20 (ADR-0036 §3): a operação de depósito só libera com `ceded` a reserva Co-Owner que ela cedeu.
      PERFORM app.luxchange_deposit_release(NEW.released_by_operation, OLD, NEW.release_reason);
    ELSE
      IF OLD.channel <> 'own_use' THEN
        PERFORM app.assert_inventory_transition_enabled();
      END IF;
      SELECT * INTO t FROM app.own_use_lifecycle_write(NEW.released_by_operation, OLD.booking_id, OLD.stay_date);
      IF NEW.release_reason IS DISTINCT FROM app.booking_release_reason(t.kind) THEN
        RAISE EXCEPTION 'the release reason is the reason of the event of the operation'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_release_reason';
      END IF;
    END IF;
    IF NEW.released_at IS NOT NULL THEN
      NEW.released_at := clock_timestamp();
    END IF;
  END IF;
  IF (NEW.id, NEW.second_home_id, NEW.stay_date, NEW.booking_id, NEW.channel, NEW.custody_id, NEW.stake_id,
      NEW.opened_by_operation)
     IS DISTINCT FROM
     (OLD.id, OLD.second_home_id, OLD.stay_date, OLD.booking_id, OLD.channel, OLD.custody_id, OLD.stake_id,
      OLD.opened_by_operation)
     OR NEW.released_at IS NULL THEN
    RAISE EXCEPTION 'only the release of an active occupancy is recorded'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'date_occupancy_history_immutable';
  END IF;
  PERFORM app.assert_operation_in_transaction(NEW.released_by_operation);
  IF NEW.release_reason = 'ceded' AND NOT EXISTS (
       SELECT 1 FROM app.date_custody c
        WHERE c.id = OLD.custody_id AND c.holder_kind = 'use_right' AND c.basis = 'reserved_right'
          AND c.stake_id = OLD.stake_id) THEN
    RAISE EXCEPTION 'ceded only releases Co-Owner own use over a reserved right of the same stake'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'date_occupancy_ceded_reserved_right';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.booking_state_transition_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_at timestamptz;
  op app.operation;
  b app.booking;
  i record;
  e app.booking_exception;
  a app.booking_authorization;
  v_unstarted date[];
  v_class text;
  v_request app.luxchange_request;
  v_request_cession boolean;
  v_rental_cession boolean;
  v_offer app.rental_offer;
BEGIN
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  SELECT * INTO b FROM app.booking WHERE id = NEW.booking_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a transition belongs to an existing booking'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'booking_state_transition_booking_id_fkey';
  END IF;
  IF b.channel = 'luxchange_request' AND NEW.kind <> 'advance' THEN
    RAISE EXCEPTION 'only advance is enabled for a Luxchange Request booking'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_booking_transition';
  END IF;
  v_request_cession := NEW.kind = 'cession' AND op.command = 'accept_request';
  v_rental_cession := NEW.kind = 'cession' AND op.command = 'confirm_rental';
  IF NOT v_request_cession AND op.second_home_id IS NOT NULL AND op.second_home_id <> b.second_home_id THEN
    RAISE EXCEPTION 'the operation belongs to another Second Home'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_operation_provenance';
  END IF;
  -- Atores: a autoridade antes das travas da reserva (padrão W8, ADR-0021).
  IF NEW.kind = 'advance' THEN
    IF op.command <> 'advance_booking_states' OR op.role <> 'system' THEN
      RAISE EXCEPTION 'only advance_booking_states advances a booking'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_operation_provenance';
    END IF;
  ELSIF v_request_cession THEN
    -- The Request transition already took these booking and stake locks in TECH-053 order and checked both Memberships.
    v_request := app.luxchange_request_accepted_write(op.id);
    IF b.channel <> 'own_use' OR b.stake_id IS NULL
       OR (SELECT count(*) FROM app.luxchange_request_cession_nights(v_request.id) n
            WHERE n.booking_id = b.id AND n.holding_id = b.holding_id AND n.second_home_id = b.second_home_id
              AND n.stay_date >= b.checkin_date AND n.stay_date < b.checkout_date)
           <> b.checkout_date - b.checkin_date THEN
      RAISE EXCEPTION 'acceptance cedes only a whole Co-Owner booking recorded on the accepted Request'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_cession_booking';
    END IF;
  ELSIF v_rental_cession THEN
    -- W25/E2 (REQ-072; D4): a confirmação cede só a reserva Co-Owner inteira da oferta confirmada pela mesma operação,
    -- que já travou Membership, Ação, noites e reserva na ordem da TECH-053 (a K9, não a K6).
    v_offer := app.rental_offer_confirmed_write(op.id);
    IF b.id IS DISTINCT FROM v_offer.booking_id OR b.channel <> 'own_use' OR b.stake_id IS NULL
       OR b.stake_id IS DISTINCT FROM v_offer.stake_id THEN
      RAISE EXCEPTION 'a rental cedes only the whole Co-Owner booking of its confirmed offer'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_confirmation_cession';
    END IF;
  ELSIF NEW.kind = 'cession' THEN
    -- W20 (ADR-0036 §1): a cessão da reserva Co-Owner pelo depósito, com a K6 (não a K2).
    PERFORM app.assert_luxchange_deposit_active();
    IF op.command <> 'deposit_capacity' THEN
      RAISE EXCEPTION 'only deposit_capacity cedes a booking'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_operation_provenance';
    END IF;
  ELSE
    -- K2 (ADR-0027 §5): os seis commands; jobs fora.
    PERFORM app.assert_own_use_lifecycle_active();
    IF NEW.kind = 'cancellation' THEN
      IF op.command <> 'cancel_own_use_booking' THEN
        RAISE EXCEPTION 'only cancel_own_use_booking cancels on behalf of the Titular'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_operation_provenance';
      END IF;
    ELSIF op.command <> (CASE NEW.kind
        WHEN 'no_show' THEN 'declare_no_show'
        WHEN 'exception_opening' THEN 'open_exception'
        WHEN 'exception_resolution' THEN 'resolve_exception'
        ELSE (CASE WHEN b.stake_id IS NULL THEN 'resolve_exception' ELSE 'correct_use_right' END)
      END) THEN
      RAISE EXCEPTION 'the transition kind does not match the command of the operation'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_operation_provenance';
    ELSE
      PERFORM app.lock_own_use_admin_authority(op);
    END IF;
  END IF;
  IF NEW.kind IN ('cancellation', 'cession') AND NOT v_request_cession AND NOT v_rental_cession THEN
    PERFORM app.lock_own_use_titular(op, b, clock_timestamp());
  END IF;
  PERFORM app.lock_own_use_booking(b);
  -- Relê depois da trava (READ COMMITTED): a transição concorrente que venceu já está visível.
  SELECT * INTO STRICT b FROM app.booking WHERE id = NEW.booking_id;
  v_at := clock_timestamp();
  IF NEW.previous_transition_id IS DISTINCT FROM b.last_transition_id OR NEW.from_state <> b.state THEN
    RAISE EXCEPTION 'a transition starts from the current state of the booking'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_booking_transition_stale';
  END IF;
  -- TECH-055 (o CHECK repete a regra para quando os gatilhos forem contornados).
  IF NOT coalesce(CASE NEW.kind
       WHEN 'advance' THEN (NEW.from_state, NEW.to_state) IN (('confirmed', 'in_use'), ('in_use', 'completed'))
       WHEN 'cancellation' THEN NEW.from_state IN ('confirmed', 'in_use', 'in_exception') AND NEW.to_state = 'cancelled'
       WHEN 'no_show' THEN NEW.from_state IN ('confirmed', 'in_use') AND NEW.to_state = 'no_show'
       WHEN 'exception_opening' THEN NEW.from_state IN ('confirmed', 'in_use') AND NEW.to_state = 'in_exception'
       WHEN 'exception_resolution' THEN NEW.from_state = 'in_exception'
         AND NEW.to_state IN ('confirmed', 'completed', 'cancelled')
       WHEN 'invalidation' THEN NEW.from_state = 'in_exception' AND NEW.to_state = 'cancelled'
       WHEN 'cession' THEN NEW.from_state = 'confirmed' AND NEW.to_state = 'cancelled'
     END, false) THEN
    RAISE EXCEPTION 'transition outside TECH-055'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_booking_transition_pair';
  END IF;
  NEW.recorded_at := v_at;
  SELECT * INTO i FROM app.booking_period_instants(b.id);
  v_unstarted := app.booking_unstarted_nights(b.id, v_at);
  IF NEW.from_state = 'in_exception' THEN
    SELECT x.* INTO e FROM app.booking_exception x
     WHERE x.booking_id = b.id
       AND NOT EXISTS (SELECT 1 FROM app.booking_exception_resolution r WHERE r.exception_id = x.id);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'a booking in exception has one open exception'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_exception_open';
    END IF;
  END IF;

  IF v_request_cession OR v_rental_cession THEN
    IF cardinality(v_unstarted) <> b.checkout_date - b.checkin_date OR NEW.cancellation_class IS NOT NULL THEN
      RAISE EXCEPTION 'acceptance cedes a whole future booking without cancellation terms'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_cession_booking';
    END IF;
    NEW.first_affected_date := v_unstarted[1];
    RETURN NEW;
  END IF;

  IF NEW.kind = 'cession' THEN
    -- W20 (ADR-0036 §1–§3; REQ-060, TECH-023, TECH-043): só reserva Co-Owner, inteira e ainda não iniciada, com 14 dias
    -- de antecedência do 1º check-in, Membership elegível e todas as noites no snapshot da operação. Sem classe de
    -- cancelamento nem base: a cessão não é cancelamento convencional.
    IF b.stake_id IS NULL THEN
      RAISE EXCEPTION 'an Owner booking is cancelled before its capacity is deposited'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'custody_deposit_owner_booking';
    END IF;
    IF cardinality(v_unstarted) <> b.checkout_date - b.checkin_date THEN
      RAISE EXCEPTION 'a booking is ceded whole, before its first night'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'custody_deposit_whole_booking';
    END IF;
    IF NOT app.luxchange_deposit_notice_met(i.first_checkin_at, v_at) THEN
      RAISE EXCEPTION 'a capacity is deposited at least 14 days before its first check-in'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'deposit_min_notice';
    END IF;
    PERFORM app.assert_credit_membership(op.acting_party_id);
    IF EXISTS (SELECT 1 FROM unnest(v_unstarted) AS n(stay_date)
                WHERE NOT EXISTS (SELECT 1 FROM app.economic_snapshot_night s
                                   WHERE s.operation_id = op.id AND s.second_home_id = b.second_home_id
                                     AND s.stay_date = n.stay_date)) THEN
      RAISE EXCEPTION 'every ceded night is priced in the snapshot of its operation'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_deposit_snapshot';
    END IF;
    IF NEW.cancellation_class IS NOT NULL THEN
      RAISE EXCEPTION 'a cession carries no cancellation class'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_state_transition_class_shape';
    END IF;
    NEW.first_affected_date := v_unstarted[1];
    RETURN NEW;
  END IF;

  IF NEW.kind = 'advance' THEN
    -- TECH-055 pelo instante: em uso a partir do 1º check-in; concluída a partir do check-out.
    IF (NEW.to_state = 'in_use' AND v_at < i.first_checkin_at)
       OR (NEW.to_state = 'completed' AND v_at < i.checkout_at) THEN
      RAISE EXCEPTION 'the booking period has not reached this state yet'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_booking_advance_early';
    END IF;
    IF NEW.cancellation_class IS NOT NULL OR NEW.first_affected_date IS NOT NULL THEN
      RAISE EXCEPTION 'an advance carries no cancellation terms'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_state_transition_class_shape';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.kind = 'exception_opening' THEN
    IF v_at >= i.checkout_at THEN
      RAISE EXCEPTION 'an exception opens only before the check-out'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_booking_exception_after_checkout';
    END IF;
    IF NEW.cancellation_class IS NOT NULL OR NEW.first_affected_date IS NOT NULL THEN
      RAISE EXCEPTION 'an exception opening carries no cancellation terms'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_state_transition_class_shape';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.kind = 'exception_resolution' AND NEW.to_state IN ('confirmed', 'completed') THEN
    -- Resolução sem efeito econômico: `confirmed` só antes do check-out, `completed` só a partir dele (REQ-084).
    IF (NEW.to_state = 'confirmed' AND v_at >= i.checkout_at)
       OR (NEW.to_state = 'completed' AND v_at < i.checkout_at) THEN
      RAISE EXCEPTION 'the resolution follows the booking period'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_booking_resolution_period';
    END IF;
    IF NEW.cancellation_class IS NOT NULL OR NEW.first_affected_date IS NOT NULL THEN
      RAISE EXCEPTION 'a resolution without cancellation carries no cancellation terms'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_state_transition_class_shape';
    END IF;
    RETURN NEW;
  END IF;

  -- Daqui em diante, eventos que liberam noites: `cancelled` ou `no_show`.
  IF NEW.kind = 'no_show' THEN
    IF NOT app.booking_no_show_window_open(i.first_checkin_at, i.checkout_at, v_at) THEN
      RAISE EXCEPTION 'a no-show is declared only between the first check-in and the check-out'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_booking_no_show_window';
    END IF;
  ELSIF cardinality(v_unstarted) = 0 THEN
    RAISE EXCEPTION 'a cancellation needs at least one night not started'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_booking_no_unstarted_night';
  END IF;
  -- REQ-080, TECH-043: classe no instante, só no Co-Owner e só no cancelamento (Titular ou P-A).
  IF b.stake_id IS NOT NULL AND NEW.kind IN ('cancellation', 'exception_resolution') THEN
    v_class := CASE WHEN app.own_use_cancellation_timely(i.first_checkin_at, v_at) THEN 'timely' ELSE 'late' END;
  END IF;
  IF NEW.kind = 'exception_resolution' AND e.exception_type <> 'operational' THEN
    RAISE EXCEPTION 'an unauthorized booking inquiry is cancelled only by invalidation'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_booking_inquiry_resolution';
  END IF;
  IF NEW.kind = 'invalidation' AND e.exception_type <> 'unauthorized_booking' THEN
    RAISE EXCEPTION 'only an unauthorized booking inquiry is invalidated'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_booking_inquiry_resolution';
  END IF;

  IF NEW.kind = 'cancellation' THEN
    -- REQ-084: na apuração, o Co-Owner só cancela tempestivamente (tardio suspenso); o Owner, a qualquer tempo.
    IF NEW.from_state = 'in_exception' AND e.exception_type = 'unauthorized_booking' AND v_class = 'late' THEN
      RAISE EXCEPTION 'a late Co-Owner cancellation is suspended during an unauthorized booking inquiry'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_booking_late_during_inquiry';
    END IF;
    -- D7: termos esperados da prévia = termos calculados no instante, ou nada acontece.
    IF NEW.cancellation_class IS DISTINCT FROM v_class OR NEW.first_affected_date IS DISTINCT FROM v_unstarted[1] THEN
      RAISE EXCEPTION 'the cancellation terms changed since the preview'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'cancellation_terms_changed';
    END IF;
    RETURN NEW;
  END IF;

  -- Atos Admin com efeito econômico: o uso da autorização independente da mesma operação (TECH-051, ADR-0027 §3).
  SELECT * INTO a FROM app.booking_authorization_of_operation(NEW.operation_id, b.id);
  IF a.id IS NULL OR a.purpose <> (CASE NEW.kind WHEN 'no_show' THEN 'no_show'
       WHEN 'exception_resolution' THEN 'exception_cancellation' ELSE 'invalidation' END) THEN
    RAISE EXCEPTION 'this act requires the independent authorization of the same operation'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'permission_authorization_missing';
  END IF;
  IF (a.exception_id IS NOT NULL AND a.exception_id IS DISTINCT FROM e.id)
     OR NOT (v_unstarted <@ a.scope_dates)
     OR a.expected_cancellation_class IS DISTINCT FROM v_class THEN
    RAISE EXCEPTION 'the act is outside the scope of the authorization'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'permission_authorization_scope';
  END IF;
  NEW.cancellation_class := v_class;
  NEW.first_affected_date := v_unstarted[1];
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.assert_booking_closure_complete(p_transition uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  t app.booking_state_transition;
  b app.booking;
  v_affected date[];
  v_n integer;
  v_reason text;
  v_spe_pool boolean;
BEGIN
  SELECT * INTO STRICT t FROM app.booking_state_transition WHERE id = p_transition;
  IF t.kind = 'cession' THEN
    -- W25/E2: a cessão da locação é conferida com a confirmação inteira (`app.assert_rental_complete`).
    IF EXISTS (SELECT 1 FROM app.operation WHERE id = t.operation_id AND command IN ('accept_request', 'confirm_rental')) THEN
      -- This cession is bound to the accepted transition, whose deferred check covers all ceded bookings once.
      RETURN;
    END IF;
    -- W20 (ADR-0036 §6): a cessão é conferida com o depósito inteiro da operação, não como cancelamento.
    PERFORM app.assert_luxchange_deposit_complete(t.operation_id);
    RETURN;
  END IF;
  SELECT * INTO STRICT b FROM app.booking WHERE id = t.booking_id;
  v_affected := app.booking_unstarted_nights(b.id, t.recorded_at);
  v_n := cardinality(v_affected);
  v_reason := app.booking_release_reason(t.kind);
  IF (SELECT count(*) FROM app.date_occupancy o
       WHERE o.booking_id = b.id AND o.released_by_operation = t.operation_id AND o.release_reason = v_reason
         AND o.stay_date = ANY (v_affected)) <> v_n
     OR EXISTS (SELECT 1 FROM app.date_occupancy o
                 WHERE o.released_by_operation = t.operation_id
                   AND (o.booking_id <> b.id OR o.release_reason <> v_reason OR NOT (o.stay_date = ANY (v_affected)))) THEN
    RAISE EXCEPTION 'every night not started is released by the event, and only those'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_closure_occupancy';
  END IF;
  IF b.stake_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM app.use_right_ledger l WHERE l.operation_id = t.operation_id)
       OR EXISTS (SELECT 1 FROM app.date_custody c WHERE c.opened_by_operation = t.operation_id)
       OR EXISTS (SELECT 1 FROM app.date_custody c WHERE c.closed_by_operation = t.operation_id) THEN
      RAISE EXCEPTION 'an Owner booking moves neither custody nor use right'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_owner_effects';
    END IF;
    RETURN;
  END IF;
  v_spe_pool := t.kind = 'invalidation' OR t.cancellation_class = 'timely';
  IF (SELECT count(*) FROM app.date_custody p JOIN app.date_custody n ON n.parent_custody_id = p.id
       WHERE p.closed_by_operation = t.operation_id AND n.opened_by_operation = t.operation_id
         AND p.second_home_id = b.second_home_id AND p.stay_date = ANY (v_affected)
         AND p.opened_by_operation = b.opened_by_operation AND p.holder_kind = 'use_right'
         AND p.basis = 'reserved_right' AND p.stake_id = b.stake_id
         AND CASE WHEN v_spe_pool THEN n.holder_kind = 'spe_pool'
                  ELSE n.holder_kind = 'use_right' AND n.basis = 'forfeited_right' AND n.stake_id = b.stake_id END) <> v_n
     OR (SELECT count(*) FROM app.date_custody c WHERE c.closed_by_operation = t.operation_id) <> v_n
     OR (SELECT count(*) FROM app.date_custody c WHERE c.opened_by_operation = t.operation_id) <> v_n THEN
    RAISE EXCEPTION 'every night not started moves its reserved right as the event requires'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_closure_custody';
  END IF;
  IF (SELECT count(*) FROM app.use_right_ledger l JOIN app.use_right_ledger c ON c.id = l.refers_to_id
       WHERE l.operation_id = t.operation_id AND c.operation_id = b.opened_by_operation AND c.movement = 'consume'
         AND c.stay_date = ANY (v_affected)
         AND l.movement = CASE WHEN t.kind = 'invalidation' THEN 'correction' ELSE 'restore' END)
        <> (CASE WHEN v_spe_pool THEN v_n ELSE 0 END)
     OR (SELECT count(*) FROM app.use_right_ledger l WHERE l.operation_id = t.operation_id)
        <> (CASE WHEN v_spe_pool THEN v_n ELSE 0 END) THEN
    RAISE EXCEPTION 'each night returned to the SPE reverses its consumption once; a forfeited night keeps it'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_closure_use_right';
  END IF;
END $function$;

CREATE OR REPLACE FUNCTION app.assert_booking_complete(p_booking uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE b app.booking; v_nights integer; v_longest integer;
BEGIN
  SELECT * INTO STRICT b FROM app.booking WHERE id = p_booking;
  v_nights := b.checkout_date - b.checkin_date;
  IF b.channel = 'luxchange_direct' THEN
    PERFORM app.assert_direct_occupancies(b, true);
    RETURN;
  END IF;
  IF b.channel = 'luxplus' THEN
    PERFORM app.assert_luxplus_occupancies(b, true);
    RETURN;
  END IF;
  -- W25/E2: a reserva da locação é conferida com a confirmação inteira, na operação que a abriu.
  IF b.channel = 'rental_external' THEN
    PERFORM app.assert_rental_complete(b.opened_by_operation, true);
    RETURN;
  END IF;
  IF b.channel = 'luxchange_request' THEN
    PERFORM app.assert_luxchange_request_destination_complete(b.id, true);
    RETURN;
  END IF;
  IF (SELECT count(*) FROM app.date_occupancy o
       WHERE o.booking_id = b.id AND o.channel = 'own_use' AND o.opened_by_operation = b.opened_by_operation
         AND o.stay_date >= b.checkin_date AND o.stay_date < b.checkout_date) <> v_nights
     OR EXISTS (SELECT 1 FROM app.date_occupancy o
                 WHERE o.booking_id = b.id
                   AND (o.channel <> 'own_use' OR o.opened_by_operation <> b.opened_by_operation
                        OR o.stay_date < b.checkin_date OR o.stay_date >= b.checkout_date)) THEN
    RAISE EXCEPTION 'every night of a booking has exactly one occupancy of it'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_occupancy_complete';
  END IF;
  IF b.stake_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM app.use_right_ledger l WHERE l.operation_id = b.opened_by_operation)
       OR EXISTS (SELECT 1 FROM app.date_custody c WHERE c.opened_by_operation = b.opened_by_operation)
       OR EXISTS (SELECT 1 FROM app.date_custody c WHERE c.closed_by_operation = b.opened_by_operation) THEN
      RAISE EXCEPTION 'an Owner booking moves neither custody nor use right'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_owner_effects';
    END IF;
    RETURN;
  END IF;
  IF (SELECT count(*) FROM app.use_right_ledger l WHERE l.operation_id = b.opened_by_operation) <> v_nights
     OR (SELECT count(*) FROM app.use_right_ledger l
          WHERE l.operation_id = b.opened_by_operation AND l.movement = 'consume' AND l.stake_id = b.stake_id
            AND l.stay_date >= b.checkin_date AND l.stay_date < b.checkout_date) <> v_nights
     OR (SELECT count(*) FROM app.date_custody c WHERE c.opened_by_operation = b.opened_by_operation) <> v_nights
     OR (SELECT count(*) FROM app.date_custody c
          WHERE c.opened_by_operation = b.opened_by_operation AND c.holder_kind = 'use_right'
            AND c.basis = 'reserved_right' AND c.stake_id = b.stake_id
            AND c.stay_date >= b.checkin_date AND c.stay_date < b.checkout_date) <> v_nights
     OR (SELECT count(*) FROM app.date_custody c WHERE c.closed_by_operation = b.opened_by_operation) <> v_nights THEN
    RAISE EXCEPTION 'every night of a Co-Owner booking has its reserved right and one consumption'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_consumption_complete';
  END IF;
  WITH n AS (
    SELECT o.stay_date FROM app.date_occupancy o
     WHERE o.second_home_id = b.second_home_id AND o.stake_id = b.stake_id AND o.channel = 'own_use'
       AND o.released_at IS NULL
       AND o.stay_date >= b.checkin_date - 15 AND o.stay_date < b.checkout_date + 15
  ), g AS (
    SELECT n.stay_date, n.stay_date - (row_number() OVER (ORDER BY n.stay_date))::integer AS island FROM n
  )
  SELECT max(s.nights) INTO v_longest
    FROM (SELECT count(*) AS nights FROM g GROUP BY g.island
           HAVING bool_or(g.stay_date >= b.checkin_date AND g.stay_date < b.checkout_date)) s;
  -- BR-111, TECH-045.
  IF v_longest > 14 THEN
    RAISE EXCEPTION 'consecutive or adjacent Co-Owner bookings form one stay of at most 14 nights'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stay_length_maximum';
  END IF;
END $function$;

CREATE OR REPLACE FUNCTION app.luxchange_request_transition_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  op app.operation;
  r app.luxchange_request;
  v_at timestamptz;
  v_reason text;
  v_kind text;
  v_evidence uuid;
  v_resolved_at timestamptz;
  v_night record;
  v_id uuid;
  v_winner uuid;
  v_cession uuid;
  v_direct_occupancy uuid;
BEGIN
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  -- TECH-053 classe 1.
  SELECT * INTO r FROM app.luxchange_request WHERE id = NEW.request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a transition belongs to an existing Request'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'luxchange_request_transition_request_id_fkey';
  END IF;
  IF r.state <> 'pending' THEN
    RAISE EXCEPTION 'a Request closes once, from pending'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_luxchange_request_closed';
  END IF;
  -- Only the winning transition is selected by this input. State, actor, clock and evidence come from the database.
  IF op.command = 'accept_request' AND NEW.reason = 'accepted' THEN
    -- A fixed transaction snapshot could miss a sender that committed while class 5 was blocked.
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'acceptance requires READ COMMITTED to see requests committed before the night locks'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_accept_isolation';
    END IF;
    IF op.role <> 'titular' OR op.actor_user_id IS NULL OR op.acting_party_id IS DISTINCT FROM r.holder_party_id
       OR (op.second_home_id IS NOT NULL AND op.second_home_id <> r.second_home_id) THEN
      RAISE EXCEPTION 'only the holder accepts this Request'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_binding';
    END IF;
    IF NOT app.economic_snapshot_in_current_transaction(op.id) THEN
      RAISE EXCEPTION 'acceptance belongs to the transaction of its snapshot'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_accept_transaction';
    END IF;
    SELECT resolved_at INTO STRICT v_resolved_at FROM app.economic_snapshot WHERE operation_id = op.id;

    PERFORM app.assert_credits_active();
    PERFORM app.assert_payments_active();
    PERFORM app.assert_luxchange_exchange_active();
    IF r.complement_credits > 0 THEN
      PERFORM app.assert_luxchange_deposit_active();
    END IF;
    PERFORM app.lock_own_use_representation(op.actor_user_id, r.holder_party_id, clock_timestamp());

    -- TECH-053: ordered and reentrant when the caller already holds these locks.
    PERFORM app.assert_credit_membership(least(r.holder_party_id, r.requester_party_id));
    PERFORM app.assert_credit_membership(greatest(r.holder_party_id, r.requester_party_id));
    FOR v_id IN
      SELECT DISTINCT h.stake_id FROM app.holding h WHERE h.stake_id IS NOT NULL AND h.id IN (
        SELECT r.holder_holding_id
        UNION ALL
        SELECT u.holding_id FROM app.luxchange_request_complement_unit u WHERE u.request_id = r.id
      ) ORDER BY h.stake_id
    LOOP
      PERFORM pg_advisory_xact_lock(hashtextextended('app.stake:' || v_id::text, 0));
    END LOOP;
    FOR v_night IN
      SELECT n.second_home_id, n.stay_date FROM app.luxchange_request_night n WHERE n.request_id = r.id
      UNION
      SELECT n.second_home_id, n.stay_date FROM app.luxchange_request_complement_night n WHERE n.request_id = r.id
      ORDER BY 1, 2
    LOOP
      PERFORM app.lock_night(v_night.second_home_id, v_night.stay_date, false);
    END LOOP;
    FOR v_id IN
      SELECT n.booking_id FROM app.luxchange_request_night n WHERE n.request_id = r.id AND n.booking_id IS NOT NULL
      UNION
      SELECT u.booking_id FROM app.luxchange_request_complement_unit u
       WHERE u.request_id = r.id AND u.booking_id IS NOT NULL
      ORDER BY 1
    LOOP
      PERFORM app.lock_booking(v_id, false);
    END LOOP;

    v_at := clock_timestamp();
    PERFORM app.lock_own_use_representation(op.actor_user_id, r.holder_party_id, v_at);
    IF EXISTS (SELECT 1 FROM app.party_delegation d
                WHERE d.user_id = op.actor_user_id AND d.party_id = r.requester_party_id AND d.state = 'active'
                  AND d.valid_from <= v_at AND (d.valid_until IS NULL OR v_at < d.valid_until)) THEN
      RAISE EXCEPTION 'the acting user also represents the requester'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_self_dealing';
    END IF;
    IF v_resolved_at < r.sent_at OR v_resolved_at >= r.expires_at OR v_at >= r.expires_at THEN
      RAISE EXCEPTION 'the Request is accepted before its deadline'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_accept_deadline';
    END IF;
    IF (app.luxchange_request_closure_reason(r.id)).reason IS NOT NULL
       OR NOT EXISTS (SELECT 1 FROM app.holding h WHERE h.party_id = r.requester_party_id
                       AND h.valid_from <= v_at AND (h.valid_until IS NULL OR v_at < h.valid_until))
       OR EXISTS (SELECT 1 FROM app.luxchange_request_night n
                   WHERE n.request_id = r.id
                     AND app.luxchange_complement_effective(n.second_home_id, n.stay_date) IS NOT NULL)
       OR EXISTS (SELECT 1 FROM app.luxchange_request_complement_unit u
                   WHERE u.request_id = r.id AND u.state <> 'active')
       OR EXISTS (SELECT 1 FROM app.luxchange_request_complement_night n
                   JOIN app.second_home_date d USING (second_home_id, stay_date)
                   WHERE n.request_id = r.id AND (n.state <> 'active'
                       OR NOT app.luxchange_deposit_notice_met(d.checkin_at, v_resolved_at))) THEN
      RAISE EXCEPTION 'the Request and its committed capacity must still be eligible'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_accept_ineligible';
    END IF;
    NEW.from_state := 'pending';
    NEW.to_state := 'accepted';
    NEW.reason := 'accepted';
    NEW.evidence_kind := 'actor';
    NEW.evidence_id := NULL;
    NEW.created_at := v_at;
    RETURN NEW;
  END IF;

  v_at := clock_timestamp();
  SELECT c.reason, c.evidence_kind, c.evidence_id INTO v_reason, v_kind, v_evidence
    FROM app.luxchange_request_closure_reason(r.id) c;
  IF op.command IN ('withdraw_request', 'send_request') THEN
    IF op.role <> 'titular' OR op.actor_user_id IS NULL OR op.acting_party_id IS DISTINCT FROM r.requester_party_id THEN
      RAISE EXCEPTION 'only the requester closes the Request with this command'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_binding';
    END IF;
    PERFORM app.lock_own_use_representation(op.actor_user_id, r.requester_party_id, v_at);
  ELSIF op.command = 'reject_request' THEN
    IF op.role <> 'titular' OR op.actor_user_id IS NULL OR op.acting_party_id IS DISTINCT FROM r.holder_party_id
       OR (op.second_home_id IS NOT NULL AND op.second_home_id <> r.second_home_id) THEN
      RAISE EXCEPTION 'only the holder declines this Request'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_binding';
    END IF;
    PERFORM app.lock_own_use_representation(op.actor_user_id, r.holder_party_id, v_at);
    v_at := clock_timestamp();
    PERFORM app.lock_own_use_representation(op.actor_user_id, r.holder_party_id, v_at);
    NEW.from_state := 'pending';
    NEW.to_state := CASE WHEN v_at >= r.expires_at THEN 'expired' ELSE 'declined' END;
    NEW.reason := NEW.to_state;
    NEW.evidence_kind := CASE WHEN NEW.to_state = 'expired' THEN 'clock' ELSE 'actor' END;
    NEW.evidence_id := NULL;
    NEW.created_at := v_at;
    RETURN NEW;
  ELSIF op.command = 'accept_request' THEN
    SELECT t.request_id INTO v_winner FROM app.luxchange_request_transition t
     WHERE t.operation_id = op.id AND t.to_state = 'accepted';
    IF v_winner IS NULL OR NOT app.economic_snapshot_in_current_transaction(op.id) THEN
      RAISE EXCEPTION 'a competing closure belongs to the current acceptance'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_binding';
    END IF;
    -- Match by night. A competing Request may already have lost the original custody of that night.
    WITH ceded AS (
      SELECT n.custody_id, n.second_home_id, n.stay_date, 'request_destination:' || v_winner AS authorization_ref
        FROM app.luxchange_request_night n WHERE n.request_id = v_winner
      UNION ALL
      SELECT n.custody_id, n.second_home_id, n.stay_date, 'request_complement:' || v_winner
        FROM app.luxchange_request_complement_night n WHERE n.request_id = v_winner
    ), competing AS (
      SELECT n.second_home_id, n.stay_date FROM app.luxchange_request_night n WHERE n.request_id = r.id
      UNION
      SELECT n.second_home_id, n.stay_date FROM app.luxchange_request_complement_night n
       WHERE n.request_id = r.id AND n.state = 'active'
    )
    SELECT parent.id INTO v_cession
      FROM ceded d JOIN competing n USING (second_home_id, stay_date)
      JOIN app.date_custody parent ON parent.id = d.custody_id AND parent.closed_by_operation = op.id
      JOIN app.date_custody successor ON successor.parent_custody_id = parent.id
       AND successor.opened_by_operation = op.id AND successor.inventory_origin = 'luxchange_cession'
       AND successor.authorization_ref = d.authorization_ref
     ORDER BY d.second_home_id, d.stay_date, parent.id LIMIT 1;
    IF v_cession IS NULL THEN
      RAISE EXCEPTION 'a competing Request overlaps a proven cession of the winning Request'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_competing_cession';
    END IF;
    -- Preserve independent evidence from W21, including expiration and loss of Membership before this acceptance.
    -- When W21 sees an effect of the winning Request, use the parent custody as the evidence (ADR-0037 §14.3).
    IF v_reason IS NULL
       OR (v_kind = 'custody' AND EXISTS (SELECT 1 FROM app.date_custody c
                 WHERE c.id = v_evidence AND c.closed_by_operation = op.id))
       OR (v_kind = 'booking_transition' AND EXISTS (SELECT 1 FROM app.booking_state_transition t
                 WHERE t.id = v_evidence AND t.operation_id = op.id))
       OR (v_kind = 'occupancy' AND EXISTS (SELECT 1 FROM app.date_occupancy o
                 WHERE o.id = v_evidence AND o.opened_by_operation = op.id))
       OR (v_kind = 'complement_night' AND EXISTS (SELECT 1 FROM app.luxchange_request_complement_unit u
                 WHERE u.id = v_evidence AND u.request_id = v_winner)) THEN
      v_reason := 'capacity_unavailable';
      v_kind := 'custody';
      v_evidence := v_cession;
    END IF;
  ELSIF op.command = 'create_direct' THEN
    PERFORM app.assert_direct_transaction(op.id);
    SELECT o.id INTO v_direct_occupancy
      FROM app.date_occupancy o
      JOIN app.booking b ON b.id = o.booking_id AND b.opened_by_operation = op.id
      JOIN (
        SELECT n.second_home_id, n.stay_date FROM app.luxchange_request_night n WHERE n.request_id = r.id
        UNION
        SELECT n.second_home_id, n.stay_date FROM app.luxchange_request_complement_night n
         WHERE n.request_id = r.id AND n.state = 'active'
      ) n ON n.second_home_id = o.second_home_id AND n.stay_date = o.stay_date
      WHERE o.channel = 'luxchange_direct' AND o.opened_by_operation = op.id AND o.released_at IS NULL
      ORDER BY o.second_home_id, o.stay_date LIMIT 1;
    IF v_direct_occupancy IS NULL THEN
      RAISE EXCEPTION 'Direct can close only a Request that overlaps its occupancy'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_competing_requests';
    END IF;
    IF v_reason IS NULL OR (v_reason = 'capacity_unavailable' AND v_kind = 'custody') THEN
      v_reason := 'capacity_unavailable';
      v_kind := 'occupancy';
      v_evidence := v_direct_occupancy;
    END IF;
  ELSIF op.command = 'confirm_rental' THEN
    -- W25/E2 (D5-b): a confirmação encerra só a Request cuja noite solicitada ou comprometida foi locada por ela; o
    -- motivo provado pelo banco (ocupação ou cessão da mesma operação, ou fato anterior) é preservado.
    PERFORM app.rental_offer_confirmed_write(op.id);
    SELECT o.id INTO v_direct_occupancy
      FROM app.date_occupancy o
      JOIN app.booking b ON b.id = o.booking_id AND b.opened_by_operation = op.id
      JOIN (
        SELECT n.second_home_id, n.stay_date FROM app.luxchange_request_night n WHERE n.request_id = r.id
        UNION
        SELECT n.second_home_id, n.stay_date FROM app.luxchange_request_complement_night n
         WHERE n.request_id = r.id AND n.state = 'active'
      ) n ON n.second_home_id = o.second_home_id AND n.stay_date = o.stay_date
      WHERE o.channel = 'rental_external' AND o.opened_by_operation = op.id AND o.released_at IS NULL
      ORDER BY o.second_home_id, o.stay_date LIMIT 1;
    IF v_direct_occupancy IS NULL THEN
      RAISE EXCEPTION 'a rental can close only a Request that overlaps its occupancy'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_competing_requests';
    END IF;
    IF v_reason IS NULL THEN
      v_reason := 'capacity_unavailable';
      v_kind := 'occupancy';
      v_evidence := v_direct_occupancy;
    END IF;
  ELSIF op.command IN ('expire_requests', 'close_ineligible_request') THEN
    IF op.role <> 'system' THEN
      RAISE EXCEPTION 'expiration and ineligibility closings are system commands'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_binding';
    END IF;
  ELSE
    RAISE EXCEPTION 'command % does not close a pending Request in this wave', op.command
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_binding';
  END IF;
  IF op.command = 'withdraw_request' AND v_reason IS DISTINCT FROM 'expired' THEN
    NEW.to_state := 'cancelled_pre_accept';
    NEW.reason := 'withdrawn';
    NEW.evidence_kind := 'actor';
    NEW.evidence_id := NULL;
  ELSE
    IF v_reason IS NULL THEN
      RAISE EXCEPTION 'the Request can still be accepted'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_still_acceptable';
    END IF;
    IF (op.command = 'expire_requests' AND v_reason <> 'expired')
       OR (op.command = 'close_ineligible_request' AND v_reason = 'expired') THEN
      RAISE EXCEPTION 'the closing command does not match the proven reason %', v_reason
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_reason';
    END IF;
    NEW.to_state := CASE WHEN v_reason = 'expired' THEN 'expired' ELSE 'cancelled_pre_accept' END;
    NEW.reason := v_reason;
    NEW.evidence_kind := v_kind;
    NEW.evidence_id := v_evidence;
  END IF;
  NEW.from_state := 'pending';
  NEW.created_at := v_at;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.credit_entry_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  op app.operation;
  lot app.credit_lot;
  parent app.credit_entry;
  r app.luxchange_request;
  v_now timestamptz;
  v_valid boolean;
  v_left numeric;
BEGIN
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  -- ADR-0037 §10: a K4 abre só movimento novo; liberação e expiração de obrigação existente nunca dependem de chave.
  IF NEW.movement NOT IN ('release', 'expire') THEN
    PERFORM app.assert_credits_active();
  END IF;
  -- K7 is required for new exchange effects; release of an existing guarantee is independent of it.
  IF op.command IN ('send_request', 'accept_request', 'create_direct') AND NEW.movement <> 'release' THEN
    PERFORM app.assert_luxchange_exchange_active();
  END IF;
  IF op.command = 'create_direct' THEN
    PERFORM app.assert_direct_transaction(op.id);
    IF NEW.movement = 'consume' AND NEW.from_bucket = 'available' THEN
      PERFORM app.lock_direct_lots(op.id);
      IF EXISTS (SELECT 1 FROM app.credit_entry e WHERE e.operation_id = op.id AND e.movement = 'release') THEN
        RAISE EXCEPTION 'Direct consumes before releasing any guarantees'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_credit_order';
      END IF;
    END IF;
  END IF;
  SELECT * INTO lot FROM app.credit_lot WHERE id = NEW.lot_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'credit movement on an unknown lot'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'credit_entry_lot_id_fkey';
  END IF;
  v_now := clock_timestamp();
  v_valid := v_now < lot.expires_at;
  NEW.command := op.command;
  NEW.created_at := v_now;
  IF NEW.parent_entry_id IS NOT NULL THEN
    SELECT * INTO parent FROM app.credit_entry WHERE id = NEW.parent_entry_id;
    IF NOT FOUND OR parent.lot_id <> NEW.lot_id
       OR parent.movement <> (CASE WHEN NEW.movement = 'reverse' THEN 'consume' ELSE 'hold' END) THEN
      RAISE EXCEPTION 'the movement follows a hold or a consumption of the same lot'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_entry_parent';
    END IF;
  END IF;

  IF NEW.movement = 'originate' THEN
    -- Só o gatilho do lote (dono) escreve a originação, uma vez, com a quantidade e a operação do lote.
    IF NOT app.acts_as_schema_owner() OR NEW.quantity <> lot.quantity
       OR NEW.operation_id <> lot.origin_operation_id THEN
      RAISE EXCEPTION 'origination is recorded only with its lot'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_entry_origination';
    END IF;
    NEW.created_at := lot.originated_at;
  ELSIF op.command = 'accept_request' AND NEW.movement = 'consume' AND NEW.from_bucket = 'available' THEN
    r := app.luxchange_request_accepted_write(op.id);
    IF lot.origin_operation_id IS DISTINCT FROM op.id OR lot.origin_command IS DISTINCT FROM 'accept_request'
       OR lot.party_id IS DISTINCT FROM r.requester_party_id OR lot.quantity IS DISTINCT FROM r.complement_credits
       OR r.complement_consumption <= 0 OR NEW.quantity IS DISTINCT FROM r.complement_consumption THEN
      RAISE EXCEPTION 'acceptance spends only the exact bound amount of its requester complement lot'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_consume_complement';
    END IF;
    -- The lot is already locked. Check the append-only ledger as well as the balance, even if the excess covers C.
    IF lot.available IS DISTINCT FROM lot.quantity OR EXISTS (
      SELECT 1 FROM app.credit_entry e WHERE e.lot_id = lot.id AND e.operation_id = op.id
        AND e.movement = 'consume' AND e.from_bucket = 'available') THEN
      RAISE EXCEPTION 'the complement amount is consumed once from the new lot'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_complement_already_spent';
    END IF;
  ELSIF NEW.movement = 'hold' OR (NEW.movement = 'consume' AND NEW.from_bucket = 'available') THEN
    -- Garantia (envio de Request) e consumo direto (Direct): a party que age gasta os próprios Créditos.
    IF op.command <> (CASE WHEN NEW.movement = 'hold' THEN 'send_request' ELSE 'create_direct' END)
       OR op.acting_party_id IS DISTINCT FROM lot.party_id OR op.actor_user_id IS NULL THEN
      RAISE EXCEPTION 'credits are spent only by their party through an authorized mechanism'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_entry_mechanism';
    END IF;
    PERFORM app.lock_own_use_representation(op.actor_user_id, lot.party_id, v_now);
    IF NEW.movement = 'hold' THEN
      -- W21 (TECH-071, ADR-0037 §4): a Garantia lastreia a Request da própria operação, com lote válido até o prazo.
      SELECT * INTO r FROM app.luxchange_request WHERE operation_id = op.id;
      IF NOT FOUND OR r.requester_party_id <> lot.party_id OR lot.expires_at < r.expires_at THEN
        RAISE EXCEPTION 'a hold backs the Request of its operation with a lot valid until the Request expires'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_hold_request';
      END IF;
      -- FEFO (ADR-0037 §2): nenhum lote elegível que vença antes — ou empate e seja mais antigo — fica com saldo livre.
      IF EXISTS (SELECT 1 FROM app.credit_lot x
                  WHERE x.party_id = lot.party_id AND x.id <> lot.id AND x.available > 0
                    AND v_now < x.expires_at AND x.expires_at >= r.expires_at
                    AND (x.expires_at, x.originated_at, x.id) < (lot.expires_at, lot.originated_at, lot.id)) THEN
        RAISE EXCEPTION 'the guarantee takes the eligible lots that expire first'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_hold_fefo';
      END IF;
    ELSIF EXISTS (
      SELECT 1 FROM app.credit_lot x WHERE x.party_id = lot.party_id AND x.available > 0
        AND v_now < x.expires_at
        AND (x.expires_at, x.originated_at, x.id) < (lot.expires_at, lot.originated_at, lot.id)
    ) THEN
      RAISE EXCEPTION 'Direct consumes available eligible lots in FEFO order'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_direct_fefo';
    END IF;
  ELSIF NEW.movement = 'consume' THEN
    -- ADR-0037 §8: consume each original hold in full, only for the Request accepted by this operation.
    IF op.command <> 'accept_request' THEN
      RAISE EXCEPTION 'a hold is consumed only by the acceptance'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_entry_mechanism';
    END IF;
    r := app.luxchange_request_accepted_write(op.id);
    IF parent.operation_id IS DISTINCT FROM r.operation_id OR parent.command IS DISTINCT FROM 'send_request'
       OR lot.party_id IS DISTINCT FROM r.requester_party_id OR NEW.quantity IS DISTINCT FROM parent.quantity THEN
      RAISE EXCEPTION 'acceptance consumes only the original Guarantee of the accepted Request, in full'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_consume_request';
    END IF;
  ELSIF NEW.movement = 'release' THEN
    IF op.command IN ('withdraw_request', 'expire_requests', 'close_ineligible_request', 'send_request',
                      'reject_request', 'accept_request', 'create_direct', 'confirm_rental') THEN
      IF op.command = 'create_direct' AND app.direct_debit_quantity(op.id) IS DISTINCT FROM (
        SELECT (app.direct_snapshot_intent(b)->>'credits')::numeric
          FROM app.booking b WHERE b.opened_by_operation = op.id AND b.channel = 'luxchange_direct'
      ) THEN
        RAISE EXCEPTION 'Direct releases guarantees only after its entire available debit'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_credit_order';
      END IF;
      -- W21: só a Garantia da Request encerrada antes do aceite, na mesma operação do encerramento.
      SELECT q.* INTO r FROM app.luxchange_request q JOIN app.credit_entry h ON h.operation_id = q.operation_id
       WHERE h.id = NEW.parent_entry_id;
      IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM app.luxchange_request_transition t
                                   WHERE t.request_id = r.id AND t.operation_id = op.id
                                     AND t.to_state <> 'accepted') THEN
        RAISE EXCEPTION 'a hold is released only by the pre-acceptance closing of its Request'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_entry_mechanism';
      END IF;
    ELSE
      RAISE EXCEPTION 'a hold is released only by a pre-acceptance closing'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_entry_mechanism';
    END IF;
  ELSIF NEW.movement = 'expire' THEN
    IF op.command <> 'expire_credit_lots' OR v_valid OR NEW.quantity <> lot.available THEN
      RAISE EXCEPTION 'expiration records the whole available balance of a lot past its validity'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_entry_expiration';
    END IF;
  ELSIF NEW.movement = 'reverse' THEN
    IF op.command <> 'reverse_credit' THEN
      RAISE EXCEPTION 'a consumption is reversed only by reverse_credit'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_entry_mechanism';
    END IF;
    PERFORM app.lock_own_use_admin_authority(op);
  END IF;

  -- Uso exige `now < expires_at` e Membership elegível (TECH-044, TECH-071, BR-195), independentemente de job.
  IF NEW.movement IN ('hold', 'consume') THEN
    IF NOT v_valid THEN
      RAISE EXCEPTION 'credits are usable only before the lot expires'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credits_lot_expired';
    END IF;
    PERFORM app.assert_credit_membership(lot.party_id);
  END IF;
  -- Liberação e reversão voltam a `available` só antes do vencimento; depois, `expired` (TECH-070, TECH-072).
  -- A Garantia pode vencer entre a leitura sob trava e a escrita (TECH-071).
  -- Normaliza só a liberação já autorizada, no mesmo instante usado para validar o bucket.
  IF NEW.movement = 'release' AND NOT v_valid AND NEW.to_bucket = 'available' THEN
    NEW.to_bucket := 'expired';
  END IF;
  IF NEW.movement IN ('release', 'reverse')
     AND NEW.to_bucket <> (CASE WHEN v_valid THEN 'available' ELSE 'expired' END) THEN
    RAISE EXCEPTION 'a released or reversed balance returns to available only before the lot expires'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_entry_validity_bucket';
  END IF;
  -- Nenhuma liberação, consumo ou reversão acima do que o movimento-pai ainda reserva ou consumiu.
  IF NEW.parent_entry_id IS NOT NULL THEN
    SELECT parent.quantity - coalesce(sum(c.quantity), 0) INTO v_left
      FROM app.credit_entry c WHERE c.parent_entry_id = parent.id;
    IF NEW.quantity > v_left THEN
      RAISE EXCEPTION 'the movement exceeds what its hold or consumption still covers'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credits_parent_exceeded';
    END IF;
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.fee_charge_reversal_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE op app.operation; fee_op app.operation; v_payment uuid;
BEGIN
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  IF op.command = 'create_direct' THEN
    PERFORM app.assert_direct_transaction(op.id);
  END IF;
  -- Desfechos pré-aceite do PD-006 (TECH-051/TECH-090) e o encerramento por inelegibilidade (W21).
  IF op.command NOT IN ('withdraw_request', 'reject_request', 'accept_request', 'expire_requests',
                        'close_ineligible_request', 'send_request', 'create_direct', 'confirm_rental') THEN
    RAISE EXCEPTION 'the Fee is reversed only by a pre-acceptance outcome'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_fee_reversal_origin';
  END IF;
  SELECT o.* INTO fee_op FROM app.fee_charge f JOIN app.operation o ON o.id = f.operation_id
   WHERE f.id = NEW.fee_charge_id;
  SELECT f.payment_id INTO v_payment FROM app.fee_charge f WHERE f.id = NEW.fee_charge_id;
  IF fee_op.command IS DISTINCT FROM 'send_request' THEN
    RAISE EXCEPTION 'only the Fee of a Request has pre-acceptance outcomes'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_fee_reversal_mechanism';
  END IF;
  -- ADR-0037 §10: the recorded pre-acceptance outcome authorizes reversal even with K5 off.
  IF NOT EXISTS (SELECT 1 FROM app.luxchange_request q JOIN app.luxchange_request_transition t ON t.request_id = q.id
                  WHERE q.operation_id = fee_op.id AND t.operation_id = op.id AND t.to_state <> 'accepted') THEN
    RAISE EXCEPTION 'the Fee is reversed only with the pre-acceptance closing of its Request'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_fee_reversal_origin';
  END IF;
  PERFORM 1 FROM app.payment WHERE id = v_payment FOR UPDATE;
  IF EXISTS (SELECT 1 FROM app.settlement s WHERE s.fee_charge_id = NEW.fee_charge_id) THEN
    RAISE EXCEPTION 'a settled Fee is not reversed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_fee_charge_settled';
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.refund_advance()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  -- ADR-0037 §8: record the obligation now; resolve it in a later transaction.
  IF (NEW.state, NEW.provider_refund_id) IS DISTINCT FROM (OLD.state, OLD.provider_refund_id)
     AND EXISTS (SELECT 1 FROM app.operation o WHERE o.id = OLD.operation_id AND o.command IN ('accept_request', 'create_direct', 'confirm_rental'))
     AND app.economic_snapshot_in_current_transaction(OLD.operation_id) THEN
    RAISE EXCEPTION 'an acceptance refund stays pending until after the acceptance transaction'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_refund_accept_pending';
  END IF;
  IF (NEW.id, NEW.payment_id, NEW.operation_id, NEW.amount_minor, NEW.currency, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.payment_id, OLD.operation_id, OLD.amount_minor, OLD.currency, OLD.created_at) THEN
    RAISE EXCEPTION 'a refund keeps its payment, operation and amount'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_refund_immutable';
  END IF;
  IF OLD.provider_refund_id IS NOT NULL AND NEW.provider_refund_id IS DISTINCT FROM OLD.provider_refund_id THEN
    RAISE EXCEPTION 'the provider reference is recorded once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_refund_reference_once';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    IF OLD.state <> 'pending' OR NEW.state NOT IN ('succeeded', 'failed') THEN
      RAISE EXCEPTION 'refund states only move forward: % -> %', OLD.state, NEW.state
        USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_refund_state_regression';
    END IF;
    NEW.resolved_at := clock_timestamp();
  ELSE
    NEW.resolved_at := OLD.resolved_at;
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.assert_luxchange_request_closing_complete(p_transition uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE t app.luxchange_request_transition; r app.luxchange_request; f app.fee_charge; op app.operation;
BEGIN
  SELECT * INTO STRICT t FROM app.luxchange_request_transition WHERE id = p_transition;
  SELECT * INTO STRICT r FROM app.luxchange_request WHERE id = t.request_id;
  SELECT * INTO STRICT op FROM app.operation WHERE id = t.operation_id;
  IF r.state <> t.to_state OR r.last_transition_id <> t.id THEN
    RAISE EXCEPTION 'the Request state follows its closing'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_projection';
  END IF;
  IF EXISTS (SELECT 1 FROM app.credit_entry h
              WHERE h.operation_id = r.operation_id AND h.movement = 'hold'
                AND h.quantity <> coalesce((SELECT sum(x.quantity) FROM app.credit_entry x
                                             WHERE x.parent_entry_id = h.id AND x.movement = 'release'
                                               AND x.operation_id = t.operation_id), 0)) THEN
    RAISE EXCEPTION 'a pre-acceptance closing releases the whole guarantee of the Request'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_guarantee';
  END IF;
  SELECT * INTO STRICT f FROM app.fee_charge WHERE operation_id = r.operation_id;
  IF NOT EXISTS (SELECT 1 FROM app.fee_charge_reversal v WHERE v.fee_charge_id = f.id AND v.operation_id = t.operation_id)
     OR NOT EXISTS (SELECT 1 FROM app.refund x
                     WHERE x.payment_id = f.payment_id AND x.operation_id = t.operation_id
                       AND x.amount_minor = f.amount_minor AND x.currency = f.currency
                       AND (op.command NOT IN ('accept_request', 'create_direct', 'confirm_rental')
                         OR NOT app.economic_snapshot_in_current_transaction(op.id)
                         OR (x.state = 'pending' AND x.provider_refund_id IS NULL AND x.resolved_at IS NULL))) THEN
    RAISE EXCEPTION 'a pre-acceptance closing reverses the Fee with a full refund'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_fee';
  END IF;
  IF EXISTS (SELECT 1 FROM app.luxchange_request_complement_unit u WHERE u.request_id = r.id
              AND (u.state <> 'released' OR u.closed_by_operation IS DISTINCT FROM t.operation_id))
     OR EXISTS (SELECT 1 FROM app.luxchange_request_complement_night c WHERE c.request_id = r.id AND c.state <> 'released')
  THEN
    RAISE EXCEPTION 'a pre-acceptance closing releases every committed date'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_complement';
  END IF;
  IF op.command IN ('withdraw_request', 'expire_requests', 'close_ineligible_request', 'reject_request')
     AND (EXISTS (SELECT 1 FROM app.date_custody c
                   WHERE c.opened_by_operation = op.id OR c.closed_by_operation = op.id)
          OR EXISTS (SELECT 1 FROM app.date_occupancy o
                      WHERE o.opened_by_operation = op.id OR o.released_by_operation = op.id)
          OR EXISTS (SELECT 1 FROM app.booking_state_transition b WHERE b.operation_id = op.id)
          OR EXISTS (SELECT 1 FROM app.use_right_ledger l WHERE l.operation_id = op.id)
          OR EXISTS (SELECT 1 FROM app.credit_lot l WHERE l.origin_operation_id = op.id)
          OR EXISTS (SELECT 1 FROM app.settlement s WHERE s.operation_id = op.id)) THEN
    RAISE EXCEPTION 'closing a Request never touches capacity, use right, credit lots or settlement'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_side_effect';
  END IF;
END $function$;

CREATE OR REPLACE FUNCTION app.economic_snapshot_policy_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE op app.operation; v_resolved timestamptz; v_policy uuid;
BEGIN
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  IF op.command NOT IN ('send_request', 'create_direct', 'buy_luxplus', 'confirm_rental') THEN
    RAISE EXCEPTION 'only a Request, Direct or Luxplus records its accepted policy'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'economic_snapshot_policy_mechanism';
  END IF;
  IF NOT app.economic_snapshot_in_current_transaction(NEW.operation_id) THEN
    RAISE EXCEPTION 'the accepted policy is recorded in the transaction of the snapshot'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'economic_snapshot_policy_transaction';
  END IF;
  SELECT s.resolved_at INTO STRICT v_resolved FROM app.economic_snapshot s WHERE s.operation_id = NEW.operation_id;
  SELECT p.id INTO v_policy FROM app.commercial_policy_at(
    CASE op.command WHEN 'create_direct' THEN 'luxchange_direct' WHEN 'buy_luxplus' THEN 'luxplus'
      WHEN 'confirm_rental' THEN 'rental_external' ELSE 'luxchange_request' END, v_resolved) p;
  IF v_policy IS DISTINCT FROM NEW.policy_id THEN
    RAISE EXCEPTION 'the snapshot records the Request policy in force when the terms were resolved'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'economic_snapshot_policy_version';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.economic_snapshot_operation_constraint()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM app.operation WHERE id = NEW.operation_id AND command = 'create_direct') THEN
    PERFORM app.assert_direct_complete(NEW.operation_id, true);
  ELSIF EXISTS (SELECT 1 FROM app.operation WHERE id = NEW.operation_id AND command = 'buy_luxplus') THEN
    PERFORM app.assert_luxplus_complete(NEW.operation_id, true);
  ELSIF EXISTS (SELECT 1 FROM app.operation WHERE id = NEW.operation_id AND command = 'confirm_rental') THEN
    PERFORM app.assert_rental_complete(NEW.operation_id, true);
  ELSE
    PERFORM app.assert_luxchange_deposit_complete(NEW.operation_id);
  END IF;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION app.settlement_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  op app.operation;
  f app.fee_charge;
  fee_op text;
  r app.luxchange_request;
  p app.payment;
BEGIN
  -- W25/E2 (D1; TECH-083): comissão e líquido da locação só pela confirmação, sem pagamento (K9, não K5), sem o atalho
  -- do dono do schema.
  IF NEW.kind IN ('rental', 'titular_net')
     OR EXISTS (SELECT 1 FROM app.operation x WHERE x.id = NEW.operation_id AND x.command = 'confirm_rental') THEN
    PERFORM app.assert_operation_in_transaction(NEW.operation_id);
    SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
    PERFORM app.assert_rental_settlement(NEW, op);
    NEW.created_at := clock_timestamp();
    RETURN NEW;
  END IF;
  PERFORM app.assert_payments_active();
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  NEW.created_at := clock_timestamp();
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  -- W24 (REQ-070, BR-242): receita Luxplus só pela compra, contra o pagamento vinculado, sem o atalho do dono do schema.
  IF op.command = 'buy_luxplus' OR NEW.kind = 'luxplus' OR NEW.payment_id IS NOT NULL THEN
    PERFORM app.assert_luxplus_settlement(NEW, op);
    RETURN NEW;
  END IF;
  IF op.command = 'create_direct' THEN
    PERFORM app.assert_direct_transaction(op.id);
  END IF;
  IF app.acts_as_schema_owner() AND op.command <> 'create_direct'
     AND (op.command <> 'accept_request' OR NEW.kind IS DISTINCT FROM 'luxchange_fee') THEN
    RETURN NEW;
  END IF;
  IF NEW.kind <> 'luxchange_fee' THEN
    RAISE EXCEPTION 'settlement category % is not enabled', NEW.kind
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'settlement_kind_not_enabled';
  END IF;
  SELECT * INTO STRICT f FROM app.fee_charge WHERE id = NEW.fee_charge_id;
  IF op.command = 'accept_request' THEN
    r := app.luxchange_request_accepted_write(op.id);
    SELECT o.command INTO fee_op FROM app.operation o WHERE o.id = f.operation_id;
    IF f.operation_id IS DISTINCT FROM r.operation_id OR f.payer_party_id IS DISTINCT FROM r.requester_party_id
       OR fee_op IS DISTINCT FROM 'send_request' THEN
      RAISE EXCEPTION 'acceptance settles only the Fee from the send of its accepted Request'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_settlement_origin';
    END IF;
  ELSIF op.command <> 'create_direct' OR f.operation_id <> NEW.operation_id THEN
    RAISE EXCEPTION 'the Fee is settled when its Request is accepted or its Direct confirmed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_settlement_origin';
  END IF;
  -- Reuse the payment lock shared with reversal before checking its state and outcomes.
  SELECT * INTO p FROM app.payment WHERE id = f.payment_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM app.fee_charge_reversal rev WHERE rev.fee_charge_id = f.id) THEN
    RAISE EXCEPTION 'a reversed Fee is not settled'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_fee_charge_reversed';
  END IF;
  IF op.command = 'accept_request' AND (p.state IS DISTINCT FROM 'approved'
      OR p.purpose IS DISTINCT FROM 'luxchange_fee'
      OR (p.payer_party_id, p.amount_minor, p.currency) IS DISTINCT FROM (f.payer_party_id, f.amount_minor, f.currency)) THEN
    RAISE EXCEPTION 'acceptance settles a Fee only against its matching approved payment'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_settlement_payment';
  END IF;
  IF NEW.amount_minor <> f.amount_minor OR NEW.currency <> f.currency THEN
    RAISE EXCEPTION 'the Fee is settled for its charged amount'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_settlement_fee_amount';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.booking_invariant_breaches()
 RETURNS TABLE(invariant text, second_home_id uuid, detail text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  WITH own AS (
    SELECT b.* FROM app.booking b JOIN app.operation o ON o.id = b.opened_by_operation
     WHERE b.channel = 'own_use' AND o.command = 'create_own_use_booking'
  ), occupied AS (
    SELECT b.id, count(o.id) AS nights FROM own b LEFT JOIN app.date_occupancy o ON o.booking_id = b.id GROUP BY b.id
  ), consumed AS (
    SELECT b.id, count(l.id) AS nights
      FROM own b LEFT JOIN app.use_right_ledger l
        ON l.operation_id = b.opened_by_operation AND l.movement = 'consume'
     GROUP BY b.id
  ), runs AS (
    SELECT o.second_home_id, o.stake_id,
           o.stay_date - (row_number() OVER (PARTITION BY o.stake_id ORDER BY o.stay_date))::integer AS island
      FROM app.date_occupancy o
     WHERE o.channel = 'own_use' AND o.released_at IS NULL AND o.stake_id IS NOT NULL
  ), leaf AS (
    SELECT t.* FROM app.booking_state_transition t
     WHERE NOT EXISTS (SELECT 1 FROM app.booking_state_transition n WHERE n.previous_transition_id = t.id)
  ), open_exception AS (
    SELECT e.booking_id, count(*) AS n FROM app.booking_exception e
     WHERE NOT EXISTS (SELECT 1 FROM app.booking_exception_resolution r WHERE r.exception_id = e.id)
     GROUP BY e.booking_id
  ), closing AS (
    SELECT t.* FROM app.booking_state_transition t WHERE t.to_state IN ('cancelled', 'no_show')
  )
  SELECT 'booking_occupancy_complete', b.second_home_id, b.id::text
    FROM own b JOIN occupied USING (id) WHERE occupied.nights <> b.checkout_date - b.checkin_date
  UNION ALL
  SELECT 'booking_consumption_complete', b.second_home_id, b.id::text
    FROM own b JOIN consumed USING (id)
   WHERE consumed.nights <> CASE WHEN b.stake_id IS NULL THEN 0 ELSE b.checkout_date - b.checkin_date END
  UNION ALL
  SELECT 'stay_length_maximum', r.second_home_id, r.stake_id::text || ':' || r.island::text
    FROM runs r GROUP BY r.second_home_id, r.stake_id, r.island HAVING count(*) > 14
  UNION ALL
  -- TECH-055 e projeção: estado = destino da única folha (ou `confirmed` sem transições); folha = `last_transition_id`.
  SELECT 'booking_state_projection', b.second_home_id, b.id::text
    FROM app.booking b
   WHERE (SELECT count(*) FROM leaf l WHERE l.booking_id = b.id) > 1
      OR b.last_transition_id IS DISTINCT FROM (SELECT l.id FROM leaf l WHERE l.booking_id = b.id LIMIT 1)
      OR b.state <> coalesce((SELECT l.to_state FROM leaf l WHERE l.booking_id = b.id LIMIT 1), 'confirmed')
  UNION ALL
  -- ADR-0027 §2: `in_exception` ⇔ exatamente uma exceção aberta.
  SELECT 'booking_exception_open', b.second_home_id, b.id::text
    FROM app.booking b LEFT JOIN open_exception x ON x.booking_id = b.id
   WHERE (b.state = 'in_exception') <> (coalesce(x.n, 0) = 1) OR coalesce(x.n, 0) > 1
  UNION ALL
  -- Fechamento: nenhuma ocupação ativa numa noite não iniciada no instante do cancelamento ou do no-show.
  SELECT 'booking_closure_occupancy', b.second_home_id, b.id::text
    FROM closing t JOIN app.booking b ON b.id = t.booking_id
   WHERE EXISTS (SELECT 1 FROM app.date_occupancy o
                   JOIN app.second_home_date d ON d.second_home_id = o.second_home_id AND d.stay_date = o.stay_date
                  WHERE o.booking_id = b.id AND o.released_at IS NULL AND t.recorded_at < d.checkin_at)
  UNION ALL
  -- W24 (REQ-070): toda reserva Luxplus com os efeitos completos da compra.
  SELECT 'REQ-070/luxplus', b.second_home_id, b.id::text || ': ' || x.detail
    FROM app.booking b CROSS JOIN LATERAL (SELECT app.luxplus_breach(b.opened_by_operation) AS detail) x
   WHERE b.channel = 'luxplus' AND x.detail IS NOT NULL
  UNION ALL
  -- W25 (D4, D5-a): oferta de locação com todas as noites do período; estado gravado = destino da única transição.
  SELECT 'rental_offer_nights', o.second_home_id, o.id::text
    FROM app.rental_offer o
   WHERE (SELECT count(*) FROM app.rental_offer_night n WHERE n.offer_id = o.id) <> o.checkout - o.checkin
  UNION ALL
  SELECT 'rental_offer_projection', o.second_home_id, o.id::text
    FROM app.rental_offer o LEFT JOIN app.rental_offer_transition t ON t.offer_id = o.id
   WHERE o.recorded_state <> coalesce(t.to_state, 'open') OR o.last_transition_id IS DISTINCT FROM t.id
  UNION ALL
  -- W25/E2 (D1, D2, D5-b; REQ-072): toda confirmação de locação com os efeitos completos e a apuração exata.
  SELECT 'W25/rental_confirmation', o.second_home_id, o.id::text || ': ' || x.detail
    FROM app.rental_offer o CROSS JOIN LATERAL (SELECT app.rental_breach(o.closed_by_operation) AS detail) x
   WHERE o.recorded_state = 'confirmed' AND x.detail IS NOT NULL
  UNION ALL
  -- Reserva aberta por `confirm_rental` sempre com a oferta confirmada pela mesma operação.
  SELECT 'W25/rental_booking_offer', b.second_home_id, b.id::text
    FROM app.booking b JOIN app.operation op ON op.id = b.opened_by_operation AND op.command = 'confirm_rental'
   WHERE NOT EXISTS (
     SELECT 1 FROM app.rental_offer o WHERE o.closed_by_operation = b.opened_by_operation AND o.recorded_state = 'confirmed')
$function$;

-- 6. Privilégios e leitura ----------------------------------------------------------------------------------------------

REVOKE ALL ON FUNCTION app.rental_contract_write(), app.booking_rental_transition_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.rental_offer_confirmed_write(uuid), app.rental_settlement_amounts(uuid),
  app.assert_rental_complete(uuid, boolean), app.rental_breach(uuid),
  app.assert_rental_settlement(app.settlement, app.operation) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rental_offer_confirmed_write(uuid), app.rental_settlement_amounts(uuid),
  app.assert_rental_complete(uuid, boolean), app.rental_breach(uuid),
  app.assert_rental_settlement(app.settlement, app.operation) TO luxtory_app;

-- Só o servidor lê e grava o contrato (nenhuma leitura de Titular nesta etapa; as telas são da E3).
ALTER TABLE app.rental_contract ENABLE ROW LEVEL SECURITY;
CREATE POLICY rental_contract_app_read ON app.rental_contract FOR SELECT TO luxtory_app USING (true);
CREATE POLICY rental_contract_app_insert ON app.rental_contract FOR INSERT TO luxtory_app WITH CHECK (true);
GRANT SELECT ON app.rental_contract TO luxtory_app;
GRANT INSERT (id, operation_id, offer_id, booking_id, second_home_id, channel, external_reference, authorization_ref,
              gross_amount_minor, channel_retained_amount_minor, currency) ON app.rental_contract TO luxtory_app;

-- migrate:down
-- Uma confirmação de locação, um contrato ou uma comissão no snapshot é evidência que o schema 77 não representa. O
-- bloqueio de DDL vem antes da consulta para a prova permanecer verdadeira até remover os objetos.
LOCK TABLE app.rental_contract, app.rental_offer, app.rental_offer_transition, app.economic_snapshot_parameter,
  app.booking, app.settlement IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.rental_contract)
     OR EXISTS (SELECT 1 FROM app.rental_offer WHERE recorded_state = 'confirmed')
     OR EXISTS (SELECT 1 FROM app.economic_snapshot_parameter WHERE parameter_key = 'rental_commission_rate')
     OR EXISTS (SELECT 1 FROM app.booking WHERE channel = 'rental_external')
     OR EXISTS (SELECT 1 FROM app.settlement WHERE kind IN ('rental', 'titular_net')) THEN
    RAISE EXCEPTION 'W25/E2 rollback would discard rental confirmation, contract or settlement provenance'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_confirmation_rollback';
  END IF;
END $$;

-- Definições da migration 77, literais.

CREATE OR REPLACE FUNCTION app.rental_offer_transition_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE op app.operation; o app.rental_offer; v_at timestamptz; v_reason text; v_kind text; v_evidence uuid;
BEGIN
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  -- TECH-053 classe 2.
  SELECT * INTO o FROM app.rental_offer WHERE id = NEW.offer_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a transition belongs to an existing rental offer'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'rental_offer_transition_offer_id_fkey';
  END IF;
  IF o.recorded_state <> 'open' THEN
    RAISE EXCEPTION 'a rental offer closes once, from open'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_rental_offer_closed';
  END IF;
  v_at := clock_timestamp();
  SELECT c.reason, c.evidence_kind, c.evidence_id INTO v_reason, v_kind, v_evidence
    FROM app.rental_offer_closure_reason(o.id) c;
  IF op.command = 'withdraw_rental_offer' THEN
    IF op.role <> 'titular' OR op.actor_user_id IS NULL OR op.acting_party_id IS DISTINCT FROM o.offerer_party_id THEN
      RAISE EXCEPTION 'only the offerer withdraws the rental offer'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_closing_binding';
    END IF;
    PERFORM app.lock_own_use_representation(op.actor_user_id, o.offerer_party_id, v_at);
  ELSIF op.command = 'authorize_rental' THEN
    -- A nova oferta só registra o fechamento já provado de uma oferta que ocupa a vaga (D5-a, prova 2).
    IF op.role <> 'titular' OR op.actor_user_id IS NULL OR op.second_home_id IS DISTINCT FROM o.second_home_id THEN
      RAISE EXCEPTION 'a new offer records only the proven closing of an offer of the same Second Home'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_closing_binding';
    END IF;
    IF v_reason IS NULL THEN
      RAISE EXCEPTION 'the rental offer is still effective'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_still_effective';
    END IF;
  ELSE
    RAISE EXCEPTION 'command % does not close a rental offer in this wave', op.command
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_closing_binding';
  END IF;
  IF v_reason IS NULL THEN
    NEW.to_state := 'withdrawn';
    NEW.reason := 'withdrawn';
    NEW.evidence_kind := 'actor';
    NEW.evidence_id := NULL;
  ELSE
    NEW.to_state := 'closed';
    NEW.reason := v_reason;
    NEW.evidence_kind := v_kind;
    NEW.evidence_id := v_evidence;
  END IF;
  NEW.from_state := 'open';
  NEW.created_at := v_at;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.rental_offer_closing_complete()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE o app.rental_offer; op app.operation;
BEGIN
  SELECT * INTO STRICT o FROM app.rental_offer WHERE id = NEW.offer_id;
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  IF o.recorded_state <> NEW.to_state OR o.last_transition_id <> NEW.id THEN
    RAISE EXCEPTION 'the rental offer state follows its closing'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_projection';
  END IF;
  IF EXISTS (SELECT 1 FROM app.date_custody c WHERE c.opened_by_operation = op.id OR c.closed_by_operation = op.id)
     OR EXISTS (SELECT 1 FROM app.date_occupancy x WHERE x.opened_by_operation = op.id OR x.released_by_operation = op.id)
     OR EXISTS (SELECT 1 FROM app.booking b WHERE b.opened_by_operation = op.id)
     OR EXISTS (SELECT 1 FROM app.booking_state_transition t WHERE t.operation_id = op.id)
     OR EXISTS (SELECT 1 FROM app.use_right_ledger l WHERE l.operation_id = op.id)
     OR EXISTS (SELECT 1 FROM app.credit_entry e WHERE e.operation_id = op.id)
     OR EXISTS (SELECT 1 FROM app.settlement s WHERE s.operation_id = op.id) THEN
    RAISE EXCEPTION 'offering or withdrawing never touches capacity, use right, credits or settlement'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_side_effect';
  END IF;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION app.booking_open()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_at timestamptz := clock_timestamp();
  op app.operation;
  h app.holding;
  r app.luxchange_request;
  v_nights integer;
  v_sealed integer;
  v_first_checkin timestamptz;
  v_night date;
BEGIN
  IF NEW.channel = 'luxchange_direct' THEN
    PERFORM app.assert_operation_in_transaction(NEW.opened_by_operation);
    PERFORM app.assert_direct_transaction(NEW.opened_by_operation);
    PERFORM app.assert_credits_active();
    PERFORM app.assert_payments_active();
    PERFORM app.assert_luxchange_exchange_active();
    SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.opened_by_operation;
    IF op.command <> 'create_direct' OR op.role <> 'titular' OR NEW.party_id IS NULL
       OR op.acting_party_id IS DISTINCT FROM NEW.party_id
       OR op.second_home_id IS DISTINCT FROM NEW.second_home_id
       OR NEW.state IS DISTINCT FROM 'confirmed' OR NEW.last_transition_id IS NOT NULL
       OR NEW.cancellation_class IS NOT NULL OR NEW.holding_id IS NOT NULL OR NEW.stake_id IS NOT NULL
       OR coalesce(NEW.checkout_date - NEW.checkin_date, 0) NOT BETWEEN 1 AND 366 THEN
      RAISE EXCEPTION 'only a Direct operation opens a confirmed booking for its acting party and home'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_booking';
    END IF;
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'Direct requires READ COMMITTED'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_isolation';
    END IF;
    PERFORM app.lock_own_use_representation(op.actor_user_id, NEW.party_id, v_at);
    PERFORM app.lock_direct_membership(NEW.party_id);
    FOR v_night IN SELECT NEW.checkin_date + n FROM generate_series(0, NEW.checkout_date - NEW.checkin_date - 1) n
    LOOP
      PERFORM app.lock_night(NEW.second_home_id, v_night, false);
    END LOOP;
    NEW.confirmed_at := app.assert_direct_snapshot_current(NEW);
    PERFORM app.lock_own_use_representation(op.actor_user_id, NEW.party_id, NEW.confirmed_at);
    RETURN NEW;
  END IF;
  -- W24 (REQ-070, TECH-053/054): reserva confirmada da party que age, noites travadas (classe 5) e revisão vigente
  -- no instante da confirmação. Sem Request (classe 1) e sem Créditos (classe 7).
  IF NEW.channel = 'luxplus' THEN
    PERFORM app.assert_operation_in_transaction(NEW.opened_by_operation);
    PERFORM app.assert_luxplus_transaction(NEW.opened_by_operation);
    PERFORM app.assert_payments_active();
    PERFORM app.assert_luxplus_active();
    SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.opened_by_operation;
    IF op.command <> 'buy_luxplus' OR op.role <> 'titular' OR NEW.party_id IS NULL
       OR op.acting_party_id IS DISTINCT FROM NEW.party_id
       OR op.second_home_id IS DISTINCT FROM NEW.second_home_id
       OR NEW.state IS DISTINCT FROM 'confirmed' OR NEW.last_transition_id IS NOT NULL
       OR NEW.cancellation_class IS NOT NULL OR NEW.holding_id IS NOT NULL OR NEW.stake_id IS NOT NULL
       OR coalesce(NEW.checkout_date - NEW.checkin_date, 0) NOT BETWEEN 1 AND 366 THEN
      RAISE EXCEPTION 'only a Luxplus operation opens a confirmed booking for its acting party and home'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_booking';
    END IF;
    PERFORM app.lock_own_use_representation(op.actor_user_id, NEW.party_id, v_at);
    PERFORM app.lock_luxplus_membership(NEW.party_id);
    FOR v_night IN SELECT NEW.checkin_date + n FROM generate_series(0, NEW.checkout_date - NEW.checkin_date - 1) n
    LOOP
      PERFORM app.lock_night(NEW.second_home_id, v_night, false);
    END LOOP;
    NEW.confirmed_at := app.assert_luxplus_snapshot_current(NEW);
    PERFORM app.lock_own_use_representation(op.actor_user_id, NEW.party_id, NEW.confirmed_at);
    RETURN NEW;
  END IF;
  IF NEW.channel = 'luxchange_request' THEN
    PERFORM app.assert_luxchange_exchange_active();
    r := app.luxchange_request_accepted_write(NEW.opened_by_operation);
    IF (NEW.second_home_id, NEW.checkin_date, NEW.checkout_date, NEW.party_id)
       IS DISTINCT FROM (r.second_home_id, r.checkin, r.checkout, r.requester_party_id) THEN
      RAISE EXCEPTION 'the destination booking matches the home, stay and requester of the accepted Request'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_booking_binding';
    END IF;
    IF NEW.state IS DISTINCT FROM 'confirmed' OR NEW.last_transition_id IS NOT NULL
       OR NEW.cancellation_class IS NOT NULL THEN
      RAISE EXCEPTION 'a booking opens confirmed without a lifecycle transition'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_opens_confirmed';
    END IF;
    NEW.confirmed_at := v_at;
    RETURN NEW;
  END IF;
  PERFORM app.assert_own_use_booking_active();
  IF NEW.channel <> 'own_use' THEN
    RAISE EXCEPTION 'only own use bookings are enabled in W12'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'booking_channel_not_enabled';
  END IF;
  IF NEW.state <> 'confirmed' THEN
    RAISE EXCEPTION 'a booking opens confirmed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_opens_confirmed';
  END IF;
  PERFORM app.assert_operation_in_transaction(NEW.opened_by_operation);
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.opened_by_operation;
  IF op.command <> 'create_own_use_booking' OR op.role <> 'titular' OR op.acting_party_id IS NULL
     OR op.second_home_id IS DISTINCT FROM NEW.second_home_id THEN
    RAISE EXCEPTION 'only create_own_use_booking opens an own use booking'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_operation_provenance';
  END IF;
  PERFORM app.lock_own_use_representation(op.actor_user_id, op.acting_party_id, v_at);
  SELECT * INTO h FROM app.holding WHERE id = NEW.holding_id;
  IF NOT FOUND OR h.party_id <> op.acting_party_id OR h.second_home_id <> NEW.second_home_id
     OR h.valid_from > v_at OR (h.valid_until IS NOT NULL AND h.valid_until <= v_at)
     OR NEW.stake_id IS DISTINCT FROM h.stake_id THEN
    RAISE EXCEPTION 'the booking holding is the current holding of the represented party'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'permission_representation';
  END IF;
  -- TECH-053 classe 4: reservas concorrentes da mesma Ação se serializam no banco (saldo e permanência), mesmo num
  -- caminho que pule a trava da aplicação. Reentrante: o command já a tomou.
  IF h.role = 'co_owner' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('app.stake:' || h.stake_id::text, 0));
  END IF;
  v_nights := NEW.checkout_date - NEW.checkin_date;
  IF v_nights < 1 THEN
    RAISE EXCEPTION 'a booking has at least one night'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stay_minimum_one_night';
  END IF;
  -- BR-111, TECH-045: no máximo 14 noites consecutivas no uso próprio do Co-Owner; o Owner não tem esse limite (REQ-035).
  IF h.role = 'co_owner' AND v_nights > 14 THEN
    RAISE EXCEPTION 'a Co-Owner stay never exceeds 14 consecutive nights'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stay_length_maximum';
  END IF;
  SELECT count(*), max(d.checkin_at) FILTER (WHERE d.stay_date = NEW.checkin_date)
    INTO v_sealed, v_first_checkin
    FROM app.second_home_date d
   WHERE d.second_home_id = NEW.second_home_id
     AND d.stay_date >= NEW.checkin_date AND d.stay_date < NEW.checkout_date;
  IF v_sealed <> v_nights THEN
    RAISE EXCEPTION 'every night of an own use booking is sealed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'custody_booking_night_sealed';
  END IF;
  -- TECH-043: noite futura = `now < checkin_at`, aqui no instante da validação.
  IF v_first_checkin <= v_at THEN
    RAISE EXCEPTION 'an own use booking starts at a future night'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'custody_booking_night_future';
  END IF;
  -- REQ-034, TECH-042: janela aberta para cada exercício e para o 29/02 das noites (período que cruza exercício ou
  -- categoria é validado noite a noite).
  IF h.role = 'co_owner' AND EXISTS (
       SELECT 1
         FROM (SELECT DISTINCT d.exercise_year, d.is_leap_day
                 FROM app.second_home_date d
                WHERE d.second_home_id = NEW.second_home_id
                  AND d.stay_date >= NEW.checkin_date AND d.stay_date < NEW.checkout_date) n
        WHERE NOT coalesce(
          app.use_window_opens_at(NEW.second_home_id, h.stake_id, n.exercise_year, n.is_leap_day) <= v_at, false)) THEN
    RAISE EXCEPTION 'the use window of the stake is not open'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'window_not_open';
  END IF;
  NEW.confirmed_at := v_at;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.date_occupancy_open()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_custody app.date_custody;
  b app.booking;
  r app.luxchange_request;
  v_app boolean := NOT app.acts_as_schema_owner();
BEGIN
  IF NEW.released_at IS NOT NULL OR NEW.release_reason IS NOT NULL OR NEW.released_by_operation IS NOT NULL THEN
    RAISE EXCEPTION 'an occupancy opens active'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'date_occupancy_opens_active';
  END IF;
  IF NEW.channel = 'luxchange_request' THEN
    r := app.luxchange_request_accepted_write(NEW.opened_by_operation);
    SELECT * INTO b FROM app.booking WHERE id = NEW.booking_id;
    IF NOT FOUND OR b.channel <> 'luxchange_request' OR b.state <> 'confirmed'
       OR b.opened_by_operation <> NEW.opened_by_operation OR b.second_home_id <> NEW.second_home_id
       OR NEW.stay_date < b.checkin_date OR NEW.stay_date >= b.checkout_date THEN
      RAISE EXCEPTION 'each destination occupancy belongs to the booking of this acceptance'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_occupancy_binding';
    END IF;
  ELSIF NEW.channel = 'luxchange_direct' THEN
    PERFORM app.assert_direct_transaction(NEW.opened_by_operation);
    SELECT * INTO b FROM app.booking WHERE id = NEW.booking_id;
    IF NOT FOUND OR b.channel <> NEW.channel OR b.state <> 'confirmed'
       OR b.opened_by_operation <> NEW.opened_by_operation OR b.second_home_id <> NEW.second_home_id
       OR NEW.stay_date < b.checkin_date OR NEW.stay_date >= b.checkout_date THEN
      RAISE EXCEPTION 'each Direct occupancy belongs to its booking and period'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_occupancies';
    END IF;
  ELSIF NEW.channel = 'luxplus' AND v_app THEN
    PERFORM app.assert_luxplus_transaction(NEW.opened_by_operation);
    SELECT * INTO b FROM app.booking WHERE id = NEW.booking_id;
    IF NOT FOUND OR b.channel <> NEW.channel OR b.state <> 'confirmed'
       OR b.opened_by_operation <> NEW.opened_by_operation OR b.second_home_id <> NEW.second_home_id
       OR NEW.stay_date < b.checkin_date OR NEW.stay_date >= b.checkout_date OR NEW.stake_id IS NOT NULL THEN
      RAISE EXCEPTION 'each Luxplus occupancy belongs to its booking and period'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_occupancies';
    END IF;
  ELSIF v_app THEN
    -- W12: a aplicação só grava a ocupação `own_use` da reserva da mesma operação, da mesma Ação e dentro do período.
    IF NEW.channel <> 'own_use' THEN
      PERFORM app.assert_inventory_transition_enabled();
    END IF;
    b := app.assert_own_use_write(NEW.opened_by_operation, NEW.second_home_id, NEW.stay_date);
    IF b.id <> NEW.booking_id OR b.stake_id IS DISTINCT FROM NEW.stake_id THEN
      RAISE EXCEPTION 'an own use occupancy belongs to the booking of the same operation and stake'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_occupancy_binding';
    END IF;
  END IF;
  PERFORM app.assert_operation_in_transaction(NEW.opened_by_operation);
  -- TECH-053: o command já travou a noite (classe 5); aqui só a custódia (classe 6), contra o fechamento concorrente.
  SELECT * INTO v_custody FROM app.date_custody WHERE id = NEW.custody_id FOR SHARE;
  IF NOT FOUND OR v_custody.closed_at IS NOT NULL
     OR v_custody.second_home_id <> NEW.second_home_id OR v_custody.stay_date <> NEW.stay_date THEN
    RAISE EXCEPTION 'an occupancy references the active custody of the same night'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'custody_occupancy_active';
  END IF;
  -- D4 (ADR-0026): `reserved_right` devolvido — aberto por outra operação — só recebe nova ocupação na wave que produzir
  -- validamente esse estado (W21/W22), com o teste da TECH-023.
  IF v_app AND v_custody.holder_kind = 'use_right'
     AND v_custody.opened_by_operation <> NEW.opened_by_operation THEN
    RAISE EXCEPTION 'own use over a returned reserved right is not enabled before its wave'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'custody_reserved_right_reuse';
  END IF;
  IF NEW.channel = 'luxchange_request'
     AND (v_custody.authorization_ref IS DISTINCT FROM 'request_destination:' || r.id
       OR NOT EXISTS (SELECT 1 FROM app.luxchange_request_night n WHERE n.request_id = r.id
                       AND n.second_home_id = NEW.second_home_id AND n.stay_date = NEW.stay_date
                       AND n.custody_id = v_custody.parent_custody_id)) THEN
    RAISE EXCEPTION 'a destination occupancy uses the successor of the requested custody'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_occupancy_custody';
  END IF;
  IF NEW.channel = 'luxchange_direct' AND NOT EXISTS (
    SELECT 1 FROM app.second_home_date d WHERE d.second_home_id = NEW.second_home_id
      AND d.stay_date = NEW.stay_date AND d.checkin_at > clock_timestamp()
  ) THEN
    RAISE EXCEPTION 'Direct occupies only future nights'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_future';
  END IF;
  IF NEW.channel = 'luxplus' AND v_app AND NOT EXISTS (
    SELECT 1 FROM app.second_home_date d WHERE d.second_home_id = NEW.second_home_id
      AND d.stay_date = NEW.stay_date AND d.checkin_at > clock_timestamp()
  ) THEN
    RAISE EXCEPTION 'Luxplus occupies only future nights'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_future';
  END IF;
  IF NOT app.occupancy_pair_valid(NEW, v_custody) THEN
    RAISE EXCEPTION 'occupancy and custody pair outside the TECH-023 matrix'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'custody_occupancy_matrix';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.date_occupancy_release()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE t app.booking_state_transition; v_command text; v_custody app.date_custody;
BEGIN
  IF OLD.released_at IS NOT NULL THEN
    RAISE EXCEPTION 'a released occupancy never changes'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'date_occupancy_released_once';
  END IF;
  SELECT command INTO v_command FROM app.operation WHERE id = NEW.released_by_operation;
  IF v_command = 'accept_request' OR NOT app.acts_as_schema_owner() THEN
    IF v_command = 'accept_request' THEN
      SELECT * INTO STRICT v_custody FROM app.date_custody WHERE id = OLD.custody_id;
      PERFORM app.luxchange_request_cession_ref(NEW.released_by_operation, v_custody);
      IF NEW.release_reason IS DISTINCT FROM 'ceded' OR OLD.channel <> 'own_use' OR OLD.stake_id IS NULL
         OR NOT EXISTS (SELECT 1 FROM app.booking_state_transition x
                         WHERE x.operation_id = NEW.released_by_operation AND x.booking_id = OLD.booking_id
                           AND x.kind = 'cession') THEN
        RAISE EXCEPTION 'only the occupancy of the ceded Co-Owner booking is released'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_cession_booking';
      END IF;
    ELSIF v_command = 'deposit_capacity' THEN
      -- W20 (ADR-0036 §3): a operação de depósito só libera com `ceded` a reserva Co-Owner que ela cedeu.
      PERFORM app.luxchange_deposit_release(NEW.released_by_operation, OLD, NEW.release_reason);
    ELSE
      IF OLD.channel <> 'own_use' THEN
        PERFORM app.assert_inventory_transition_enabled();
      END IF;
      SELECT * INTO t FROM app.own_use_lifecycle_write(NEW.released_by_operation, OLD.booking_id, OLD.stay_date);
      IF NEW.release_reason IS DISTINCT FROM app.booking_release_reason(t.kind) THEN
        RAISE EXCEPTION 'the release reason is the reason of the event of the operation'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_release_reason';
      END IF;
    END IF;
    IF NEW.released_at IS NOT NULL THEN
      NEW.released_at := clock_timestamp();
    END IF;
  END IF;
  IF (NEW.id, NEW.second_home_id, NEW.stay_date, NEW.booking_id, NEW.channel, NEW.custody_id, NEW.stake_id,
      NEW.opened_by_operation)
     IS DISTINCT FROM
     (OLD.id, OLD.second_home_id, OLD.stay_date, OLD.booking_id, OLD.channel, OLD.custody_id, OLD.stake_id,
      OLD.opened_by_operation)
     OR NEW.released_at IS NULL THEN
    RAISE EXCEPTION 'only the release of an active occupancy is recorded'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'date_occupancy_history_immutable';
  END IF;
  PERFORM app.assert_operation_in_transaction(NEW.released_by_operation);
  IF NEW.release_reason = 'ceded' AND NOT EXISTS (
       SELECT 1 FROM app.date_custody c
        WHERE c.id = OLD.custody_id AND c.holder_kind = 'use_right' AND c.basis = 'reserved_right'
          AND c.stake_id = OLD.stake_id) THEN
    RAISE EXCEPTION 'ceded only releases Co-Owner own use over a reserved right of the same stake'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'date_occupancy_ceded_reserved_right';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.booking_state_transition_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_at timestamptz;
  op app.operation;
  b app.booking;
  i record;
  e app.booking_exception;
  a app.booking_authorization;
  v_unstarted date[];
  v_class text;
  v_request app.luxchange_request;
  v_request_cession boolean;
BEGIN
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  SELECT * INTO b FROM app.booking WHERE id = NEW.booking_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a transition belongs to an existing booking'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'booking_state_transition_booking_id_fkey';
  END IF;
  IF b.channel = 'luxchange_request' AND NEW.kind <> 'advance' THEN
    RAISE EXCEPTION 'only advance is enabled for a Luxchange Request booking'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_booking_transition';
  END IF;
  v_request_cession := NEW.kind = 'cession' AND op.command = 'accept_request';
  IF NOT v_request_cession AND op.second_home_id IS NOT NULL AND op.second_home_id <> b.second_home_id THEN
    RAISE EXCEPTION 'the operation belongs to another Second Home'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_operation_provenance';
  END IF;
  -- Atores: a autoridade antes das travas da reserva (padrão W8, ADR-0021).
  IF NEW.kind = 'advance' THEN
    IF op.command <> 'advance_booking_states' OR op.role <> 'system' THEN
      RAISE EXCEPTION 'only advance_booking_states advances a booking'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_operation_provenance';
    END IF;
  ELSIF v_request_cession THEN
    -- The Request transition already took these booking and stake locks in TECH-053 order and checked both Memberships.
    v_request := app.luxchange_request_accepted_write(op.id);
    IF b.channel <> 'own_use' OR b.stake_id IS NULL
       OR (SELECT count(*) FROM app.luxchange_request_cession_nights(v_request.id) n
            WHERE n.booking_id = b.id AND n.holding_id = b.holding_id AND n.second_home_id = b.second_home_id
              AND n.stay_date >= b.checkin_date AND n.stay_date < b.checkout_date)
           <> b.checkout_date - b.checkin_date THEN
      RAISE EXCEPTION 'acceptance cedes only a whole Co-Owner booking recorded on the accepted Request'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_cession_booking';
    END IF;
  ELSIF NEW.kind = 'cession' THEN
    -- W20 (ADR-0036 §1): a cessão da reserva Co-Owner pelo depósito, com a K6 (não a K2).
    PERFORM app.assert_luxchange_deposit_active();
    IF op.command <> 'deposit_capacity' THEN
      RAISE EXCEPTION 'only deposit_capacity cedes a booking'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_operation_provenance';
    END IF;
  ELSE
    -- K2 (ADR-0027 §5): os seis commands; jobs fora.
    PERFORM app.assert_own_use_lifecycle_active();
    IF NEW.kind = 'cancellation' THEN
      IF op.command <> 'cancel_own_use_booking' THEN
        RAISE EXCEPTION 'only cancel_own_use_booking cancels on behalf of the Titular'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_operation_provenance';
      END IF;
    ELSIF op.command <> (CASE NEW.kind
        WHEN 'no_show' THEN 'declare_no_show'
        WHEN 'exception_opening' THEN 'open_exception'
        WHEN 'exception_resolution' THEN 'resolve_exception'
        ELSE (CASE WHEN b.stake_id IS NULL THEN 'resolve_exception' ELSE 'correct_use_right' END)
      END) THEN
      RAISE EXCEPTION 'the transition kind does not match the command of the operation'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_operation_provenance';
    ELSE
      PERFORM app.lock_own_use_admin_authority(op);
    END IF;
  END IF;
  IF NEW.kind IN ('cancellation', 'cession') AND NOT v_request_cession THEN
    PERFORM app.lock_own_use_titular(op, b, clock_timestamp());
  END IF;
  PERFORM app.lock_own_use_booking(b);
  -- Relê depois da trava (READ COMMITTED): a transição concorrente que venceu já está visível.
  SELECT * INTO STRICT b FROM app.booking WHERE id = NEW.booking_id;
  v_at := clock_timestamp();
  IF NEW.previous_transition_id IS DISTINCT FROM b.last_transition_id OR NEW.from_state <> b.state THEN
    RAISE EXCEPTION 'a transition starts from the current state of the booking'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_booking_transition_stale';
  END IF;
  -- TECH-055 (o CHECK repete a regra para quando os gatilhos forem contornados).
  IF NOT coalesce(CASE NEW.kind
       WHEN 'advance' THEN (NEW.from_state, NEW.to_state) IN (('confirmed', 'in_use'), ('in_use', 'completed'))
       WHEN 'cancellation' THEN NEW.from_state IN ('confirmed', 'in_use', 'in_exception') AND NEW.to_state = 'cancelled'
       WHEN 'no_show' THEN NEW.from_state IN ('confirmed', 'in_use') AND NEW.to_state = 'no_show'
       WHEN 'exception_opening' THEN NEW.from_state IN ('confirmed', 'in_use') AND NEW.to_state = 'in_exception'
       WHEN 'exception_resolution' THEN NEW.from_state = 'in_exception'
         AND NEW.to_state IN ('confirmed', 'completed', 'cancelled')
       WHEN 'invalidation' THEN NEW.from_state = 'in_exception' AND NEW.to_state = 'cancelled'
       WHEN 'cession' THEN NEW.from_state = 'confirmed' AND NEW.to_state = 'cancelled'
     END, false) THEN
    RAISE EXCEPTION 'transition outside TECH-055'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_booking_transition_pair';
  END IF;
  NEW.recorded_at := v_at;
  SELECT * INTO i FROM app.booking_period_instants(b.id);
  v_unstarted := app.booking_unstarted_nights(b.id, v_at);
  IF NEW.from_state = 'in_exception' THEN
    SELECT x.* INTO e FROM app.booking_exception x
     WHERE x.booking_id = b.id
       AND NOT EXISTS (SELECT 1 FROM app.booking_exception_resolution r WHERE r.exception_id = x.id);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'a booking in exception has one open exception'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_exception_open';
    END IF;
  END IF;

  IF v_request_cession THEN
    IF cardinality(v_unstarted) <> b.checkout_date - b.checkin_date OR NEW.cancellation_class IS NOT NULL THEN
      RAISE EXCEPTION 'acceptance cedes a whole future booking without cancellation terms'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_cession_booking';
    END IF;
    NEW.first_affected_date := v_unstarted[1];
    RETURN NEW;
  END IF;

  IF NEW.kind = 'cession' THEN
    -- W20 (ADR-0036 §1–§3; REQ-060, TECH-023, TECH-043): só reserva Co-Owner, inteira e ainda não iniciada, com 14 dias
    -- de antecedência do 1º check-in, Membership elegível e todas as noites no snapshot da operação. Sem classe de
    -- cancelamento nem base: a cessão não é cancelamento convencional.
    IF b.stake_id IS NULL THEN
      RAISE EXCEPTION 'an Owner booking is cancelled before its capacity is deposited'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'custody_deposit_owner_booking';
    END IF;
    IF cardinality(v_unstarted) <> b.checkout_date - b.checkin_date THEN
      RAISE EXCEPTION 'a booking is ceded whole, before its first night'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'custody_deposit_whole_booking';
    END IF;
    IF NOT app.luxchange_deposit_notice_met(i.first_checkin_at, v_at) THEN
      RAISE EXCEPTION 'a capacity is deposited at least 14 days before its first check-in'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'deposit_min_notice';
    END IF;
    PERFORM app.assert_credit_membership(op.acting_party_id);
    IF EXISTS (SELECT 1 FROM unnest(v_unstarted) AS n(stay_date)
                WHERE NOT EXISTS (SELECT 1 FROM app.economic_snapshot_night s
                                   WHERE s.operation_id = op.id AND s.second_home_id = b.second_home_id
                                     AND s.stay_date = n.stay_date)) THEN
      RAISE EXCEPTION 'every ceded night is priced in the snapshot of its operation'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_deposit_snapshot';
    END IF;
    IF NEW.cancellation_class IS NOT NULL THEN
      RAISE EXCEPTION 'a cession carries no cancellation class'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_state_transition_class_shape';
    END IF;
    NEW.first_affected_date := v_unstarted[1];
    RETURN NEW;
  END IF;

  IF NEW.kind = 'advance' THEN
    -- TECH-055 pelo instante: em uso a partir do 1º check-in; concluída a partir do check-out.
    IF (NEW.to_state = 'in_use' AND v_at < i.first_checkin_at)
       OR (NEW.to_state = 'completed' AND v_at < i.checkout_at) THEN
      RAISE EXCEPTION 'the booking period has not reached this state yet'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_booking_advance_early';
    END IF;
    IF NEW.cancellation_class IS NOT NULL OR NEW.first_affected_date IS NOT NULL THEN
      RAISE EXCEPTION 'an advance carries no cancellation terms'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_state_transition_class_shape';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.kind = 'exception_opening' THEN
    IF v_at >= i.checkout_at THEN
      RAISE EXCEPTION 'an exception opens only before the check-out'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_booking_exception_after_checkout';
    END IF;
    IF NEW.cancellation_class IS NOT NULL OR NEW.first_affected_date IS NOT NULL THEN
      RAISE EXCEPTION 'an exception opening carries no cancellation terms'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_state_transition_class_shape';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.kind = 'exception_resolution' AND NEW.to_state IN ('confirmed', 'completed') THEN
    -- Resolução sem efeito econômico: `confirmed` só antes do check-out, `completed` só a partir dele (REQ-084).
    IF (NEW.to_state = 'confirmed' AND v_at >= i.checkout_at)
       OR (NEW.to_state = 'completed' AND v_at < i.checkout_at) THEN
      RAISE EXCEPTION 'the resolution follows the booking period'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_booking_resolution_period';
    END IF;
    IF NEW.cancellation_class IS NOT NULL OR NEW.first_affected_date IS NOT NULL THEN
      RAISE EXCEPTION 'a resolution without cancellation carries no cancellation terms'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_state_transition_class_shape';
    END IF;
    RETURN NEW;
  END IF;

  -- Daqui em diante, eventos que liberam noites: `cancelled` ou `no_show`.
  IF NEW.kind = 'no_show' THEN
    IF NOT app.booking_no_show_window_open(i.first_checkin_at, i.checkout_at, v_at) THEN
      RAISE EXCEPTION 'a no-show is declared only between the first check-in and the check-out'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_booking_no_show_window';
    END IF;
  ELSIF cardinality(v_unstarted) = 0 THEN
    RAISE EXCEPTION 'a cancellation needs at least one night not started'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_booking_no_unstarted_night';
  END IF;
  -- REQ-080, TECH-043: classe no instante, só no Co-Owner e só no cancelamento (Titular ou P-A).
  IF b.stake_id IS NOT NULL AND NEW.kind IN ('cancellation', 'exception_resolution') THEN
    v_class := CASE WHEN app.own_use_cancellation_timely(i.first_checkin_at, v_at) THEN 'timely' ELSE 'late' END;
  END IF;
  IF NEW.kind = 'exception_resolution' AND e.exception_type <> 'operational' THEN
    RAISE EXCEPTION 'an unauthorized booking inquiry is cancelled only by invalidation'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_booking_inquiry_resolution';
  END IF;
  IF NEW.kind = 'invalidation' AND e.exception_type <> 'unauthorized_booking' THEN
    RAISE EXCEPTION 'only an unauthorized booking inquiry is invalidated'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_booking_inquiry_resolution';
  END IF;

  IF NEW.kind = 'cancellation' THEN
    -- REQ-084: na apuração, o Co-Owner só cancela tempestivamente (tardio suspenso); o Owner, a qualquer tempo.
    IF NEW.from_state = 'in_exception' AND e.exception_type = 'unauthorized_booking' AND v_class = 'late' THEN
      RAISE EXCEPTION 'a late Co-Owner cancellation is suspended during an unauthorized booking inquiry'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_booking_late_during_inquiry';
    END IF;
    -- D7: termos esperados da prévia = termos calculados no instante, ou nada acontece.
    IF NEW.cancellation_class IS DISTINCT FROM v_class OR NEW.first_affected_date IS DISTINCT FROM v_unstarted[1] THEN
      RAISE EXCEPTION 'the cancellation terms changed since the preview'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'cancellation_terms_changed';
    END IF;
    RETURN NEW;
  END IF;

  -- Atos Admin com efeito econômico: o uso da autorização independente da mesma operação (TECH-051, ADR-0027 §3).
  SELECT * INTO a FROM app.booking_authorization_of_operation(NEW.operation_id, b.id);
  IF a.id IS NULL OR a.purpose <> (CASE NEW.kind WHEN 'no_show' THEN 'no_show'
       WHEN 'exception_resolution' THEN 'exception_cancellation' ELSE 'invalidation' END) THEN
    RAISE EXCEPTION 'this act requires the independent authorization of the same operation'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'permission_authorization_missing';
  END IF;
  IF (a.exception_id IS NOT NULL AND a.exception_id IS DISTINCT FROM e.id)
     OR NOT (v_unstarted <@ a.scope_dates)
     OR a.expected_cancellation_class IS DISTINCT FROM v_class THEN
    RAISE EXCEPTION 'the act is outside the scope of the authorization'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'permission_authorization_scope';
  END IF;
  NEW.cancellation_class := v_class;
  NEW.first_affected_date := v_unstarted[1];
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.assert_booking_closure_complete(p_transition uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  t app.booking_state_transition;
  b app.booking;
  v_affected date[];
  v_n integer;
  v_reason text;
  v_spe_pool boolean;
BEGIN
  SELECT * INTO STRICT t FROM app.booking_state_transition WHERE id = p_transition;
  IF t.kind = 'cession' THEN
    IF EXISTS (SELECT 1 FROM app.operation WHERE id = t.operation_id AND command = 'accept_request') THEN
      -- This cession is bound to the accepted transition, whose deferred check covers all ceded bookings once.
      RETURN;
    END IF;
    -- W20 (ADR-0036 §6): a cessão é conferida com o depósito inteiro da operação, não como cancelamento.
    PERFORM app.assert_luxchange_deposit_complete(t.operation_id);
    RETURN;
  END IF;
  SELECT * INTO STRICT b FROM app.booking WHERE id = t.booking_id;
  v_affected := app.booking_unstarted_nights(b.id, t.recorded_at);
  v_n := cardinality(v_affected);
  v_reason := app.booking_release_reason(t.kind);
  IF (SELECT count(*) FROM app.date_occupancy o
       WHERE o.booking_id = b.id AND o.released_by_operation = t.operation_id AND o.release_reason = v_reason
         AND o.stay_date = ANY (v_affected)) <> v_n
     OR EXISTS (SELECT 1 FROM app.date_occupancy o
                 WHERE o.released_by_operation = t.operation_id
                   AND (o.booking_id <> b.id OR o.release_reason <> v_reason OR NOT (o.stay_date = ANY (v_affected)))) THEN
    RAISE EXCEPTION 'every night not started is released by the event, and only those'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_closure_occupancy';
  END IF;
  IF b.stake_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM app.use_right_ledger l WHERE l.operation_id = t.operation_id)
       OR EXISTS (SELECT 1 FROM app.date_custody c WHERE c.opened_by_operation = t.operation_id)
       OR EXISTS (SELECT 1 FROM app.date_custody c WHERE c.closed_by_operation = t.operation_id) THEN
      RAISE EXCEPTION 'an Owner booking moves neither custody nor use right'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_owner_effects';
    END IF;
    RETURN;
  END IF;
  v_spe_pool := t.kind = 'invalidation' OR t.cancellation_class = 'timely';
  IF (SELECT count(*) FROM app.date_custody p JOIN app.date_custody n ON n.parent_custody_id = p.id
       WHERE p.closed_by_operation = t.operation_id AND n.opened_by_operation = t.operation_id
         AND p.second_home_id = b.second_home_id AND p.stay_date = ANY (v_affected)
         AND p.opened_by_operation = b.opened_by_operation AND p.holder_kind = 'use_right'
         AND p.basis = 'reserved_right' AND p.stake_id = b.stake_id
         AND CASE WHEN v_spe_pool THEN n.holder_kind = 'spe_pool'
                  ELSE n.holder_kind = 'use_right' AND n.basis = 'forfeited_right' AND n.stake_id = b.stake_id END) <> v_n
     OR (SELECT count(*) FROM app.date_custody c WHERE c.closed_by_operation = t.operation_id) <> v_n
     OR (SELECT count(*) FROM app.date_custody c WHERE c.opened_by_operation = t.operation_id) <> v_n THEN
    RAISE EXCEPTION 'every night not started moves its reserved right as the event requires'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_closure_custody';
  END IF;
  IF (SELECT count(*) FROM app.use_right_ledger l JOIN app.use_right_ledger c ON c.id = l.refers_to_id
       WHERE l.operation_id = t.operation_id AND c.operation_id = b.opened_by_operation AND c.movement = 'consume'
         AND c.stay_date = ANY (v_affected)
         AND l.movement = CASE WHEN t.kind = 'invalidation' THEN 'correction' ELSE 'restore' END)
        <> (CASE WHEN v_spe_pool THEN v_n ELSE 0 END)
     OR (SELECT count(*) FROM app.use_right_ledger l WHERE l.operation_id = t.operation_id)
        <> (CASE WHEN v_spe_pool THEN v_n ELSE 0 END) THEN
    RAISE EXCEPTION 'each night returned to the SPE reverses its consumption once; a forfeited night keeps it'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_closure_use_right';
  END IF;
END $function$;

CREATE OR REPLACE FUNCTION app.assert_booking_complete(p_booking uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE b app.booking; v_nights integer; v_longest integer;
BEGIN
  SELECT * INTO STRICT b FROM app.booking WHERE id = p_booking;
  v_nights := b.checkout_date - b.checkin_date;
  IF b.channel = 'luxchange_direct' THEN
    PERFORM app.assert_direct_occupancies(b, true);
    RETURN;
  END IF;
  IF b.channel = 'luxplus' THEN
    PERFORM app.assert_luxplus_occupancies(b, true);
    RETURN;
  END IF;
  IF b.channel = 'luxchange_request' THEN
    PERFORM app.assert_luxchange_request_destination_complete(b.id, true);
    RETURN;
  END IF;
  IF (SELECT count(*) FROM app.date_occupancy o
       WHERE o.booking_id = b.id AND o.channel = 'own_use' AND o.opened_by_operation = b.opened_by_operation
         AND o.stay_date >= b.checkin_date AND o.stay_date < b.checkout_date) <> v_nights
     OR EXISTS (SELECT 1 FROM app.date_occupancy o
                 WHERE o.booking_id = b.id
                   AND (o.channel <> 'own_use' OR o.opened_by_operation <> b.opened_by_operation
                        OR o.stay_date < b.checkin_date OR o.stay_date >= b.checkout_date)) THEN
    RAISE EXCEPTION 'every night of a booking has exactly one occupancy of it'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_occupancy_complete';
  END IF;
  IF b.stake_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM app.use_right_ledger l WHERE l.operation_id = b.opened_by_operation)
       OR EXISTS (SELECT 1 FROM app.date_custody c WHERE c.opened_by_operation = b.opened_by_operation)
       OR EXISTS (SELECT 1 FROM app.date_custody c WHERE c.closed_by_operation = b.opened_by_operation) THEN
      RAISE EXCEPTION 'an Owner booking moves neither custody nor use right'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_owner_effects';
    END IF;
    RETURN;
  END IF;
  IF (SELECT count(*) FROM app.use_right_ledger l WHERE l.operation_id = b.opened_by_operation) <> v_nights
     OR (SELECT count(*) FROM app.use_right_ledger l
          WHERE l.operation_id = b.opened_by_operation AND l.movement = 'consume' AND l.stake_id = b.stake_id
            AND l.stay_date >= b.checkin_date AND l.stay_date < b.checkout_date) <> v_nights
     OR (SELECT count(*) FROM app.date_custody c WHERE c.opened_by_operation = b.opened_by_operation) <> v_nights
     OR (SELECT count(*) FROM app.date_custody c
          WHERE c.opened_by_operation = b.opened_by_operation AND c.holder_kind = 'use_right'
            AND c.basis = 'reserved_right' AND c.stake_id = b.stake_id
            AND c.stay_date >= b.checkin_date AND c.stay_date < b.checkout_date) <> v_nights
     OR (SELECT count(*) FROM app.date_custody c WHERE c.closed_by_operation = b.opened_by_operation) <> v_nights THEN
    RAISE EXCEPTION 'every night of a Co-Owner booking has its reserved right and one consumption'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_consumption_complete';
  END IF;
  WITH n AS (
    SELECT o.stay_date FROM app.date_occupancy o
     WHERE o.second_home_id = b.second_home_id AND o.stake_id = b.stake_id AND o.channel = 'own_use'
       AND o.released_at IS NULL
       AND o.stay_date >= b.checkin_date - 15 AND o.stay_date < b.checkout_date + 15
  ), g AS (
    SELECT n.stay_date, n.stay_date - (row_number() OVER (ORDER BY n.stay_date))::integer AS island FROM n
  )
  SELECT max(s.nights) INTO v_longest
    FROM (SELECT count(*) AS nights FROM g GROUP BY g.island
           HAVING bool_or(g.stay_date >= b.checkin_date AND g.stay_date < b.checkout_date)) s;
  -- BR-111, TECH-045.
  IF v_longest > 14 THEN
    RAISE EXCEPTION 'consecutive or adjacent Co-Owner bookings form one stay of at most 14 nights'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stay_length_maximum';
  END IF;
END $function$;

CREATE OR REPLACE FUNCTION app.luxchange_request_transition_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  op app.operation;
  r app.luxchange_request;
  v_at timestamptz;
  v_reason text;
  v_kind text;
  v_evidence uuid;
  v_resolved_at timestamptz;
  v_night record;
  v_id uuid;
  v_winner uuid;
  v_cession uuid;
  v_direct_occupancy uuid;
BEGIN
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  -- TECH-053 classe 1.
  SELECT * INTO r FROM app.luxchange_request WHERE id = NEW.request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a transition belongs to an existing Request'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'luxchange_request_transition_request_id_fkey';
  END IF;
  IF r.state <> 'pending' THEN
    RAISE EXCEPTION 'a Request closes once, from pending'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_luxchange_request_closed';
  END IF;
  -- Only the winning transition is selected by this input. State, actor, clock and evidence come from the database.
  IF op.command = 'accept_request' AND NEW.reason = 'accepted' THEN
    -- A fixed transaction snapshot could miss a sender that committed while class 5 was blocked.
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'acceptance requires READ COMMITTED to see requests committed before the night locks'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_accept_isolation';
    END IF;
    IF op.role <> 'titular' OR op.actor_user_id IS NULL OR op.acting_party_id IS DISTINCT FROM r.holder_party_id
       OR (op.second_home_id IS NOT NULL AND op.second_home_id <> r.second_home_id) THEN
      RAISE EXCEPTION 'only the holder accepts this Request'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_binding';
    END IF;
    IF NOT app.economic_snapshot_in_current_transaction(op.id) THEN
      RAISE EXCEPTION 'acceptance belongs to the transaction of its snapshot'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_accept_transaction';
    END IF;
    SELECT resolved_at INTO STRICT v_resolved_at FROM app.economic_snapshot WHERE operation_id = op.id;

    PERFORM app.assert_credits_active();
    PERFORM app.assert_payments_active();
    PERFORM app.assert_luxchange_exchange_active();
    IF r.complement_credits > 0 THEN
      PERFORM app.assert_luxchange_deposit_active();
    END IF;
    PERFORM app.lock_own_use_representation(op.actor_user_id, r.holder_party_id, clock_timestamp());

    -- TECH-053: ordered and reentrant when the caller already holds these locks.
    PERFORM app.assert_credit_membership(least(r.holder_party_id, r.requester_party_id));
    PERFORM app.assert_credit_membership(greatest(r.holder_party_id, r.requester_party_id));
    FOR v_id IN
      SELECT DISTINCT h.stake_id FROM app.holding h WHERE h.stake_id IS NOT NULL AND h.id IN (
        SELECT r.holder_holding_id
        UNION ALL
        SELECT u.holding_id FROM app.luxchange_request_complement_unit u WHERE u.request_id = r.id
      ) ORDER BY h.stake_id
    LOOP
      PERFORM pg_advisory_xact_lock(hashtextextended('app.stake:' || v_id::text, 0));
    END LOOP;
    FOR v_night IN
      SELECT n.second_home_id, n.stay_date FROM app.luxchange_request_night n WHERE n.request_id = r.id
      UNION
      SELECT n.second_home_id, n.stay_date FROM app.luxchange_request_complement_night n WHERE n.request_id = r.id
      ORDER BY 1, 2
    LOOP
      PERFORM app.lock_night(v_night.second_home_id, v_night.stay_date, false);
    END LOOP;
    FOR v_id IN
      SELECT n.booking_id FROM app.luxchange_request_night n WHERE n.request_id = r.id AND n.booking_id IS NOT NULL
      UNION
      SELECT u.booking_id FROM app.luxchange_request_complement_unit u
       WHERE u.request_id = r.id AND u.booking_id IS NOT NULL
      ORDER BY 1
    LOOP
      PERFORM app.lock_booking(v_id, false);
    END LOOP;

    v_at := clock_timestamp();
    PERFORM app.lock_own_use_representation(op.actor_user_id, r.holder_party_id, v_at);
    IF EXISTS (SELECT 1 FROM app.party_delegation d
                WHERE d.user_id = op.actor_user_id AND d.party_id = r.requester_party_id AND d.state = 'active'
                  AND d.valid_from <= v_at AND (d.valid_until IS NULL OR v_at < d.valid_until)) THEN
      RAISE EXCEPTION 'the acting user also represents the requester'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_self_dealing';
    END IF;
    IF v_resolved_at < r.sent_at OR v_resolved_at >= r.expires_at OR v_at >= r.expires_at THEN
      RAISE EXCEPTION 'the Request is accepted before its deadline'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_accept_deadline';
    END IF;
    IF (app.luxchange_request_closure_reason(r.id)).reason IS NOT NULL
       OR NOT EXISTS (SELECT 1 FROM app.holding h WHERE h.party_id = r.requester_party_id
                       AND h.valid_from <= v_at AND (h.valid_until IS NULL OR v_at < h.valid_until))
       OR EXISTS (SELECT 1 FROM app.luxchange_request_night n
                   WHERE n.request_id = r.id
                     AND app.luxchange_complement_effective(n.second_home_id, n.stay_date) IS NOT NULL)
       OR EXISTS (SELECT 1 FROM app.luxchange_request_complement_unit u
                   WHERE u.request_id = r.id AND u.state <> 'active')
       OR EXISTS (SELECT 1 FROM app.luxchange_request_complement_night n
                   JOIN app.second_home_date d USING (second_home_id, stay_date)
                   WHERE n.request_id = r.id AND (n.state <> 'active'
                       OR NOT app.luxchange_deposit_notice_met(d.checkin_at, v_resolved_at))) THEN
      RAISE EXCEPTION 'the Request and its committed capacity must still be eligible'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_accept_ineligible';
    END IF;
    NEW.from_state := 'pending';
    NEW.to_state := 'accepted';
    NEW.reason := 'accepted';
    NEW.evidence_kind := 'actor';
    NEW.evidence_id := NULL;
    NEW.created_at := v_at;
    RETURN NEW;
  END IF;

  v_at := clock_timestamp();
  SELECT c.reason, c.evidence_kind, c.evidence_id INTO v_reason, v_kind, v_evidence
    FROM app.luxchange_request_closure_reason(r.id) c;
  IF op.command IN ('withdraw_request', 'send_request') THEN
    IF op.role <> 'titular' OR op.actor_user_id IS NULL OR op.acting_party_id IS DISTINCT FROM r.requester_party_id THEN
      RAISE EXCEPTION 'only the requester closes the Request with this command'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_binding';
    END IF;
    PERFORM app.lock_own_use_representation(op.actor_user_id, r.requester_party_id, v_at);
  ELSIF op.command = 'reject_request' THEN
    IF op.role <> 'titular' OR op.actor_user_id IS NULL OR op.acting_party_id IS DISTINCT FROM r.holder_party_id
       OR (op.second_home_id IS NOT NULL AND op.second_home_id <> r.second_home_id) THEN
      RAISE EXCEPTION 'only the holder declines this Request'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_binding';
    END IF;
    PERFORM app.lock_own_use_representation(op.actor_user_id, r.holder_party_id, v_at);
    v_at := clock_timestamp();
    PERFORM app.lock_own_use_representation(op.actor_user_id, r.holder_party_id, v_at);
    NEW.from_state := 'pending';
    NEW.to_state := CASE WHEN v_at >= r.expires_at THEN 'expired' ELSE 'declined' END;
    NEW.reason := NEW.to_state;
    NEW.evidence_kind := CASE WHEN NEW.to_state = 'expired' THEN 'clock' ELSE 'actor' END;
    NEW.evidence_id := NULL;
    NEW.created_at := v_at;
    RETURN NEW;
  ELSIF op.command = 'accept_request' THEN
    SELECT t.request_id INTO v_winner FROM app.luxchange_request_transition t
     WHERE t.operation_id = op.id AND t.to_state = 'accepted';
    IF v_winner IS NULL OR NOT app.economic_snapshot_in_current_transaction(op.id) THEN
      RAISE EXCEPTION 'a competing closure belongs to the current acceptance'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_binding';
    END IF;
    -- Match by night. A competing Request may already have lost the original custody of that night.
    WITH ceded AS (
      SELECT n.custody_id, n.second_home_id, n.stay_date, 'request_destination:' || v_winner AS authorization_ref
        FROM app.luxchange_request_night n WHERE n.request_id = v_winner
      UNION ALL
      SELECT n.custody_id, n.second_home_id, n.stay_date, 'request_complement:' || v_winner
        FROM app.luxchange_request_complement_night n WHERE n.request_id = v_winner
    ), competing AS (
      SELECT n.second_home_id, n.stay_date FROM app.luxchange_request_night n WHERE n.request_id = r.id
      UNION
      SELECT n.second_home_id, n.stay_date FROM app.luxchange_request_complement_night n
       WHERE n.request_id = r.id AND n.state = 'active'
    )
    SELECT parent.id INTO v_cession
      FROM ceded d JOIN competing n USING (second_home_id, stay_date)
      JOIN app.date_custody parent ON parent.id = d.custody_id AND parent.closed_by_operation = op.id
      JOIN app.date_custody successor ON successor.parent_custody_id = parent.id
       AND successor.opened_by_operation = op.id AND successor.inventory_origin = 'luxchange_cession'
       AND successor.authorization_ref = d.authorization_ref
     ORDER BY d.second_home_id, d.stay_date, parent.id LIMIT 1;
    IF v_cession IS NULL THEN
      RAISE EXCEPTION 'a competing Request overlaps a proven cession of the winning Request'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_competing_cession';
    END IF;
    -- Preserve independent evidence from W21, including expiration and loss of Membership before this acceptance.
    -- When W21 sees an effect of the winning Request, use the parent custody as the evidence (ADR-0037 §14.3).
    IF v_reason IS NULL
       OR (v_kind = 'custody' AND EXISTS (SELECT 1 FROM app.date_custody c
                 WHERE c.id = v_evidence AND c.closed_by_operation = op.id))
       OR (v_kind = 'booking_transition' AND EXISTS (SELECT 1 FROM app.booking_state_transition t
                 WHERE t.id = v_evidence AND t.operation_id = op.id))
       OR (v_kind = 'occupancy' AND EXISTS (SELECT 1 FROM app.date_occupancy o
                 WHERE o.id = v_evidence AND o.opened_by_operation = op.id))
       OR (v_kind = 'complement_night' AND EXISTS (SELECT 1 FROM app.luxchange_request_complement_unit u
                 WHERE u.id = v_evidence AND u.request_id = v_winner)) THEN
      v_reason := 'capacity_unavailable';
      v_kind := 'custody';
      v_evidence := v_cession;
    END IF;
  ELSIF op.command = 'create_direct' THEN
    PERFORM app.assert_direct_transaction(op.id);
    SELECT o.id INTO v_direct_occupancy
      FROM app.date_occupancy o
      JOIN app.booking b ON b.id = o.booking_id AND b.opened_by_operation = op.id
      JOIN (
        SELECT n.second_home_id, n.stay_date FROM app.luxchange_request_night n WHERE n.request_id = r.id
        UNION
        SELECT n.second_home_id, n.stay_date FROM app.luxchange_request_complement_night n
         WHERE n.request_id = r.id AND n.state = 'active'
      ) n ON n.second_home_id = o.second_home_id AND n.stay_date = o.stay_date
      WHERE o.channel = 'luxchange_direct' AND o.opened_by_operation = op.id AND o.released_at IS NULL
      ORDER BY o.second_home_id, o.stay_date LIMIT 1;
    IF v_direct_occupancy IS NULL THEN
      RAISE EXCEPTION 'Direct can close only a Request that overlaps its occupancy'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_competing_requests';
    END IF;
    IF v_reason IS NULL OR (v_reason = 'capacity_unavailable' AND v_kind = 'custody') THEN
      v_reason := 'capacity_unavailable';
      v_kind := 'occupancy';
      v_evidence := v_direct_occupancy;
    END IF;
  ELSIF op.command IN ('expire_requests', 'close_ineligible_request') THEN
    IF op.role <> 'system' THEN
      RAISE EXCEPTION 'expiration and ineligibility closings are system commands'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_binding';
    END IF;
  ELSE
    RAISE EXCEPTION 'command % does not close a pending Request in this wave', op.command
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_binding';
  END IF;
  IF op.command = 'withdraw_request' AND v_reason IS DISTINCT FROM 'expired' THEN
    NEW.to_state := 'cancelled_pre_accept';
    NEW.reason := 'withdrawn';
    NEW.evidence_kind := 'actor';
    NEW.evidence_id := NULL;
  ELSE
    IF v_reason IS NULL THEN
      RAISE EXCEPTION 'the Request can still be accepted'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_still_acceptable';
    END IF;
    IF (op.command = 'expire_requests' AND v_reason <> 'expired')
       OR (op.command = 'close_ineligible_request' AND v_reason = 'expired') THEN
      RAISE EXCEPTION 'the closing command does not match the proven reason %', v_reason
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_reason';
    END IF;
    NEW.to_state := CASE WHEN v_reason = 'expired' THEN 'expired' ELSE 'cancelled_pre_accept' END;
    NEW.reason := v_reason;
    NEW.evidence_kind := v_kind;
    NEW.evidence_id := v_evidence;
  END IF;
  NEW.from_state := 'pending';
  NEW.created_at := v_at;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.credit_entry_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  op app.operation;
  lot app.credit_lot;
  parent app.credit_entry;
  r app.luxchange_request;
  v_now timestamptz;
  v_valid boolean;
  v_left numeric;
BEGIN
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  -- ADR-0037 §10: a K4 abre só movimento novo; liberação e expiração de obrigação existente nunca dependem de chave.
  IF NEW.movement NOT IN ('release', 'expire') THEN
    PERFORM app.assert_credits_active();
  END IF;
  -- K7 is required for new exchange effects; release of an existing guarantee is independent of it.
  IF op.command IN ('send_request', 'accept_request', 'create_direct') AND NEW.movement <> 'release' THEN
    PERFORM app.assert_luxchange_exchange_active();
  END IF;
  IF op.command = 'create_direct' THEN
    PERFORM app.assert_direct_transaction(op.id);
    IF NEW.movement = 'consume' AND NEW.from_bucket = 'available' THEN
      PERFORM app.lock_direct_lots(op.id);
      IF EXISTS (SELECT 1 FROM app.credit_entry e WHERE e.operation_id = op.id AND e.movement = 'release') THEN
        RAISE EXCEPTION 'Direct consumes before releasing any guarantees'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_credit_order';
      END IF;
    END IF;
  END IF;
  SELECT * INTO lot FROM app.credit_lot WHERE id = NEW.lot_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'credit movement on an unknown lot'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'credit_entry_lot_id_fkey';
  END IF;
  v_now := clock_timestamp();
  v_valid := v_now < lot.expires_at;
  NEW.command := op.command;
  NEW.created_at := v_now;
  IF NEW.parent_entry_id IS NOT NULL THEN
    SELECT * INTO parent FROM app.credit_entry WHERE id = NEW.parent_entry_id;
    IF NOT FOUND OR parent.lot_id <> NEW.lot_id
       OR parent.movement <> (CASE WHEN NEW.movement = 'reverse' THEN 'consume' ELSE 'hold' END) THEN
      RAISE EXCEPTION 'the movement follows a hold or a consumption of the same lot'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_entry_parent';
    END IF;
  END IF;

  IF NEW.movement = 'originate' THEN
    -- Só o gatilho do lote (dono) escreve a originação, uma vez, com a quantidade e a operação do lote.
    IF NOT app.acts_as_schema_owner() OR NEW.quantity <> lot.quantity
       OR NEW.operation_id <> lot.origin_operation_id THEN
      RAISE EXCEPTION 'origination is recorded only with its lot'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_entry_origination';
    END IF;
    NEW.created_at := lot.originated_at;
  ELSIF op.command = 'accept_request' AND NEW.movement = 'consume' AND NEW.from_bucket = 'available' THEN
    r := app.luxchange_request_accepted_write(op.id);
    IF lot.origin_operation_id IS DISTINCT FROM op.id OR lot.origin_command IS DISTINCT FROM 'accept_request'
       OR lot.party_id IS DISTINCT FROM r.requester_party_id OR lot.quantity IS DISTINCT FROM r.complement_credits
       OR r.complement_consumption <= 0 OR NEW.quantity IS DISTINCT FROM r.complement_consumption THEN
      RAISE EXCEPTION 'acceptance spends only the exact bound amount of its requester complement lot'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_consume_complement';
    END IF;
    -- The lot is already locked. Check the append-only ledger as well as the balance, even if the excess covers C.
    IF lot.available IS DISTINCT FROM lot.quantity OR EXISTS (
      SELECT 1 FROM app.credit_entry e WHERE e.lot_id = lot.id AND e.operation_id = op.id
        AND e.movement = 'consume' AND e.from_bucket = 'available') THEN
      RAISE EXCEPTION 'the complement amount is consumed once from the new lot'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_complement_already_spent';
    END IF;
  ELSIF NEW.movement = 'hold' OR (NEW.movement = 'consume' AND NEW.from_bucket = 'available') THEN
    -- Garantia (envio de Request) e consumo direto (Direct): a party que age gasta os próprios Créditos.
    IF op.command <> (CASE WHEN NEW.movement = 'hold' THEN 'send_request' ELSE 'create_direct' END)
       OR op.acting_party_id IS DISTINCT FROM lot.party_id OR op.actor_user_id IS NULL THEN
      RAISE EXCEPTION 'credits are spent only by their party through an authorized mechanism'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_entry_mechanism';
    END IF;
    PERFORM app.lock_own_use_representation(op.actor_user_id, lot.party_id, v_now);
    IF NEW.movement = 'hold' THEN
      -- W21 (TECH-071, ADR-0037 §4): a Garantia lastreia a Request da própria operação, com lote válido até o prazo.
      SELECT * INTO r FROM app.luxchange_request WHERE operation_id = op.id;
      IF NOT FOUND OR r.requester_party_id <> lot.party_id OR lot.expires_at < r.expires_at THEN
        RAISE EXCEPTION 'a hold backs the Request of its operation with a lot valid until the Request expires'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_hold_request';
      END IF;
      -- FEFO (ADR-0037 §2): nenhum lote elegível que vença antes — ou empate e seja mais antigo — fica com saldo livre.
      IF EXISTS (SELECT 1 FROM app.credit_lot x
                  WHERE x.party_id = lot.party_id AND x.id <> lot.id AND x.available > 0
                    AND v_now < x.expires_at AND x.expires_at >= r.expires_at
                    AND (x.expires_at, x.originated_at, x.id) < (lot.expires_at, lot.originated_at, lot.id)) THEN
        RAISE EXCEPTION 'the guarantee takes the eligible lots that expire first'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_hold_fefo';
      END IF;
    ELSIF EXISTS (
      SELECT 1 FROM app.credit_lot x WHERE x.party_id = lot.party_id AND x.available > 0
        AND v_now < x.expires_at
        AND (x.expires_at, x.originated_at, x.id) < (lot.expires_at, lot.originated_at, lot.id)
    ) THEN
      RAISE EXCEPTION 'Direct consumes available eligible lots in FEFO order'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_direct_fefo';
    END IF;
  ELSIF NEW.movement = 'consume' THEN
    -- ADR-0037 §8: consume each original hold in full, only for the Request accepted by this operation.
    IF op.command <> 'accept_request' THEN
      RAISE EXCEPTION 'a hold is consumed only by the acceptance'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_entry_mechanism';
    END IF;
    r := app.luxchange_request_accepted_write(op.id);
    IF parent.operation_id IS DISTINCT FROM r.operation_id OR parent.command IS DISTINCT FROM 'send_request'
       OR lot.party_id IS DISTINCT FROM r.requester_party_id OR NEW.quantity IS DISTINCT FROM parent.quantity THEN
      RAISE EXCEPTION 'acceptance consumes only the original Guarantee of the accepted Request, in full'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_consume_request';
    END IF;
  ELSIF NEW.movement = 'release' THEN
    IF op.command IN ('withdraw_request', 'expire_requests', 'close_ineligible_request', 'send_request',
                      'reject_request', 'accept_request', 'create_direct') THEN
      IF op.command = 'create_direct' AND app.direct_debit_quantity(op.id) IS DISTINCT FROM (
        SELECT (app.direct_snapshot_intent(b)->>'credits')::numeric
          FROM app.booking b WHERE b.opened_by_operation = op.id AND b.channel = 'luxchange_direct'
      ) THEN
        RAISE EXCEPTION 'Direct releases guarantees only after its entire available debit'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_credit_order';
      END IF;
      -- W21: só a Garantia da Request encerrada antes do aceite, na mesma operação do encerramento.
      SELECT q.* INTO r FROM app.luxchange_request q JOIN app.credit_entry h ON h.operation_id = q.operation_id
       WHERE h.id = NEW.parent_entry_id;
      IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM app.luxchange_request_transition t
                                   WHERE t.request_id = r.id AND t.operation_id = op.id
                                     AND t.to_state <> 'accepted') THEN
        RAISE EXCEPTION 'a hold is released only by the pre-acceptance closing of its Request'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_entry_mechanism';
      END IF;
    ELSE
      RAISE EXCEPTION 'a hold is released only by a pre-acceptance closing'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_entry_mechanism';
    END IF;
  ELSIF NEW.movement = 'expire' THEN
    IF op.command <> 'expire_credit_lots' OR v_valid OR NEW.quantity <> lot.available THEN
      RAISE EXCEPTION 'expiration records the whole available balance of a lot past its validity'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_entry_expiration';
    END IF;
  ELSIF NEW.movement = 'reverse' THEN
    IF op.command <> 'reverse_credit' THEN
      RAISE EXCEPTION 'a consumption is reversed only by reverse_credit'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_entry_mechanism';
    END IF;
    PERFORM app.lock_own_use_admin_authority(op);
  END IF;

  -- Uso exige `now < expires_at` e Membership elegível (TECH-044, TECH-071, BR-195), independentemente de job.
  IF NEW.movement IN ('hold', 'consume') THEN
    IF NOT v_valid THEN
      RAISE EXCEPTION 'credits are usable only before the lot expires'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credits_lot_expired';
    END IF;
    PERFORM app.assert_credit_membership(lot.party_id);
  END IF;
  -- Liberação e reversão voltam a `available` só antes do vencimento; depois, `expired` (TECH-070, TECH-072).
  -- A Garantia pode vencer entre a leitura sob trava e a escrita (TECH-071).
  -- Normaliza só a liberação já autorizada, no mesmo instante usado para validar o bucket.
  IF NEW.movement = 'release' AND NOT v_valid AND NEW.to_bucket = 'available' THEN
    NEW.to_bucket := 'expired';
  END IF;
  IF NEW.movement IN ('release', 'reverse')
     AND NEW.to_bucket <> (CASE WHEN v_valid THEN 'available' ELSE 'expired' END) THEN
    RAISE EXCEPTION 'a released or reversed balance returns to available only before the lot expires'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_entry_validity_bucket';
  END IF;
  -- Nenhuma liberação, consumo ou reversão acima do que o movimento-pai ainda reserva ou consumiu.
  IF NEW.parent_entry_id IS NOT NULL THEN
    SELECT parent.quantity - coalesce(sum(c.quantity), 0) INTO v_left
      FROM app.credit_entry c WHERE c.parent_entry_id = parent.id;
    IF NEW.quantity > v_left THEN
      RAISE EXCEPTION 'the movement exceeds what its hold or consumption still covers'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credits_parent_exceeded';
    END IF;
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.fee_charge_reversal_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE op app.operation; fee_op app.operation; v_payment uuid;
BEGIN
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  IF op.command = 'create_direct' THEN
    PERFORM app.assert_direct_transaction(op.id);
  END IF;
  -- Desfechos pré-aceite do PD-006 (TECH-051/TECH-090) e o encerramento por inelegibilidade (W21).
  IF op.command NOT IN ('withdraw_request', 'reject_request', 'accept_request', 'expire_requests',
                        'close_ineligible_request', 'send_request', 'create_direct') THEN
    RAISE EXCEPTION 'the Fee is reversed only by a pre-acceptance outcome'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_fee_reversal_origin';
  END IF;
  SELECT o.* INTO fee_op FROM app.fee_charge f JOIN app.operation o ON o.id = f.operation_id
   WHERE f.id = NEW.fee_charge_id;
  SELECT f.payment_id INTO v_payment FROM app.fee_charge f WHERE f.id = NEW.fee_charge_id;
  IF fee_op.command IS DISTINCT FROM 'send_request' THEN
    RAISE EXCEPTION 'only the Fee of a Request has pre-acceptance outcomes'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_fee_reversal_mechanism';
  END IF;
  -- ADR-0037 §10: the recorded pre-acceptance outcome authorizes reversal even with K5 off.
  IF NOT EXISTS (SELECT 1 FROM app.luxchange_request q JOIN app.luxchange_request_transition t ON t.request_id = q.id
                  WHERE q.operation_id = fee_op.id AND t.operation_id = op.id AND t.to_state <> 'accepted') THEN
    RAISE EXCEPTION 'the Fee is reversed only with the pre-acceptance closing of its Request'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_fee_reversal_origin';
  END IF;
  PERFORM 1 FROM app.payment WHERE id = v_payment FOR UPDATE;
  IF EXISTS (SELECT 1 FROM app.settlement s WHERE s.fee_charge_id = NEW.fee_charge_id) THEN
    RAISE EXCEPTION 'a settled Fee is not reversed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_fee_charge_settled';
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.refund_advance()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  -- ADR-0037 §8: record the obligation now; resolve it in a later transaction.
  IF (NEW.state, NEW.provider_refund_id) IS DISTINCT FROM (OLD.state, OLD.provider_refund_id)
     AND EXISTS (SELECT 1 FROM app.operation o WHERE o.id = OLD.operation_id AND o.command IN ('accept_request', 'create_direct'))
     AND app.economic_snapshot_in_current_transaction(OLD.operation_id) THEN
    RAISE EXCEPTION 'an acceptance refund stays pending until after the acceptance transaction'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_refund_accept_pending';
  END IF;
  IF (NEW.id, NEW.payment_id, NEW.operation_id, NEW.amount_minor, NEW.currency, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.payment_id, OLD.operation_id, OLD.amount_minor, OLD.currency, OLD.created_at) THEN
    RAISE EXCEPTION 'a refund keeps its payment, operation and amount'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_refund_immutable';
  END IF;
  IF OLD.provider_refund_id IS NOT NULL AND NEW.provider_refund_id IS DISTINCT FROM OLD.provider_refund_id THEN
    RAISE EXCEPTION 'the provider reference is recorded once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_refund_reference_once';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    IF OLD.state <> 'pending' OR NEW.state NOT IN ('succeeded', 'failed') THEN
      RAISE EXCEPTION 'refund states only move forward: % -> %', OLD.state, NEW.state
        USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_refund_state_regression';
    END IF;
    NEW.resolved_at := clock_timestamp();
  ELSE
    NEW.resolved_at := OLD.resolved_at;
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.assert_luxchange_request_closing_complete(p_transition uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE t app.luxchange_request_transition; r app.luxchange_request; f app.fee_charge; op app.operation;
BEGIN
  SELECT * INTO STRICT t FROM app.luxchange_request_transition WHERE id = p_transition;
  SELECT * INTO STRICT r FROM app.luxchange_request WHERE id = t.request_id;
  SELECT * INTO STRICT op FROM app.operation WHERE id = t.operation_id;
  IF r.state <> t.to_state OR r.last_transition_id <> t.id THEN
    RAISE EXCEPTION 'the Request state follows its closing'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_projection';
  END IF;
  IF EXISTS (SELECT 1 FROM app.credit_entry h
              WHERE h.operation_id = r.operation_id AND h.movement = 'hold'
                AND h.quantity <> coalesce((SELECT sum(x.quantity) FROM app.credit_entry x
                                             WHERE x.parent_entry_id = h.id AND x.movement = 'release'
                                               AND x.operation_id = t.operation_id), 0)) THEN
    RAISE EXCEPTION 'a pre-acceptance closing releases the whole guarantee of the Request'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_guarantee';
  END IF;
  SELECT * INTO STRICT f FROM app.fee_charge WHERE operation_id = r.operation_id;
  IF NOT EXISTS (SELECT 1 FROM app.fee_charge_reversal v WHERE v.fee_charge_id = f.id AND v.operation_id = t.operation_id)
     OR NOT EXISTS (SELECT 1 FROM app.refund x
                     WHERE x.payment_id = f.payment_id AND x.operation_id = t.operation_id
                       AND x.amount_minor = f.amount_minor AND x.currency = f.currency
                       AND (op.command NOT IN ('accept_request', 'create_direct')
                         OR NOT app.economic_snapshot_in_current_transaction(op.id)
                         OR (x.state = 'pending' AND x.provider_refund_id IS NULL AND x.resolved_at IS NULL))) THEN
    RAISE EXCEPTION 'a pre-acceptance closing reverses the Fee with a full refund'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_fee';
  END IF;
  IF EXISTS (SELECT 1 FROM app.luxchange_request_complement_unit u WHERE u.request_id = r.id
              AND (u.state <> 'released' OR u.closed_by_operation IS DISTINCT FROM t.operation_id))
     OR EXISTS (SELECT 1 FROM app.luxchange_request_complement_night c WHERE c.request_id = r.id AND c.state <> 'released')
  THEN
    RAISE EXCEPTION 'a pre-acceptance closing releases every committed date'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_complement';
  END IF;
  IF op.command IN ('withdraw_request', 'expire_requests', 'close_ineligible_request', 'reject_request')
     AND (EXISTS (SELECT 1 FROM app.date_custody c
                   WHERE c.opened_by_operation = op.id OR c.closed_by_operation = op.id)
          OR EXISTS (SELECT 1 FROM app.date_occupancy o
                      WHERE o.opened_by_operation = op.id OR o.released_by_operation = op.id)
          OR EXISTS (SELECT 1 FROM app.booking_state_transition b WHERE b.operation_id = op.id)
          OR EXISTS (SELECT 1 FROM app.use_right_ledger l WHERE l.operation_id = op.id)
          OR EXISTS (SELECT 1 FROM app.credit_lot l WHERE l.origin_operation_id = op.id)
          OR EXISTS (SELECT 1 FROM app.settlement s WHERE s.operation_id = op.id)) THEN
    RAISE EXCEPTION 'closing a Request never touches capacity, use right, credit lots or settlement'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_closing_side_effect';
  END IF;
END $function$;

CREATE OR REPLACE FUNCTION app.economic_snapshot_policy_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE op app.operation; v_resolved timestamptz; v_policy uuid;
BEGIN
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  IF op.command NOT IN ('send_request', 'create_direct', 'buy_luxplus') THEN
    RAISE EXCEPTION 'only a Request, Direct or Luxplus records its accepted policy'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'economic_snapshot_policy_mechanism';
  END IF;
  IF NOT app.economic_snapshot_in_current_transaction(NEW.operation_id) THEN
    RAISE EXCEPTION 'the accepted policy is recorded in the transaction of the snapshot'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'economic_snapshot_policy_transaction';
  END IF;
  SELECT s.resolved_at INTO STRICT v_resolved FROM app.economic_snapshot s WHERE s.operation_id = NEW.operation_id;
  SELECT p.id INTO v_policy FROM app.commercial_policy_at(
    CASE op.command WHEN 'create_direct' THEN 'luxchange_direct' WHEN 'buy_luxplus' THEN 'luxplus'
      ELSE 'luxchange_request' END, v_resolved) p;
  IF v_policy IS DISTINCT FROM NEW.policy_id THEN
    RAISE EXCEPTION 'the snapshot records the Request policy in force when the terms were resolved'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'economic_snapshot_policy_version';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.economic_snapshot_operation_constraint()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM app.operation WHERE id = NEW.operation_id AND command = 'create_direct') THEN
    PERFORM app.assert_direct_complete(NEW.operation_id, true);
  ELSIF EXISTS (SELECT 1 FROM app.operation WHERE id = NEW.operation_id AND command = 'buy_luxplus') THEN
    PERFORM app.assert_luxplus_complete(NEW.operation_id, true);
  ELSE
    PERFORM app.assert_luxchange_deposit_complete(NEW.operation_id);
  END IF;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION app.settlement_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  op app.operation;
  f app.fee_charge;
  fee_op text;
  r app.luxchange_request;
  p app.payment;
BEGIN
  PERFORM app.assert_payments_active();
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  NEW.created_at := clock_timestamp();
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  -- W24 (REQ-070, BR-242): receita Luxplus só pela compra, contra o pagamento vinculado, sem o atalho do dono do schema.
  IF op.command = 'buy_luxplus' OR NEW.kind = 'luxplus' OR NEW.payment_id IS NOT NULL THEN
    PERFORM app.assert_luxplus_settlement(NEW, op);
    RETURN NEW;
  END IF;
  IF op.command = 'create_direct' THEN
    PERFORM app.assert_direct_transaction(op.id);
  END IF;
  IF app.acts_as_schema_owner() AND op.command <> 'create_direct'
     AND (op.command <> 'accept_request' OR NEW.kind IS DISTINCT FROM 'luxchange_fee') THEN
    RETURN NEW;
  END IF;
  IF NEW.kind <> 'luxchange_fee' THEN
    RAISE EXCEPTION 'settlement category % is not enabled', NEW.kind
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'settlement_kind_not_enabled';
  END IF;
  SELECT * INTO STRICT f FROM app.fee_charge WHERE id = NEW.fee_charge_id;
  IF op.command = 'accept_request' THEN
    r := app.luxchange_request_accepted_write(op.id);
    SELECT o.command INTO fee_op FROM app.operation o WHERE o.id = f.operation_id;
    IF f.operation_id IS DISTINCT FROM r.operation_id OR f.payer_party_id IS DISTINCT FROM r.requester_party_id
       OR fee_op IS DISTINCT FROM 'send_request' THEN
      RAISE EXCEPTION 'acceptance settles only the Fee from the send of its accepted Request'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_settlement_origin';
    END IF;
  ELSIF op.command <> 'create_direct' OR f.operation_id <> NEW.operation_id THEN
    RAISE EXCEPTION 'the Fee is settled when its Request is accepted or its Direct confirmed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_settlement_origin';
  END IF;
  -- Reuse the payment lock shared with reversal before checking its state and outcomes.
  SELECT * INTO p FROM app.payment WHERE id = f.payment_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM app.fee_charge_reversal rev WHERE rev.fee_charge_id = f.id) THEN
    RAISE EXCEPTION 'a reversed Fee is not settled'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'conflict_fee_charge_reversed';
  END IF;
  IF op.command = 'accept_request' AND (p.state IS DISTINCT FROM 'approved'
      OR p.purpose IS DISTINCT FROM 'luxchange_fee'
      OR (p.payer_party_id, p.amount_minor, p.currency) IS DISTINCT FROM (f.payer_party_id, f.amount_minor, f.currency)) THEN
    RAISE EXCEPTION 'acceptance settles a Fee only against its matching approved payment'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_settlement_payment';
  END IF;
  IF NEW.amount_minor <> f.amount_minor OR NEW.currency <> f.currency THEN
    RAISE EXCEPTION 'the Fee is settled for its charged amount'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_settlement_fee_amount';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.booking_invariant_breaches()
 RETURNS TABLE(invariant text, second_home_id uuid, detail text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  WITH own AS (
    SELECT b.* FROM app.booking b JOIN app.operation o ON o.id = b.opened_by_operation
     WHERE b.channel = 'own_use' AND o.command = 'create_own_use_booking'
  ), occupied AS (
    SELECT b.id, count(o.id) AS nights FROM own b LEFT JOIN app.date_occupancy o ON o.booking_id = b.id GROUP BY b.id
  ), consumed AS (
    SELECT b.id, count(l.id) AS nights
      FROM own b LEFT JOIN app.use_right_ledger l
        ON l.operation_id = b.opened_by_operation AND l.movement = 'consume'
     GROUP BY b.id
  ), runs AS (
    SELECT o.second_home_id, o.stake_id,
           o.stay_date - (row_number() OVER (PARTITION BY o.stake_id ORDER BY o.stay_date))::integer AS island
      FROM app.date_occupancy o
     WHERE o.channel = 'own_use' AND o.released_at IS NULL AND o.stake_id IS NOT NULL
  ), leaf AS (
    SELECT t.* FROM app.booking_state_transition t
     WHERE NOT EXISTS (SELECT 1 FROM app.booking_state_transition n WHERE n.previous_transition_id = t.id)
  ), open_exception AS (
    SELECT e.booking_id, count(*) AS n FROM app.booking_exception e
     WHERE NOT EXISTS (SELECT 1 FROM app.booking_exception_resolution r WHERE r.exception_id = e.id)
     GROUP BY e.booking_id
  ), closing AS (
    SELECT t.* FROM app.booking_state_transition t WHERE t.to_state IN ('cancelled', 'no_show')
  )
  SELECT 'booking_occupancy_complete', b.second_home_id, b.id::text
    FROM own b JOIN occupied USING (id) WHERE occupied.nights <> b.checkout_date - b.checkin_date
  UNION ALL
  SELECT 'booking_consumption_complete', b.second_home_id, b.id::text
    FROM own b JOIN consumed USING (id)
   WHERE consumed.nights <> CASE WHEN b.stake_id IS NULL THEN 0 ELSE b.checkout_date - b.checkin_date END
  UNION ALL
  SELECT 'stay_length_maximum', r.second_home_id, r.stake_id::text || ':' || r.island::text
    FROM runs r GROUP BY r.second_home_id, r.stake_id, r.island HAVING count(*) > 14
  UNION ALL
  -- TECH-055 e projeção: estado = destino da única folha (ou `confirmed` sem transições); folha = `last_transition_id`.
  SELECT 'booking_state_projection', b.second_home_id, b.id::text
    FROM app.booking b
   WHERE (SELECT count(*) FROM leaf l WHERE l.booking_id = b.id) > 1
      OR b.last_transition_id IS DISTINCT FROM (SELECT l.id FROM leaf l WHERE l.booking_id = b.id LIMIT 1)
      OR b.state <> coalesce((SELECT l.to_state FROM leaf l WHERE l.booking_id = b.id LIMIT 1), 'confirmed')
  UNION ALL
  -- ADR-0027 §2: `in_exception` ⇔ exatamente uma exceção aberta.
  SELECT 'booking_exception_open', b.second_home_id, b.id::text
    FROM app.booking b LEFT JOIN open_exception x ON x.booking_id = b.id
   WHERE (b.state = 'in_exception') <> (coalesce(x.n, 0) = 1) OR coalesce(x.n, 0) > 1
  UNION ALL
  -- Fechamento: nenhuma ocupação ativa numa noite não iniciada no instante do cancelamento ou do no-show.
  SELECT 'booking_closure_occupancy', b.second_home_id, b.id::text
    FROM closing t JOIN app.booking b ON b.id = t.booking_id
   WHERE EXISTS (SELECT 1 FROM app.date_occupancy o
                   JOIN app.second_home_date d ON d.second_home_id = o.second_home_id AND d.stay_date = o.stay_date
                  WHERE o.booking_id = b.id AND o.released_at IS NULL AND t.recorded_at < d.checkin_at)
  UNION ALL
  -- W24 (REQ-070): toda reserva Luxplus com os efeitos completos da compra.
  SELECT 'REQ-070/luxplus', b.second_home_id, b.id::text || ': ' || x.detail
    FROM app.booking b CROSS JOIN LATERAL (SELECT app.luxplus_breach(b.opened_by_operation) AS detail) x
   WHERE b.channel = 'luxplus' AND x.detail IS NOT NULL
  UNION ALL
  -- W25 (D4, D5-a): oferta de locação com todas as noites do período; estado gravado = destino da única transição.
  SELECT 'rental_offer_nights', o.second_home_id, o.id::text
    FROM app.rental_offer o
   WHERE (SELECT count(*) FROM app.rental_offer_night n WHERE n.offer_id = o.id) <> o.checkout - o.checkin
  UNION ALL
  SELECT 'rental_offer_projection', o.second_home_id, o.id::text
    FROM app.rental_offer o LEFT JOIN app.rental_offer_transition t ON t.offer_id = o.id
   WHERE o.recorded_state <> coalesce(t.to_state, 'open') OR o.last_transition_id IS DISTINCT FROM t.id
$function$;

DROP TRIGGER booking_rental_transition_guard ON app.booking_state_transition;
DROP FUNCTION app.booking_rental_transition_guard();
DROP TABLE app.rental_contract;
DROP FUNCTION app.rental_contract_write();
DROP FUNCTION app.assert_rental_settlement(app.settlement, app.operation);
DROP FUNCTION app.rental_breach(uuid);
DROP FUNCTION app.assert_rental_complete(uuid, boolean);
DROP FUNCTION app.rental_settlement_amounts(uuid);
DROP FUNCTION app.rental_offer_confirmed_write(uuid);

ALTER TABLE app.economic_snapshot_parameter
  DROP CONSTRAINT economic_snapshot_parameter_key_check,
  ADD CONSTRAINT economic_snapshot_parameter_key_check CHECK (parameter_key IN ('credit_multiplier',
    'credit_validity_months', 'luxchange_fee_rate', 'luxchange_fee_minimum', 'request_deadline_hours',
    'membership_base_annual_price', 'luxplus_discount_rate'));
ALTER TABLE app.rental_offer_transition
  DROP CONSTRAINT rental_offer_transition_pair,
  ADD CONSTRAINT rental_offer_transition_pair CHECK (from_state = 'open' AND (
    (to_state = 'withdrawn' AND reason = 'withdrawn')
    OR (to_state = 'closed' AND reason IN ('period_started', 'membership', 'holding', 'capacity_unavailable',
                                           'terms_changed'))));
DROP INDEX app.rental_offer_closed_by_idx;
ALTER TABLE app.rental_offer
  DROP CONSTRAINT rental_offer_state,
  ADD CONSTRAINT rental_offer_state CHECK (recorded_state IN ('open', 'withdrawn', 'closed'));
