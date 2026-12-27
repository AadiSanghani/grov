CREATE FUNCTION public.create_manual_shared_expense(
  p_trip bigint, p_date date, p_description text, p_paid_by_me boolean, p_total numeric,
  p_share numeric, p_currency text, p_category text, p_account bigint, p_notes text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  owner_id text := nullif(auth.jwt()->>'sub', '');
  entry public.trip_shared_entries%ROWTYPE;
  tx_id bigint;
  self_net numeric := CASE WHEN p_paid_by_me THEN p_total - p_share ELSE -p_share END;
  post boolean := p_paid_by_me OR p_share > 0.005;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'User not authenticated'; END IF;
  PERFORM id FROM public.trips WHERE id = p_trip AND user_id = owner_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Trip not found'; END IF;

  IF p_total IS NULL OR p_total <= 0 OR p_total >= 'Infinity'::numeric
     OR p_share IS NULL OR p_share < 0 OR p_share > p_total THEN
    RAISE EXCEPTION 'Amounts are invalid';
  END IF;
  IF p_paid_by_me IS NULL THEN RAISE EXCEPTION 'Payer is required'; END IF;
  IF p_paid_by_me THEN
    IF p_account IS NULL THEN RAISE EXCEPTION 'Account is required when you paid'; END IF;
    PERFORM id FROM public.account_types WHERE id = p_account AND user_id = owner_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Account not found'; END IF;
  END IF;

  INSERT INTO public.trip_shared_entries (
    user_id, trip_id, source, entry_kind, date, description, splitwise_category, grov_category,
    total_cost, currency, self_net, self_share, payer_names, participant_amounts, posting_status
  ) VALUES (
    owner_id, p_trip, 'manual', 'expense', p_date, p_description, 'Manual', p_category,
    p_total, p_currency, self_net, p_share, jsonb_build_array(CASE WHEN p_paid_by_me THEN 'Me' ELSE 'Friend' END),
    jsonb_build_object('Me', self_net), CASE WHEN post THEN 'posted' ELSE 'ignored' END
  ) RETURNING * INTO STRICT entry;

  IF post THEN
    INSERT INTO public.transactions (
      user_id, trip_id, trip_entry_id, transaction_type, amount, merchant, date, account_type_id,
      category, notes, spending_amount, affects_balance, source_type
    ) VALUES (
      owner_id, p_trip, entry.id, 'outgoing', CASE WHEN p_paid_by_me THEN p_total ELSE p_share END,
      p_description, p_date, CASE WHEN p_paid_by_me THEN p_account END,
      p_category, p_notes, p_share, p_paid_by_me, 'trip_shared_expense'
    ) RETURNING id INTO STRICT tx_id;

    UPDATE public.trip_shared_entries SET transaction_id = tx_id, updated_at = now()
    WHERE id = entry.id AND trip_id = p_trip AND user_id = owner_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Failed to link shared expense'; END IF;
    INSERT INTO public.trip_transactions(user_id, trip_id, transaction_id) VALUES (owner_id, p_trip, tx_id);
    IF NOT FOUND THEN RAISE EXCEPTION 'Failed to link trip transaction'; END IF;
  END IF;

  -- The existing action returns the entry as inserted, before its transaction link is set.
  RETURN to_jsonb(entry);
END
$$;

REVOKE ALL ON FUNCTION public.create_manual_shared_expense(bigint,date,text,boolean,numeric,numeric,text,text,bigint,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_manual_shared_expense(bigint,date,text,boolean,numeric,numeric,text,text,bigint,text) TO authenticated;
