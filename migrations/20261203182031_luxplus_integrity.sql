-- migrate:up
-- W24/E1 Luxplus [REQ-066, REQ-070, REQ-097, REQ-103, PD-009; BR-180, BR-182, BR-240–BR-245, BR-352, BR-361;
-- TECH-001, TECH-023, TECH-031, TECH-033, TECH-051, TECH-053/054, TECH-080–083; CONC-7]. Plano: docs/plan/w24-luxplus.md.
-- Compra em dinheiro de noites que já são Inventário Luxtory, num só COMMIT: reserva `luxplus` confirmada da party que
-- age, uma ocupação por noite sobre a custódia `luxtory/inventory` vigente, snapshot com as versões exatas (PRL por
-- noite, `luxplus_discount_rate`, política `luxplus`) e settlement `luxplus` (receita Luxtory) vinculado ao pagamento
-- aprovado. Nenhum efeito em custódia, Direito de Uso, Créditos, Fee ou Request; nenhuma remuneração ao cedente.
-- Preço = HALF_UP(Σ PRL × (1 − desconto)), um único arredondamento (D1 global, D2 [0, 1), D3 revisão estrita).
-- Reusa a constraint diferida do snapshot (W20/W23), as travas TECH-053 e o Billing em duas fases (W19). As funções
-- existentes ganham só o ramo Luxplus; o restante do corpo é o da migration anterior. `search_path` fixo em toda função.

-- K8 (sem linha): toda escrita Luxplus nova pelo papel da aplicação exige a K5 `payments` e a K8 `luxplus`.
ALTER TABLE app.capability_activation
  DROP CONSTRAINT capability_activation_capability_check,
  ADD CONSTRAINT capability_activation_capability_check
    CHECK (capability IN ('own_use_booking', 'own_use_lifecycle', 'luxtory_selection', 'credits', 'payments',
                          'luxchange_deposit', 'luxchange_exchange', 'luxplus'));

CREATE FUNCTION app.assert_luxplus_active() RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.acts_as_schema_owner()
     AND NOT EXISTS (SELECT 1 FROM app.capability_activation WHERE capability = 'luxplus') THEN
    RAISE EXCEPTION 'Luxplus is not activated'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'luxplus_not_activated';
  END IF;
END $$;

-- D1/D2 (fundador, 2026-12-03): desconto global único, versionado por `set_parameter`, na faixa [0, 1). Ausente bloqueia
-- (TECH-001); `0` só quando publicado. Forma canônica e precisão iguais às do percentual do Fee; os validadores das
-- demais chaves não mudam.
ALTER TABLE app.parameter
  DROP CONSTRAINT parameter_key_check,
  ADD CONSTRAINT parameter_key_check CHECK (key IN ('guest_rules', 'credit_multiplier', 'credit_validity_months',
    'luxchange_fee_rate', 'luxchange_fee_minimum', 'request_deadline_hours', 'membership_base_annual_price',
    'luxplus_discount_rate')),
  ADD CONSTRAINT parameter_discount_value CHECK (
    key <> 'luxplus_discount_rate' OR value ~ '^(0|0[.][0-9]{0,5}[1-9])$');
ALTER TABLE app.economic_snapshot_parameter
  DROP CONSTRAINT economic_snapshot_parameter_key_check,
  ADD CONSTRAINT economic_snapshot_parameter_key_check CHECK (parameter_key IN ('credit_multiplier',
    'credit_validity_months', 'luxchange_fee_rate', 'luxchange_fee_minimum', 'request_deadline_hours',
    'membership_base_annual_price', 'luxplus_discount_rate'));

-- Finalidade `luxplus` com intenção imutável (versão, Second Home, período e IDs das versões vinculadas). A tentativa
-- continua sendo (created_by_user_id, idempotency_key); o UUID do pagamento continua sendo a chave PSP.
ALTER TABLE app.payment
  DROP CONSTRAINT billing_payment_purpose,
  ADD CONSTRAINT billing_payment_purpose CHECK (purpose IN ('luxchange_fee', 'luxplus')),
  ADD COLUMN luxplus_intent jsonb,
  ADD CONSTRAINT billing_payment_luxplus_intent_presence CHECK ((purpose = 'luxplus') = (luxplus_intent IS NOT NULL));
GRANT INSERT (luxplus_intent) ON app.payment TO luxtory_app;

-- Vínculo pagamento ↔ compra: o settlement `luxplus` é o próprio desfecho do pagamento (sem fase "cobrado e não apurado").
-- Um pagamento apura no máximo uma compra; só o Luxplus usa a coluna. Append-only preservado.
ALTER TABLE app.settlement
  ADD COLUMN payment_id uuid REFERENCES app.payment(id),
  ADD CONSTRAINT settlement_payment_link CHECK ((payment_id IS NOT NULL) = (kind = 'luxplus')),
  ADD CONSTRAINT conflict_payment_settlement UNIQUE (payment_id);
GRANT INSERT (payment_id) ON app.settlement TO luxtory_app;

