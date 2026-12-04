import type { createCodeIn } from './code-in.js';
import type { InternalCreation } from './journey-contracts.js';
import { SpaceError } from './errors.js';
import { botMigrationPathSchema, bundleFailure, transferProjectDirectory, transferSourceSchema } from './transfer-bundle.js';

export async function captureJourneyTransferSource(input: Pick<InternalCreation, 'source' | 'sourceDirectory'> & {
  readonly projectDirectory: string;
  readonly codeIn: ReturnType<typeof createCodeIn>;
}) {
  const source = input.source === undefined ? undefined : transferSourceSchema.parse(input.source);
  if (source && transferProjectDirectory(source) !== input.projectDirectory) {
    throw new SpaceError('agent_project_mismatch', 'The code source must belong to the registered project.');
  }
  if (source?.kind === 'native-bot-checkout' && (input.sourceDirectory === undefined
    || input.sourceDirectory === input.projectDirectory || !('captureTransferSource' in input.codeIn))) {
    throw bundleFailure('agent_source_unavailable');
  }
  const captured = source && 'captureTransferSource' in input.codeIn && input.codeIn.captureTransferSource
    ? await input.codeIn.captureTransferSource({ source, repository: input.sourceDirectory ?? input.projectDirectory }) : {};
  const trustedMigrationPath = captured.trustedMigrationPath === undefined ? undefined : botMigrationPathSchema.parse(captured.trustedMigrationPath);
  return { source, trustedMigrationPath };
}
