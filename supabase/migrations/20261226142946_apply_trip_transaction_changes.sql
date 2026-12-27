CREATE FUNCTION public.apply_trip_transaction_changes(p_trip bigint, p_add bigint[], p_remove bigint[])
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  owner_id text := auth.jwt()->>'sub';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.trips WHERE id = p_trip AND user_id = owner_id) THEN
    RAISE EXCEPTION 'Trip not found';
  END IF;
  IF p_add && p_remove THEN
    RAISE EXCEPTION 'Conflicting trip transaction changes';
  END IF;

  -- Concurrent pickers for different trips must agree on whether a row is still free.
  PERFORM id FROM public.transactions
    WHERE user_id = owner_id AND (id = ANY(p_add) OR id = ANY(p_remove))
    ORDER BY id FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM unnest(p_add) AS requested(id)
    WHERE NOT EXISTS (
      SELECT 1 FROM public.transactions t
      WHERE t.id = requested.id AND t.user_id = owner_id
        AND t.transaction_type = 'outgoing' AND lower(t.category) = 'travel'
    ) OR (
      EXISTS (SELECT 1 FROM public.trip_transactions
        WHERE user_id = owner_id AND transaction_id = requested.id AND trip_id <> p_trip)
      AND NOT EXISTS (SELECT 1 FROM public.trip_transactions
        WHERE user_id = owner_id AND transaction_id = requested.id AND trip_id = p_trip)
    )
  ) THEN
    RAISE EXCEPTION 'A selected transaction is no longer available';
  END IF;

  INSERT INTO public.trip_transactions (user_id, trip_id, transaction_id)
    SELECT owner_id, p_trip, id FROM unnest(p_add) AS requested(id)
    ON CONFLICT (trip_id, transaction_id) DO NOTHING;

  DELETE FROM public.trip_transactions
    WHERE user_id = owner_id AND trip_id = p_trip AND transaction_id = ANY(p_remove);
END
$$;

REVOKE ALL ON FUNCTION public.apply_trip_transaction_changes(bigint, bigint[], bigint[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_trip_transaction_changes(bigint, bigint[], bigint[]) TO authenticated;
