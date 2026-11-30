/**
 * For the node tests: a localStorage kept in memory. Node's own does nothing
 * unless started with --localstorage-file.
 */
export class MemoryStorage {
  private map = new Map<string, string>()
  get length(): number { return this.map.size }
  key(i: number): string | null { return [...this.map.keys()][i] ?? null }
  getItem(k: string): string | null { return this.map.get(k) ?? null }
  setItem(k: string, v: string): void { this.map.set(k, String(v)) }
  removeItem(k: string): void { this.map.delete(k) }
  clear(): void { this.map.clear() }
}

export function installMemoryStorage(): MemoryStorage {
  const s = new MemoryStorage()
  Object.defineProperty(globalThis, 'localStorage', { value: s, configurable: true, writable: true })
  return s
}
