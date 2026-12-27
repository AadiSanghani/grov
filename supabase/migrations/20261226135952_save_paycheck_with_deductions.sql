-- Save the parent and its replacement deductions under the existing balance triggers.
CREATE FUNCTION public.save_paycheck_with_deductions(p_id bigint, p_transaction jsonb, p_deductions jsonb)
RETURNS public.transactions
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  owner_id text := auth.jwt() ->> 'sub';
  paycheck public.transactions;
  account_id bigint;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF jsonb_typeof(p_transaction) IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_deductions) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Expected a transaction object and an array of payroll deductions';
  END IF;

  IF p_id IS NOT NULL THEN
    SELECT * INTO STRICT paycheck FROM public.transactions
    WHERE id = p_id AND user_id = owner_id FOR UPDATE;
  END IF;
  -- Missing patch keys inherit the stored value; explicit nulls clear nullable fields.
  paycheck := jsonb_populate_record(paycheck, p_transaction);
  IF paycheck.transaction_type IS DISTINCT FROM 'incoming' THEN
    RAISE EXCEPTION 'Payroll deductions require an incoming transaction';
  END IF;

  FOR account_id IN
    SELECT paycheck.account_type_id WHERE paycheck.account_type_id IS NOT NULL
    UNION
    SELECT d.target_account_id FROM jsonb_to_recordset(p_deductions) AS d(target_account_id bigint)
    WHERE d.target_account_id IS NOT NULL
    ORDER BY 1
  LOOP
    PERFORM 1 FROM public.account_types a
    WHERE a.id = account_id AND a.user_id = owner_id AND a.archived_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Account unavailable'; END IF;
  END LOOP;

  IF paycheck.trip_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.trips WHERE id = paycheck.trip_id AND user_id = owner_id
  ) THEN RAISE EXCEPTION 'Trip unavailable'; END IF;
  IF paycheck.trip_entry_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.trip_shared_entries WHERE id = paycheck.trip_entry_id AND user_id = owner_id
  ) THEN RAISE EXCEPTION 'Trip entry unavailable'; END IF;

  IF p_id IS NULL THEN
    INSERT INTO public.transactions (user_id, transaction_type, incoming_subtype, amount, merchant,
      date, account_type_id, category, notes, affects_balance, trip_id, trip_entry_id, source_type)
    VALUES (owner_id, 'incoming', paycheck.incoming_subtype, paycheck.amount, paycheck.merchant,
      paycheck.date, paycheck.account_type_id, paycheck.category, paycheck.notes, paycheck.affects_balance,
      paycheck.trip_id, paycheck.trip_entry_id, paycheck.source_type)
    RETURNING * INTO paycheck;
  ELSE
    UPDATE public.transactions SET
      transaction_type = 'incoming', incoming_subtype = paycheck.incoming_subtype,
      spending_amount = NULL, to_account_type_id = NULL, amount = paycheck.amount,
      merchant = paycheck.merchant, date = paycheck.date, account_type_id = paycheck.account_type_id,
      category = paycheck.category, notes = paycheck.notes, affects_balance = paycheck.affects_balance,
      trip_id = paycheck.trip_id, trip_entry_id = paycheck.trip_entry_id,
      source_type = paycheck.source_type, updated_at = paycheck.updated_at
    WHERE id = p_id AND user_id = owner_id RETURNING * INTO STRICT paycheck;

    DELETE FROM public.payroll_deductions WHERE transaction_id = p_id AND user_id = owner_id;
  END IF;

  INSERT INTO public.payroll_deductions (transaction_id, user_id, label, amount, target_account_id)
  SELECT paycheck.id, owner_id, d.label, d.amount, d.target_account_id
  FROM jsonb_to_recordset(p_deductions) AS d(label text, amount numeric, target_account_id bigint);
  RETURN paycheck;
END;
$$;

REVOKE ALL ON FUNCTION public.save_paycheck_with_deductions(bigint,jsonb,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_paycheck_with_deductions(bigint,jsonb,jsonb) TO authenticated;
