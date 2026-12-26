"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react"
import { type Merchant } from "@/lib/types"
import { getMerchants, createMerchant } from "@/lib/merchants"

export interface DataContextValue {
  merchants: Merchant[]
  addMerchant: (name: string) => Promise<Merchant>
}

const DataContext = createContext<DataContextValue | null>(null)

export function useDataContext() {
  const ctx = useContext(DataContext)
  if (!ctx) {
    throw new Error("useDataContext must be used within DataProvider")
  }
  return ctx
}

export function DataProvider({ children }: { children: React.ReactNode }) {
  const [merchants, setMerchants] = useState<Merchant[]>([])

  useEffect(() => {
    async function loadData() {
      try {
        setMerchants(await getMerchants())
      } catch (error) {
        console.error("Failed to load data context:", error)
      }
    }
    loadData()
  }, [])

  const addMerchant = useCallback(async (name: string): Promise<Merchant> => {
    const newMerchant = await createMerchant(name)
    setMerchants((prev) => {
      if (prev.some((m) => m.name.toLowerCase() === name.toLowerCase())) {
        return prev
      }
      return [...prev, newMerchant].sort((a, b) => a.name.localeCompare(b.name))
    })
    return newMerchant
  }, [])

  const value = useMemo(
    () => ({
      merchants,
      addMerchant,
    }),
    [merchants, addMerchant]
  )

  return <DataContext.Provider value={value}>{children}</DataContext.Provider>
}
