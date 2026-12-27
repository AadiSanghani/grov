"use client"

import { useCallback, useEffect, useRef, useState } from 'react'

export function useInvestmentQuery<Result, Query = void>(
  query: (input?: Query) => Promise<Result>,
  fallbackMessage: string,
  logMessage = fallbackMessage,
) {
  const [data, setData] = useState<Result | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const requestId = useRef(0)

  const invalidate = useCallback(() => { requestId.current += 1 }, [])

  const loadData = useCallback(async (input?: Query) => {
    const request = ++requestId.current
    setLoading(true)
    setError(null)
    try {
      const result = await query(input)
      if (request !== requestId.current) return false
      setData(result)
      return true
    } catch (loadError) {
      if (request !== requestId.current) return false
      console.error(`${logMessage}:`, loadError)
      setError(loadError instanceof Error ? loadError.message : fallbackMessage)
      return false
    } finally {
      if (request === requestId.current) setLoading(false)
    }
  }, [query, fallbackMessage, logMessage])

  useEffect(() => {
    void loadData()
    return invalidate
  }, [loadData, invalidate])

  return { data, loading, error, loadData, invalidate }
}
