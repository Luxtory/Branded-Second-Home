-- migrate:up
-- W25/E1 Oferta de locação externa [REQ-041, REQ-042, REQ-043, REQ-071, PD-009; BR-151, BR-164–BR-171, BR-250–BR-261,
-- BR-352; TECH-001, TECH-023, TECH-024 (`03` v3.21), TECH-030, TECH-051, TECH-053/054, TECH-063; CONC-6].
-- Plano: docs/plan/w25-locacao-externa.md (D1, D3, D4, D5-a ratificadas pelo fundador em 2026-12-04).
-- A oferta é exposição sem compromisso: não altera custódia, ocupação, reserva, Direito de Uso, Créditos nem settlement
-- e não bloqueia a capacidade (TECH-024). Owner oferta noites `owner` livres; Co-Owner oferta a reserva própria inteira,
-- confirmada (D4). A oferta vincula as versões vigentes da política `rental_external` e da taxa global
-- `rental_commission_rate`, aceitas pelo Titular (D3). Estado efetivo derivado (D5-a e esclarecimento da TECH-024 no `03`
-- v3.21): fechada desde o commit do fato incompatível registrado com instante `≥ offered_at`, por predicado monotônico; o
-- estado gravado só muda por command da própria oferta, sob a classe 2. Nenhuma função existente das W12–W24 muda, exceto
-- `booking_invariant_breaches` (ramos novos ao fim). `search_path` fixo em toda função nova.

-- 1. Capability K9 (sem linha) e taxa global ------------------------------------------------------------------------------

ALTER TABLE app.capability_activation
  DROP CONSTRAINT capability_activation_capability_check,
  ADD CONSTRAINT capability_activation_capability_check
    CHECK (capability IN ('own_use_booking', 'own_use_lifecycle', 'luxtory_selection', 'credits', 'payments',
                          'luxchange_deposit', 'luxchange_exchange', 'luxplus', 'rental_external'));

CREATE FUNCTION app.assert_rental_external_active() RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.acts_as_schema_owner()
     AND NOT EXISTS (SELECT 1 FROM app.capability_activation WHERE capability = 'rental_external') THEN
    RAISE EXCEPTION 'external rental is not activated'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'rental_external_not_activated';
  END IF;
END $$;

-- D1 (fundador, 2026-12-04): comissão global única, versionada por `set_parameter`, na faixa [0, 1). Ausente bloqueia
-- (TECH-001); `0` só quando publicado. CHECK próprio, com a forma canônica do desconto Luxplus; as demais chaves não mudam.
ALTER TABLE app.parameter
  DROP CONSTRAINT parameter_key_check,
  ADD CONSTRAINT parameter_key_check CHECK (key IN ('guest_rules', 'credit_multiplier', 'credit_validity_months',
    'luxchange_fee_rate', 'luxchange_fee_minimum', 'request_deadline_hours', 'membership_base_annual_price',
    'luxplus_discount_rate', 'rental_commission_rate')),
  ADD CONSTRAINT parameter_commission_value CHECK (
    key <> 'rental_commission_rate' OR value ~ '^(0|0[.][0-9]{0,5}[1-9])$');

-- 2. Tabelas ------------------------------------------------------------------------------------------------------------

