import type { I18nKey } from '@/lib/i18n';
import type { McpScope } from '@/stores/mcpConfigResponse';
import type { useProtectedMcp } from './protectedMcp';
import type { ProtectedForm } from './protectedMcpForm';

export type ProtectedPageMode =
  | { readonly kind: 'edit'; readonly id: string;
      readonly signIn?: boolean }
  | { readonly kind: 'create'; readonly name: string; readonly transport: ProtectedForm['transport'];
      readonly scope: McpScope; readonly onScopeChange: (scope: McpScope) => void; readonly projectLocal: boolean | null;
      readonly onUnprotect: (name: string, transport: ProtectedForm['transport']) => void;
      readonly onCancel: () => void; readonly onCreated: () => void };
export type ProtectedPageProps = {
  readonly mode: ProtectedPageMode;
  readonly directory: string | null;
  readonly protectedMcp: ReturnType<typeof useProtectedMcp>;
};
export type FieldFailure = { readonly field: string | null; readonly message: string; readonly focus?: boolean };
export type ProtectedSignInFlow = { readonly kind: 'idle' } | { readonly kind: 'starting' }
  | { readonly kind: 'waiting' | 'finishing'; readonly attempt: string; readonly expires: number; readonly authorizationUrl: string;
      readonly provider: 'oauth' | 'aws'; readonly userCode: string | null;
      readonly needsAddress: boolean };

export const ERROR_KEYS = new Map<string, I18nKey>([
  ...(['invalid_definition', 'invalid_name', 'invalid_transport', 'invalid_command', 'invalid_package', 'invalid_url',
    'insecure_url', 'invalid_redirect_uri', 'invalid_secret_slot', 'invalid_state_path', 'reserved_environment', 'reserved_header',
    'secret_in_arguments', 'conflicting_authorization', 'name_taken', 'revision_conflict', 'credential_rebind_required',
    'secret_missing', 'unknown_secret', 'invalid_secret', 'connection_not_found', 'oauth_not_configured', 'oauth_delivery_required',
    'oauth_client_required', 'oauth_discovery_failed', 'oauth_registration_failed', 'oauth_exchange_failed',
    'oauth_state_invalid', 'oauth_denied', 'oauth_connection_changed', 'invalid_aws_sso', 'aws_sso_not_configured',
    'aws_sso_expired', 'aws_sso_denied', 'aws_sso_connection_changed', 'aws_sso_exchange_failed', 'runtime_unavailable', 'runtime_installing',
    'package_install_failed', 'untrusted_executable', 'untrusted_argument', 'project_required', 'invalid_request',
    'invalid_directory', 'origin_unknown', 'name_in_use', 'selection_name_in_use', 'ordinary_mcp_unreadable',
    'selection_not_saved', 'selections_unreadable', 'invalid_response', 'service_unavailable', 'service_permission_denied',
    'service_timeout', 'body_too_large', 'unsupported_host'] as const).map((code) => [code, `settings.mcp.protectedPage.error.${code}`] satisfies [string, I18nKey]),
]);

export const matchesField = (failure: FieldFailure | null, path: string) =>
  failure?.field === path || failure?.field?.startsWith(`${path}.`);
