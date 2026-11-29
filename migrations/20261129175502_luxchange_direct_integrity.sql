-- migrate:up
-- W23/E1 [REQ-065, INV-2, INV-6; TECH-031, TECH-053/054, TECH-061, TECH-071, TECH-080–083].
-- A tentativa continua sendo (created_by_user_id, idempotency_key); o UUID do pagamento continua sendo a chave PSP.
ALTER TABLE app.payment ADD COLUMN direct_intent jsonb;
GRANT INSERT (direct_intent) ON app.payment TO luxtory_app;

CREATE FUNCTION app.direct_intent_valid(p_intent jsonb) RETURNS boolean
  LANGUAGE plpgsql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_checkin date;
  v_checkout date;
BEGIN
  IF jsonb_typeof(p_intent) <> 'object' OR octet_length(p_intent::text) > 20000
     OR app.commercial_policy_sorted_keys(p_intent) IS DISTINCT FROM
        ARRAY['checkin', 'checkout', 'credits', 'parameter_ids', 'policy_id', 'prl_ids', 'second_home_id', 'version']
     OR p_intent->'version' IS DISTINCT FROM '1'::jsonb
     OR jsonb_typeof(p_intent->'credits') IS DISTINCT FROM 'string'
     OR p_intent->>'credits' !~ '^(0|[1-9][0-9]{0,14})([.][0-9]{0,11}[1-9])?$'
     OR p_intent->>'credits' = '0'
     OR jsonb_typeof(p_intent->'parameter_ids') IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_intent->'prl_ids') IS DISTINCT FROM 'array'
     OR coalesce(p_intent->>'checkin' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$', true)
     OR coalesce(p_intent->>'checkout' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$', true) THEN
    RETURN false;
  END IF;
  v_checkin := (p_intent->>'checkin')::date;
  v_checkout := (p_intent->>'checkout')::date;
  RETURN v_checkout - v_checkin BETWEEN 1 AND 366
     AND jsonb_array_length(p_intent->'prl_ids') = v_checkout - v_checkin
     AND app.commercial_policy_sorted_keys(p_intent->'parameter_ids') =
         ARRAY['credit_multiplier', 'luxchange_fee_minimum', 'luxchange_fee_rate']
     AND NOT EXISTS (
       SELECT 1 FROM (
         SELECT p_intent->'second_home_id' AS value UNION ALL SELECT p_intent->'policy_id'
         UNION ALL SELECT value FROM jsonb_each(p_intent->'parameter_ids')
         UNION ALL SELECT value FROM jsonb_array_elements(p_intent->'prl_ids')
       ) ids WHERE jsonb_typeof(value) <> 'string' OR value #>> '{}' !~ v_uuid);
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
  RETURN false;
END $$;

-- Inspeção estrutural sem reinterpretar o request_hash legado (TECH-080).
CREATE FUNCTION app.direct_snapshot_intent(b app.booking) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'version', 1, 'second_home_id', b.second_home_id,
    'checkin', to_char(b.checkin_date, 'YYYY-MM-DD'),
    'checkout', to_char(b.checkout_date, 'YYYY-MM-DD'),
    'credits', app.luxchange_night_credits(
      (SELECT sum(p.amount_minor)::bigint
         FROM app.economic_snapshot_night n JOIN app.prl p ON p.id = n.prl_id
        WHERE n.operation_id = b.opened_by_operation),
      app.luxchange_snapshot_parameter(b.opened_by_operation, 'credit_multiplier'))::text,
    'parameter_ids', (SELECT jsonb_object_agg(s.parameter_key, s.parameter_id)
                       FROM app.economic_snapshot_parameter s WHERE s.operation_id = b.opened_by_operation),
    'policy_id', (SELECT s.policy_id FROM app.economic_snapshot_policy s
                   WHERE s.operation_id = b.opened_by_operation),
    'prl_ids', (SELECT jsonb_agg(n.prl_id ORDER BY n.stay_date)
                 FROM app.economic_snapshot_night n WHERE n.operation_id = b.opened_by_operation))
$$;

CREATE FUNCTION app.assert_direct_transaction(p_operation uuid) RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.economic_snapshot_in_current_transaction(p_operation) THEN
    RAISE EXCEPTION 'Direct effects belong to the transaction of the snapshot'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_transaction';
  END IF;
END $$;

-- TECH-053 classe 3. O modo exclusivo entre consumidores Direct também exclui a originação
-- concorrente para a mesma party. Originação e consumidor usam a linha de Membership existente.
CREATE FUNCTION app.lock_direct_membership(p_party uuid) RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_state text;
BEGIN
  SELECT state INTO v_state FROM app.membership WHERE party_id = p_party FOR NO KEY UPDATE;
  IF v_state IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Direct requires an eligible Membership'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_membership_ineligible';
  END IF;
END $$;

CREATE FUNCTION app.direct_pending_requests(p_home uuid, p_checkin date, p_checkout date)
  RETURNS TABLE(request_id uuid) LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT q.id FROM app.luxchange_request q JOIN (
    SELECT n.request_id FROM app.luxchange_request_night n
     WHERE n.second_home_id = p_home AND n.stay_date >= p_checkin AND n.stay_date < p_checkout
    UNION
    SELECT n.request_id FROM app.luxchange_request_complement_night n
     WHERE n.second_home_id = p_home AND n.stay_date >= p_checkin AND n.stay_date < p_checkout
       AND n.state = 'active'
  ) n ON n.request_id = q.id WHERE q.state = 'pending'
$$;

-- Chamar em nova instrução READ COMMITTED após as noites (classe 5), sem voltar à classe 1.
CREATE FUNCTION app.direct_rescan(p_home uuid, p_checkin date, p_checkout date, p_locked uuid[]) RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR EXISTS (
    SELECT 1 FROM app.direct_pending_requests(p_home, p_checkin, p_checkout) q
     WHERE NOT coalesce(q.request_id = ANY(p_locked), false)
  ) THEN
    RAISE EXCEPTION 'retry Direct with all pending Requests locked before the nights'
      USING ERRCODE = 'serialization_failure';
  END IF;
END $$;

-- União da classe 7: saldo zero ainda pode voltar a available em liberação ou reversão.
CREATE FUNCTION app.lock_direct_lots(p_operation uuid) RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE b app.booking;
BEGIN
  PERFORM app.assert_operation_in_transaction(p_operation);
  PERFORM app.assert_direct_transaction(p_operation);
  SELECT * INTO b FROM app.booking WHERE opened_by_operation = p_operation AND channel = 'luxchange_direct';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Direct spends after opening its booking'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_booking';
  END IF;
  PERFORM l.id FROM app.credit_lot l
   WHERE (l.party_id = b.party_id AND l.expires_at > clock_timestamp())
      OR l.id IN (
        SELECT h.lot_id FROM app.credit_entry h
        JOIN app.luxchange_request q ON q.operation_id = h.operation_id
       WHERE h.movement = 'hold' AND (
         q.closed_by_operation = p_operation OR q.id IN (
           SELECT p.request_id FROM app.direct_pending_requests(b.second_home_id, b.checkin_date, b.checkout_date) p)))
   ORDER BY l.expires_at, l.originated_at, l.id FOR UPDATE OF l;
END $$;

CREATE FUNCTION app.direct_debit_quantity(p_operation uuid) RETURNS numeric
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(sum(quantity), 0) FROM app.credit_entry
   WHERE operation_id = p_operation AND movement = 'consume' AND from_bucket = 'available'
$$;

-- As versões efetivas podem mudar pelo relógio, mesmo sob as travas dos publicadores. Use o instante da confirmação.
CREATE FUNCTION app.assert_direct_snapshot_current(b app.booking) RETURNS timestamptz
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_at timestamptz;
  v_key text;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('app.commercial_policy:luxchange_direct', 0));
  FOREACH v_key IN ARRAY ARRAY['credit_multiplier', 'luxchange_fee_minimum', 'luxchange_fee_rate'] LOOP
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('app.parameter:' || v_key || ':global', 0));
  END LOOP;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('app.prl:' || b.second_home_id::text, 0));
  v_at := clock_timestamp();

  IF (SELECT count(*) FROM app.economic_snapshot_night n WHERE n.operation_id = b.opened_by_operation
       AND n.second_home_id = b.second_home_id AND n.stay_date >= b.checkin_date AND n.stay_date < b.checkout_date)
       <> b.checkout_date - b.checkin_date
     OR EXISTS (
       SELECT 1 FROM app.economic_snapshot_night n WHERE n.operation_id = b.opened_by_operation
         AND (n.second_home_id <> b.second_home_id OR n.stay_date < b.checkin_date OR n.stay_date >= b.checkout_date
           OR n.prl_id IS DISTINCT FROM (SELECT p.id FROM app.prl_at(n.second_home_id, n.stay_date, v_at) p)))
     OR EXISTS (
       SELECT 1 FROM unnest(ARRAY['credit_multiplier', 'luxchange_fee_minimum', 'luxchange_fee_rate']) k(key)
       LEFT JOIN app.economic_snapshot_parameter s ON s.operation_id = b.opened_by_operation AND s.parameter_key = k.key
       WHERE s.parameter_id IS NULL OR s.parameter_id IS DISTINCT FROM (
         SELECT p.id FROM app.parameter_at(k.key, NULL, v_at) p))
     OR NOT EXISTS (
       SELECT 1 FROM app.economic_snapshot_policy s JOIN app.commercial_policy_at('luxchange_direct', v_at) p
         ON p.id = s.policy_id WHERE s.operation_id = b.opened_by_operation) THEN
    RAISE EXCEPTION 'Direct requires the complete, current economic revision'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_revision';
  END IF;

  IF (SELECT count(*) FROM app.second_home_date d WHERE d.second_home_id = b.second_home_id
       AND d.stay_date >= b.checkin_date AND d.stay_date < b.checkout_date AND d.checkin_at > v_at)
       <> b.checkout_date - b.checkin_date THEN
    RAISE EXCEPTION 'each Direct night is sealed and still future'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_future';
  END IF;
  RETURN v_at;