-- Reserva Luxplus pertence à party que age, nunca a uma holding ou Ação (como Request e Direct).
ALTER TABLE app.booking
  DROP CONSTRAINT booking_holding_channel,
  DROP CONSTRAINT booking_requester_channel,
  ADD CONSTRAINT booking_holding_channel CHECK (
    channel IN ('luxchange_request', 'luxchange_direct', 'luxplus') OR (holding_id IS NOT NULL AND party_id IS NULL)),
  ADD CONSTRAINT booking_requester_channel CHECK (
    channel NOT IN ('luxchange_request', 'luxchange_direct', 'luxplus')
    OR (holding_id IS NULL AND stake_id IS NULL AND party_id IS NOT NULL));

CREATE FUNCTION app.luxplus_intent_valid(p_intent jsonb) RETURNS boolean
  LANGUAGE plpgsql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_checkin date;
  v_checkout date;
BEGIN
  IF jsonb_typeof(p_intent) <> 'object' OR octet_length(p_intent::text) > 20000
     OR app.commercial_policy_sorted_keys(p_intent) IS DISTINCT FROM
        ARRAY['checkin', 'checkout', 'parameter_ids', 'policy_id', 'prl_ids', 'second_home_id', 'version']
     OR p_intent->'version' IS DISTINCT FROM '1'::jsonb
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
     AND app.commercial_policy_sorted_keys(p_intent->'parameter_ids') = ARRAY['luxplus_discount_rate']
     AND NOT EXISTS (
       SELECT 1 FROM (
         SELECT p_intent->'second_home_id' AS value UNION ALL SELECT p_intent->'policy_id'
         UNION ALL SELECT value FROM jsonb_each(p_intent->'parameter_ids')
         UNION ALL SELECT value FROM jsonb_array_elements(p_intent->'prl_ids')
       ) ids WHERE jsonb_typeof(value) <> 'string' OR value #>> '{}' !~ v_uuid);
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
  RETURN false;
END $$;

-- Única regra de preço no banco (TECH-031, TECH-033): HALF_UP(Σ PRL × (1 − desconto)) das versões nomeadas na intenção,
-- com um arredondamento só, no valor final (`round` afasta do zero = HALF_UP para positivos). NULL quando alguma versão
-- não corresponde à noite, à chave ou ao mecanismo (nada é presumido).
CREATE FUNCTION app.luxplus_intent_price(p_intent jsonb) RETURNS numeric
  LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_count bigint; v_total numeric; v_rate text;
BEGIN
  IF app.luxplus_intent_valid(p_intent) IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  SELECT count(*), sum(p.amount_minor) INTO v_count, v_total
    FROM jsonb_array_elements_text(p_intent->'prl_ids') WITH ORDINALITY e(id, n)
    JOIN app.prl p ON p.id = e.id::uuid AND p.second_home_id = (p_intent->>'second_home_id')::uuid
     AND p.stay_date = (p_intent->>'checkin')::date + (e.n::integer - 1) AND p.currency = 'BRL';
  SELECT d.value INTO v_rate FROM app.parameter d
   WHERE d.id = (p_intent->'parameter_ids'->>'luxplus_discount_rate')::uuid
     AND d.key = 'luxplus_discount_rate' AND d.second_home_id IS NULL;
  IF v_count IS DISTINCT FROM jsonb_array_length(p_intent->'prl_ids')::bigint OR v_rate IS NULL
     OR NOT EXISTS (SELECT 1 FROM app.commercial_policy c
                     WHERE c.id = (p_intent->>'policy_id')::uuid AND c.mechanism = 'luxplus') THEN
    RETURN NULL;
  END IF;
  RETURN round(v_total * (1 - v_rate::numeric));
END $$;

CREATE FUNCTION app.luxplus_snapshot_intent(b app.booking) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'version', 1, 'second_home_id', b.second_home_id,
    'checkin', to_char(b.checkin_date, 'YYYY-MM-DD'),
    'checkout', to_char(b.checkout_date, 'YYYY-MM-DD'),
    'parameter_ids', (SELECT jsonb_object_agg(s.parameter_key, s.parameter_id)
                       FROM app.economic_snapshot_parameter s WHERE s.operation_id = b.opened_by_operation),
    'policy_id', (SELECT s.policy_id FROM app.economic_snapshot_policy s
                   WHERE s.operation_id = b.opened_by_operation),
    'prl_ids', (SELECT jsonb_agg(n.prl_id ORDER BY n.stay_date)
                 FROM app.economic_snapshot_night n WHERE n.operation_id = b.opened_by_operation))
$$;

CREATE FUNCTION app.assert_luxplus_transaction(p_operation uuid) RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.economic_snapshot_in_current_transaction(p_operation) THEN
    RAISE EXCEPTION 'Luxplus effects belong to the transaction of the snapshot'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_transaction';
  END IF;
END $$;

-- TECH-053 classe 3, modo compartilhado: o Luxplus não origina nem consome Créditos; basta excluir a suspensão concorrente
-- até o COMMIT (TECH-051, BR-195). Compatível com o modo do executor e conflitante com o modo exclusivo do Direct.
CREATE FUNCTION app.lock_luxplus_membership(p_party uuid) RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_state text;
BEGIN
  SELECT state INTO v_state FROM app.membership WHERE party_id = p_party FOR SHARE;
  IF v_state IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Luxplus requires an eligible Membership'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_membership_ineligible';
  END IF;
