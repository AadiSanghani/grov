// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'

const db = new PGlite()
const pay = {
  transaction_type: 'incoming', incoming_subtype: 'income', account_type_id: '1', amount: 100,
  date: '2026-10-03', affects_balance: true, merchant: 'Employer', category: 'paychecks',
  notes: 'original', trip_id: '8', trip_entry_id: '9', source_type: 'manual',
}
const pension = { label: 'Pension', amount: 20, target_account_id: 2 }

async function save(id: string | null, parent: object, children: unknown) {
  return (await db.query<{ id: string }>(
    'select id::text from public.save_paycheck_with_deductions($1,$2,$3)',
    [id, JSON.stringify(parent), JSON.stringify(children)],
  )).rows[0].id
}

async function state() {
  return (await db.query(`select
    (select jsonb_agg(to_jsonb(t) order by id) from transactions t) as parents,
    (select jsonb_agg(to_jsonb(d) order by id) from payroll_deductions d) as deductions,
    (select jsonb_agg(account_balance order by id) from account_types) as balances,
    (select jsonb_agg(to_jsonb(h) order by date,account_id) from account_daily_balances h) as history`)).rows[0]
}

beforeAll(async () => {
  await db.exec(`
    create role authenticated; create role anon; create schema auth;
    create function auth.jwt() returns jsonb language sql stable as $$select current_setting('request.jwt.claims')::jsonb$$;
    create table account_types(id bigint primary key,user_id text,category text,account_balance text,archived_at timestamptz);
    insert into account_types values(1,'owner','asset','0',null),(2,'owner','asset','0',null),
      (3,'other','asset','0',null),(4,'owner','asset','0',now());
    create table trips(id bigint primary key,user_id text);
    create table trip_shared_entries(id bigint primary key,user_id text);
    insert into trips values (8,'owner'),(18,'other');
    insert into trip_shared_entries values (9,'owner'),(19,'other');
    create table transactions(id bigserial primary key,user_id text,transaction_type text,incoming_subtype text,category text,
      account_type_id bigint,to_account_type_id bigint,amount numeric,merchant text,date date,spending_amount numeric,notes text,
      updated_at timestamptz,affects_balance boolean not null default true,trip_id bigint,trip_entry_id bigint,source_type text);
    alter sequence transactions_id_seq restart with 9007199254740993;
    create table account_daily_balances(account_id bigint,user_id text,date date,balance_amount numeric,updated_at timestamptz,unique(account_id,date));
    alter table transactions enable row level security;
    create policy owner_only on transactions using(user_id=auth.jwt()->>'sub') with check(user_id=auth.jwt()->>'sub');
  `)
  for (const name of [
    '20260211000000_add_payroll_deductions', '20260822221008_atomic_account_balance_updates',
    '20260822221946_fix_atomic_balance_trigger_edges', '20261226135952_save_paycheck_with_deductions',
  ]) {
    await db.exec(await readFile(new URL('../supabase/migrations/' + name + '.sql', import.meta.url), 'utf8'))
  }
  await db.exec(`
    grant usage on schema auth to authenticated;
    grant select,insert,update,delete on all tables in schema public to authenticated;
    grant usage on all sequences in schema public to authenticated;
    set role authenticated; set request.jwt.claims='{"sub":"owner"}';
  `)
}, 20000)

beforeEach(async () => { await db.exec('begin') })
afterEach(async () => { await db.exec('rollback') })
afterAll(async () => { await db.close() })

it('keeps IDs, partial fields and trigger-derived balances on replacement and clear', async () => {
  const id = await save(null, { ...pay, id: 42, user_id: 'other' }, [pension])
  expect(BigInt(id)).toBeGreaterThan(BigInt(Number.MAX_SAFE_INTEGER))
  expect(await save(id, { amount: 125, notes: null }, [{ ...pension, amount: 12 }])).toBe(id)
  expect(await state()).toMatchObject({
    parents: [{ ...pay, account_type_id: 1, trip_id: 8, trip_entry_id: 9, user_id: 'owner', amount: 125, notes: null }],
    deductions: [{ ...pension, amount: 12 }], balances: ['125', '12.00', '0', '0'],
  })
  expect((await db.query('select transaction_id::text as id from payroll_deductions')).rows).toEqual([{ id }])
  await save(id, { date: '2026-10-04' }, [])
  expect(await state()).toMatchObject({ deductions: null, balances: ['125', '0.00', '0', '0'] })
})

it('rolls back the parent, deductions, balances and history after a late failure', async () => {
  const id = await save(null, pay, [pension])
  const before = await state()
  // A savepoint lets the fixture inspect all four tables after the failed statement.
  for (const target of [null, id]) {
    await db.exec('savepoint attempt')
    await expect(save(target, { ...pay, amount: 500, date: '2026-10-04' }, [pension, { ...pension, amount: 0 }]))
      .rejects.toMatchObject({ code: '23514' })
    await db.exec('rollback to attempt')
    expect(await state()).toEqual(before)
  }
  await db.exec(`reset role;
    create function fail_clear() returns trigger language plpgsql as $$begin raise exception 'reject clear'; end$$;
    create trigger fail_clear before delete on payroll_deductions for each row execute function fail_clear();
    set role authenticated; savepoint attempt;`)
  await expect(save(id, { amount: 500 }, [])).rejects.toThrow('reject clear')
  await db.exec('rollback to attempt')
  expect(await state()).toEqual(before)
})

it('checks caller, parent and referenced accounts and trips even when balances are disabled', async () => {
  const id = await save(null, pay, [pension])
  const before = await state()
  async function rejected(call: () => Promise<unknown>, error: RegExp) {
    await db.exec('savepoint attempt')
    await expect(call()).rejects.toThrow(error)
    await db.exec('rollback to attempt')
  }
  for (const account of [3, 4, 999]) {
    await rejected(() => save(id, { affects_balance: false, account_type_id: account }, []), /Account unavailable/)
    await rejected(() => save(id, { affects_balance: false }, [{ ...pension, target_account_id: account }]), /Account unavailable/)
  }
  await rejected(() => save(id, { trip_id: 18 }, []), /Trip unavailable/)
  await rejected(() => save(id, { trip_entry_id: 19 }, []), /Trip entry unavailable/)
  await rejected(() => save(id, {}, null), /array/)
  await rejected(() => save('999', pay, []), /no rows/)
  await db.exec(`set request.jwt.claims='{"sub":"other"}'`)
  await rejected(() => save(id, pay, []), /no rows/)
  await db.exec(`set request.jwt.claims='{}'`)
  await rejected(() => save(null, pay, []), /Authentication required/)
  await db.exec('reset role; set role anon')
  await rejected(() => save(null, pay, []), /permission denied/)
  await db.exec(`reset role; set role authenticated; set request.jwt.claims='{"sub":"owner"}'`)
  expect(await state()).toEqual(before)
})