-- `recorded_state` é o estado gravado, não o efetivo: só commands e invariantes o leem, sempre com o predicado. A coluna
-- não é concedida a `authenticated` (prova 1 da D5-a). Uma oferta aberta por noite (exclusão sobre o período): a oferta
-- gravada como fechada libera a vaga sem coluna mutável adicional.
CREATE TABLE app.rental_offer (
  id uuid PRIMARY KEY,
  operation_id uuid NOT NULL REFERENCES app.operation(id),
  offerer_party_id uuid NOT NULL REFERENCES app.party(id),
  holding_id uuid NOT NULL REFERENCES app.holding(id),
  stake_id uuid,
  booking_id uuid,
  second_home_id uuid NOT NULL,
  checkin date NOT NULL,
  checkout date NOT NULL,
  policy_id uuid NOT NULL REFERENCES app.commercial_policy(id),
  commission_parameter_id uuid NOT NULL REFERENCES app.parameter(id),
  offered_at timestamptz NOT NULL,
  recorded_state text NOT NULL,
  closure_reason text,
  last_transition_id uuid,
  closed_by_operation uuid REFERENCES app.operation(id),
  closed_at timestamptz,
  CONSTRAINT rental_offer_operation_unique UNIQUE (operation_id),
  CONSTRAINT rental_offer_first_night FOREIGN KEY (second_home_id, checkin)
    REFERENCES app.second_home_date(second_home_id, stay_date),
  CONSTRAINT rental_offer_stake FOREIGN KEY (stake_id, second_home_id) REFERENCES app.stake(id, second_home_id),
  CONSTRAINT rental_offer_booking FOREIGN KEY (booking_id, second_home_id)
    REFERENCES app.booking(id, second_home_id),
  CONSTRAINT rental_offer_period CHECK (checkout > checkin AND checkout - checkin <= 366),
  -- D4: Co-Owner = reserva inteira da própria Ação; Owner = noites sem reserva.
  CONSTRAINT rental_offer_co_owner_booking CHECK ((stake_id IS NULL) = (booking_id IS NULL)),
  CONSTRAINT rental_offer_state CHECK (recorded_state IN ('open', 'withdrawn', 'closed')),
  CONSTRAINT rental_offer_closure CHECK (
    (recorded_state = 'open') = (closure_reason IS NULL AND last_transition_id IS NULL AND closed_by_operation IS NULL
                                 AND closed_at IS NULL)),
  CONSTRAINT rental_offer_night_open EXCLUDE USING gist (
    second_home_id WITH =, daterange(checkin, checkout, '[)') WITH &&) WHERE (recorded_state = 'open')
);
CREATE INDEX rental_offer_offerer_idx ON app.rental_offer (offerer_party_id);
CREATE INDEX rental_offer_booking_idx ON app.rental_offer (booking_id) WHERE booking_id IS NOT NULL;

-- Noites ofertadas, com a custódia registrada no ato (TECH-023). Só inserção.
CREATE TABLE app.rental_offer_night (
  offer_id uuid NOT NULL REFERENCES app.rental_offer(id),
  second_home_id uuid NOT NULL,
  stay_date date NOT NULL,
  custody_id uuid NOT NULL,
  CONSTRAINT rental_offer_night_pkey PRIMARY KEY (offer_id, stay_date),
  CONSTRAINT rental_offer_night_custody FOREIGN KEY (custody_id, second_home_id, stay_date)
    REFERENCES app.date_custody(id, second_home_id, stay_date)
);
CREATE INDEX rental_offer_night_date_idx ON app.rental_offer_night (second_home_id, stay_date);

-- Único evento de estado da oferta na E1 (todo encerramento é terminal); o banco decide estado, motivo e prova.
CREATE TABLE app.rental_offer_transition (
  id uuid PRIMARY KEY,
  offer_id uuid NOT NULL REFERENCES app.rental_offer(id),
  operation_id uuid NOT NULL REFERENCES app.operation(id),
  from_state text NOT NULL,
  to_state text NOT NULL,
  reason text NOT NULL,
  evidence_kind text NOT NULL,
  evidence_id uuid,
  created_at timestamptz NOT NULL,
  CONSTRAINT conflict_rental_offer_closed UNIQUE (offer_id),
  CONSTRAINT rental_offer_transition_pair CHECK (from_state = 'open' AND (
    (to_state = 'withdrawn' AND reason = 'withdrawn')
    OR (to_state = 'closed' AND reason IN ('period_started', 'membership', 'holding', 'capacity_unavailable',
                                           'terms_changed')))),
  CONSTRAINT rental_offer_transition_evidence CHECK (evidence_kind IN ('actor', 'clock', 'membership_transition',
    'holding', 'custody', 'occupancy', 'booking_transition', 'commercial_policy', 'parameter'))
);
ALTER TABLE app.rental_offer
  ADD CONSTRAINT rental_offer_last_transition FOREIGN KEY (last_transition_id)
    REFERENCES app.rental_offer_transition(id);

-- 3. Predicado e leituras -----------------------------------------------------------------------------------------------

