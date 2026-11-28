import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"
import Home from "@/app/page"

const { auth } = vi.hoisted(() => ({ auth: vi.fn() }))
vi.mock("@clerk/nextjs/server", () => ({ auth }))

it("serves the illustrated guide and local login links without a session or client JavaScript", async () => {
  auth.mockResolvedValue({ userId: null })
  const document = new DOMParser().parseFromString(renderToStaticMarkup(await Home()), "text/html")
  expect(document.querySelector("h1")?.textContent).toContain("Big picture.")
  for (const link of document.querySelectorAll('a[href^="#"]')) expect(document.querySelector(link.getAttribute("href")!)).not.toBeNull()
  expect(document.querySelectorAll('a[href="/sign-in"]')).toHaveLength(3)
  expect(document.querySelector('a[href="/privacy"]')).toBeNull()
  expect(document.querySelectorAll("dl")).toHaveLength(4)
  expect(document.body.textContent).not.toMatch(/pricing|sign up/i)
})

it("keeps signed-in visitors on the guide until they choose to open the dashboard", async () => {
  auth.mockResolvedValue({ userId: "test-user" })
  const document = new DOMParser().parseFromString(renderToStaticMarkup(await Home()), "text/html")
  expect(document.querySelector("h1")?.textContent).toContain("Big picture.")
  expect(document.querySelectorAll('a[href="/dashboard"]')).toHaveLength(3)
  expect(document.querySelector('a[href="/sign-in"]')).toBeNull()
})