END $$;

CREATE FUNCTION app.assert_direct_occupancies(b app.booking, p_at_confirmation boolean) RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (SELECT count(DISTINCT o.stay_date) FROM app.date_occupancy o
       JOIN app.date_custody c ON c.id = o.custody_id
      WHERE o.booking_id = b.id AND o.channel = b.channel AND o.opened_by_operation = b.opened_by_operation
        AND o.second_home_id = b.second_home_id AND o.stay_date >= b.checkin_date AND o.stay_date < b.checkout_date
        AND (NOT p_at_confirmation OR (o.released_at IS NULL AND c.closed_at IS NULL))
        AND c.opened_by_operation <> b.opened_by_operation AND app.occupancy_pair_valid(o,c))
      <> b.checkout_date - b.checkin_date
     OR (SELECT count(*) FROM app.date_occupancy o
          WHERE o.booking_id = b.id OR o.opened_by_operation = b.opened_by_operation)
      <> b.checkout_date - b.checkin_date THEN
    RAISE EXCEPTION 'Direct has exactly one occupancy on existing Luxtory Inventory per night'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_occupancies';
  END IF;
END $$;

CREATE FUNCTION app.assert_direct_complete(p_operation uuid, p_at_confirmation boolean) RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE op app.operation; b app.booking; f app.fee_charge; p app.payment; v_intent jsonb;
BEGIN
  SELECT * INTO STRICT op FROM app.operation WHERE id = p_operation;
  IF op.command <> 'create_direct' THEN
    RETURN;
  END IF;
  SELECT * INTO b FROM app.booking WHERE opened_by_operation = op.id;
  IF (p_at_confirmation AND op.state <> 'committed') OR b.id IS NULL
     OR b.channel <> 'luxchange_direct' OR (p_at_confirmation AND b.state <> 'confirmed')
     OR b.party_id IS DISTINCT FROM op.acting_party_id OR b.second_home_id IS DISTINCT FROM op.second_home_id
     OR b.holding_id IS NOT NULL OR b.stake_id IS NOT NULL THEN
    RAISE EXCEPTION 'Direct completes with a confirmed booking of the acting party'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_booking';
  END IF;
  PERFORM app.assert_direct_occupancies(b, p_at_confirmation);
  v_intent := app.direct_snapshot_intent(b);
  IF app.direct_intent_valid(v_intent) IS NOT TRUE
     OR app.direct_debit_quantity(op.id) IS DISTINCT FROM (v_intent->>'credits')::numeric
     OR EXISTS (
       SELECT 1 FROM app.credit_entry e JOIN app.credit_lot l ON l.id = e.lot_id
        WHERE e.operation_id = op.id AND e.movement <> 'release'
          AND (e.movement <> 'consume' OR e.from_bucket <> 'available' OR l.party_id <> b.party_id
               OR e.created_at >= l.expires_at)) THEN
    RAISE EXCEPTION 'Direct consumes exactly the required available Credits of the acting party'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_debit';
  END IF;

  SELECT * INTO f FROM app.fee_charge WHERE operation_id = op.id;
  SELECT * INTO p FROM app.payment WHERE id = f.payment_id;
  IF f.id IS NULL OR p.direct_intent IS DISTINCT FROM v_intent OR p.state IS DISTINCT FROM 'approved'
     OR (p.created_by_user_id, p.payer_party_id, p.idempotency_key)
        IS DISTINCT FROM (op.actor_user_id, op.acting_party_id, op.idempotency_key)
     OR (p.payer_party_id, p.amount_minor, p.currency) IS DISTINCT FROM (f.payer_party_id, f.amount_minor,f.currency)
     OR NOT EXISTS (SELECT 1 FROM app.settlement s WHERE s.operation_id = op.id AND s.fee_charge_id = f.id
        AND s.kind = 'luxchange_fee' AND s.amount_minor = f.amount_minor AND s.currency = f.currency)
     OR EXISTS (SELECT 1 FROM app.refund x WHERE x.payment_id = p.id) THEN
    RAISE EXCEPTION 'Direct has a matching approved payment, Fee and settlement'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_finance';
  END IF;
  IF p_at_confirmation AND EXISTS (
    SELECT 1 FROM app.direct_pending_requests(b.second_home_id, b.checkin_date, b.checkout_date)) THEN
    RAISE EXCEPTION 'Direct must close the incompatible Requests before committing'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_competing_requests';
  END IF;
  IF EXISTS (SELECT 1 FROM app.date_custody c WHERE c.opened_by_operation = op.id OR c.closed_by_operation = op.id)
     OR EXISTS (SELECT 1 FROM app.use_right_ledger e WHERE e.operation_id = op.id)
     OR EXISTS (SELECT 1 FROM app.credit_lot l WHERE l.origin_operation_id = op.id)
     OR EXISTS (SELECT 1 FROM app.booking_state_transition t WHERE t.operation_id = op.id) THEN
    RAISE EXCEPTION 'Direct preserves custody and never cedes or originates rights'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_side_effect';
  END IF;
