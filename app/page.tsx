import { auth } from "@clerk/nextjs/server"
import { PocketLanding } from "@/components/landing/pocket-landing"

export const metadata = {
  title: "Grov — Small change. Big picture.",
  description: "See what you own, what you owe, and where your money goes. Explore your transactions, spending, trips, and investments with Grov.",
}

export default async function Home() {
  const { userId } = await auth()
  return <PocketLanding signedIn={Boolean(userId)} />
}