-- Por que a oferta aberta deixou de ser efetiva (D5-a; TECH-024 `03` v3.21): período iniciado, Membership do ofertante
-- fora de `active`, holding encerrada, custódia registrada fechada, ocupação (Owner) ou transição da reserva (Co-Owner)
-- registrada com instante `≥ offered_at`, ou versão vinculada fora de vigência. NULL = efetiva. Monotônico: todo motivo é
-- fato só-inserção ou relógio; reativação, nova versão ou liberação posterior nunca o desfazem. Ordem fixa. VOLATILE: lê
-- o relógio do banco (`clock_timestamp()`). Só lê (nenhuma trava, nenhuma escrita).
CREATE FUNCTION app.rental_offer_closure_reason(p_offer uuid,
  OUT reason text, OUT evidence_kind text, OUT evidence_id uuid)
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE o app.rental_offer; v_now timestamptz := clock_timestamp(); v_id uuid;
BEGIN
  SELECT * INTO o FROM app.rental_offer WHERE id = p_offer;
  IF NOT FOUND OR o.recorded_state <> 'open' THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM app.second_home_date d
              WHERE d.second_home_id = o.second_home_id AND d.stay_date = o.checkin AND d.checkin_at <= v_now) THEN
    reason := 'period_started'; evidence_kind := 'clock'; RETURN;
  END IF;
  SELECT t.operation_id INTO v_id FROM app.membership_transition t
   WHERE t.party_id = o.offerer_party_id AND t.to_state <> 'active' AND t.recorded_at >= o.offered_at
   ORDER BY t.recorded_at, t.operation_id LIMIT 1;
  IF FOUND THEN
    reason := 'membership'; evidence_kind := 'membership_transition'; evidence_id := v_id; RETURN;
  END IF;
  SELECT h.id INTO v_id FROM app.holding h
   WHERE h.id = o.holding_id AND h.valid_until IS NOT NULL AND h.valid_until <= v_now;
  IF FOUND THEN
    reason := 'holding'; evidence_kind := 'holding'; evidence_id := v_id; RETURN;
  END IF;
  SELECT n.custody_id INTO v_id FROM app.rental_offer_night n JOIN app.date_custody c ON c.id = n.custody_id
   WHERE n.offer_id = o.id AND c.closed_at IS NOT NULL ORDER BY n.stay_date LIMIT 1;
  IF FOUND THEN
    reason := 'capacity_unavailable'; evidence_kind := 'custody'; evidence_id := v_id; RETURN;
  END IF;
  IF o.booking_id IS NULL THEN
    SELECT x.id INTO v_id FROM app.rental_offer_night n
      JOIN app.date_occupancy x ON x.second_home_id = n.second_home_id AND x.stay_date = n.stay_date
      JOIN app.booking b ON b.id = x.booking_id
     WHERE n.offer_id = o.id AND b.confirmed_at >= o.offered_at ORDER BY n.stay_date, x.id LIMIT 1;
    IF FOUND THEN
      reason := 'capacity_unavailable'; evidence_kind := 'occupancy'; evidence_id := v_id; RETURN;
    END IF;
  ELSE
    SELECT t.id INTO v_id FROM app.booking_state_transition t
     WHERE t.booking_id = o.booking_id AND t.recorded_at >= o.offered_at ORDER BY t.recorded_at, t.id LIMIT 1;
    IF FOUND THEN
      reason := 'capacity_unavailable'; evidence_kind := 'booking_transition'; evidence_id := v_id; RETURN;
    END IF;
  END IF;
  -- D3: as versões vinculadas precisam ser as vigentes no instante do banco (substituída nunca volta a viger).
  IF NOT EXISTS (SELECT 1 FROM app.commercial_policy_at('rental_external', v_now) p WHERE p.id = o.policy_id) THEN
    reason := 'terms_changed'; evidence_kind := 'commercial_policy'; evidence_id := o.policy_id; RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.parameter_at('rental_commission_rate', NULL, v_now) p
                  WHERE p.id = o.commission_parameter_id) THEN
    reason := 'terms_changed'; evidence_kind := 'parameter'; evidence_id := o.commission_parameter_id; RETURN;
  END IF;
END $$;

-- Estado efetivo (única leitura de estado para API, Admin e commands): o gravado, quando terminal; senão `closed` se o
-- predicado indicar encerramento, ou `open`.
CREATE FUNCTION app.rental_offer_effective_state(p_offer uuid, OUT state text, OUT reason text)
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE o app.rental_offer; v_reason text;
BEGIN
  SELECT * INTO o FROM app.rental_offer WHERE id = p_offer;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF o.recorded_state <> 'open' THEN
    state := o.recorded_state; reason := o.closure_reason; RETURN;
  END IF;
  SELECT c.reason INTO v_reason FROM app.rental_offer_closure_reason(o.id) c;
  state := CASE WHEN v_reason IS NULL THEN 'open' ELSE 'closed' END;
  reason := v_reason;
