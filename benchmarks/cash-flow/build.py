"""Build a local Next shell around the committed report pages and Server Actions."""
import json
import os
from pathlib import Path
import subprocess
import sys

out = Path(sys.argv[1])
(out / 'node_modules').symlink_to(Path(os.environ['DEPS']).resolve(), target_is_directory=True)
base = os.getenv('BASE', '95755f9a654d47522736ca92660a3d2d135da120')
candidate = os.getenv('CANDIDATE', 'HEAD')
# Use main's unmodified client reducers as the independent reference.
reference = 'c558b79f57bdd077a7ded34589689468419dda8b'


def write(name, contents):
    target = out / name
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(contents)


routes = [('base', base), ('candidate', candidate)]
if os.getenv('MEMORY'):
    routes.append(('control', os.getenv('CONTROL', 'ce5bacef3e2f16f90595bedfcfaddec41393ceaa')))

for route, ref in routes:
    def source(filename):
        revision = ref
        if route == 'base' and filename in ('components/mermaid-sankey.tsx', 'lib/report-summary.ts',
                                             'lib/utils.ts', 'lib/account-types.ts', 'lib/payroll-deductions.ts'):
            revision = reference
        elif route == 'control' and filename in ('lib/cash-flow-graph.ts', 'components/mermaid-sankey.tsx'):
            revision = candidate
        original = subprocess.check_output(['git', 'show', f'{revision}:{filename}']).decode()
        return original.replace('@/', f'@/{route}/').replace('@clerk/nextjs/server', '@/fixture-auth')

    modules = ['transactions', 'accounts', 'deductions', 'utils', 'types', 'categories', 'transaction-reads',
               'ledger/pagination', 'ledger/filters', 'ledger/date-input', 'payroll-deductions', 'report-summary']
    if route == 'base' or subprocess.run(['git', 'cat-file', '-e', f'{ref}:lib/account-types.ts'], stderr=subprocess.DEVNULL).returncode == 0:
        modules.append('account-types')
    if route != 'base':
        modules.extend(['cash-flow-graph', 'cash-flow-report'])
    for name in modules:
        filename = f'lib/{name}.ts'
        write(f'{route}/{filename}', source(filename))
    for name in ['mermaid-sankey', 'metric-strip', 'ui/card', 'ui/button', 'reports/report-status']:
        filename = f'components/{name}.tsx'
        write(f'{route}/{filename}', source(filename))

    write(f'{route}/ssr/client.ts', """
import { createClient } from '@supabase/supabase-js'
export const requireUserId = async () => 'fixture-owner'
export function createServerSupabaseClient() {
  return createClient(process.env.FIXTURE_URL!, 'local-only', { auth: { persistSession: false } })
}
""")
    page = source('app/reports/cash-flow/page.tsx').replace('"../context"', '"@/period"')
    # Capture committed state alongside actual rendered text and SVG labels.
    capture = ('{ error, loadedPeriod, summary, graph: sankeyData }' if route == 'base' else
               '{ error, loadedPeriod: report?.period, summary: report?.summary, graph: report?.graph }')
    deps = 'loadedPeriod, summary, sankeyData' if route == 'base' else 'report'
    hook = f"""
  useEffect(() => {{
    const result = {capture}
    if (!loading && (result.error || result.loadedPeriod)) window.capture(result)
  }}, [loading, error, {deps}])

"""
    assert '  const status =' in page
    write(f'{route}/Page.tsx', page.replace('  const status =', hook + '  const status ='))
    write(f'app/{route}/page.tsx', f"""
import Shell from '@/shell'
import Page from '@/{route}/Page'
export default function Benchmark() {{ return <Shell><Page /></Shell> }}
""")

write('fixture-auth.ts', "export const auth = async () => ({userId: 'fixture-owner'})")
write('package.json', json.dumps({'name': 'local-cash-flow-benchmark', 'private': True}))
write('tsconfig.json', json.dumps({'compilerOptions': {'baseUrl': '.', 'paths': {'@/*': ['./*']}, 'jsx': 'react-jsx'}}))
write('next.config.js', 'module.exports={typescript:{ignoreBuildErrors:true},devIndicators:false}')
write('app/layout.tsx', 'export default function Layout({children}) { return <html><body>{children}</body></html> }')
write('period.tsx', """"use client"
import {createContext, useContext} from 'react'
export const Period = createContext(null)
export const useReportsContext = () => useContext(Period)
""")
write('shell.tsx', """"use client"
import {useEffect, useState} from 'react'
import {Period} from './period'
export default function Shell({children}) {
  const [run, setRun] = useState(0)
  const [range, setRange] = useState(0)
  useEffect(() => {
    let finish
    window.capture = data => {
      if (!finish) return
      const callback = finish
      finish = null
      requestAnimationFrame(() => callback({
        ms: performance.now() - window.began, data, text: document.body.innerText,
        labels: [...document.querySelectorAll('svg text')].map(x => x.textContent),
      }))
    }
    window.run = action => new Promise(resolve => {
      finish = resolve
      window.began = performance.now()
      if (action === 'retry') document.querySelector('button').click()
      else if (action === 'change') setRange(x => x + 1)
      else setRun(x => x + 1)
    })
  }, [])
  const startDate = range % 2 ? '2023-12-31' : '2024-01-01'
  return <Period.Provider value={{startDate, endDate:'2026-12-31'}}>
    {run > 0 && <section key={run}>{children}</section>}
  </Period.Provider>
}
""")
