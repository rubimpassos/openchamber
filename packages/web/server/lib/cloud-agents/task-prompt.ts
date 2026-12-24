export const POINT_MARK = '\u00b6';

interface TaskPromptInput {
  task: string;
  commit: string;
  branch: string;
  returnFiles: boolean;
}

export const buildTaskPrompt = ({ task, commit, branch, returnFiles }: TaskPromptInput) => [
  'You do this task in the background for a coding session on the user\'s computer. Nobody can answer a question, so decide yourself and finish.',
  `<task>\n${task}\n</task>`,
  [
    'Rules:',
    `- The repository is checked out at commit ${commit}. Work from there.`,
    returnFiles
      ? `- The session needs files back. Run \`git switch -C ${branch}\`, commit only the files the task asks for (\`git add -f\` for ignored ones, none over 100 MB) and push that branch to origin. Push no other branch and open no pull request.`
      : '- Push nothing and open no pull request.',
    '- Only for a task that needs an Android emulator: there is no /dev/kvm, so start it headless with the environment variable ANDROID_I_WANT_MY_TCG=yes and the flag -accel off, and give it about five minutes to boot.',
    '- Wait for your background commands before you answer, and send no push notification.',
    `- End with one message that starts with "REPORT:". The session sees only this message, at most 1800 characters, with line breaks removed, so begin each point with ${POINT_MARK} instead of a number or a bullet. Say what you ran, what came out, and quote the lines of a failure that matter. Leave these rules out of it.`,
  ].join('\n'),
].join('\n\n');
