// Onde mora o estado (since_id, posts em cache, ultimo sucesso)?
//  - GitHub Actions / local:  arquivo data/state.json (commitado no repo —
//    e isso que faz o modo GitHub ser persistente de verdade)
//  - Vercel:                  Upstash Redis via REST (opcional, gratis)
//                             ou memoria do processo (best-effort:cold
//                             starts podem perder o cache e refazer uma
//                             busca incremental pequena)

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export class MemoryStore {
  constructor(initial = null) {
    this.state = initial;
    this.kind = 'memory';
  }
  async load() {
    return this.state ? structuredClone(this.state) : null;
  }
  async save(state) {
    this.state = structuredClone(state);
  }
}

export class FileStore {
  constructor(path) {
    this.path = path;
    this.kind = 'file';
  }
  async load() {
    try {
      const raw = await readFile(this.path, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.items)) return null;
      return parsed;
    } catch {
      return null; // arquivo ausente/corrompido -> comeca do zero
    }
  }
  async save(state) {
    await mkdir(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    await rename(tmp, this.path); // escrita atomica: nunca deixa JSON truncado
  }
}

// Upstash Redis REST API — HTTPS puro, sem pacote nenhum.
export class KvStore {
  constructor(url, token, key = 'x-rss:state:v1') {
    this.url = url;
    this.token = token;
    this.key = key;
    this.kind = 'kv';
  }
  async #call(path, options = {}) {
    const res = await fetch(`${this.url}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.token}`,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
    });
    if (!res.ok) throw new Error(`KV HTTP ${res.status}`);
    return res.json();
  }
  async load() {
    try {
      const body = await this.#call(`/get/${encodeURIComponent(this.key)}`);
      if (!body.result) return null;
      const parsed = JSON.parse(body.result);
      return Array.isArray(parsed?.items) ? parsed : null;
    } catch {
      return null; // KV fora do ar -> modo memoria/stateless assume
    }
  }
  async save(state) {
    await this.#call(`/set/${encodeURIComponent(this.key)}`, {
      method: 'POST',
      body: JSON.stringify(state),
    });
  }
}

export function createServerStore(config) {
  if (config.kvUrl && config.kvToken) {
    return new KvStore(config.kvUrl, config.kvToken);
  }
  return new MemoryStore();
}
