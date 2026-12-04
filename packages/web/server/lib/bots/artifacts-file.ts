import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { BOT_ARTIFACT_FILE_BYTES, BotArtifactError, artifactFilePathSchema, artifactHash } from './artifacts-contract.js';
import type { BotArtifactFile } from './artifacts-contract.js';

export async function captureArtifactFile(directory: string, relative: string, signal?: AbortSignal) {
  const selected = artifactFilePathSchema.parse(relative);
  if (process.platform !== 'linux' || !constants.O_NOFOLLOW || !constants.O_DIRECTORY || !constants.O_NONBLOCK) {
    throw new BotArtifactError('BOT_ARTIFACT_FILE_CAPTURE_UNSUPPORTED', 501);
  }
  const handles: FileHandle[] = [];
  try {
    signal?.throwIfAborted();
    const root = path.resolve(directory);
    if (await fs.realpath(directory) !== root) throw new BotArtifactError('BOT_ARTIFACT_FILE_REFUSED', 403);
    let handle = await fs.open(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    handles.push(handle);
    if (await fs.realpath(`/proc/self/fd/${handle.fd}`) !== root) throw new BotArtifactError('BOT_ARTIFACT_FILE_REFUSED', 403);
    const parts = selected.split('/');
    for (const [index, component] of parts.entries()) {
      signal?.throwIfAborted();
      handle = await fs.open(`/proc/self/fd/${handle.fd}/${component}`,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | (index < parts.length - 1 ? constants.O_DIRECTORY : 0));
      handles.push(handle);
    }
    const expectedPath = path.join(root, selected);
    if (await fs.realpath(`/proc/self/fd/${handle.fd}`) !== expectedPath) throw new BotArtifactError('BOT_ARTIFACT_FILE_REFUSED', 403);
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n) throw new BotArtifactError('BOT_ARTIFACT_FILE_REFUSED', 403);
    if (before.size > BigInt(BOT_ARTIFACT_FILE_BYTES)) throw new BotArtifactError('BOT_ARTIFACT_FILE_TOO_LARGE', 413);
    const bytes = Buffer.alloc(Number(before.size) + 1);
    let size = 0;
    while (size < bytes.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, size, bytes.length - size, size);
      if (bytesRead === 0) break;
      size += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (BigInt(size) !== before.size || (['size', 'mtimeNs', 'ctimeNs', 'nlink'] as const).some((key) => before[key] !== after[key])
      || await fs.realpath(`/proc/self/fd/${handle.fd}`) !== expectedPath) {
      throw new BotArtifactError('BOT_ARTIFACT_FILE_CHANGED', 409);
    }
    const data = bytes.subarray(0, size);
    const file: BotArtifactFile = { path: selected, name: path.posix.basename(selected),
      mediaType: 'application/octet-stream', size, sha256: artifactHash(data) };
    return { ...file, data: data.toString('base64') };
  } catch (error) {
    if (!(error instanceof Error) || error instanceof BotArtifactError || signal?.aborted) throw error;
    throw new BotArtifactError('BOT_ARTIFACT_FILE_REFUSED', 403);
  } finally {
    await Promise.all(handles.map((handle) => handle.close()));
  }
}
