import { z } from 'zod';

export const credentialSchema = z.enum(['none', 'stored', 'missing', 'authorized', 'authorization_required']);

// Read the broker's normalized grammar, retaining unknown editable fields for
// policy-only writes. Enforcement and value limits belong to the broker.
const stateSchema = z.looseObject({ state: z.string() });
const packageCommandSchema = z.looseObject({ package: z.string(), version: z.string(), bin: z.string() });
const secretSchema = z.looseObject({ secret: z.string() });
const secretFileSchema = z.looseObject({ secretFile: z.string() });
const oauthDeliverySchema = z.looseObject({ oauth: z.enum(['workspace-mcp', 'account']) });
const secretHeaderSchema = z.looseObject({ secret: z.string(), prefix: z.string().optional() });
const commandSchema = z.union([
  z.string().transform((path) => ({ kind: 'path' as const, path })),
  packageCommandSchema.transform((command) => ({ kind: 'package' as const, ...command })),
]);
const argumentSchema = z.union([
  z.string().transform((value) => ({ kind: 'text' as const, value })),
  stateSchema.transform(({ state }) => ({ kind: 'state' as const, value: state })),
]);
const envValueSchema = z.union([
  z.string().transform((text) => ({ kind: 'text' as const, text })),
  secretSchema.transform(({ secret }) => ({ kind: 'secret' as const, slot: secret })),
  secretFileSchema.transform(({ secretFile }) => ({ kind: 'secretFile' as const, slot: secretFile })),
  stateSchema.transform(({ state }) => ({ kind: 'state' as const, text: state })),
  oauthDeliverySchema.transform(({ oauth }) => ({ kind: oauth === 'workspace-mcp' ? 'oauthCredentials' as const : 'oauthAccount' as const })),
]);
const headerValueSchema = z.union([
  z.string().transform((text) => ({ kind: 'text' as const, text })),
  secretHeaderSchema.transform(({ secret, prefix }) => ({ kind: 'secret' as const, slot: secret, prefix: prefix ?? '' })),
]);
const oauthSchema = z.looseObject({
  scopes: z.array(z.string()),
  clientId: z.string().optional(),
  clientSecret: secretSchema.optional(),
  issuer: z.string().optional(),
  redirectUri: z.string().optional(),
  authorizationParams: z.record(z.string(), z.string()).optional(),
});
const ruleTarget = {
  tool: z.string().regex(/^[A-Za-z0-9_.:/-]{1,128}\*?$(?![\s\S])/),
  argument: z.string().regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$(?![\s\S])/),
};
const isControl = (character: string): boolean => character.charCodeAt(0) < 0x20 || character.charCodeAt(0) === 0x7f;
const patternsSchema = z.array(z.string().max(512).regex(/^[^*]+\*?$(?![\s\S])/)
  .refine((value) => ![...value].some(isControl))).max(512).readonly();
const argumentRuleSchema = z.union([
  z.looseObject({ ...ruleTarget, allow: patternsSchema, deny: patternsSchema.optional() }),
  z.looseObject({ ...ruleTarget, allow: patternsSchema.optional(), deny: patternsSchema }),
]).readonly();
const argumentPolicySchema = z.array(argumentRuleSchema).max(64).readonly();
const instructionsSchema = z.string().refine((value) => !value.includes('\0') && new TextEncoder().encode(value).length <= 4096);
const policySchema = z.looseObject({
  allowTools: z.array(z.string()).optional(),
  denyTools: z.array(z.string()).optional(),
  defaultArguments: z.record(z.string(), z.string()).optional(),
  argumentPolicy: argumentPolicySchema.optional(),
});
const awsSsoSchema = z.object({
  startUrl: z.string(),
  region: z.string(),
  defaultProfile: z.string(),
  profiles: z.array(z.object({ name: z.string(), accountId: z.string(), roleName: z.string() })),
});
export type ProtectedAwsSso = z.infer<typeof awsSsoSchema>;

const stdioSchema = z.looseObject({
  command: z.union([z.string(), packageCommandSchema]),
  args: z.array(z.union([z.string(), stateSchema])),
  env: z.record(z.string(), z.union([z.string(), secretSchema, secretFileSchema, stateSchema, oauthDeliverySchema])),
  oauth: oauthSchema.optional(),
  awsSso: awsSsoSchema.optional(),
});
const httpSchema = z.looseObject({
  url: z.string(),
  headers: z.record(z.string(), z.union([z.string(), secretHeaderSchema])),
  oauth: oauthSchema.optional(),
});
const common = {
  name: z.string(),
  enabled: z.boolean(),
  instructions: instructionsSchema.optional(),
  policy: policySchema,
};
const stdioDefinitionSchema = z.looseObject({ ...common, transport: z.literal('stdio'), stdio: stdioSchema });
const httpDefinitionSchema = z.looseObject({ ...common, transport: z.literal('http'), http: httpSchema });
const rawDefinitionSchema = z.discriminatedUnion('transport', [stdioDefinitionSchema, httpDefinitionSchema]);
const definitionSchema = z.discriminatedUnion('transport', [
  stdioDefinitionSchema.extend({
    stdio: stdioSchema.extend({
      command: commandSchema, args: z.array(argumentSchema), env: z.record(z.string(), envValueSchema),
    }),
  }),
  httpDefinitionSchema.extend({
    http: httpSchema.extend({ headers: z.record(z.string(), headerValueSchema) }),
  }),
]);
/** The broker grammar accepted by create and update. */
export type ProtectedDefinition = z.infer<typeof rawDefinitionSchema>;

/** Neither the raw definition nor the tagged form contains stored secret values. */
export const connectionViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  revision: z.number(),
  enabled: z.boolean(),
  transport: z.enum(['stdio', 'http']),
  secrets: z.record(z.string(), z.object({ set: z.boolean() })),
  credential: credentialSchema,
  oauth: z.object({ authorized: z.boolean(), expiresAt: z.number().nullable(), scope: z.string().nullable(), account: z.string().nullable().optional() }).optional(),
  awsSso: z.object({ authorized: z.boolean(), expiresAt: z.number().nullable() }).optional(),
  editable: rawDefinitionSchema,
  runtime: z.enum(['ready', 'installing', 'failed', 'missing']).optional(),
}).transform((view) => ({ ...view, rawEditable: view.editable, editable: definitionSchema.parse(view.editable) }));
export type ProtectedConnectionView = z.infer<typeof connectionViewSchema>;

/** Validate the editable additions before submitting a draft to the broker. */
export const policyEditsSchema = z.object({
  instructions: instructionsSchema,
  policy: z.object({ argumentPolicy: argumentPolicySchema }),
});