END $$;

CREATE FUNCTION app.operation_direct_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state NOT IN ('pending', 'failed') THEN
      RAISE EXCEPTION 'Direct cannot open committed'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_transaction';
    END IF;
  ELSIF NEW.state = 'committed' THEN
    PERFORM app.assert_direct_transaction(NEW.id);
  ELSIF NEW.state = 'compensated' AND app.economic_snapshot_in_current_transaction(NEW.id) THEN
    RAISE EXCEPTION 'Direct must commit its confirmation before compensation'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_transaction';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER operation_direct_guard BEFORE INSERT OR UPDATE ON app.operation
  FOR EACH ROW WHEN (NEW.command = 'create_direct') EXECUTE FUNCTION app.operation_direct_guard();

REVOKE ALL ON FUNCTION app.direct_intent_valid(jsonb), app.direct_snapshot_intent(app.booking),
  app.assert_direct_transaction(uuid), app.lock_direct_membership(uuid), app.direct_pending_requests(uuid,date,date),
  app.direct_rescan(uuid,date,date,uuid[]), app.lock_direct_lots(uuid), app.direct_debit_quantity(uuid),
  app.assert_direct_snapshot_current(app.booking), app.assert_direct_occupancies(app.booking,boolean),
  app.assert_direct_complete(uuid,boolean), app.operation_direct_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.direct_intent_valid(jsonb), app.direct_snapshot_intent(app.booking),
  app.assert_direct_transaction(uuid), app.lock_direct_membership(uuid), app.direct_pending_requests(uuid,date,date),
  app.direct_rescan(uuid,date,date,uuid[]), app.lock_direct_lots(uuid), app.direct_debit_quantity(uuid),
  app.assert_direct_snapshot_current(app.booking), app.assert_direct_occupancies(app.booking,boolean),
  app.assert_direct_complete(uuid,boolean) TO luxtory_app;

CREATE OR REPLACE FUNCTION app.payment_open() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.assert_payments_active();
  IF NEW.direct_intent IS NOT NULL THEN
    PERFORM app.assert_credits_active();
    PERFORM app.assert_luxchange_exchange_active();
    IF app.direct_intent_valid(NEW.direct_intent) IS NOT TRUE THEN
      RAISE EXCEPTION 'a Direct payment has one canonical, versioned checkout intent'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_payment_direct_intent';
    END IF;
  END IF;
  IF NEW.state IS DISTINCT FROM 'pending' OR NEW.provider_payment_id IS NOT NULL OR NEW.resolved_at IS NOT NULL THEN
    RAISE EXCEPTION 'a payment opens pending, before any provider reference'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_payment_opening';
  END IF;
  PERFORM app.lock_own_use_representation(NEW.created_by_user_id, NEW.payer_party_id, clock_timestamp());
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app.payment_advance()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  -- W21 (ADR-0037 §10): sem a K5 — objeto preexistente; nada novo é criado aqui.
  IF (NEW.id, NEW.payer_party_id, NEW.created_by_user_id, NEW.purpose, NEW.amount_minor, NEW.currency, NEW.provider,
      NEW.idempotency_key, NEW.request_hash, NEW.created_at, NEW.direct_intent)
     IS DISTINCT FROM
     (OLD.id, OLD.payer_party_id, OLD.created_by_user_id, OLD.purpose, OLD.amount_minor, OLD.currency, OLD.provider,
      OLD.idempotency_key, OLD.request_hash, OLD.created_at, OLD.direct_intent) THEN
    RAISE EXCEPTION 'a payment keeps its payer, purpose, amount and provider'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_payment_immutable';
  END IF;
  IF OLD.provider_payment_id IS NOT NULL AND NEW.provider_payment_id IS DISTINCT FROM OLD.provider_payment_id THEN
    RAISE EXCEPTION 'the provider reference is recorded once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_payment_reference_once';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    IF OLD.state <> 'pending' OR NEW.state NOT IN ('approved', 'failed') THEN
      RAISE EXCEPTION 'payment states only move forward: % -> %', OLD.state, NEW.state
        USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_payment_state_regression';
    END IF;
    NEW.resolved_at := clock_timestamp();
  ELSE
    NEW.resolved_at := OLD.resolved_at;
  END IF;
  IF NEW.state = 'approved' AND NEW.provider_payment_id IS NULL THEN
    RAISE EXCEPTION 'an approved payment carries the provider reference'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_payment_reference_required';
  END IF;
  RETURN NEW;