END $$;

-- D3: as versões efetivas podem mudar pelo relógio, mesmo sob as travas dos publicadores. Confere no instante da
-- confirmação: cobertura exata das noites, só a chave do desconto, política `luxplus` e noites seladas e futuras.
CREATE FUNCTION app.assert_luxplus_snapshot_current(b app.booking) RETURNS timestamptz
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_at timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('app.commercial_policy:luxplus', 0));
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('app.parameter:luxplus_discount_rate:global', 0));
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
       SELECT 1 FROM app.economic_snapshot_parameter s WHERE s.operation_id = b.opened_by_operation
         AND s.parameter_key <> 'luxplus_discount_rate')
     OR NOT EXISTS (
       SELECT 1 FROM app.economic_snapshot_parameter s
         JOIN app.parameter_at('luxplus_discount_rate', NULL, v_at) p ON p.id = s.parameter_id
        WHERE s.operation_id = b.opened_by_operation AND s.parameter_key = 'luxplus_discount_rate')
     OR NOT EXISTS (
       SELECT 1 FROM app.economic_snapshot_policy s JOIN app.commercial_policy_at('luxplus', v_at) p
         ON p.id = s.policy_id WHERE s.operation_id = b.opened_by_operation) THEN
    RAISE EXCEPTION 'Luxplus requires the complete, current economic revision'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_revision';
  END IF;

  IF (SELECT count(*) FROM app.second_home_date d WHERE d.second_home_id = b.second_home_id
       AND d.stay_date >= b.checkin_date AND d.stay_date < b.checkout_date AND d.checkin_at > v_at)
       <> b.checkout_date - b.checkin_date THEN
    RAISE EXCEPTION 'each Luxplus night is sealed and still future'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_future';
  END IF;
  RETURN v_at;
END $$;

CREATE FUNCTION app.assert_luxplus_occupancies(b app.booking, p_at_confirmation boolean) RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (SELECT count(DISTINCT o.stay_date) FROM app.date_occupancy o
       JOIN app.date_custody c ON c.id = o.custody_id
      WHERE o.booking_id = b.id AND o.channel = 'luxplus' AND o.opened_by_operation = b.opened_by_operation
        AND o.second_home_id = b.second_home_id AND o.stay_date >= b.checkin_date AND o.stay_date < b.checkout_date
        AND (NOT p_at_confirmation OR (o.released_at IS NULL AND c.closed_at IS NULL))
        AND c.opened_by_operation <> b.opened_by_operation AND app.occupancy_pair_valid(o, c))
      <> b.checkout_date - b.checkin_date
     OR (SELECT count(*) FROM app.date_occupancy o
          WHERE o.booking_id = b.id OR o.opened_by_operation = b.opened_by_operation)
      <> b.checkout_date - b.checkin_date THEN
    RAISE EXCEPTION 'Luxplus has exactly one occupancy on existing Luxtory Inventory per night'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_occupancies';
  END IF;
END $$;

-- Garantias financeiras 1–3 e 5 sob a trava do pagamento (classe 8), compartilhada com o estorno: pagamento aprovado
-- da finalidade `luxplus`, do mesmo autor, party e tentativa da operação, com a intenção igual ao snapshot, pelo preço
-- das versões vinculadas e sem estorno. A receita é da Luxtory (beneficiário nulo, BR-242).
CREATE FUNCTION app.assert_luxplus_settlement(s app.settlement, op app.operation) RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE b app.booking; p app.payment; v_intent jsonb;
BEGIN
  PERFORM app.assert_luxplus_active();
  IF op.command <> 'buy_luxplus' OR s.kind IS DISTINCT FROM 'luxplus' OR s.payment_id IS NULL
     OR s.beneficiary_party_id IS NOT NULL OR s.fee_charge_id IS NOT NULL THEN
    RAISE EXCEPTION 'only a Luxplus purchase settles Luxplus revenue, against its payment'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_settlement';
  END IF;
  PERFORM app.assert_luxplus_transaction(op.id);
  SELECT * INTO b FROM app.booking WHERE opened_by_operation = op.id AND channel = 'luxplus';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Luxplus settles after opening its booking'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_booking';
  END IF;
  SELECT * INTO p FROM app.payment WHERE id = s.payment_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM app.refund r WHERE r.payment_id = p.id) THEN
    RAISE EXCEPTION 'a payment under refund never confirms a Luxplus purchase'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_refunded';
  END IF;
  v_intent := app.luxplus_snapshot_intent(b);
  IF p.state IS DISTINCT FROM 'approved' OR p.purpose IS DISTINCT FROM 'luxplus'
     OR p.luxplus_intent IS DISTINCT FROM v_intent
     OR (p.created_by_user_id, p.payer_party_id, p.idempotency_key)
        IS DISTINCT FROM (op.actor_user_id, op.acting_party_id, op.idempotency_key)
     OR (s.amount_minor, s.currency) IS DISTINCT FROM (p.amount_minor, p.currency)
     OR app.luxplus_intent_price(v_intent) IS DISTINCT FROM p.amount_minor THEN
    RAISE EXCEPTION 'Luxplus settles its price against the matching approved payment of the purchase'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_payment_binding';
  END IF;
