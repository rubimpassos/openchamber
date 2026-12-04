import { artifactFilePathSchema } from '../bots/artifacts-contract.js';
import { isString } from '../shared/guards.js';
import { OpenChamberControlError } from './error.js';
import type { ControlInput } from './contracts.js';
import type { RenderPageContext, RenderPageDependencies } from './render-page.js';

export async function renderFile(input: ControlInput, context: RenderPageContext, artifacts: RenderPageDependencies['artifacts']) {
  if (input.html !== undefined || input.ui !== undefined || input.awaitAnswer === true || input.answerLater === true || input.share != null) {
    throw new OpenChamberControlError('A file publication takes file, title, artifactKind and artifactFor only', 400);
  }
  if (!artifacts) throw new OpenChamberControlError('Bot artifact capture is unavailable on this server', 503);
  const file = artifactFilePathSchema.parse(input.file);
  const title = isString(input.title) && input.title.trim() ? input.title.trim() : file.split('/').at(-1)?.slice(0, 120);
  if (!title || title.length > 120) throw new OpenChamberControlError('title must contain at most 120 characters', 400);
  const artifact = await artifacts.capture({ file, title, artifactKind: input.artifactKind, artifactFor: input.artifactFor }, context);
  if (!artifact) throw new OpenChamberControlError('File publication requires a recorded Bot item session', 403);
  await context.onArtifactCaptured?.(artifact);
  return { artifact, title, note: 'The file snapshot is saved in the Bot item artifacts.' };
}
