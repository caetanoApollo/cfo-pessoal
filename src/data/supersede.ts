/**
 * Conexões que outra da mesma instituição substituiu: a outra foi lida depois e esta não foi lida
 * desde então (mais de 1 dia antes). Duas conexões do mesmo banco lidas juntas continuam valendo.
 */
export function supersededConnections(cs: { id: string; institutionName: string; lastSyncAt: string | null }[]): Set<string> {
  const DAY = 86_400_000;
  const newest = new Map<string, number>();
  for (const c of cs) {
    const t = c.lastSyncAt ? Date.parse(c.lastSyncAt) : 0;
    newest.set(c.institutionName, Math.max(newest.get(c.institutionName) ?? 0, t));
  }
  return new Set(cs.filter((c) => (newest.get(c.institutionName) ?? 0) - (c.lastSyncAt ? Date.parse(c.lastSyncAt) : 0) > DAY).map((c) => c.id));
}