END $$;

-- Completude no COMMIT (constraint diferida do snapshot) e invariante do módulo Booking.
CREATE FUNCTION app.assert_luxplus_complete(p_operation uuid, p_at_confirmation boolean) RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE op app.operation; b app.booking; s app.settlement; p app.payment; v_intent jsonb;
BEGIN
  SELECT * INTO STRICT op FROM app.operation WHERE id = p_operation;
  IF op.command <> 'buy_luxplus' THEN
    RETURN;
  END IF;
  SELECT * INTO b FROM app.booking WHERE opened_by_operation = op.id;
  IF (p_at_confirmation AND op.state <> 'committed') OR b.id IS NULL
     OR b.channel <> 'luxplus' OR (p_at_confirmation AND b.state <> 'confirmed')
     OR b.party_id IS DISTINCT FROM op.acting_party_id OR b.second_home_id IS DISTINCT FROM op.second_home_id
     OR b.holding_id IS NOT NULL OR b.stake_id IS NOT NULL THEN
    RAISE EXCEPTION 'Luxplus completes with a confirmed booking of the acting party'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_booking';
  END IF;
  PERFORM app.assert_luxplus_occupancies(b, p_at_confirmation);
  v_intent := app.luxplus_snapshot_intent(b);
  IF app.luxplus_intent_valid(v_intent) IS NOT TRUE THEN
    RAISE EXCEPTION 'Luxplus records its nights, discount and policy in its snapshot'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_revision';
  END IF;
  SELECT * INTO s FROM app.settlement x WHERE x.operation_id = op.id AND x.kind = 'luxplus';
  SELECT * INTO p FROM app.payment WHERE id = s.payment_id;
  IF s.id IS NULL OR p.id IS NULL
     OR EXISTS (SELECT 1 FROM app.settlement x WHERE x.operation_id = op.id AND x.id <> s.id)
     OR p.state IS DISTINCT FROM 'approved' OR p.purpose IS DISTINCT FROM 'luxplus'
     OR p.luxplus_intent IS DISTINCT FROM v_intent
     OR (p.created_by_user_id, p.payer_party_id, p.idempotency_key)
        IS DISTINCT FROM (op.actor_user_id, op.acting_party_id, op.idempotency_key)
     OR (s.amount_minor, s.currency, s.beneficiary_party_id) IS DISTINCT FROM (p.amount_minor, p.currency, NULL::uuid)
     OR app.luxplus_intent_price(v_intent) IS DISTINCT FROM p.amount_minor
     OR EXISTS (SELECT 1 FROM app.refund x WHERE x.payment_id = p.id) THEN
    RAISE EXCEPTION 'Luxplus has a matching approved payment and Luxtory settlement'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_finance';
  END IF;
  IF EXISTS (SELECT 1 FROM app.date_custody c WHERE c.opened_by_operation = op.id OR c.closed_by_operation = op.id)
     OR EXISTS (SELECT 1 FROM app.use_right_ledger e WHERE e.operation_id = op.id)
     OR EXISTS (SELECT 1 FROM app.credit_lot l WHERE l.origin_operation_id = op.id)
     OR EXISTS (SELECT 1 FROM app.credit_entry e WHERE e.operation_id = op.id)
     OR EXISTS (SELECT 1 FROM app.booking_state_transition t WHERE t.operation_id = op.id)
     OR EXISTS (SELECT 1 FROM app.fee_charge f WHERE f.operation_id = op.id)
     OR EXISTS (SELECT 1 FROM app.fee_charge_reversal r WHERE r.operation_id = op.id)
     OR EXISTS (SELECT 1 FROM app.refund r WHERE r.operation_id = op.id)
     OR EXISTS (SELECT 1 FROM app.luxchange_request_transition t WHERE t.operation_id = op.id) THEN
    RAISE EXCEPTION 'Luxplus preserves custody and never touches use rights, Credits, Fees or Requests'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_side_effect';
  END IF;
END $$;

CREATE FUNCTION app.luxplus_breach(p_operation uuid) RETURNS text
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.assert_luxplus_complete(p_operation, false);
  RETURN NULL;
EXCEPTION WHEN check_violation THEN
  RETURN SQLERRM;
END $$;

CREATE FUNCTION app.operation_luxplus_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state NOT IN ('pending', 'failed') THEN
      RAISE EXCEPTION 'Luxplus cannot open committed'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_transaction';
    END IF;
  ELSIF NEW.state = 'committed' THEN
    PERFORM app.assert_luxplus_transaction(NEW.id);
  ELSIF NEW.state = 'compensated' AND app.economic_snapshot_in_current_transaction(NEW.id) THEN
    RAISE EXCEPTION 'Luxplus must commit its purchase before compensation'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_transaction';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER operation_luxplus_guard BEFORE INSERT OR UPDATE ON app.operation
  FOR EACH ROW WHEN (NEW.command = 'buy_luxplus') EXECUTE FUNCTION app.operation_luxplus_guard();