END $function$
;

CREATE OR REPLACE FUNCTION app.economic_snapshot_policy_write() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE op app.operation; v_resolved timestamptz; v_policy uuid;
BEGIN
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  IF op.command NOT IN ('send_request', 'create_direct') THEN
    RAISE EXCEPTION 'only a Request or Direct records its accepted policy'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'economic_snapshot_policy_mechanism';
  END IF;
  IF NOT app.economic_snapshot_in_current_transaction(NEW.operation_id) THEN
    RAISE EXCEPTION 'the accepted policy is recorded in the transaction of the snapshot'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'economic_snapshot_policy_transaction';
  END IF;
  SELECT s.resolved_at INTO STRICT v_resolved FROM app.economic_snapshot s WHERE s.operation_id = NEW.operation_id;
  SELECT p.id INTO v_policy FROM app.commercial_policy_at(
    CASE op.command WHEN 'create_direct' THEN 'luxchange_direct' ELSE 'luxchange_request' END, v_resolved) p;
  IF v_policy IS DISTINCT FROM NEW.policy_id THEN
    RAISE EXCEPTION 'the snapshot records the Request policy in force when the terms were resolved'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'economic_snapshot_policy_version';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app.economic_snapshot_parameter_write() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_resolved_at timestamptz; v_in_force uuid;
BEGIN
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  IF EXISTS (SELECT 1 FROM app.operation WHERE id = NEW.operation_id AND command = 'create_direct') THEN
    PERFORM app.assert_direct_transaction(NEW.operation_id);
  END IF;
  SELECT s.resolved_at INTO STRICT v_resolved_at FROM app.economic_snapshot s WHERE s.operation_id = NEW.operation_id;
  SELECT v.id INTO v_in_force FROM app.parameter_at(NEW.parameter_key, NULL, v_resolved_at) v;
  IF v_in_force IS DISTINCT FROM NEW.parameter_id THEN
    RAISE EXCEPTION 'the snapshot records the global version in force when the terms were resolved'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'economic_snapshot_parameter_version';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app.economic_snapshot_operation_constraint() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.operation WHERE id = NEW.operation_id AND command = 'create_direct') THEN
    PERFORM app.assert_direct_complete(NEW.operation_id, true);
  ELSE
    PERFORM app.assert_luxchange_deposit_complete(NEW.operation_id);
  END IF;
  RETURN NULL;
END $$;

ALTER TABLE app.booking
  DROP CONSTRAINT booking_holding_channel,
  DROP CONSTRAINT booking_requester_channel,
  ADD CONSTRAINT booking_holding_channel CHECK (
    channel IN ('luxchange_request', 'luxchange_direct') OR (holding_id IS NOT NULL AND party_id IS NULL)),
  ADD CONSTRAINT booking_requester_channel CHECK (
    channel NOT IN ('luxchange_request', 'luxchange_direct')
    OR (holding_id IS NULL AND stake_id IS NULL AND party_id IS NOT NULL));

CREATE POLICY booking_direct_read ON app.booking FOR SELECT TO authenticated USING (
  channel = 'luxchange_direct'
  AND EXISTS (SELECT 1 FROM app.party_delegation d
               WHERE d.party_id = booking.party_id AND d.user_id = auth.uid() AND d.state = 'active'
                 AND d.valid_from <= now() AND (d.valid_until IS NULL OR now() < d.valid_until))
);

CREATE OR REPLACE FUNCTION app.booking_open() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
AS $$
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
END $$;

CREATE OR REPLACE FUNCTION app.date_occupancy_open() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
AS $$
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
  IF NOT app.occupancy_pair_valid(NEW, v_custody) THEN
    RAISE EXCEPTION 'occupancy and custody pair outside the TECH-023 matrix'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'custody_occupancy_matrix';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app.assert_booking_complete(p_booking uuid) RETURNS void
  LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE b app.booking; v_nights integer; v_longest integer;
BEGIN
  SELECT * INTO STRICT b FROM app.booking WHERE id = p_booking;
  v_nights := b.checkout_date - b.checkin_date;
  IF b.channel = 'luxchange_direct' THEN
    PERFORM app.assert_direct_occupancies(b, true);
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
END $$;

CREATE FUNCTION app.booking_direct_transition_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.kind <> 'advance' AND EXISTS (
    SELECT 1 FROM app.booking b WHERE b.id = NEW.booking_id AND b.channel = 'luxchange_direct'
  ) THEN
    RAISE EXCEPTION 'only advance is enabled for Direct'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_booking_transition';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.booking_direct_transition_guard() FROM PUBLIC;
CREATE TRIGGER booking_direct_transition_guard BEFORE INSERT ON app.booking_state_transition
  FOR EACH ROW EXECUTE FUNCTION app.booking_direct_transition_guard();

CREATE OR REPLACE FUNCTION app.credit_lot_originate() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  op app.operation;
  r app.luxchange_request;
  v_terms_operation uuid;
  v_resolved_at timestamptz;
  v_months text;
