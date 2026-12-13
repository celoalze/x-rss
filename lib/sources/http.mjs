// Fetch com timeout compartilhado pelas fontes nao-oficiais.

export const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

export async function fetchText(url, { headers = {}, timeoutMs = 15_000, method = 'GET', body = null } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      body,
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'User-Agent': BROWSER_UA, ...headers },
    });
    return { status: res.status, url: res.url, text: await res.text(), headers: res.headers };
  } finally {
    clearTimeout(timer);
  }
}

export function unescapeJsonString(value) {
  const raw = String(value ?? '');
  try {
    return JSON.parse(`"${raw}"`);
  } catch {
    return raw
      .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
}
