-- Seed historical investment transactions from Excel.
--
-- Usage:
-- 1. Confirm p_user_id is your Clerk user id.
-- 2. Run this in the Supabase SQL editor after the investment v2 migration.
--
-- The script is safe to rerun: it creates missing investment accounts/securities
-- and skips transaction rows that already match the same natural trade fields.

DO $$
DECLARE
  p_user_id TEXT := 'user_35uZuwRd3KwHb5BIcpWuYiEHWBO';
BEGIN
  CREATE TEMP TABLE grov_seed_trades ON COMMIT DROP AS
  WITH raw_seed(data) AS (
    VALUES ($seed$
3-14-2022	Buy	QQQ	4	319.25	1,277.00	0.00	TFSA
3-15-2022	Sell	QQQ	4	323.40	1,293.60	4.96	TFSA
4-26-2022	Buy	QQQ	4	318.01	1,272.04	0.00	TFSA
05-13-2022	Buy	QQQ	4	299.25	1,197.00	0.00	TFSA
06-01-2022	Buy	AAPL	5	149.20	746.00	4.95	TFSA
06-03-2022	Sell	AAPL	5	145.38	726.90	4.97	TFSA
08-12-2022	Sell	QQQ	8	330.50	2,644.00	5.02	TFSA
08-30-2022	Buy	QQQ	6	302.50	1,815.00	0.00	TFSA
09-23-2022	Buy	QQQ	4	275.50	1,102.00	0.00	TFSA
10-11-2022	Sell	QQQ	5	263.10	1,315.50	4.99	TFSA
10-20-2022	Buy	XLE	4	85.70	342.80	0.00	TFSA
11-01-2022	Sell	AMZN	3	97.13	291.40	4.96	TFSA
11-01-2022	Buy	AMZN	3	98.80	296.40	4.95	TFSA
11-04-2022	Sell	XLE	4	92.75	371.00	4.96	TFSA
12-06-2022	Buy	MSFT	4	251.50	1,006.00	4.95	TFSA
12-16-2022	Buy	AAPL	4	134.55	538.20	4.95	TFSA
12-19-2022	Sell	AAPL	4	132.07	528.28	4.97	TFSA
12-22-2022	Sell	MSFT	4	234.35	937.40	4.98	TFSA
04-20-2023	Buy	GM	15	33.11	496.65	1.00	TFSA
04-24-2023	Sell	GM	13	34.05	442.65	1.01	TFSA
04-26-2023	Sell	GM	2	33.00	66.00	0.66	TFSA
4-28-2023	Buy	AMZN	3	105.85	317.55	1.00	TFSA
05-18-2023	Buy	GOOGL	3	122.91	368.72	1.00	TFSA
05-18-2023	Buy	QQQ	3	334.50	1,003.50	1.00	TFSA
05-30-2023	Buy	META	5	268.50	1,342.50	1.00	TFSA
5-31-2023	Buy	AMZN	2	121.45	242.90	1.00	TFSA
06-02-2023	Sell	GOOGL	3	124.13	372.39	1.00	TFSA
06-08-2023	Buy	QQQ	2	350.43	700.85	1.00	TFSA
06-15-2023	Sell	QQQ	2	371.00	742.00	1.01	TFSA
06-23-2023	Buy	AMZN	4	129.90	519.60	1.00	TFSA
07-13-2023	Sell	AMZN	4	134.00	536.00	1.00	TFSA
07-19-2023	Sell	META	2	316.54	633.08	1.01	TFSA
07-20-2023	Buy	QQQ	3	377.20	1,131.60	1.00	TFSA
08-04-2023	Sell	AMZN	2	142.40	284.80	1.00	TFSA
08-11-2023	Sell	QQQ	3	366.01	1,098.03	1.01	TFSA
08-16-2023	Sell	META	3	295.73	887.19	1.01	TFSA
10-05-2023	Buy	VTI	5	208.98	1,044.90	0.00	TFSA
11-06-2023	Buy	AAPL	6	178.94	1,073.64	1.00	TFSA
11-06-2023	Buy	TSLA	4	219.27	877.08	1.00	TFSA
11-09-2023	Sell	TSLA	4	213.28	853.12	1.01	TFSA
11-15-2023	Sell	AAPL	4	188.88	755.52	1.01	TFSA
11-17-2023	Buy	AMZN	7	144.88	1,014.16	1.00	TFSA
11-17-2023	Buy	MSFT	3	368.74	1,106.22	1.00	TFSA
12-4-2023	Sell	AAPL	2	187.49	374.98	1.00	TFSA
12-11-2023	Buy	LYFT	35	13.77	481.78	1.00	TFSA
12-12-2023	Sell	LYFT	35	14.01	490.35	1.01	TFSA
12-12-2023	Buy	PTON	90	5.56	500.40	1.00	TFSA
12-12-2023	Sell	PTON	90	5.44	489.60	1.02	TFSA
12-20-2023	Buy	SNAP	50	16.73	836.50	1.00	TFSA
01-16-2024	Sell	SNAP	50	15.45	772.50	1.01	TFSA
01-16-2024	Buy	SPY	2	474.87	949.74	1.00	TFSA
02-22-2024	Sell	AMZN	3	174.50	523.48	1.00	TFSA
02-23-2024	Buy	COIN	4	165.22	660.88	1.00	TFSA
02-23-2024	Buy	LYFT	40	15.99	639.40	1.00	TFSA
2-26-2024	Sell	COIN	2	179.80	359.60	1.00	TFSA
03-05-2024	Buy	COIN	2	217.20	434.40	1.00	TFSA
03-06-2024	Sell	LYFT	15	18.49	277.35	1.00	TFSA
3-7-2024	Sell	COIN	2	242.50	485.00	1.00	TFSA
03-08-2024	Buy	SNAP	48	12.40	595.20	1.00	TFSA
03-12-2024	Sell	SNAP	48	11.79	565.92	1.01	TFSA
03-19-2024	Buy	SPY	3	509.00	1,527.00	0.00	TFSA
03-20-2024	Sell	LYFT	15	18.88	283.20	1.00	TFSA
04-09-2024	Buy	BITO	7	28.70	200.90	0.00	TFSA
4-16-2024	Buy	COIN	2	219.25	438.50	1.00	TFSA
04-19-2024	Sell	LYFT	10	16.09	160.91	1.00	TFSA
04-25-2024	Sell	MSFT	3	388.72	1,166.16	1.01	TFSA
05-01-2024	Buy	AMD	7	145.35	1,017.45	1.00	TFSA
05-06-2024	Sell	AMD	4	155.05	620.20	1.01	TFSA
05-08-2024	Sell	COIN	4	212.60	850.40	1.01	TFSA
05-14-2024	Sell	AMD	3	149.89	449.67	1.00	TFSA
5-21-2024	Buy	AMD	6	164.60	987.60	1.00	TFSA
06-13-2024	Sell	AMD	6	160.30	961.80	1.03	TFSA
06-27-2024	Buy	QQQ	3	480.40	1,441.20	1.00	TFSA
07-10-2024	Buy	INTC	40	34.83	1,393.20	1.00	TFSA
07-10-2024	Buy	META	3	534.83	1,604.49	1.00	TFSA
07-11-2024	Sell	META	3	513.12	1,539.36	1.04	TFSA
07-19-2024	Sell	INTC	40	33.10	1,324.02	1.04	TFSA
07-25-2024	Buy	SPY	2	542.73	1,085.46	1.00	TFSA
08-02-2024	Buy	QQQ	4	448.58	1,794.32	1.00	TFSA
08-02-2024	Buy	VONG	20	88.62	1,772.40	1.00	TFSA
08-05-2024	Buy	VONG	20	88.62	1,772.40	1.00	TFSA
08-06-2024	Buy	AAPL	5	205.50	1,027.50	1.00	TFSA
08-06-2024	Buy	MU	6	89.60	537.60	1.00	TFSA
08-09-2024	Sell	MU	6	91.55	549.30	1.02	TFSA
8-13-2024	Sell	AAPL	3	220.53	661.59	1.02	TFSA
08-13-2024	Buy	VFV	11	131.32	1,444.52	0.00	FHSA
08-14-2024	Sell	AAPL	1	222.39	222.39	1.01	TFSA
08-23-2024	Buy	VFV	11	133.00	1,463.00	0.00	FHSA
10-01-2024	Buy	SPY	4	568.73	2,274.92	1.00	TFSA
10-4-2024	Buy	BABA	5	114.50	572.50	1.00	Taxable
10-9-2024	Buy	NVDA	7	116.00	812.00	1.00	Taxable
10-11-2024	Buy	SNOW	8	123.37	986.96	1.00	Taxable
10-15-2024	Buy	TSLA	4	220.84	883.36	1.00	Taxable
10-16-2024	Sell	BABA	5	102.45	512.25	1.02	Taxable
10-16-2024	Buy	SNAP	50	10.75	537.50	1.00	Taxable
10-17-2024	Sell	NVDA	3	139.77	419.31	1.01	Taxable
10-22-2024	Buy	SPY	3	583.00	1,749.00	1.00	Taxable
10-22-2024	Sell	SNAP	50	10.00	500.00	1.00	Taxable
10-22-2024	Sell	SNOW	8	115.49	923.92	1.00	Taxable
10-23-2024	Buy	NVDA	6	139.50	837.00	1.00	Taxable
10-23-2024	Buy	QQQ	2	448.43	896.86	1.00	Taxable
10-24-2024	Sell	TSLA	2	226.50	453.00	1.01	Taxable
10-25-2024	Sell	TSLA	1	250.10	250.10	1.01	Taxable
10-25-2024	Sell	TSLA	1	260.45	260.45	1.01	Taxable
10-30-2024	Buy	NVDA	4	133.80	535.20	1.00	Taxable
11-01-2024	Buy	GOOGL	5	172.56	862.80	1.00	TFSA
11-15-2024	Buy	QQQ	3	503.05	1,509.15	1.00	Taxable
12-3-2024	Buy	QQC.F	15	168.03	2,520.45	0.05	TFSA
12-05-2024	Buy	COIN	2	352.69	705.38	1.00	Taxable
12-17-2024	Buy	QQQ	4	535.60	2,142.40	1.00	Taxable
12-17-2024	Buy	MSFT	3	441.90	1,325.70	1.00	Taxable
12-17-2024	Buy	META	3	608.55	1,825.65	1.00	Taxable
12-17-2024	Buy	AMD	10	122.30	1,223.00	1.00	Taxable
12-18-2024	Buy	QQC.F	16	170.44	2,727.04	0.00	TFSA
1-7-2025	Sell	MSFT	3	535.60	1,606.80	1.00	Taxable
8-2-2025	Sell	META	1	719.30	719.30	1.00	Taxable
3-4-2025	Sell	AMD	5	100.74	503.70	1.00	Taxable
4-3-2025	Buy	AMZN	6	184.00	1,104.00	1.00	Taxable
4-3-2025	Buy	SPY	2	558.15	1,116.30	1.00	Taxable
5-7-2025	Buy	SPY	3	556.69	1,609.95	1.00	TFSA
5-30-2025	Buy	GOOGL	8	171.60	1,398.54	1.00	Taxable
5-30-2025	Buy	UBER	12	83.98	999.36	1.00	Taxable
6-24-2025	Sell	UBER	12	92.45	1,100.16	1.00	Taxable
7-11-2025	Sell	AMD	5	146.10	730.50	1.00	Taxable
07-22-2025	Buy	NVDA	5	167.42	837.10	1.00	Taxable
07-22-2025	Buy	QQQ	2	561.77	1,123.54	1.00	Taxable
7-28-2025	Buy	QQQ	2	568.45	1,136.90	1.00	TFSA
7-28-2025	Buy	VTI	5	313.85	1,569.25	1.00	TFSA
8-1-2025	Buy	SPY	2	622.97	1,245.94	1.00	Taxable
8-1-2025	Buy	AMZN	5	219.41	1,097.05	1.00	Taxable
8-8-2025	Buy	HOOD	8	115.05	920.40	1.00	Taxable
8-12-2025	Buy	NET	5	200.69	1,003.45	1.00	Taxable
9-30-2025	Sell	HOOD	4	136.62	546.48	1.00	Taxable
11-5-2025	Buy	NET	5	230.55	1,152.75	1.00	Taxable
02-03-2026	Buy	VFV	5	169.41	847.05	0.00	FHSA
02-11-2026	Buy	SLVU	14	111.02	1,498.77	0.00	FHSA
$seed$)
  ),
  parsed_seed AS (
    SELECT
      string_to_array(line, E'\t') AS cols
    FROM raw_seed
    CROSS JOIN LATERAL regexp_split_to_table(btrim(data), E'\n') AS line
    WHERE btrim(line) <> ''
  )
  SELECT
    to_date(cols[1], 'MM-DD-YYYY') AS trade_date,
    upper(cols[2]) AS transaction_type,
    upper(cols[3]) AS ticker,
    replace(cols[4], ',', '')::numeric(20, 8) AS quantity,
    replace(cols[5], ',', '')::numeric(20, 8) AS unit_price,
    replace(cols[7], ',', '')::numeric(20, 8) AS fees,
    CASE
      WHEN upper(cols[3]) IN ('VFV', 'QQC.F', 'SLVU') THEN 'CAD'
      ELSE 'USD'
    END AS trade_currency,
    cols[8] AS account_name
  FROM parsed_seed;

  WITH account_seed AS (
    SELECT DISTINCT account_name
    FROM pg_temp.grov_seed_trades
  )
  INSERT INTO account_types (user_id, account_name, account_type, account_subtype, account_balance, category)
  SELECT p_user_id, account_name, 'Investments', account_name, '0', 'asset'
  FROM account_seed accounts
  WHERE NOT EXISTS (
    SELECT 1
    FROM account_types existing
    WHERE existing.user_id = p_user_id
      AND existing.account_name = accounts.account_name
      AND existing.account_type = 'Investments'
      AND existing.archived_at IS NULL
  );

  WITH security_seed AS (
    SELECT DISTINCT
      ticker,
      ticker AS yahoo_symbol,
      trade_currency AS quote_currency,
      CASE
        WHEN ticker IN ('BITO', 'QQC.F', 'QQQ', 'SLVU', 'SPY', 'VFV', 'VONG', 'VTI', 'XLE') THEN 'etf'
        ELSE 'stock'
      END AS asset_type
    FROM pg_temp.grov_seed_trades
  )
  INSERT INTO investment_securities (ticker, yahoo_symbol, quote_currency, asset_type)
  SELECT ticker, yahoo_symbol, quote_currency, asset_type
  FROM security_seed
  ON CONFLICT (ticker) DO UPDATE
    SET quote_currency = EXCLUDED.quote_currency,
        asset_type = EXCLUDED.asset_type,
        updated_at = NOW();

  WITH prepared AS (
    SELECT
      p_user_id AS user_id,
      a.id AS account_type_id,
      s.id AS security_id,
      ns.transaction_type,
      ns.trade_date,
      ns.quantity,
      ns.unit_price,
      ns.fees,
      ns.trade_currency,
      NULL::numeric(20, 10) AS fx_rate_to_cad,
      'Imported from Excel seed' AS notes
    FROM pg_temp.grov_seed_trades ns
    JOIN account_types a
      ON a.user_id = p_user_id
     AND a.account_name = ns.account_name
     AND a.account_type = 'Investments'
     AND a.archived_at IS NULL
    JOIN investment_securities s
      ON s.ticker = ns.ticker
  )
  INSERT INTO investment_transactions (
    user_id,
    account_type_id,
    security_id,
    transaction_type,
    trade_date,
    quantity,
    unit_price,
    fees,
    trade_currency,
    fx_rate_to_cad,
    notes
  )
  SELECT
    p.user_id,
    p.account_type_id,
    p.security_id,
    p.transaction_type,
    p.trade_date,
    p.quantity,
    p.unit_price,
    p.fees,
    p.trade_currency,
    p.fx_rate_to_cad,
    p.notes
  FROM prepared p
  WHERE NOT EXISTS (
    SELECT 1
    FROM investment_transactions existing
    WHERE existing.user_id = p.user_id
      AND existing.account_type_id = p.account_type_id
      AND existing.security_id = p.security_id
      AND existing.transaction_type = p.transaction_type
      AND existing.trade_date = p.trade_date
      AND existing.quantity = p.quantity
      AND existing.unit_price = p.unit_price
      AND existing.fees = p.fees
      AND existing.trade_currency = p.trade_currency
  );
  DROP TABLE pg_temp.grov_seed_trades;
END $$;
