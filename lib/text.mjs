// Limpeza de texto compartilhada pelas fontes e pela deduplicacao.

export function stripMarkdownLinks(text) {
  return String(text ?? '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '') // imagens ![alt](url)
    .replace(/\[[^\]]*\]\(blob:[^)]*\)/g, '') // links blob: (video) com rotulo
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // links normais: mantem o rotulo
    // Variante do Jina prefixa o bullet com "Nome@handle 56m " (autor + idade)
    .replace(/^[^\n@]{1,80}@[A-Za-z0-9_]{1,15}\s+(?:·\s*)?\d+\s*(?:s|m|h|d|w)(?:in)?\s+/i, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

export function normalizedText(item) {
  return stripMarkdownLinks(item?.text || '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function textKey(item) {
  return `${String(item?.authorUsername || '').toLowerCase()}|${normalizedText(item)}`;
}

export function extractStatusId(text) {
  const m = String(text ?? '').match(/status\/(\d{10,})/);
  return m ? m[1] : null;
}

// Repara itens ja gravados por versoes anteriores do parser (ex.: bullets
// do Jina comecando com [](status/...) e ID sintetico): limpa o markdown
// e, havendo um status/ID real embutido no texto, adota-o como ID.
export function repairItem(item) {
  if (!item || typeof item.text !== 'string') return item;
  const cleaned = stripMarkdownLinks(item.text);
  const statusId = extractStatusId(item.text);
  const adoptId = item.syntheticId && statusId && statusId !== item.id;
  if (cleaned === item.text && !adoptId) return item;
  return {
    ...item,
    text: cleaned,
    ...(adoptId ? { id: statusId, syntheticId: false } : {}),
  };
}