BEGIN
  PERFORM app.assert_credits_active();
  PERFORM app.assert_operation_in_transaction(NEW.origin_operation_id);
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.origin_operation_id;
  v_terms_operation := op.id;
  IF op.command = 'accept_request' THEN
    PERFORM app.assert_luxchange_exchange_active();
    r := app.luxchange_request_accepted_write(op.id);
    IF NEW.party_id IS DISTINCT FROM r.holder_party_id
       AND (NEW.party_id IS DISTINCT FROM r.requester_party_id OR r.complement_credits <= 0) THEN
      RAISE EXCEPTION 'only the holder and a requester with a ceded complement originate Credits at acceptance'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_lot_origin';
    END IF;
    IF app.luxchange_request_lot_quantity_matches(r.id, NEW.party_id, NEW.quantity) IS NOT TRUE THEN
      RAISE EXCEPTION 'acceptance originates the exact Credits bound to the Request at send'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_lot_quantity';
    END IF;
    PERFORM app.assert_luxchange_request_cession_complete(r.id, op.id);
    v_terms_operation := r.operation_id;
  ELSE
    IF op.command <> 'deposit_capacity' OR op.acting_party_id IS DISTINCT FROM NEW.party_id
       OR op.actor_user_id IS NULL THEN
      RAISE EXCEPTION 'credits originate only from a deposit or an accepted Request, to the party that acts'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_lot_origin';
    END IF;
    PERFORM app.lock_own_use_representation(op.actor_user_id, NEW.party_id, clock_timestamp());
  END IF;
  -- Coordinate origination with Direct's class 3 lock. Deposit and acceptance already take this share lock.
  PERFORM app.assert_credit_membership(NEW.party_id);
  SELECT s.resolved_at, p.value INTO v_resolved_at, v_months
    FROM app.economic_snapshot s
    JOIN app.economic_snapshot_parameter sp
      ON sp.operation_id = v_terms_operation AND sp.parameter_key = 'credit_validity_months'
    JOIN app.parameter p ON p.id = sp.parameter_id
   WHERE s.operation_id = NEW.origin_operation_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the origination records the credit validity in the snapshot of its operation'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_lot_snapshot_missing';
  END IF;
  IF op.command = 'deposit_capacity' AND NOT app.luxchange_deposit_quantity_matches(op.id, NEW.quantity) THEN
    -- W20 (ADR-0036 §5; BR-201, `01` §20): Créditos = Σ PRL das noites do snapshot × multiplicador do snapshot.
    RAISE EXCEPTION 'deposit credits are the PRL of the snapshot nights times the snapshot multiplier'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_lot_deposit_quantity';
  END IF;
  NEW.originated_at := v_resolved_at;
  NEW.expires_at := app.credit_expires_at(v_resolved_at, v_months::integer);
  NEW.held := 0;
  NEW.consumed := 0;
  NEW.expired := 0;
  NEW.origin_command := op.command;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app.credit_entry_write() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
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
END $$;

CREATE OR REPLACE FUNCTION app.fee_charge_write_request() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE op app.operation; p app.payment; b app.booking;
BEGIN
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  SELECT * INTO STRICT p FROM app.payment WHERE id = NEW.payment_id;
  IF (op.command = 'create_direct') IS DISTINCT FROM (p.direct_intent IS NOT NULL) THEN
    RAISE EXCEPTION 'the payment belongs to the same Luxchange mechanism'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_payment_direct_binding';
  END IF;
  IF op.command = 'create_direct' THEN
    PERFORM app.assert_direct_transaction(op.id);
    SELECT * INTO b FROM app.booking WHERE opened_by_operation = op.id AND channel = 'luxchange_direct';
    IF NOT FOUND OR (p.created_by_user_id, p.payer_party_id, p.idempotency_key)
       IS DISTINCT FROM (op.actor_user_id, op.acting_party_id, op.idempotency_key)
       OR p.direct_intent IS DISTINCT FROM app.direct_snapshot_intent(b)
       OR NEW.prl_total_minor IS DISTINCT FROM (
          SELECT sum(prl.amount_minor) FROM app.economic_snapshot_night n JOIN app.prl ON prl.id = n.prl_id
           WHERE n.operation_id = op.id) THEN
      RAISE EXCEPTION 'the Direct Fee binds the same actor, party, attempt, stay and versions'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_payment_direct_binding';
    END IF;
  END IF;
  IF op.command = 'send_request'
     AND (NOT EXISTS (SELECT 1 FROM app.luxchange_request r
                       WHERE r.operation_id = NEW.operation_id AND r.requester_party_id = NEW.payer_party_id)
          OR NEW.prl_total_minor IS DISTINCT FROM (SELECT sum(l.amount_minor) FROM app.economic_snapshot_night n
                                                     JOIN app.prl l ON l.id = n.prl_id
                                                    WHERE n.operation_id = NEW.operation_id)) THEN
    RAISE EXCEPTION 'the Fee of a Request is charged on the PRL of its requested nights'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_fee_request_nights';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app.settlement_write() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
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
END $$;

CREATE OR REPLACE FUNCTION app.fee_charge_reversal_write() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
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
END $$;

CREATE OR REPLACE FUNCTION app.refund_advance() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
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
END $$;

CREATE OR REPLACE FUNCTION app.assert_luxchange_request_closing_complete(p_transition uuid) RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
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
END $$;

CREATE OR REPLACE FUNCTION app.luxchange_request_transition_check() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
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
END $$;

