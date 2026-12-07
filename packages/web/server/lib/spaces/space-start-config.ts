import { visit } from 'jsonc-parser';
import { z } from 'zod';

import { headerOfPackage } from './provider-packages.js';
import type { HostProviderDefinition } from './host-providers.js';
import { spaceWindowUrl } from './layout.js';
import { providerIdSchema } from './space-records.js';

export const WINDOW_PLACEHOLDER_KEY = 'space-window';
export const START_CONFIG_VARIABLE = 'OPENCODE_CONFIG_CONTENT';

type CustomDefinition = Pick<HostProviderDefinition, 'package' | 'models'>;

// OpenCode interpolates configuration strings. Metadata must remain literal data.
const literalText = z.string().min(1).refine((value) => !/[{}]|\p{Cc}|:\/\//u.test(value));
const packageSchema = z.string().refine((value) => headerOfPackage(value) !== null);
const limitSchema = z.object({
  context: z.number().int().nonnegative().optional(),
  input: z.number().int().nonnegative().optional(),
  output: z.number().int().nonnegative().optional(),
}).strict();
const modalitySchema = z.enum(['text', 'image', 'audio', 'video', 'pdf']);
const capabilitiesSchema = z.object({
  tools: z.boolean().optional(),
  input: z.array(modalitySchema).optional(),
  output: z.array(modalitySchema).optional(),
  temperature: z.boolean().optional(),
}).strict();
const modelSchema = z.object({
  modelID: literalText.optional(),
  name: literalText.optional(),
  limit: limitSchema.optional(),
  capabilities: capabilitiesSchema.optional(),
}).strict();
const modelProjection = modelSchema.strip().extend({
  limit: limitSchema.strip().optional(),
  capabilities: capabilitiesSchema.strip().optional(),
});
const modelsSchema = z.record(literalText, modelSchema).refine((models) => Object.keys(models).length > 0);
const windowEntrySchema = z.object({
  settings: z.object({ baseURL: z.string(), apiKey: z.literal(WINDOW_PLACEHOLDER_KEY) }).strict(),
}).strict();
const startConfigSchema = z.object({
  providers: z.record(providerIdSchema, z.union([
    windowEntrySchema,
    windowEntrySchema.extend({ package: packageSchema, models: modelsSchema }),
  ])),
}).strict();

export function buildStartConfig(customProviderIds: readonly string[], customProviders: ReadonlyMap<string, CustomDefinition> = new Map()) {
  if (customProviderIds.length === 0) return null;
  const providers = Object.fromEntries(customProviderIds.map((id) => {
    const settings = { baseURL: spaceWindowUrl(id), apiKey: WINDOW_PLACEHOLDER_KEY };
    const definition = customProviders.get(id);
    const packageName = packageSchema.safeParse(definition?.package);
    if (!packageName.success) return [id, { settings }];
    const source = z.record(z.string(), z.unknown()).safeParse(definition?.models);
    const models = Object.fromEntries(Object.entries(source.success ? source.data : {}).flatMap(([modelId, model]) => {
      if (!literalText.safeParse(modelId).success) return [];
      const parsed = modelProjection.safeParse(model);
      return parsed.success ? [[modelId, parsed.data]] : [];
    }));
    return [id, Object.keys(models).length === 0 ? { settings } : { settings, package: packageName.data, models }];
  }));
  return JSON.stringify({ providers });
}

export function isStartConfig(text: string) {
  try {
    const parsed = startConfigSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return false;
    // JSON.parse overwrites duplicates; record parsing drops __proto__. Inspect the decoded keys too.
    const objects: Set<string>[] = [];
    let safeKeys = true;
    visit(text, {
      onObjectBegin: () => { objects.push(new Set()); },
      onObjectProperty: (key) => {
        const object = objects.at(-1);
        if (key === '__proto__' || object?.has(key)) safeKeys = false;
        object?.add(key);
      },
      onObjectEnd: () => { objects.pop(); },
    });
    return safeKeys && Object.entries(parsed.data.providers).every(([id, entry]) => entry.settings.baseURL === spaceWindowUrl(id));
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}
