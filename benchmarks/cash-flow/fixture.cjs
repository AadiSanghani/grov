const assert = require('node:assert/strict')
const http = require('node:http')
const { PGlite } = require('@electric-sql/pglite')

function fixture(n, edge) {
  const owner = 'fixture-owner'
  const accounts = [
    ['Everyday', 'Cash', 'Checking'],
    ['Archived savings', 'Cash', 'Savings'],
    ['Archived investments', 'Investments', 'RRSP'],
    ['Second checking', 'Cash', 'Checking'],
    ['Credit card', 'Credit', 'Credit card'],
  ].map(([name, type, subtype], i) => ({
    id: i + 1,
    user_id: owner,
    account_name: name,
    account_type: type,
    account_subtype: subtype,
    category: i === 4 ? 'liability' : 'asset',
    archived_at: [1, 2].includes(i) ? '2024-05-20' : null,
    account_balance: 321.45,
  }))
  if (edge === 'accounts' || edge === 'load') {
    for (let id = 6; id <= 1001; id++) accounts.push({ ...accounts[2], id, account_name: 'Historical ' + id })
  }
  const tx = [],
    deductions = []
  for (let i = 0; i < n; i++) {
    const k = Math.floor(i / 24),
      slot = i % 24,
      id = i + 1
    const txDate = new Date(Date.UTC(2026, 10, 30) - Math.floor((i * 700) / n) * 86400000)
      .toISOString()
      .slice(0, 10)
    const t = {
      id,
      user_id: owner,
      date: txDate,
      transaction_type: 'outgoing',
      amount: 9 + ((i * 71) % 8400) / 100,
      account_type_id: 1,
      to_account_type_id: null,
      merchant: 'Shop ' + (i % 17),
      category: 'Expense-' + (i % 47),
      incoming_subtype: null,
      notes: i % 7 === 0 ? 'Fixture note ' + i : null,
      spending_amount: null,
      affects_balance: true,
      created_at: txDate + 'T14:03:02+00:00',
      updated_at: txDate + 'T14:03:02+00:00',
      trip_id: null,
      trip_entry_id: null,
      source_type: null,
    }
    if (slot === 0) {
      Object.assign(t, {
        transaction_type: 'incoming',
        amount: 1000.51 + (k % 40),
        category: 'Payroll',
        merchant: 'Employer ' + (k % 19),
      })
      for (const [label, amount, account] of [
        ['CPP', 41.73, null],
        ['LTD', 7.29, null],
        ['Union dues', 3.12, null],
        ['RRSP', 45.19, edge === 'accounts' ? 1001 : 3],
        ['Save', 21.83, 2],
      ]) {
        deductions.push({
          id: deductions.length + 1,
          user_id: owner,
          transaction_id: id,
          label,
          amount,
          target_account_id: account,
        })
      }
    } else if (slot === 1 || slot === 2)
      Object.assign(t, {
        transaction_type: 'incoming',
        incoming_subtype: slot === 1 ? 'reimbursement' : null,
        category: 'expense-reimbursement',
      })
    else if (slot === 3)
      Object.assign(t, { transaction_type: 'incoming', account_type_id: edge === 'accounts' ? 1001 : 3 })
    else if (slot >= 4 && slot <= 9)
      Object.assign(t, {
        transaction_type: 'transfer',
        account_type_id: [1, 2, 1, null, 1, 1][slot - 4],
        to_account_type_id: [2, 3, 3, 3, 4, 5][slot - 4],
      })
    else if (slot === 10) Object.assign(t, { affects_balance: false, spending_amount: 3.77 })
    else if (slot === 11) Object.assign(t, { account_type_id: 2, spending_amount: 4.21 })
    tx.push(t)
  }
  if (edge === 'deductions')
    for (let k = 0; k < 1003; k++)
      deductions.push({ ...deductions[0], id: deductions.length + 1, amount: 0.23 })
  return { tx, accounts, deductions }
}
async function service() {
  const db = new PGlite()
  await db.exec(`
    create table transactions(id int primary key, user_id text,date text,transaction_type text,amount float8, account_type_id int,to_account_type_id int,merchant text,category text,incoming_subtype text,notes text,spending_amount float8,affects_balance bool,created_at text,updated_at text,trip_id int,trip_entry_id int,source_type text);
    create index tx_range on transactions(user_id,date desc,id);
    create table payroll_deductions(id int primary key,user_id text,transaction_id int,label text,amount float8,target_account_id int);
    create index ded_tx on payroll_deductions(transaction_id,id);
    create table account_types(id int primary key,user_id text,account_name text,account_type text,account_subtype text,category text,archived_at text,account_balance float8)`)
  const state = { cap: 1000, log: [], failPage: false, delay: 0 }
  async function seed(n, edge) {
    const f = fixture(n, edge)
    await db.exec('truncate transactions,payroll_deductions,account_types')
    for (const [table, records] of [
      [
        'transactions',
        [...f.tx, { ...f.tx[0], id: n + 1, user_id: 'other' }, { ...f.tx[0], id: n + 2, date: '2020-01-01' }],
      ],
      [
        'payroll_deductions',
        [...f.deductions, { ...f.deductions[0], id: f.deductions.length + 1, user_id: 'other' }],
      ],
      ['account_types', [...f.accounts, { ...f.accounts[0], id: 100000, user_id: 'other' }]],
    ]) {
      for (let i = 0; i < records.length; i += 2000)
        await db.query(
          'insert into ' + table + ' select * from json_populate_recordset(null::' + table + ',$1::json)',
          [JSON.stringify(records.slice(i, i + 2000))],
        )
    }
    await db.exec('analyze')
    return f
  }
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1'),
        p = url.searchParams,
        table = url.pathname.split('/').pop()
      const cap = state.cap,
        params = ['fixture-owner'],
        t0 = performance.now()
      assert.equal(p.get('user_id'), 'eq.fixture-owner')
      let sql,
        count,
        join = false,
        cursor = false
      if (table === 'transactions') {
        const dates = p.getAll('date')
        assert.match(dates[0], /^gte\.\d{4}-\d\d-\d\d$/)
        assert.match(dates[1], /^lte\.\d{4}-\d\d-\d\d$/)
        let where = 't.user_id=$1 and t.date between $2 and $3'
        params.push(...dates.map((x) => x.slice(4)))
        if (p.has('or')) {
          const match = /^\(date\.lt\.(\d{4}-\d\d-\d\d),and\(date\.eq\.\1,id\.gt\.(\d+)\)\)$/.exec(
            p.get('or'),
          )
          assert.ok(match)
          params.push(match[1], Number(match[2]))
          where += ' and (t.date < $4 or (t.date=$4 and t.id>$5))'
          cursor = true
        }
        join = p.get('select').includes('payroll_deductions')
        let cols = 't.*'
        if (join) {
          assert.equal(p.get('deductions.user_id'), 'eq.fixture-owner')
          assert.equal(p.get('deduction_count.user_id'), 'eq.fixture-owner')
          assert.equal(p.get('order'), 'date.desc,id.asc')
          assert.equal(p.get('deductions.order'), 'id.asc')
          assert.equal(req.headers.prefer, 'count=exact')
          cols += `,(select coalesce(json_agg(x order by id),'[]') from (select id,label,amount,target_account_id from payroll_deductions where transaction_id=t.id and user_id=$1 order by id limit ${cap}) x) as deductions,
            (select json_build_array(json_build_object('count',count(*))) from payroll_deductions where transaction_id=t.id and user_id=$1) as deduction_count`
          count = (await db.query('select count(*)::int as n from transactions t where ' + where, params))
            .rows[0].n
        } else {
          assert.equal(p.get('select'), '*')
          assert.equal(p.get('order'), 'date.desc')
        }
        // Resolve main's unspecified same-day order to id ascending in this fixture.
        sql = 'select ' + cols + ' from transactions t where ' + where + ' order by date desc,id limit ' + cap
      } else if (table === 'account_types') {
        assert.equal(p.has('archived_at'), false)
        const cols = p.get('select')
        assert.ok(['*', 'id,account_name,account_type,account_subtype,category'].includes(cols))
        let where = 'user_id=$1'
        if (p.has('id')) {
          assert.equal(p.get('order'), 'id.asc')
          params.push(Number(p.get('id').slice(3)))
          where += ' and id>$2'
          cursor = true
        }
        if (req.headers.prefer === 'count=exact')
          count = (await db.query('select count(*)::int as n from account_types where ' + where, params))
            .rows[0].n
        sql = 'select ' + cols + ' from account_types where ' + where + ' order by id limit ' + cap
      } else if (table === 'payroll_deductions') {
        if (p.has('id')) {
          cursor = true
          assert.equal(p.get('select'), 'id,label,amount,target_account_id')
          params.push(Number(p.get('transaction_id').slice(3)), Number(p.get('id').slice(3)))
          sql =
            'select id,label,amount,target_account_id from payroll_deductions where user_id=$1 and transaction_id=$2 and id>$3 order by id limit ' +
            Math.min(cap, Number(p.get('limit')))
        } else {
          assert.match(p.get('transaction_id'), /^in\.\([\d,]+\)$/)
          params.push('{' + p.get('transaction_id').slice(4, -1) + '}')
          sql =
            'select * from payroll_deductions where user_id=$1 and transaction_id=any($2::int[]) order by id limit ' +
            cap
        }
      } else throw Error('unexpected ' + url.pathname)
      const { rows } = await db.query(sql, params)
      const body = Buffer.from(JSON.stringify(rows))
      const entry = { table, join, cursor, rows: rows.length, bytes: body.length, ms: performance.now() - t0 }
      state.log.push(entry)
      if (state.delay) await new Promise((r) => setTimeout(r, state.delay))
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-length': body.length,
        'content-range': (rows.length ? '0-' + (rows.length - 1) : '*') + '/' + (count ?? '*'),
      })
      if (state.failPage && cursor) {
        entry.dropped = true
        res.write(body.subarray(0, 48))
        setTimeout(() => res.destroy(), 3)
      } else res.end(body)
    } catch (e) {
      console.error(e)
      res.writeHead(500)
      res.end(JSON.stringify({ message: String(e) }))
    }
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return {
    state,
    seed,
    url: 'http://127.0.0.1:' + server.address().port,
    close: async () => {
      server.closeAllConnections()
      server.close()
      await db.close()
    },
  }
}
module.exports = { service, fixture }