CREATE OR REPLACE FUNCTION app.luxchange_invariant_breaches()
  RETURNS TABLE (invariant text, operation_id uuid, detail text)
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_operation uuid; v_request app.luxchange_request;
BEGIN
  FOR v_operation IN
    SELECT s.operation_id FROM app.economic_snapshot s JOIN app.operation o ON o.id = s.operation_id
     WHERE o.command = 'create_direct' AND EXISTS (
       SELECT 1 FROM app.booking b WHERE b.opened_by_operation = o.id AND b.channel = 'luxchange_direct')
  LOOP
    BEGIN
      PERFORM app.assert_direct_complete(v_operation, false);
    EXCEPTION WHEN check_violation THEN
      invariant := 'REQ-065/direct';
      operation_id := v_operation;
      detail := SQLERRM;
      RETURN NEXT;
    END;
  END LOOP;
  FOR v_operation IN
    SELECT o.id FROM app.operation o
     WHERE o.command = 'deposit_capacity'
       AND (EXISTS (SELECT 1 FROM app.economic_snapshot s WHERE s.operation_id = o.id)
            OR EXISTS (SELECT 1 FROM app.credit_lot l WHERE l.origin_operation_id = o.id)
            OR EXISTS (SELECT 1 FROM app.date_custody c WHERE c.opened_by_operation = o.id OR c.closed_by_operation = o.id)
            OR EXISTS (SELECT 1 FROM app.booking_state_transition t WHERE t.operation_id = o.id))
     ORDER BY o.id
  LOOP
    BEGIN
      PERFORM app.assert_luxchange_deposit_complete(v_operation);
      -- Sem snapshot, nenhum fato de depósito existe (toda escrita o exige).
      IF NOT EXISTS (SELECT 1 FROM app.economic_snapshot s WHERE s.operation_id = v_operation) THEN
        RAISE EXCEPTION 'deposit facts without snapshot' USING ERRCODE = 'check_violation';
      END IF;
    EXCEPTION WHEN check_violation THEN
      invariant := 'REQ-060/deposit';
      operation_id := v_operation;
      detail := SQLERRM;
      RETURN NEXT;
    END;
  END LOOP;
  -- W21: toda Request com o envio completo; encerrada com o encerramento completo; compromisso ativo só de pendente;
  -- Garantia por liberar só de pendente; Garantia de envio sempre com Request.
  FOR v_request IN SELECT * FROM app.luxchange_request ORDER BY id LOOP
    BEGIN
      PERFORM app.assert_luxchange_request_sent_complete(v_request.id);
      IF v_request.state = 'accepted' THEN
        PERFORM app.assert_luxchange_request_accept_complete(v_request.closed_by_operation, false);
      ELSIF v_request.state <> 'pending' THEN
        PERFORM app.assert_luxchange_request_closing_complete(v_request.last_transition_id);
      ELSIF EXISTS (SELECT 1 FROM app.luxchange_request_complement_unit u
                     WHERE u.request_id = v_request.id AND u.state <> 'active')
         OR EXISTS (SELECT 1 FROM app.luxchange_request_complement_night n
                     WHERE n.request_id = v_request.id AND n.state <> 'active')
         OR EXISTS (SELECT 1 FROM app.credit_entry h JOIN app.credit_entry e ON e.parent_entry_id = h.id
                     WHERE h.operation_id = v_request.operation_id AND h.movement = 'hold') THEN
        RAISE EXCEPTION 'a pending Request keeps its commitments and Guarantee'
          USING ERRCODE = 'check_violation';
      END IF;
    EXCEPTION WHEN check_violation THEN
      invariant := 'PD-012/request';
      operation_id := v_request.operation_id;
      detail := SQLERRM;
      RETURN NEXT;
    END;
  END LOOP;
  FOR v_operation IN
    SELECT DISTINCT e.operation_id FROM app.credit_entry e
     WHERE e.command = 'send_request' AND e.movement = 'hold'
       AND NOT EXISTS (SELECT 1 FROM app.luxchange_request q WHERE q.operation_id = e.operation_id)
     ORDER BY 1
  LOOP
    invariant := 'TECH-071/hold-without-request';
    operation_id := v_operation;
    detail := 'a send_request hold without its Request';
    RETURN NEXT;
  END LOOP;
END $$;

-- migrate:down
-- Uma intenção Direct, ainda que pendente ou falha, é evidência financeira. O schema 74 não pode representá-la.
-- O bloqueio de DDL vem antes da consulta para a prova permanecer verdadeira até remover a coluna.
LOCK TABLE app.booking, app.payment IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.payment WHERE direct_intent IS NOT NULL)
     OR EXISTS (SELECT 1 FROM app.booking WHERE channel = 'luxchange_direct') THEN
    RAISE EXCEPTION 'W23 rollback would discard Direct financial or booking provenance'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_direct_rollback';
  END IF;
END $$;

DROP TRIGGER booking_direct_transition_guard ON app.booking_state_transition;
DROP FUNCTION app.booking_direct_transition_guard();
DROP TRIGGER operation_direct_guard ON app.operation;
DROP FUNCTION app.operation_direct_guard();
DROP POLICY booking_direct_read ON app.booking;
ALTER TABLE app.booking
  DROP CONSTRAINT booking_holding_channel,
  DROP CONSTRAINT booking_requester_channel,
  ADD CONSTRAINT booking_holding_channel CHECK (
    channel = 'luxchange_request' OR (holding_id IS NOT NULL AND party_id IS NULL)),
  ADD CONSTRAINT booking_requester_channel CHECK (
    channel <> 'luxchange_request' OR (holding_id IS NULL AND stake_id IS NULL AND party_id IS NOT NULL));

CREATE OR REPLACE FUNCTION app.luxchange_invariant_breaches()
  RETURNS TABLE (invariant text, operation_id uuid, detail text)
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_operation uuid; v_request app.luxchange_request;
BEGIN
  FOR v_operation IN
    SELECT o.id FROM app.operation o
     WHERE o.command = 'deposit_capacity'
       AND (EXISTS (SELECT 1 FROM app.economic_snapshot s WHERE s.operation_id = o.id)
            OR EXISTS (SELECT 1 FROM app.credit_lot l WHERE l.origin_operation_id = o.id)
            OR EXISTS (SELECT 1 FROM app.date_custody c WHERE c.opened_by_operation = o.id OR c.closed_by_operation = o.id)
            OR EXISTS (SELECT 1 FROM app.booking_state_transition t WHERE t.operation_id = o.id))
     ORDER BY o.id
  LOOP
    BEGIN
      PERFORM app.assert_luxchange_deposit_complete(v_operation);
      -- Sem snapshot, nenhum fato de depósito existe (toda escrita o exige).
      IF NOT EXISTS (SELECT 1 FROM app.economic_snapshot s WHERE s.operation_id = v_operation) THEN
        RAISE EXCEPTION 'deposit facts without snapshot' USING ERRCODE = 'check_violation';
      END IF;
    EXCEPTION WHEN check_violation THEN
      invariant := 'REQ-060/deposit';
      operation_id := v_operation;
      detail := SQLERRM;
      RETURN NEXT;
    END;
  END LOOP;
  -- W21: toda Request com o envio completo; encerrada com o encerramento completo; compromisso ativo só de pendente;
  -- Garantia por liberar só de pendente; Garantia de envio sempre com Request.
  FOR v_request IN SELECT * FROM app.luxchange_request ORDER BY id LOOP
    BEGIN
      PERFORM app.assert_luxchange_request_sent_complete(v_request.id);
      IF v_request.state = 'accepted' THEN
        PERFORM app.assert_luxchange_request_accept_complete(v_request.closed_by_operation, false);
      ELSIF v_request.state <> 'pending' THEN
        PERFORM app.assert_luxchange_request_closing_complete(v_request.last_transition_id);
      ELSIF EXISTS (SELECT 1 FROM app.luxchange_request_complement_unit u
                     WHERE u.request_id = v_request.id AND u.state <> 'active')
         OR EXISTS (SELECT 1 FROM app.luxchange_request_complement_night n
                     WHERE n.request_id = v_request.id AND n.state <> 'active')
         OR EXISTS (SELECT 1 FROM app.credit_entry h JOIN app.credit_entry e ON e.parent_entry_id = h.id
                     WHERE h.operation_id = v_request.operation_id AND h.movement = 'hold') THEN
        RAISE EXCEPTION 'a pending Request keeps its commitments and Guarantee'
          USING ERRCODE = 'check_violation';
      END IF;
    EXCEPTION WHEN check_violation THEN
      invariant := 'PD-012/request';
      operation_id := v_request.operation_id;
      detail := SQLERRM;
      RETURN NEXT;
    END;
  END LOOP;
  FOR v_operation IN
    SELECT DISTINCT e.operation_id FROM app.credit_entry e
     WHERE e.command = 'send_request' AND e.movement = 'hold'
       AND NOT EXISTS (SELECT 1 FROM app.luxchange_request q WHERE q.operation_id = e.operation_id)
     ORDER BY 1
  LOOP
    invariant := 'TECH-071/hold-without-request';
    operation_id := v_operation;
    detail := 'a send_request hold without its Request';
    RETURN NEXT;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION app.luxchange_request_transition_check() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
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
END $$;

