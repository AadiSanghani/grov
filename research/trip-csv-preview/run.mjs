import fs from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { createRequire } from "node:module"
import esbuild from "esbuild"
import postcss from "postcss"
import tailwind from "@tailwindcss/postcss"

const loadPackage = createRequire(import.meta.url)
const { chromium } = loadPackage(process.env.PLAYWRIGHT_PATH || "playwright-core")
const root = path.resolve(import.meta.dirname, "../..")
const output = path.join(root, "node_modules/.cache/trip-csv-preview-benchmark")

function csv(format, count) {
  const tri = format === "Tricount"
  const rows = [tri ? "Date;Description;Who Paid;Total;Currency;Share Jo;Share Ali;Category;Transaction Type;Status;Transaction UUID"
    : "Date,Description,Category,Cost,Currency,Jo,Ali"]
  for (let i = 0; i < count; i++) {
    const payment = i % 8 === 7
    const selfPaid = i % 2 === 0
    const category = ["Food", "Transit", "Lodging"][i % 3]
    const desc = "Merchant " + i
    rows.push(tri
      ? ["2026-01-23", desc, selfPaid ? "Jo" : "Ali", 20, "CAD", payment ? 20 : 10, payment ? 0 : 10, category, payment ? "BALANCE" : "NORMAL", "ACTIVE", "id-" + i].join(";")
      : ["2026-01-23", desc, payment ? "Payment" : category, 20, "CAD", selfPaid ? 10 : payment ? -20 : -10, selfPaid ? -10 : payment ? 20 : 10].join(","))
  }
  return rows.join("\n")
}

async function build() {
  await fs.mkdir(output, { recursive: true })
  const cssPath = path.join(root, "app/globals.css")
  const css = await postcss([tailwind({ base: root, optimize: true })]).process(await fs.readFile(cssPath, "utf8"), { from: cssPath })
  await fs.writeFile(path.join(output, "style.css"), css.css)
  await esbuild.build({
    entryPoints: [path.join(import.meta.dirname, "app.jsx")], outfile: path.join(output, "app.js"),
    jsx: "automatic", bundle: true, minify: true, define: { "process.env.NODE_ENV": '"production"' },
    alias: { "@/lib/trip-shared-ledger": path.join(import.meta.dirname, "actions.mjs") },
  })
  await fs.writeFile(path.join(output, "index.html"), '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="style.css"><main></main><script src="app.js"></script>')
}