-- Cancelamento, no-show e exceção dependem da P-11: na W24 a reserva Luxplus só avança no tempo.
CREATE FUNCTION app.booking_luxplus_transition_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.kind <> 'advance' AND EXISTS (
    SELECT 1 FROM app.booking b WHERE b.id = NEW.booking_id AND b.channel = 'luxplus'
  ) THEN
    RAISE EXCEPTION 'only advance is enabled for Luxplus'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_booking_transition';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER booking_luxplus_transition_guard BEFORE INSERT ON app.booking_state_transition
  FOR EACH ROW EXECUTE FUNCTION app.booking_luxplus_transition_guard();

-- Leitura da reserva pela party representada (padrão `booking_direct_read`).
CREATE POLICY booking_luxplus_read ON app.booking FOR SELECT TO authenticated USING (
  channel = 'luxplus'
  AND EXISTS (SELECT 1 FROM app.party_delegation d
               WHERE d.party_id = booking.party_id AND d.user_id = auth.uid() AND d.state = 'active'
                 AND d.valid_from <= now() AND (d.valid_until IS NULL OR now() < d.valid_until))
);

REVOKE ALL ON FUNCTION app.assert_luxplus_active(), app.luxplus_intent_valid(jsonb), app.luxplus_intent_price(jsonb),
  app.luxplus_snapshot_intent(app.booking), app.assert_luxplus_transaction(uuid), app.lock_luxplus_membership(uuid),
  app.assert_luxplus_snapshot_current(app.booking), app.assert_luxplus_occupancies(app.booking,boolean),
  app.assert_luxplus_settlement(app.settlement,app.operation), app.assert_luxplus_complete(uuid,boolean),
  app.luxplus_breach(uuid), app.operation_luxplus_guard(), app.booking_luxplus_transition_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.assert_luxplus_active(), app.luxplus_intent_valid(jsonb), app.luxplus_intent_price(jsonb),
  app.luxplus_snapshot_intent(app.booking), app.assert_luxplus_transaction(uuid), app.lock_luxplus_membership(uuid),
  app.assert_luxplus_snapshot_current(app.booking), app.assert_luxplus_occupancies(app.booking,boolean),
  app.assert_luxplus_settlement(app.settlement,app.operation), app.assert_luxplus_complete(uuid,boolean),
  app.luxplus_breach(uuid) TO luxtory_app;

-- Funções existentes: corpo da migration anterior + ramo Luxplus.
CREATE OR REPLACE FUNCTION app.payment_open()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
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
  -- W24 (REQ-070): intenção Luxplus canônica e valor = preço das versões vinculadas, antes de qualquer chamada ao PSP.
  IF NEW.purpose = 'luxplus' OR NEW.luxplus_intent IS NOT NULL THEN
    PERFORM app.assert_luxplus_active();
    IF NEW.purpose IS DISTINCT FROM 'luxplus' OR NEW.direct_intent IS NOT NULL
       OR app.luxplus_intent_valid(NEW.luxplus_intent) IS NOT TRUE THEN
      RAISE EXCEPTION 'a Luxplus payment has one canonical, versioned purchase intent'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_payment_luxplus_intent';
    END IF;
    IF app.luxplus_intent_price(NEW.luxplus_intent) IS DISTINCT FROM NEW.amount_minor THEN
      RAISE EXCEPTION 'a Luxplus payment charges the price of its bound versions'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_payment_luxplus_amount';
    END IF;
  END IF;
  IF NEW.state IS DISTINCT FROM 'pending' OR NEW.provider_payment_id IS NOT NULL OR NEW.resolved_at IS NOT NULL THEN
    RAISE EXCEPTION 'a payment opens pending, before any provider reference'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_payment_opening';
  END IF;
  PERFORM app.lock_own_use_representation(NEW.created_by_user_id, NEW.payer_party_id, clock_timestamp());
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.payment_advance()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  -- W21 (ADR-0037 §10): sem a K5 — objeto preexistente; nada novo é criado aqui.
  IF (NEW.id, NEW.payer_party_id, NEW.created_by_user_id, NEW.purpose, NEW.amount_minor, NEW.currency, NEW.provider,
      NEW.idempotency_key, NEW.request_hash, NEW.created_at, NEW.direct_intent, NEW.luxplus_intent)
     IS DISTINCT FROM
     (OLD.id, OLD.payer_party_id, OLD.created_by_user_id, OLD.purpose, OLD.amount_minor, OLD.currency, OLD.provider,
      OLD.idempotency_key, OLD.request_hash, OLD.created_at, OLD.direct_intent, OLD.luxplus_intent) THEN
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