CREATE OR REPLACE FUNCTION app.assert_luxchange_request_closing_complete(p_transition uuid) RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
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
                       AND (op.command <> 'accept_request'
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
END $$;

CREATE OR REPLACE FUNCTION app.refund_advance() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- ADR-0037 §8: record the obligation now; resolve it in a later transaction.
  IF (NEW.state, NEW.provider_refund_id) IS DISTINCT FROM (OLD.state, OLD.provider_refund_id)
     AND EXISTS (SELECT 1 FROM app.operation o WHERE o.id = OLD.operation_id AND o.command = 'accept_request')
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
END $$;

CREATE OR REPLACE FUNCTION app.fee_charge_reversal_write() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE op app.operation; fee_op app.operation; v_payment uuid;
BEGIN
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  -- Desfechos pré-aceite do PD-006 (TECH-051/TECH-090) e o encerramento por inelegibilidade (W21).
  IF op.command NOT IN ('withdraw_request', 'reject_request', 'accept_request', 'expire_requests',
                        'close_ineligible_request', 'send_request') THEN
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
END $$;

CREATE OR REPLACE FUNCTION app.settlement_write() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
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
  IF app.acts_as_schema_owner() AND (op.command <> 'accept_request' OR NEW.kind IS DISTINCT FROM 'luxchange_fee') THEN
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
END $$;

CREATE OR REPLACE FUNCTION app.fee_charge_write_request() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (SELECT o.command FROM app.operation o WHERE o.id = NEW.operation_id) = 'send_request'
     AND (NOT EXISTS (SELECT 1 FROM app.luxchange_request r
                       WHERE r.operation_id = NEW.operation_id AND r.requester_party_id = NEW.payer_party_id)
          OR NEW.prl_total_minor IS DISTINCT FROM (SELECT sum(l.amount_minor) FROM app.economic_snapshot_night n
                                                     JOIN app.prl l ON l.id = n.prl_id
                                                    WHERE n.operation_id = NEW.operation_id)) THEN
    RAISE EXCEPTION 'the Fee of a Request is charged on the PRL of its requested nights'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_fee_request_nights';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app.credit_entry_write() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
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
                      'reject_request', 'accept_request') THEN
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
END $$;

CREATE OR REPLACE FUNCTION app.credit_lot_originate() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  op app.operation;
  r app.luxchange_request;
  v_terms_operation uuid;
  v_resolved_at timestamptz;
  v_months text;
BEGIN
  PERFORM app.assert_credits_active();
  PERFORM app.assert_operation_in_transaction(NEW.origin_operation_id);
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.origin_operation_id;
  v_terms_operation := op.id;
  IF op.command = 'accept_request' THEN
    PERFORM app.assert_luxchange_exchange_active();
    r := app.luxchange_request_accepted_write(op.id);
    IF NEW.party_id IS DISTINCT FROM r.holder_party_id
       AND (NEW.party_id IS DISTINCT FROM r.requester_party_id OR r.complement_credits <= 0) THEN
      RAISE EXCEPTION 'only the holder and a requester with a ceded complement originate Credits at acceptance'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_lot_origin';
    END IF;
    IF app.luxchange_request_lot_quantity_matches(r.id, NEW.party_id, NEW.quantity) IS NOT TRUE THEN
      RAISE EXCEPTION 'acceptance originates the exact Credits bound to the Request at send'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxchange_request_lot_quantity';
    END IF;
    PERFORM app.assert_luxchange_request_cession_complete(r.id, op.id);
    v_terms_operation := r.operation_id;
  ELSE
    IF op.command <> 'deposit_capacity' OR op.acting_party_id IS DISTINCT FROM NEW.party_id
       OR op.actor_user_id IS NULL THEN
      RAISE EXCEPTION 'credits originate only from a deposit or an accepted Request, to the party that acts'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_lot_origin';
    END IF;
    PERFORM app.lock_own_use_representation(op.actor_user_id, NEW.party_id, clock_timestamp());
  END IF;
  SELECT s.resolved_at, p.value INTO v_resolved_at, v_months
    FROM app.economic_snapshot s
    JOIN app.economic_snapshot_parameter sp
      ON sp.operation_id = v_terms_operation AND sp.parameter_key = 'credit_validity_months'
    JOIN app.parameter p ON p.id = sp.parameter_id
   WHERE s.operation_id = NEW.origin_operation_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the origination records the credit validity in the snapshot of its operation'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_lot_snapshot_missing';
  END IF;
  IF op.command = 'deposit_capacity' AND NOT app.luxchange_deposit_quantity_matches(op.id, NEW.quantity) THEN
    -- W20 (ADR-0036 §5; BR-201, `01` §20): Créditos = Σ PRL das noites do snapshot × multiplicador do snapshot.
    RAISE EXCEPTION 'deposit credits are the PRL of the snapshot nights times the snapshot multiplier'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'credit_lot_deposit_quantity';
  END IF;
  NEW.originated_at := v_resolved_at;
  NEW.expires_at := app.credit_expires_at(v_resolved_at, v_months::integer);
  NEW.held := 0;
  NEW.consumed := 0;
  NEW.expired := 0;
  NEW.origin_command := op.command;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app.assert_booking_complete(p_booking uuid) RETURNS void
  LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE b app.booking; v_nights integer; v_longest integer;
