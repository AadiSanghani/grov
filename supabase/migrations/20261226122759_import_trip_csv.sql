-- Tricount supplies a stable ID. Splitwise only supplies the original row.
CREATE FUNCTION public.trip_csv_row_key(raw jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $$
  SELECT CASE WHEN raw ?& ARRAY['Who Paid', 'Transaction Type']
    THEN coalesce(to_jsonb(nullif(raw->>'Transaction UUID', '')), to_jsonb(nullif(raw->>'Transaction ID', '')), raw)
    ELSE raw END
$$;

CREATE FUNCTION public.import_trip_csv(p_trip bigint, p_file text, p_self text, p_rows jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  owner_id text := auth.jwt()->>'sub';
  batch_id bigint;
  entry public.trip_shared_entries%ROWTYPE;
  tx public.transactions%ROWTYPE;
  item jsonb;
  new_entry_id bigint;
  new_tx_id bigint;
  posted integer := 0;
BEGIN
  -- Serialize imports of the same trip so overlapping exports see the last commit.
  PERFORM id FROM public.trips WHERE id = p_trip AND user_id = owner_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Trip not found'; END IF;

  FOR item IN
    WITH previous AS (
      SELECT public.trip_csv_row_key(raw_row) AS source_key, count(*) AS copies
      FROM public.trip_shared_entries
      WHERE user_id = owner_id AND trip_id = p_trip AND source = 'import'
      GROUP BY 1
    ), incoming AS (
      SELECT value, ordinality, public.trip_csv_row_key(value->'raw_row') AS source_key,
        row_number() OVER (PARTITION BY public.trip_csv_row_key(value->'raw_row') ORDER BY ordinality) AS copy
      FROM jsonb_array_elements(p_rows) WITH ORDINALITY
    )
    SELECT value FROM incoming LEFT JOIN previous USING (source_key)
    WHERE copy > coalesce(copies, 0) AND NOT (value->>'skip')::boolean
    ORDER BY ordinality
  LOOP
    IF batch_id IS NULL THEN
      INSERT INTO public.trip_import_batches(user_id, trip_id, file_name, self_participant)
      VALUES (owner_id, p_trip, p_file, p_self) RETURNING id INTO batch_id;
    END IF;

    entry := jsonb_populate_record(null::public.trip_shared_entries, item);
    INSERT INTO public.trip_shared_entries (
      user_id, trip_id, import_batch_id, source, entry_kind, payment_direction, date, description,
      splitwise_category, grov_category, total_cost, currency, self_net, self_share,
      payer_names, participant_amounts, raw_row, posting_status
    ) VALUES (
      owner_id, p_trip, batch_id, 'import', entry.entry_kind, entry.payment_direction, entry.date, entry.description,
      entry.splitwise_category, entry.grov_category, entry.total_cost, entry.currency, entry.self_net, entry.self_share,
      entry.payer_names, entry.participant_amounts, entry.raw_row,
      CASE WHEN item->'transaction' = 'null'::jsonb THEN 'ignored' ELSE 'posted' END
    ) RETURNING id INTO new_entry_id;

    IF item->'transaction' <> 'null'::jsonb THEN
      tx := jsonb_populate_record(null::public.transactions, item->'transaction');
      IF tx.account_type_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.account_types WHERE id = tx.account_type_id AND user_id = owner_id
      ) THEN RAISE EXCEPTION 'Account not found'; END IF;
      INSERT INTO public.transactions (
        user_id, trip_id, trip_entry_id, transaction_type, incoming_subtype, amount, merchant, date,
        category, notes, account_type_id, spending_amount, affects_balance, source_type
      ) VALUES (
        owner_id, p_trip, new_entry_id, tx.transaction_type, tx.incoming_subtype, tx.amount, tx.merchant, tx.date,
        tx.category, tx.notes, tx.account_type_id, tx.spending_amount, tx.affects_balance, tx.source_type
      ) RETURNING id INTO new_tx_id;
      UPDATE public.trip_shared_entries SET transaction_id = new_tx_id WHERE id = new_entry_id;
      INSERT INTO public.trip_transactions(user_id, trip_id, transaction_id) VALUES (owner_id, p_trip, new_tx_id);
      posted := posted + 1;
    END IF;
  END LOOP;

  IF batch_id IS NOT NULL THEN
    UPDATE public.trip_import_batches b SET
      (row_count, expense_count, payment_count, ignored_count, total_cost, total_self_share, total_self_net, currency, status) = (
        SELECT count(*), count(*) FILTER (WHERE entry_kind = 'expense'), count(*) FILTER (WHERE entry_kind = 'payment'),
          count(*) FILTER (WHERE posting_status = 'ignored'), coalesce(sum(total_cost) FILTER (WHERE entry_kind = 'expense'), 0),
          coalesce(sum(self_share) FILTER (WHERE entry_kind = 'expense'), 0), sum(self_net),
          CASE WHEN min(currency) = max(currency) THEN min(currency) END,
          CASE WHEN sum(self_net) = 0 THEN 'settled' ELSE 'needs_review' END
        FROM public.trip_shared_entries WHERE import_batch_id = batch_id
      ) WHERE b.id = batch_id;
  END IF;
  RETURN posted;
END
$$;

REVOKE ALL ON FUNCTION public.import_trip_csv(bigint, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.import_trip_csv(bigint, text, text, jsonb) TO authenticated;