CREATE OR REPLACE FUNCTION app.economic_snapshot_parameter_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE v_resolved_at timestamptz; v_in_force uuid;
BEGIN
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  IF EXISTS (SELECT 1 FROM app.operation WHERE id = NEW.operation_id AND command = 'create_direct') THEN
    PERFORM app.assert_direct_transaction(NEW.operation_id);
  END IF;
  IF EXISTS (SELECT 1 FROM app.operation WHERE id = NEW.operation_id AND command = 'buy_luxplus') THEN
    PERFORM app.assert_luxplus_transaction(NEW.operation_id);
  END IF;
  SELECT s.resolved_at INTO STRICT v_resolved_at FROM app.economic_snapshot s WHERE s.operation_id = NEW.operation_id;
  SELECT v.id INTO v_in_force FROM app.parameter_at(NEW.parameter_key, NULL, v_resolved_at) v;
  IF v_in_force IS DISTINCT FROM NEW.parameter_id THEN
    RAISE EXCEPTION 'the snapshot records the global version in force when the terms were resolved'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'economic_snapshot_parameter_version';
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

CREATE OR REPLACE FUNCTION app.refund_open()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE op app.operation; p app.payment; v_fee uuid; v_reversal_op uuid; v_active bigint;
BEGIN
  -- W21 (ADR-0037 §10): sem a K5 — objeto preexistente; nada novo é criado aqui.
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  IF NEW.state IS DISTINCT FROM 'pending' OR NEW.provider_refund_id IS NOT NULL OR NEW.resolved_at IS NOT NULL THEN
    RAISE EXCEPTION 'a refund opens pending, before any provider reference'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_refund_opening';
  END IF;
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  SELECT * INTO p FROM app.payment WHERE id = NEW.payment_id FOR UPDATE;
  IF p.state IS DISTINCT FROM 'approved' OR p.currency <> NEW.currency THEN
    RAISE EXCEPTION 'only an approved payment is refunded, in its currency'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_refund_payment';
  END IF;
  -- W24 (REQ-070): pagamento apurado por uma compra Luxplus não tem estorno no software (P-11).
  IF EXISTS (SELECT 1 FROM app.settlement s WHERE s.payment_id = p.id) THEN
    RAISE EXCEPTION 'a payment settled by a Luxplus purchase is not refunded'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_refund_bound_payment';
  END IF;
  SELECT f.id, r.operation_id INTO v_fee, v_reversal_op
    FROM app.fee_charge f LEFT JOIN app.fee_charge_reversal r ON r.fee_charge_id = f.id
   WHERE f.payment_id = p.id;
  IF v_fee IS NOT NULL AND v_reversal_op IS NULL THEN
    RAISE EXCEPTION 'a payment bound to a Fee is refunded only through the Fee reversal'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_refund_bound_payment';
  END IF;
  IF NOT (op.command = 'reconciliation' OR (v_fee IS NOT NULL AND v_reversal_op = NEW.operation_id)) THEN
    RAISE EXCEPTION 'a refund comes from the Fee reversal or from the reconciliation'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_refund_origin';
  END IF;
  SELECT coalesce(sum(r.amount_minor), 0) INTO v_active
    FROM app.refund r WHERE r.payment_id = p.id AND r.state <> 'failed';
  IF v_active + NEW.amount_minor > p.amount_minor THEN
    RAISE EXCEPTION 'refunds never exceed the approved amount'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_refund_exceeds_payment';
  END IF;
  NEW.created_at := clock_timestamp();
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
$function$;

