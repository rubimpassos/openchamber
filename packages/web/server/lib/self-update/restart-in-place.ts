type RestartProcess = Pick<NodeJS.Process, 'platform' | 'execPath' | 'execArgv' | 'argv' | 'exit'> & Partial<Pick<NodeJS.Process, 'execve'>>;

interface RestartInPlaceDependencies {
  fs: Pick<typeof import('node:fs'), 'readFileSync'>;
  process: RestartProcess;
  gracefulShutdown: (options: { exitProcess: boolean; keepOpenCode: boolean }) => Promise<void>;
}

const readStartEnvironment = (fs: RestartInPlaceDependencies['fs']) => Object.fromEntries(
  fs.readFileSync('/proc/self/environ', 'utf8').split('\0').filter((entry) => entry.includes('=')).map((entry) => {
    const index = entry.indexOf('=');
    return [entry.slice(0, index), entry.slice(index + 1)];
  }),
);

export const restartInPlace = async ({ fs, process, gracefulShutdown }: RestartInPlaceDependencies) => {
  const { execve } = process;
  if (process.platform === 'linux' && execve) {
    await gracefulShutdown({ exitProcess: false, keepOpenCode: true }).catch((error: unknown) => {
      console.warn('Shutdown before the in-place restart failed:', error);
    });
    try {
      execve(process.execPath, [process.execPath, ...process.execArgv, ...process.argv.slice(1)], readStartEnvironment(fs));
    } catch (error) {
      console.error('Could not restart OpenChamber in place:', error);
    }
  }
  process.exit(0);
};
