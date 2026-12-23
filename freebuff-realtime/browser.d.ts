export interface RealtimeConnection {
  broadcast(event: string, data: unknown): boolean
  presence(data: unknown): boolean
  close(): void
}

export interface ConnectRealtimeOptions {
  ticketUrl?: string
  room: string
  onMessage?: (message: unknown) => void
  onStatus?: (status: string) => void
  websocketUrl?: (url: string) => string
  getHeaders?: () => Record<string, string> | Promise<Record<string, string>>
}

export function connectRealtime(options: ConnectRealtimeOptions): RealtimeConnection