END $$;

-- Guarda para a confirmação futura (E2) e para qualquer efeito sobre a oferta: o estado gravado aberto nunca basta.
CREATE FUNCTION app.assert_rental_offer_effective(p_offer uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_state text;
BEGIN
  SELECT s.state INTO v_state FROM app.rental_offer_effective_state(p_offer) s;
  IF v_state IS DISTINCT FROM 'open' THEN
    RAISE EXCEPTION 'the rental offer is not effective'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_not_effective';
  END IF;
END $$;

-- Revarredura depois das travas das noites (TECH-053): oferta aberta no período fora do conjunto travado → nova tentativa
-- com a mesma chave (o padrão de `direct_rescan`).
CREATE FUNCTION app.rental_offer_rescan(p_second_home_id uuid, p_checkin date, p_checkout date, p_locked uuid[])
  RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.rental_offer o
              WHERE o.second_home_id = p_second_home_id AND o.recorded_state = 'open'
                AND daterange(o.checkin, o.checkout, '[)') && daterange(p_checkin, p_checkout, '[)')
                AND NOT (o.id = ANY (coalesce(p_locked, '{}'::uuid[])))) THEN
    RAISE EXCEPTION 'an open rental offer appeared after the offer locks'
      USING ERRCODE = 'serialization_failure';
  END IF;
END $$;

-- Operação de oferta: da transação corrente (o fato pertence ao `authorize_rental` que abriu a oferta).
CREATE FUNCTION app.rental_offer_write(p_offer uuid) RETURNS app.rental_offer
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE o app.rental_offer;
BEGIN
  SELECT * INTO o FROM app.rental_offer WHERE id = p_offer;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the fact belongs to an existing rental offer'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'rental_offer_reference';
  END IF;
  PERFORM app.assert_operation_in_transaction(o.operation_id);
  RETURN o;
END $$;

-- 4. Gatilhos da oferta -------------------------------------------------------------------------------------------------

CREATE FUNCTION app.rental_offer_open() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE op app.operation; h app.holding; b app.booking; v_at timestamptz; v_state text; v_checkin timestamptz;
BEGIN
  PERFORM app.assert_rental_external_active();
  PERFORM app.assert_operation_in_transaction(NEW.operation_id);
  SELECT * INTO STRICT op FROM app.operation WHERE id = NEW.operation_id;
  IF op.command <> 'authorize_rental' OR op.role <> 'titular' OR op.actor_user_id IS NULL
     OR op.acting_party_id IS DISTINCT FROM NEW.offerer_party_id
     OR op.second_home_id IS DISTINCT FROM NEW.second_home_id THEN
    RAISE EXCEPTION 'a rental offer is recorded by an authorize_rental operation of the offerer for its Second Home'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_binding';
  END IF;
  v_at := clock_timestamp();
  PERFORM app.lock_own_use_representation(op.actor_user_id, NEW.offerer_party_id, v_at);
  -- TECH-051: `authorize_rental` exige Membership elegível (classe 3, compartilhada até o COMMIT).
  SELECT m.state INTO v_state FROM app.membership m WHERE m.party_id = NEW.offerer_party_id FOR SHARE;
  IF v_state IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'the offerer has an eligible Membership'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_membership_ineligible';
  END IF;
  SELECT * INTO h FROM app.holding WHERE id = NEW.holding_id;
  IF NOT FOUND OR h.party_id <> NEW.offerer_party_id OR h.second_home_id <> NEW.second_home_id OR h.valid_from > v_at
     OR (h.valid_until IS NOT NULL AND v_at >= h.valid_until)
     OR NEW.stake_id IS DISTINCT FROM h.stake_id THEN
    RAISE EXCEPTION 'the offered capacity belongs to a current holding of the offerer in the Second Home'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'permission_representation';
  END IF;
  IF NEW.booking_id IS NOT NULL THEN
    PERFORM app.lock_booking(NEW.booking_id, true);
    SELECT * INTO b FROM app.booking WHERE id = NEW.booking_id;
    IF NOT FOUND OR b.channel <> 'own_use' OR b.state <> 'confirmed' OR b.stake_id IS DISTINCT FROM h.stake_id
       OR b.checkin_date <> NEW.checkin OR b.checkout_date <> NEW.checkout THEN
      RAISE EXCEPTION 'a Co-Owner offers exactly one whole confirmed booking of the offering stake'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'custody_rental_offer_booking';
    END IF;
  END IF;
  SELECT d.checkin_at INTO v_checkin FROM app.second_home_date d
   WHERE d.second_home_id = NEW.second_home_id AND d.stay_date = NEW.checkin;
  IF v_checkin IS NULL OR v_checkin <= v_at THEN
    RAISE EXCEPTION 'a rental offer covers nights that have not started'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_period_started';
  END IF;
  -- D3: versões vigentes no instante do banco, sob as travas compartilhadas da publicação.
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('app.commercial_policy:rental_external', 0));
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('app.parameter:rental_commission_rate:global', 0));
  IF NOT EXISTS (SELECT 1 FROM app.commercial_policy_at('rental_external', v_at) p WHERE p.id = NEW.policy_id)
     OR NOT EXISTS (SELECT 1 FROM app.parameter_at('rental_commission_rate', NULL, v_at) p
                     WHERE p.id = NEW.commission_parameter_id) THEN
    RAISE EXCEPTION 'a rental offer binds the policy and commission versions in force'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_terms';
  END IF;
  NEW.offered_at := v_at;
  NEW.recorded_state := 'open';
  NEW.closure_reason := NULL;
  NEW.last_transition_id := NULL;
  NEW.closed_by_operation := NULL;
  NEW.closed_at := NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER rental_offer_open BEFORE INSERT ON app.rental_offer
  FOR EACH ROW EXECUTE FUNCTION app.rental_offer_open();