CREATE OR REPLACE FUNCTION app.billing_invariant_breaches()
 RETURNS TABLE(invariant text, object_id uuid, detail text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  -- Estornos não falhos nunca acima do valor; só de pagamento aprovado.
  SELECT 'TECH-025/refund_total', p.id, sum(r.amount_minor)::text
    FROM app.payment p JOIN app.refund r ON r.payment_id = p.id AND r.state <> 'failed'
   GROUP BY p.id, p.amount_minor HAVING sum(r.amount_minor) > p.amount_minor
  UNION ALL
  SELECT 'TECH-080/refund_payment_state', r.id, p.state
    FROM app.refund r JOIN app.payment p ON p.id = r.payment_id WHERE p.state <> 'approved'
  UNION ALL
  -- Fee: pagamento aprovado, mesmo valor e moeda, da party que age.
  SELECT 'TECH-082/fee_payment', f.id, p.state
    FROM app.fee_charge f JOIN app.payment p ON p.id = f.payment_id
   WHERE p.state <> 'approved' OR p.amount_minor <> f.amount_minor OR p.currency <> f.currency
      OR p.payer_party_id <> f.payer_party_id
  UNION ALL
  -- Fee revertido e apurado ao mesmo tempo.
  SELECT 'TECH-082/fee_reversed_and_settled', f.id, ''
    FROM app.fee_charge f
    JOIN app.fee_charge_reversal r ON r.fee_charge_id = f.id
    JOIN app.settlement s ON s.fee_charge_id = f.id
  UNION ALL
  -- Apuração do Fee pelo valor cobrado.
  SELECT 'TECH-083/fee_settlement_amount', s.id, s.amount_minor::text
    FROM app.settlement s JOIN app.fee_charge f ON f.id = s.fee_charge_id
   WHERE s.amount_minor <> f.amount_minor OR s.currency <> f.currency
  UNION ALL
  -- Aprovado sempre com a referência do provedor.
  SELECT 'TECH-081/approved_reference', p.id, ''
    FROM app.payment p WHERE p.state = 'approved' AND p.provider_payment_id IS NULL
  UNION ALL
  -- W24: settlement Luxplus só contra pagamento Luxplus aprovado, mesmo valor e moeda, sem estorno, da reserva da compra.
  SELECT 'TECH-083/luxplus_settlement_payment', s.id, coalesce(p.state, '')
    FROM app.settlement s LEFT JOIN app.payment p ON p.id = s.payment_id
   WHERE s.kind = 'luxplus'
     AND (p.id IS NULL OR p.state <> 'approved' OR p.purpose <> 'luxplus' OR p.amount_minor <> s.amount_minor
          OR p.currency <> s.currency OR EXISTS (SELECT 1 FROM app.refund r WHERE r.payment_id = p.id)
          OR NOT EXISTS (SELECT 1 FROM app.booking b WHERE b.opened_by_operation = s.operation_id
                           AND b.channel = 'luxplus'))
$function$;

-- migrate:down
-- Um pagamento, settlement, reserva, versão de desconto, snapshot ou ativação Luxplus é evidência que o schema 75 não
-- representa. O bloqueio de DDL vem antes da consulta para a prova permanecer verdadeira até remover as colunas.
LOCK TABLE app.booking, app.payment, app.settlement, app.parameter, app.economic_snapshot_parameter,
  app.capability_activation IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.payment WHERE purpose = 'luxplus' OR luxplus_intent IS NOT NULL)
     OR EXISTS (SELECT 1 FROM app.settlement WHERE payment_id IS NOT NULL OR kind = 'luxplus')
     OR EXISTS (SELECT 1 FROM app.booking WHERE channel = 'luxplus')
     OR EXISTS (SELECT 1 FROM app.parameter WHERE key = 'luxplus_discount_rate')
     OR EXISTS (SELECT 1 FROM app.economic_snapshot_parameter WHERE parameter_key = 'luxplus_discount_rate')
     OR EXISTS (SELECT 1 FROM app.capability_activation WHERE capability = 'luxplus') THEN
    RAISE EXCEPTION 'W24 rollback would discard Luxplus financial, booking or parameter provenance'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'luxplus_rollback';
  END IF;
END $$;

DROP POLICY booking_luxplus_read ON app.booking;
DROP TRIGGER booking_luxplus_transition_guard ON app.booking_state_transition;
DROP FUNCTION app.booking_luxplus_transition_guard();
DROP TRIGGER operation_luxplus_guard ON app.operation;
DROP FUNCTION app.operation_luxplus_guard();

-- Definições da migration 75, literais.
CREATE OR REPLACE FUNCTION app.billing_invariant_breaches()
 RETURNS TABLE(invariant text, object_id uuid, detail text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  -- Estornos não falhos nunca acima do valor; só de pagamento aprovado.
  SELECT 'TECH-025/refund_total', p.id, sum(r.amount_minor)::text
    FROM app.payment p JOIN app.refund r ON r.payment_id = p.id AND r.state <> 'failed'
   GROUP BY p.id, p.amount_minor HAVING sum(r.amount_minor) > p.amount_minor
  UNION ALL
  SELECT 'TECH-080/refund_payment_state', r.id, p.state
    FROM app.refund r JOIN app.payment p ON p.id = r.payment_id WHERE p.state <> 'approved'
  UNION ALL
  -- Fee: pagamento aprovado, mesmo valor e moeda, da party que age.
  SELECT 'TECH-082/fee_payment', f.id, p.state
    FROM app.fee_charge f JOIN app.payment p ON p.id = f.payment_id
   WHERE p.state <> 'approved' OR p.amount_minor <> f.amount_minor OR p.currency <> f.currency
      OR p.payer_party_id <> f.payer_party_id
  UNION ALL
  -- Fee revertido e apurado ao mesmo tempo.
  SELECT 'TECH-082/fee_reversed_and_settled', f.id, ''
    FROM app.fee_charge f
    JOIN app.fee_charge_reversal r ON r.fee_charge_id = f.id
    JOIN app.settlement s ON s.fee_charge_id = f.id
  UNION ALL
  -- Apuração do Fee pelo valor cobrado.
  SELECT 'TECH-083/fee_settlement_amount', s.id, s.amount_minor::text
    FROM app.settlement s JOIN app.fee_charge f ON f.id = s.fee_charge_id
   WHERE s.amount_minor <> f.amount_minor OR s.currency <> f.currency
  UNION ALL
  -- Aprovado sempre com a referência do provedor.
  SELECT 'TECH-081/approved_reference', p.id, ''
    FROM app.payment p WHERE p.state = 'approved' AND p.provider_payment_id IS NULL
$function$;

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
$function$;

CREATE OR REPLACE FUNCTION app.refund_open()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE op app.operation; p app.payment; v_fee uuid; v_reversal_op uuid; v_active bigint;
BEGIN
  -- W21 (ADR-0037 §10): sem a K5 — objeto preexistente; nada novo é criado aqui.
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  IF NEW.state IS DISTINCT FROM 'pending' OR NEW.provider_refund_id IS NOT NULL OR NEW.resolved_at IS NOT NULL THEN
    RAISE EXCEPTION 'a refund opens pending, before any provider reference'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_refund_opening';
  END IF;
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  SELECT * INTO p FROM app.payment WHERE id = NEW.payment_id FOR UPDATE;
  IF p.state IS DISTINCT FROM 'approved' OR p.currency <> NEW.currency THEN
    RAISE EXCEPTION 'only an approved payment is refunded, in its currency'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_refund_payment';
  END IF;
  SELECT f.id, r.operation_id INTO v_fee, v_reversal_op
    FROM app.fee_charge f LEFT JOIN app.fee_charge_reversal r ON r.fee_charge_id = f.id
   WHERE f.payment_id = p.id;
  IF v_fee IS NOT NULL AND v_reversal_op IS NULL THEN
    RAISE EXCEPTION 'a payment bound to a Fee is refunded only through the Fee reversal'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_refund_bound_payment';
  END IF;
  IF NOT (op.command = 'reconciliation' OR (v_fee IS NOT NULL AND v_reversal_op = NEW.operation_id)) THEN
    RAISE EXCEPTION 'a refund comes from the Fee reversal or from the reconciliation'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_refund_origin';
  END IF;
  SELECT coalesce(sum(r.amount_minor), 0) INTO v_active
    FROM app.refund r WHERE r.payment_id = p.id AND r.state <> 'failed';
  IF v_active + NEW.amount_minor > p.amount_minor THEN
    RAISE EXCEPTION 'refunds never exceed the approved amount'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'billing_refund_exceeds_payment';
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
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

CREATE OR REPLACE FUNCTION app.economic_snapshot_operation_constraint()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM app.operation WHERE id = NEW.operation_id AND command = 'create_direct') THEN
    PERFORM app.assert_direct_complete(NEW.operation_id, true);
  ELSE
    PERFORM app.assert_luxchange_deposit_complete(NEW.operation_id);
  END IF;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION app.economic_snapshot_parameter_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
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
END $function$;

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
END $function$;