async function run(browser, format, count, viewport) {
  const page = await browser.newPage({ viewport: { width: viewport, height: 850 } })
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  page.setDefaultTimeout(120000)
  try {
    await page.route(/^https?:/, route => route.abort())
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 })
    await page.goto(pathToFileURL(path.join(output, "index.html")).href)
    await page.getByRole("button", { name: "Import trip CSV" }).click()
    const file = page.locator("#splitwise-csv")
    const data = csv(format, count)
    const upload = content => file.setInputFiles({ name: format + ".csv", mimeType: "text/csv", buffer: Buffer.from(content) })
    const post = page.getByRole("button", { name: "Post selected transactions" })

    // A frame observes the expected DOM state. The following frame ends the timer.
    // Driver waits and scrolling to the control are outside this interval.
    async function measure(event, action, predicate) {
      await page.evaluate(({ event, predicate }) => {
        const ready = new Function("return (" + predicate + ")()")
        window.sample = new Promise(resolve => {
          document.addEventListener(event, function start() {
            const begin = performance.now()
            function check() {
              if (!ready()) return requestAnimationFrame(check)
              requestAnimationFrame(() => resolve(performance.now() - begin))
            }
            requestAnimationFrame(check)
          }, { capture: true, once: true })
        })
      }, { event, predicate })
      await action()
      return Math.round(10 * await page.evaluate(() => window.sample)) / 10
    }

    const preview = await measure("change", () => upload(data), "() => document.querySelector('tbody tr') !== null")
    const selector = viewport >= 1024 ? "tbody tr" : "section > .space-y-2 > div"
    const row = page.locator(selector).first()
    const editor = row.locator("input").nth(1)
    const lastRow = page.locator(selector).last()
    const nodes = await page.evaluate(() => document.getElementsByTagName("*").length)
    const category = page.locator('span[title="Food"] + select')
    const bulk = await measure("change", () => category.selectOption("taxi"), "() => document.querySelector('tbody tr select').value === 'taxi'")
    await editor.focus()
    await editor.press("End")
    const edit = await measure("input", () => editor.press("X"), "() => document.querySelector('tbody tr input:nth-of-type(1)') && Array.from(document.querySelector('tbody tr').querySelectorAll('input'))[1].value.endsWith('X')")
    assert.equal(await editor.inputValue(), "Merchant 0X")
    // Walk the actual responsive editors in display order. Page controls, when
    // present, must expose every merchant once and retain the first-row edit.
    const merchants = []
    for (const group of await page.locator("[role=dialog] section").all()) {
      const pages = group.getByRole("combobox", { name: "Review page" })
      const pageCount = await pages.count() ? await pages.locator("option").count() : 1
      for (let i = 0; i < pageCount; i++) {
        if (i > 0) await pages.selectOption(String(i))
        const displayed = await group.locator(viewport >= 1024 ? "tbody tr" : ":scope > .space-y-2 > div").evaluateAll(rows =>
          rows.map(row => {
            if (!row.getClientRects().length) throw Error("Editor hidden")
            return row.querySelectorAll("input")[1].value
          }))
        merchants.push(...displayed)
      }
    }
    const indices = Array.from({ length: count }, (_, i) => i)
    const inGroupOrder = [...indices.filter(i => i % 2 === 0), ...indices.filter(i => i % 2 === 1 && i % 8 !== 7), ...indices.filter(i => i % 8 === 7)]
    assert.deepEqual(merchants, inGroupOrder.map(i => i ? "Merchant " + i : "Merchant 0X"))
    assert.equal(merchants.length, count)
    assert.equal(await lastRow.locator("input").nth(1).inputValue(), "Merchant " + (count - 1))
    await lastRow.locator("input").nth(1).fill("")
    await page.getByText("1 issue", { exact: true }).waitFor()
    assert.equal(await post.isDisabled(), true)
    await lastRow.getByText("Missing merchant", { exact: true }).waitFor()
    const paymentPages = page.locator("section").last().getByLabel("Review page")
    if (await paymentPages.count()) {
      const priorPage = await paymentPages.inputValue()
      await paymentPages.selectOption("0")
      assert.equal(await post.isDisabled(), true)
      await page.getByText("1 issue", { exact: true }).waitFor()
      const group = page.locator("section").last()
      await group.locator("button[aria-expanded]").click()
      await group.getByRole("button", { name: "Review issue in row " + (count + 1) }).click()
      await page.waitForFunction(() => document.activeElement?.hasAttribute("data-issue-row"))
      assert.equal(await paymentPages.inputValue(), priorPage)
      await lastRow.getByText("Missing merchant", { exact: true }).waitFor()
    }
    const lastValue = "Last row corrected"
    await lastRow.locator("input").nth(1).fill(lastValue)
    assert.equal(await post.isEnabled(), true)
    await post.click()
    const posted = await page.evaluate(() => window.posted)
    assert.equal(posted.csvText, data)
    assert.equal(posted.draftTransactions.length, count)
    assert.equal(posted.draftTransactions.filter(d => d.include).length, count)
    assert.equal(posted.draftTransactions[0].merchant, "Merchant 0X")
    assert(posted.draftTransactions.some(d => d.merchant === lastValue))
    posted.draftTransactions.forEach((d, i) => {
      assert.equal(d.rowIndex, i + 2)
      assert.equal(d.category, i % 8 === 7 ? "expense-reimbursement" : ["taxi", "transit", "lodging"][i % 3])
    })
    await page.getByRole("button", { name: "Import trip CSV" }).click()
    const bad = format === "Tricount" ? data.replace(/ACTIVE;id-[^;\n]+$/, "UNKNOWN;last") : data.replace("Currency,Jo", "Gone,Jo")
    await upload(bad)
    await page.getByText(format === "Tricount" ? "Unknown Tricount status on row " + (count + 1) + ": UNKNOWN" : "Missing required Splitwise column: Currency", { exact: true }).waitFor()
    assert.equal(await post.count(), 0)
    assert.deepEqual(errors, [])
    const payload = createHash("sha256").update(JSON.stringify(posted)).digest("hex")
    // The parser/draft-builder control excludes the DOM and file chooser.
    const parseDraft = await page.evaluate(text => {
      const times = []
      for (let i = 0; i < 7; i++) {
        const begin = performance.now()
        window.parseAndDraft(text)
        times.push(performance.now() - begin)
      }
      return Number(times.slice(1).sort((a,b) => a-b)[3].toFixed(1))
    }, data)
    return { format, count, viewport, nodes, preview, bulk, edit, parseDraft, payload }
  } finally { await page.close() }
}

async function main() {
  await build()
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true })
  try {
    console.error("Chromium", browser.version(), "React", loadPackage("react/package.json").version)
    for (let trial = 1; trial <= Number(process.env.TRIALS || 3); trial++) {
      for (const count of (process.env.SIZES || "24,240,960").split(",").map(Number)) {
        assert(Number.isSafeInteger(count) && count > 0 && count % 8 === 0, "Use complete eight-row fixture blocks")
        for (const format of (process.env.FORMATS || "Tricount,Splitwise").split(",")) {
          const result = await run(browser, format, count, Number(process.env.WIDTH || 1366))
          console.log(JSON.stringify({ trial, ...result }))
        }
      }
    }
  } finally { await browser.close() }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
