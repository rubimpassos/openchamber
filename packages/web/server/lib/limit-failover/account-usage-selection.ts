import type { toClaudeUsage } from '../quota/providers/claude/transforms.js';

/** The family's weekly window percent, else the account's own weekly one. */
export const familyWindowPercent = (usage: ReturnType<typeof toClaudeUsage> | null, family: string | null) => {
  if (usage === null || usage === undefined) return null;
  if (family !== null) {
    const entry = Object.entries(usage.models ?? {}).find(([name]) => name.toLowerCase() === family);
    const percent = entry ? entry[1].windows?.['7d']?.usedPercent : undefined;
    if (percent != null) return percent;
  }
  const accountPercent = usage.windows?.['7d']?.usedPercent;
  return accountPercent != null ? accountPercent : null;
};