CREATE OR REPLACE FUNCTION app.payment_open()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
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
END $function$;

DROP FUNCTION app.luxplus_breach(uuid);
DROP FUNCTION app.assert_luxplus_complete(uuid,boolean);
DROP FUNCTION app.assert_luxplus_settlement(app.settlement,app.operation);
DROP FUNCTION app.assert_luxplus_occupancies(app.booking,boolean);
DROP FUNCTION app.assert_luxplus_snapshot_current(app.booking);
DROP FUNCTION app.lock_luxplus_membership(uuid);
DROP FUNCTION app.assert_luxplus_transaction(uuid);
DROP FUNCTION app.luxplus_snapshot_intent(app.booking);
DROP FUNCTION app.luxplus_intent_price(jsonb);
DROP FUNCTION app.luxplus_intent_valid(jsonb);

ALTER TABLE app.booking
  DROP CONSTRAINT booking_holding_channel,
  DROP CONSTRAINT booking_requester_channel,
  ADD CONSTRAINT booking_holding_channel CHECK (
    channel IN ('luxchange_request', 'luxchange_direct') OR (holding_id IS NOT NULL AND party_id IS NULL)),
  ADD CONSTRAINT booking_requester_channel CHECK (
    channel NOT IN ('luxchange_request', 'luxchange_direct')
    OR (holding_id IS NULL AND stake_id IS NULL AND party_id IS NOT NULL));
ALTER TABLE app.settlement
  DROP CONSTRAINT conflict_payment_settlement,
  DROP CONSTRAINT settlement_payment_link,
  DROP COLUMN payment_id;
ALTER TABLE app.payment
  DROP CONSTRAINT billing_payment_luxplus_intent_presence,
  DROP COLUMN luxplus_intent,
  DROP CONSTRAINT billing_payment_purpose,
  ADD CONSTRAINT billing_payment_purpose CHECK (purpose IN ('luxchange_fee'));
ALTER TABLE app.economic_snapshot_parameter
  DROP CONSTRAINT economic_snapshot_parameter_key_check,
  ADD CONSTRAINT economic_snapshot_parameter_key_check CHECK (parameter_key IN ('credit_multiplier',
    'credit_validity_months', 'luxchange_fee_rate', 'luxchange_fee_minimum', 'request_deadline_hours',
    'membership_base_annual_price'));
ALTER TABLE app.parameter
  DROP CONSTRAINT parameter_discount_value,
  DROP CONSTRAINT parameter_key_check,
  ADD CONSTRAINT parameter_key_check CHECK (key IN ('guest_rules', 'credit_multiplier', 'credit_validity_months',
    'luxchange_fee_rate', 'luxchange_fee_minimum', 'request_deadline_hours', 'membership_base_annual_price'));
DROP FUNCTION app.assert_luxplus_active();
ALTER TABLE app.capability_activation
  DROP CONSTRAINT capability_activation_capability_check,
  ADD CONSTRAINT capability_activation_capability_check
    CHECK (capability IN ('own_use_booking', 'own_use_lifecycle', 'luxtory_selection', 'credits', 'payments',
                          'luxchange_deposit', 'luxchange_exchange'));