-- Noite ofertada: capacidade própria disponível, com a custódia ativa (TECH-023). Complemento efetivo não recusa a oferta
-- (TECH-024: exposição sem compromisso).
CREATE FUNCTION app.rental_offer_night_write() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE o app.rental_offer; c app.date_custody; x app.date_occupancy;
BEGIN
  o := app.rental_offer_write(NEW.offer_id);
  IF o.recorded_state <> 'open' OR NEW.second_home_id <> o.second_home_id OR NEW.stay_date < o.checkin
     OR NEW.stay_date >= o.checkout THEN
    RAISE EXCEPTION 'an offered night is a night of the open offer period'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_night_period';
  END IF;
  PERFORM app.lock_night(NEW.second_home_id, NEW.stay_date, true);
  SELECT * INTO c FROM app.date_custody WHERE id = NEW.custody_id FOR SHARE;
  IF NOT FOUND OR c.closed_at IS NOT NULL OR c.second_home_id <> NEW.second_home_id OR c.stay_date <> NEW.stay_date THEN
    RAISE EXCEPTION 'an offered night references its active custody'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'custody_rental_offer_active';
  END IF;
  SELECT * INTO x FROM app.date_occupancy
   WHERE second_home_id = NEW.second_home_id AND stay_date = NEW.stay_date AND released_at IS NULL;
  IF o.booking_id IS NULL THEN
    IF c.holder_kind <> 'owner' OR x.id IS NOT NULL THEN
      RAISE EXCEPTION 'Owner capacity is offered only when free'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'custody_rental_offer_source';
    END IF;
  ELSIF c.holder_kind <> 'use_right' OR c.basis IS DISTINCT FROM 'reserved_right' OR c.stake_id IS DISTINCT FROM o.stake_id
        OR x.id IS NULL OR x.channel <> 'own_use' OR x.booking_id IS DISTINCT FROM o.booking_id THEN
    RAISE EXCEPTION 'Co-Owner capacity is offered only as the reserved nights of the offered booking'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'custody_rental_offer_source';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rental_offer_night_write BEFORE INSERT ON app.rental_offer_night
  FOR EACH ROW EXECUTE FUNCTION app.rental_offer_night_write();

-- Completude no COMMIT: uma noite ofertada por noite do período.
CREATE FUNCTION app.rental_offer_complete() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (SELECT count(*) FROM app.rental_offer_night n WHERE n.offer_id = NEW.id) <> NEW.checkout - NEW.checkin THEN
    RAISE EXCEPTION 'a rental offer records every night of its period'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_nights_complete';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER rental_offer_complete AFTER INSERT ON app.rental_offer
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.rental_offer_complete();

-- 5. Encerramento (retirada ou fechamento provado) ----------------------------------------------------------------------

CREATE FUNCTION app.rental_offer_transition_check() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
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
END $$;
CREATE TRIGGER rental_offer_transition_check BEFORE INSERT ON app.rental_offer_transition
  FOR EACH ROW EXECUTE FUNCTION app.rental_offer_transition_check();

