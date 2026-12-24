import type { spawn } from 'child_process';
import type { UpdateCheckResult } from '../package-manager.js';
import type { Response } from '../shared/http-contracts.js';
import { restartInPlace } from './restart-in-place.js';

interface SystemScopeInstallDependencies {
  fs: typeof import('node:fs');
  path: Pick<typeof import('node:path'), 'dirname'>;
  process: Parameters<typeof restartInPlace>[0]['process'] & Pick<NodeJS.Process, 'env'>;
  gracefulShutdown: Parameters<typeof restartInPlace>[0]['gracefulShutdown'];
  failedMarkPath: string;
}

interface SystemScopeInstallJob {
  spawn: typeof spawn;
  serviceUnit: string;
  command: string;
  logPath: string;
  packageManager: string;
  updateInfo: UpdateCheckResult;
}

/**
 * A system unit cannot be restarted from the user manager, and a sandboxed
 * system unit must not reach it at all: a transient user job runs outside the
 * sandbox. The install runs as this server's own child, inside its sandbox, and
 * the server then executes the new version in place, keeping the unit and its
 * managed OpenCode running.
 */
export function createSystemScopeInstall({ fs, path, process, gracefulShutdown, failedMarkPath }: SystemScopeInstallDependencies) {
  let running = false;

  const run = ({ spawn: spawnChild, serviceUnit, command, logPath, updateInfo }: SystemScopeInstallJob) => {
    let logFd: number | null = null;
    try {
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      logFd = fs.openSync(logPath, 'a');
      fs.writeSync(logFd, `\n=== OpenChamber update ${new Date().toISOString()} ${updateInfo.currentVersion || 'unknown'} -> ${updateInfo.version || 'unknown'} (${serviceUnit}, system scope) ===\n${command}\n`);
    } catch (logError) {
      console.warn('Failed to open update log file, continuing without log capture:', logError);
    }
    console.log(`Installing update in-process for ${serviceUnit}: ${command}`);
    // Not detached: the install belongs to this unit's cgroup and finishes
    // before the server exits.
    const child = spawnChild('/bin/sh', ['-c', `set -eu\n${command}`], {
      stdio: logFd !== null ? ['ignore', logFd, logFd] : 'ignore',
      env: process.env,
    });
    const finish = (code: number | null, error: Error | null) => {
      if (logFd !== null) {
        try { fs.closeSync(logFd); } catch { /* Closing an update log cannot change the install result. */ }
      }
      if (code === 0) {
        console.log('Update installed, restarting OpenChamber in place...');
        void restartInPlace({ fs, process, gracefulShutdown });
        return;
      }
      running = false;
      try { fs.writeFileSync(failedMarkPath, ''); } catch (markError) { console.warn('Failed to record the failed update:', markError); }
      console.error(`Update install failed (${error ? error.message : `exit ${code}`}); see ${logPath}`);
    };
    child.on('error', (error) => finish(null, error));
    child.on('exit', (code) => finish(code, null));
  };

  return {
    answer(res: Response, job: SystemScopeInstallJob) {
      if (running) {
        return res.status(409).json({ error: 'An update is already being installed' });
      }
      running = true;
      fs.rmSync(failedMarkPath, { force: true });
      res.json({
        success: true,
        message: 'Update installing; OpenChamber restarts in place afterwards',
        version: job.updateInfo.version,
        packageManager: job.packageManager,
        autoRestart: true,
        restartManager: 'systemd',
        logPath: job.logPath,
      });
      return void setTimeout(() => run(job), 500);
    },
  };
}
