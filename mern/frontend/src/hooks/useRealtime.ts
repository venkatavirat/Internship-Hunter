import { useEffect, useRef } from 'react'
import { io } from 'socket.io-client'
import { apiBaseUrl } from '../api'

export type RealtimeHandlers = Record<string, (payload: any) => void>

/**
 * Authenticated Socket.IO connection. The session cookie authenticates the
 * handshake; the server joins a per-user room so events never cross users.
 * Real-time updates are best-effort: REST loaders remain the source of truth.
 */
export function useRealtime(enabled: boolean, handlers: RealtimeHandlers) {
  const handlersRef = useRef(handlers)
  handlersRef.current = handlers

  useEffect(() => {
    if (!enabled) return undefined
    const socket = io(apiBaseUrl(), {
      path: '/socket.io',
      withCredentials: true,
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: 5,
    })
    const events = Object.keys(handlersRef.current)
    const listeners: Array<[string, (payload: any) => void]> = events.map((event) => {
      const listener = (payload: any) => {
        try {
          handlersRef.current[event]?.(payload)
        } catch {
          // UI refresh errors must not break the socket connection.
        }
      }
      socket.on(event, listener)
      return [event, listener]
    })
    return () => {
      for (const [event, listener] of listeners) socket.off(event, listener)
      socket.disconnect()
    }
  }, [enabled])
}