BEGIN
  SELECT * INTO STRICT b FROM app.booking WHERE id = p_booking;
  v_nights := b.checkout_date - b.checkin_date;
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
END $$;

CREATE OR REPLACE FUNCTION app.date_occupancy_open() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
AS $$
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
  IF NOT app.occupancy_pair_valid(NEW, v_custody) THEN
    RAISE EXCEPTION 'occupancy and custody pair outside the TECH-023 matrix'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'custody_occupancy_matrix';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app.booking_open() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_at timestamptz := clock_timestamp();
  op app.operation;
  h app.holding;
  r app.luxchange_request;
  v_nights integer;
  v_sealed integer;
  v_first_checkin timestamptz;
BEGIN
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
END $$;

CREATE OR REPLACE FUNCTION app.economic_snapshot_operation_constraint() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.assert_luxchange_deposit_complete(NEW.operation_id);
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION app.economic_snapshot_parameter_write() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_resolved_at timestamptz; v_in_force uuid;
BEGIN
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  SELECT s.resolved_at INTO STRICT v_resolved_at FROM app.economic_snapshot s WHERE s.operation_id = NEW.operation_id;
  SELECT v.id INTO v_in_force FROM app.parameter_at(NEW.parameter_key, NULL, v_resolved_at) v;
  IF v_in_force IS DISTINCT FROM NEW.parameter_id THEN
    RAISE EXCEPTION 'the snapshot records the global version in force when the terms were resolved'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'economic_snapshot_parameter_version';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app.economic_snapshot_policy_write() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE op app.operation; v_resolved timestamptz; v_policy uuid;
BEGIN
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  IF op.command <> 'send_request' THEN
    RAISE EXCEPTION 'only a Request records its accepted policy in the snapshot (W21)'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'economic_snapshot_policy_mechanism';
  END IF;
  IF NOT app.economic_snapshot_in_current_transaction(NEW.operation_id) THEN
    RAISE EXCEPTION 'the accepted policy is recorded in the transaction of the snapshot'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'economic_snapshot_policy_transaction';
  END IF;
  SELECT s.resolved_at INTO STRICT v_resolved FROM app.economic_snapshot s WHERE s.operation_id = NEW.operation_id;
  SELECT p.id INTO v_policy FROM app.commercial_policy_at('luxchange_request', v_resolved) p;
  IF v_policy IS DISTINCT FROM NEW.policy_id THEN
    RAISE EXCEPTION 'the snapshot records the Request policy in force when the terms were resolved'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'economic_snapshot_policy_version';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app.payment_advance()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  -- W21 (ADR-0037 §10): sem a K5 — objeto preexistente; nada novo é criado aqui.
  IF (NEW.id, NEW.payer_party_id, NEW.created_by_user_id, NEW.purpose, NEW.amount_minor, NEW.currency, NEW.provider,
      NEW.idempotency_key, NEW.request_hash, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.payer_party_id, OLD.created_by_user_id, OLD.purpose, OLD.amount_minor, OLD.currency, OLD.provider,
      OLD.idempotency_key, OLD.request_hash, OLD.created_at) THEN
    RAISE EXCEPTION 'a payment keeps its payer, purpose, amount and provider'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_payment_immutable';
  END IF;
  IF OLD.provider_payment_id IS NOT NULL AND NEW.provider_payment_id IS DISTINCT FROM OLD.provider_payment_id THEN
    RAISE EXCEPTION 'the provider reference is recorded once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_payment_reference_once';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    IF OLD.state <> 'pending' OR NEW.state NOT IN ('approved', 'failed') THEN
      RAISE EXCEPTION 'payment states only move forward: % -> %', OLD.state, NEW.state
        USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_payment_state_regression';
    END IF;
    NEW.resolved_at := clock_timestamp();
  ELSE
    NEW.resolved_at := OLD.resolved_at;
  END IF;
  IF NEW.state = 'approved' AND NEW.provider_payment_id IS NULL THEN
    RAISE EXCEPTION 'an approved payment carries the provider reference'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_payment_reference_required';
  END IF;
  RETURN NEW;
END $function$
;

CREATE OR REPLACE FUNCTION app.payment_open() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.assert_payments_active();
  IF NEW.state IS DISTINCT FROM 'pending' OR NEW.provider_payment_id IS NOT NULL OR NEW.resolved_at IS NOT NULL THEN
    RAISE EXCEPTION 'a payment opens pending, before any provider reference'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_payment_opening';
  END IF;
  PERFORM app.lock_own_use_representation(NEW.created_by_user_id, NEW.payer_party_id, clock_timestamp());
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;

DROP FUNCTION app.assert_direct_complete(uuid,boolean);
DROP FUNCTION app.assert_direct_occupancies(app.booking,boolean);
DROP FUNCTION app.assert_direct_snapshot_current(app.booking);
DROP FUNCTION app.direct_debit_quantity(uuid);
DROP FUNCTION app.lock_direct_lots(uuid);
DROP FUNCTION app.direct_rescan(uuid,date,date,uuid[]);
DROP FUNCTION app.direct_pending_requests(uuid,date,date);
DROP FUNCTION app.lock_direct_membership(uuid);
DROP FUNCTION app.assert_direct_transaction(uuid);
DROP FUNCTION app.direct_snapshot_intent(app.booking);
DROP FUNCTION app.direct_intent_valid(jsonb);
ALTER TABLE app.payment DROP COLUMN direct_intent;