-- Projeção do estado gravado, só depois do evento (padrão da W21).
CREATE FUNCTION app.rental_offer_transition_apply() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_TABLE_SCHEMA <> 'app' OR TG_TABLE_NAME <> 'rental_offer_transition' OR TG_WHEN <> 'AFTER'
     OR TG_OP <> 'INSERT' OR TG_LEVEL <> 'ROW' THEN
    RAISE EXCEPTION 'rental offer state projection runs only after a transition insert'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_projection';
  END IF;
  UPDATE app.rental_offer
     SET recorded_state = NEW.to_state, closure_reason = NEW.reason, last_transition_id = NEW.id,
         closed_by_operation = NEW.operation_id, closed_at = NEW.created_at
   WHERE id = NEW.offer_id;
  RETURN NULL;
END $$;
CREATE TRIGGER rental_offer_transition_apply AFTER INSERT ON app.rental_offer_transition
  FOR EACH ROW EXECUTE FUNCTION app.rental_offer_transition_apply();

-- Encerrar a oferta nunca toca capacidade, Direito de Uso, Créditos nem settlement (conferido no COMMIT).
CREATE FUNCTION app.rental_offer_closing_complete() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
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
END $$;
CREATE CONSTRAINT TRIGGER rental_offer_closing_complete AFTER INSERT ON app.rental_offer_transition
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.rental_offer_closing_complete();

-- A oferta também não produz efeito no próprio `authorize_rental` (TECH-024): mesma prova, no COMMIT.
CREATE FUNCTION app.rental_offer_open_complete() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE op uuid := NEW.operation_id;
BEGIN
  IF EXISTS (SELECT 1 FROM app.date_custody c WHERE c.opened_by_operation = op OR c.closed_by_operation = op)
     OR EXISTS (SELECT 1 FROM app.date_occupancy x WHERE x.opened_by_operation = op OR x.released_by_operation = op)
     OR EXISTS (SELECT 1 FROM app.booking b WHERE b.opened_by_operation = op)
     OR EXISTS (SELECT 1 FROM app.booking_state_transition t WHERE t.operation_id = op)
     OR EXISTS (SELECT 1 FROM app.use_right_ledger l WHERE l.operation_id = op)
     OR EXISTS (SELECT 1 FROM app.credit_entry e WHERE e.operation_id = op)
     OR EXISTS (SELECT 1 FROM app.settlement s WHERE s.operation_id = op) THEN
    RAISE EXCEPTION 'offering or withdrawing never touches capacity, use right, credits or settlement'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_side_effect';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER rental_offer_open_complete AFTER INSERT ON app.rental_offer
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.rental_offer_open_complete();

-- 6. Guardas de mudança -------------------------------------------------------------------------------------------------

CREATE FUNCTION app.rental_offer_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE t app.rental_offer_transition;
BEGIN
  IF (NEW.id, NEW.operation_id, NEW.offerer_party_id, NEW.holding_id, NEW.stake_id, NEW.booking_id, NEW.second_home_id,
      NEW.checkin, NEW.checkout, NEW.policy_id, NEW.commission_parameter_id, NEW.offered_at)
     IS DISTINCT FROM
     (OLD.id, OLD.operation_id, OLD.offerer_party_id, OLD.holding_id, OLD.stake_id, OLD.booking_id, OLD.second_home_id,
      OLD.checkin, OLD.checkout, OLD.policy_id, OLD.commission_parameter_id, OLD.offered_at) THEN
    RAISE EXCEPTION 'only the recorded state of a rental offer changes'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_history_immutable';
  END IF;
  IF (NEW.recorded_state, NEW.closure_reason, NEW.last_transition_id, NEW.closed_by_operation, NEW.closed_at)
     IS NOT DISTINCT FROM
     (OLD.recorded_state, OLD.closure_reason, OLD.last_transition_id, OLD.closed_by_operation, OLD.closed_at) THEN
    RETURN NEW;
  END IF;
  SELECT * INTO t FROM app.rental_offer_transition WHERE id = NEW.last_transition_id;
  IF NOT FOUND OR OLD.recorded_state <> 'open' OR t.offer_id <> NEW.id OR NEW.recorded_state <> t.to_state
     OR NEW.closure_reason <> t.reason OR NEW.closed_by_operation <> t.operation_id OR NEW.closed_at <> t.created_at THEN
    RAISE EXCEPTION 'the rental offer state follows its transition'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_projection';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rental_offer_guard BEFORE UPDATE ON app.rental_offer
  FOR EACH ROW EXECUTE FUNCTION app.rental_offer_guard();
