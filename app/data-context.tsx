"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react"
import { useAuth } from "@clerk/nextjs"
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

interface DataProviderProps {
  children: React.ReactNode
  ledgerOpen: boolean
}

export function DataProvider(props: DataProviderProps) {
  const { sessionId } = useAuth()
  return <SessionDataProvider key={sessionId} {...props} />
}

function SessionDataProvider({ children, ledgerOpen }: DataProviderProps) {
  const [merchants, setMerchants] = useState<Merchant[]>([])
  const requested = useRef(false)

  useEffect(() => {
    if (!ledgerOpen || requested.current) return
    requested.current = true
    async function loadMerchants() {
      try {
        const rows = await getMerchants()
        setMerchants((current) => {
          if (!current.length) return rows
          // Keep merchants created while the initial read was pending.
          const names = new Set(current.map(m => m.name.toLowerCase()))
          return [...current, ...rows.filter(m => !names.has(m.name.toLowerCase()))]
            .sort((a, b) => a.name.localeCompare(b.name))
        })
      } catch (error) {
        requested.current = false
        console.error("Failed to load merchants:", error)
      }
    }
    void loadMerchants()
  }, [ledgerOpen])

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
