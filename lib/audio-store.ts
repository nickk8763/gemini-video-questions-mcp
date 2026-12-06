/**
 * Cache de áudio EM MEMÓRIA, por instância serverless (sem armazenamento externo, custo zero).
 * LRU com TTL e teto de bytes. É só um acelerador: se o link for aberto em outra instância ou
 * depois de a instância ser reciclada, o áudio é regenerado a partir dos parâmetros do link.
 */
interface Entry {
  wav: Buffer;
  expiresAt: number;
}

export class AudioCache {
  private readonly map = new Map<string, Entry>();
  private bytes = 0;

  constructor(
    private readonly maxBytes = 64 * 1024 * 1024,
    private readonly now: () => number = Date.now
  ) {}

  get(key: string): Buffer | null {
    const e = this.map.get(key);
    if (!e) return null;
    if (this.now() >= e.expiresAt) {
      this.delete(key);
      return null;
    }
    this.map.delete(key); // renova a posição LRU
    this.map.set(key, e);
    return e.wav;
  }

  set(key: string, wav: Buffer, expiresAt: number): void {
    this.delete(key);
    if (wav.length > this.maxBytes) return;
    this.map.set(key, { wav, expiresAt });
    this.bytes += wav.length;
    this.evict();
  }

  get size(): number {
    return this.map.size;
  }
  get totalBytes(): number {
    return this.bytes;
  }

  private delete(key: string) {
    const e = this.map.get(key);
    if (e) {
      this.bytes -= e.wav.length;
      this.map.delete(key);
    }
  }

  private evict() {
    const t = this.now();
    for (const [k, e] of this.map) if (t >= e.expiresAt) this.delete(k);
    for (const k of this.map.keys()) {
      if (this.bytes <= this.maxBytes) break;
      this.delete(k); // o mais antigo primeiro
    }
  }
}

export const audioCache = new AudioCache();