CREATE TRIGGER rental_offer_no_delete BEFORE DELETE ON app.rental_offer
  FOR EACH ROW EXECUTE FUNCTION app.forbid_change();
CREATE TRIGGER rental_offer_no_truncate BEFORE TRUNCATE ON app.rental_offer
  FOR EACH STATEMENT EXECUTE FUNCTION app.forbid_change();
CREATE TRIGGER rental_offer_night_no_change BEFORE UPDATE OR DELETE ON app.rental_offer_night
  FOR EACH ROW EXECUTE FUNCTION app.forbid_change();
CREATE TRIGGER rental_offer_night_no_truncate BEFORE TRUNCATE ON app.rental_offer_night
  FOR EACH STATEMENT EXECUTE FUNCTION app.forbid_change();
CREATE TRIGGER rental_offer_transition_no_change BEFORE UPDATE OR DELETE ON app.rental_offer_transition
  FOR EACH ROW EXECUTE FUNCTION app.forbid_change();
CREATE TRIGGER rental_offer_transition_no_truncate BEFORE TRUNCATE ON app.rental_offer_transition
  FOR EACH STATEMENT EXECUTE FUNCTION app.forbid_change();

-- 7. Privilégios e leitura ----------------------------------------------------------------------------------------------

REVOKE ALL ON FUNCTION app.rental_offer_open(), app.rental_offer_night_write(), app.rental_offer_complete(),
  app.rental_offer_transition_check(), app.rental_offer_transition_apply(), app.rental_offer_closing_complete(),
  app.rental_offer_open_complete(), app.rental_offer_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.assert_rental_external_active(), app.rental_offer_closure_reason(uuid),
  app.rental_offer_effective_state(uuid), app.assert_rental_offer_effective(uuid),
  app.rental_offer_rescan(uuid, date, date, uuid[]), app.rental_offer_write(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.assert_rental_external_active(), app.rental_offer_closure_reason(uuid),
  app.rental_offer_effective_state(uuid), app.assert_rental_offer_effective(uuid),
  app.rental_offer_rescan(uuid, date, date, uuid[]), app.rental_offer_write(uuid) TO luxtory_app;

ALTER TABLE app.rental_offer ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.rental_offer_night ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.rental_offer_transition ENABLE ROW LEVEL SECURITY;

CREATE POLICY rental_offer_app_read ON app.rental_offer FOR SELECT TO luxtory_app USING (true);
CREATE POLICY rental_offer_app_insert ON app.rental_offer FOR INSERT TO luxtory_app WITH CHECK (true);
-- Trava da classe 2 (`FOR UPDATE`); toda mudança efetiva passa pela guarda.
CREATE POLICY rental_offer_app_lock ON app.rental_offer FOR UPDATE TO luxtory_app USING (true) WITH CHECK (true);
CREATE POLICY rental_offer_night_app_read ON app.rental_offer_night FOR SELECT TO luxtory_app USING (true);
CREATE POLICY rental_offer_night_app_insert ON app.rental_offer_night FOR INSERT TO luxtory_app WITH CHECK (true);
CREATE POLICY rental_offer_transition_app_read ON app.rental_offer_transition FOR SELECT TO luxtory_app USING (true);
CREATE POLICY rental_offer_transition_app_insert ON app.rental_offer_transition FOR INSERT TO luxtory_app
  WITH CHECK (true);

GRANT SELECT ON app.rental_offer, app.rental_offer_night, app.rental_offer_transition TO luxtory_app;
GRANT INSERT (id, operation_id, offerer_party_id, holding_id, stake_id, booking_id, second_home_id, checkin, checkout,
              policy_id, commission_parameter_id) ON app.rental_offer TO luxtory_app;
GRANT UPDATE (last_transition_id) ON app.rental_offer TO luxtory_app;
GRANT INSERT (offer_id, second_home_id, stay_date, custody_id) ON app.rental_offer_night TO luxtory_app;
GRANT INSERT (id, offer_id, operation_id) ON app.rental_offer_transition TO luxtory_app;

-- Titular (RLS): o ofertante lê as próprias ofertas e noites pelas parties que representa, sem o estado gravado (D5-a,
-- prova 1). O estado efetivo vem do servidor (`app.rental_offer_effective_state`) na mesma leitura de instantâneo único.
GRANT SELECT (id, offerer_party_id, holding_id, stake_id, booking_id, second_home_id, checkin, checkout, policy_id,
              commission_parameter_id, offered_at) ON app.rental_offer TO authenticated;
GRANT SELECT (offer_id, second_home_id, stay_date) ON app.rental_offer_night TO authenticated;
CREATE POLICY rental_offer_offerer_read ON app.rental_offer FOR SELECT TO authenticated USING (
  EXISTS (SELECT 1 FROM app.party_delegation d
           WHERE d.party_id = rental_offer.offerer_party_id AND d.user_id = auth.uid() AND d.state = 'active'
             AND d.valid_from <= now() AND (d.valid_until IS NULL OR now() < d.valid_until))
);
CREATE POLICY rental_offer_night_offerer_read ON app.rental_offer_night FOR SELECT TO authenticated USING (
  EXISTS (SELECT 1 FROM app.rental_offer o JOIN app.party_delegation d ON d.party_id = o.offerer_party_id
           WHERE o.id = rental_offer_night.offer_id AND d.user_id = auth.uid() AND d.state = 'active'
             AND d.valid_from <= now() AND (d.valid_until IS NULL OR now() < d.valid_until))
);

-- 8. Invariantes --------------------------------------------------------------------------------------------------------
-- `booking_invariant_breaches`: corpo da migration 76 com dois ramos novos ao fim (completude e projeção da oferta).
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

-- migrate:down
-- Uma oferta, versão da comissão ou ativação K9 é evidência que o schema 76 não representa. O bloqueio de DDL vem antes
-- da consulta para a prova permanecer verdadeira até remover as tabelas.
LOCK TABLE app.rental_offer, app.rental_offer_night, app.rental_offer_transition, app.parameter,
  app.capability_activation IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.rental_offer)
     OR EXISTS (SELECT 1 FROM app.parameter WHERE key = 'rental_commission_rate')
     OR EXISTS (SELECT 1 FROM app.capability_activation WHERE capability = 'rental_external') THEN
    RAISE EXCEPTION 'W25 rollback would discard rental offer, commission or activation provenance'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rental_offer_rollback';
  END IF;
