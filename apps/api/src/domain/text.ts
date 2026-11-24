/** Canonical form for spoken names and aliases: NFC, lowercase, single spaces. */
export function normalizeAlias(value: string): string {
  return value.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function normalizeAliases(values: readonly string[]): string[] {
  return [...new Set(values.map(normalizeAlias).filter((v) => v.length > 0))];
}
