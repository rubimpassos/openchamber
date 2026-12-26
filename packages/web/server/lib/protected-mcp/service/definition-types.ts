import type { ConnectionId, ConnectionName } from './contract.js';

export type PackageCommand = {
  readonly package: string;
  readonly version: string;
  readonly bin: string;
};
export type StateReference = { readonly state: string };
export type SecretReference = { readonly secret: string };
/**
 * What a stdio worker receives of its connection's OAuth sign-in:
 * `workspace-mcp` is the path of a private directory holding the access token
 * in workspace-mcp's credential file format, `account` the signed-in account.
 */
export type OAuthDelivery = 'workspace-mcp' | 'account';
export type EnvironmentValue = string | StateReference | SecretReference | { readonly secretFile: string } | { readonly oauth: OAuthDelivery };
export type HeaderValue = string | (SecretReference & { readonly prefix?: string });
export type AwsSsoProfile = {
  readonly name: string;
  readonly accountId: string;
  readonly roleName: string;
};
export type AwsSsoDefinition = {
  readonly startUrl: string;
  readonly region: string;
  readonly profiles: readonly AwsSsoProfile[];
  readonly defaultProfile: string;
};
export type OAuthDefinition = {
  readonly scopes: readonly string[];
  readonly clientId?: string;
  readonly clientSecret?: SecretReference;
  readonly issuer?: string;
  readonly redirectUri?: string;
  readonly authorizationParams?: Readonly<Record<string, string>>;
};
export type StdioDefinition = {
  readonly command: string | PackageCommand;
  readonly args: readonly (string | StateReference)[];
  readonly env: Readonly<Record<string, EnvironmentValue>>;
  readonly oauth?: OAuthDefinition;
  readonly awsSso?: AwsSsoDefinition;
};
export type HttpDefinition = {
  readonly url: string;
  readonly headers: Readonly<Record<string, HeaderValue>>;
  readonly oauth?: OAuthDefinition;
};
export type ArgumentPolicyRule = {
  readonly tool: string;
  readonly argument: string;
} & (
  | { readonly allow: readonly string[]; readonly deny?: readonly string[] }
  | { readonly allow?: readonly string[]; readonly deny: readonly string[] }
);
export type ToolPolicy = {
  readonly allowTools?: readonly string[];
  readonly denyTools?: readonly string[];
  readonly defaultArguments?: Readonly<Record<string, string>>;
  readonly argumentPolicy?: readonly ArgumentPolicyRule[];
};
type DefinitionBase = {
  readonly name: ConnectionName;
  readonly enabled: boolean;
  readonly policy: ToolPolicy;
  readonly instructions?: string;
};
export type ConnectionDefinition = DefinitionBase & (
  | { readonly transport: 'stdio'; readonly stdio: StdioDefinition }
  | { readonly transport: 'http'; readonly http: HttpDefinition }
);
export type StoredDefinition = ConnectionDefinition & {
  readonly id: ConnectionId;
  readonly revision: number;
};