END $$;

-- Definição da migration 76, literal.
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

-- Devolve o tipo composto da tabela: sai antes dela.
DROP FUNCTION app.rental_offer_write(uuid);
ALTER TABLE app.rental_offer DROP CONSTRAINT rental_offer_last_transition;
DROP TABLE app.rental_offer_transition;
DROP TABLE app.rental_offer_night;
DROP TABLE app.rental_offer;
DROP FUNCTION app.rental_offer_guard();
DROP FUNCTION app.rental_offer_open_complete();
DROP FUNCTION app.rental_offer_closing_complete();
DROP FUNCTION app.rental_offer_transition_apply();
DROP FUNCTION app.rental_offer_transition_check();
DROP FUNCTION app.rental_offer_complete();
DROP FUNCTION app.rental_offer_night_write();
DROP FUNCTION app.rental_offer_open();
DROP FUNCTION app.rental_offer_rescan(uuid, date, date, uuid[]);
DROP FUNCTION app.assert_rental_offer_effective(uuid);
DROP FUNCTION app.rental_offer_effective_state(uuid);
DROP FUNCTION app.rental_offer_closure_reason(uuid);

ALTER TABLE app.parameter
  DROP CONSTRAINT parameter_commission_value,
  DROP CONSTRAINT parameter_key_check,
  ADD CONSTRAINT parameter_key_check CHECK (key IN ('guest_rules', 'credit_multiplier', 'credit_validity_months',
    'luxchange_fee_rate', 'luxchange_fee_minimum', 'request_deadline_hours', 'membership_base_annual_price',
    'luxplus_discount_rate'));
DROP FUNCTION app.assert_rental_external_active();
ALTER TABLE app.capability_activation
  DROP CONSTRAINT capability_activation_capability_check,
  ADD CONSTRAINT capability_activation_capability_check
    CHECK (capability IN ('own_use_booking', 'own_use_lifecycle', 'luxtory_selection', 'credits', 'payments',
                          'luxchange_deposit', 'luxchange_exchange', 'luxplus'));
