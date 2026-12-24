import { POINT_MARK } from './task-prompt.js';

export type RunState =
  | { kind: 'running' }
  | { kind: 'finished'; ok: boolean; report: string; note: string | null };

const EVENT = /^\[\d{4}-\d\d-\d\dT[\d:.]+Z\] ([\w/[\]]+)(?: (\w+))?: ?(.*)$/;
const RESULT = /^\S+ is_error=(true|false)\b[^—]*(?:— (.*))?$/;
const RESULT_ERRORS = /\berrors=(\[.*\])$/;
const REPORT = /^\W{0,4}REPORT:[*_\s]*/;

const asLines = (text: string) => {
  const [opening = '', ...points] = text.split(POINT_MARK).map((part) => part.trim());
  return [opening, ...points.map((point) => `- ${point}`)].filter(Boolean).join('\n');
};

const readErrors = (text: string) => {
  const listed = RESULT_ERRORS.exec(text)?.[1];
  if (!listed) return null;
  try {
    const errors: string[] = JSON.parse(listed);
    return errors.join(' ');
  } catch {
    return listed;
  }
};

export function readRunLog(log: string): RunState {
  let result: string | null = null;
  let report: string | null = null;
  let note: string | null = null;
  for (const line of log.split('\n')) {
    const [, kind, , text = ''] = EVENT.exec(line) ?? [];
    if (kind === 'result') result = text;
    else if (kind === 'user' || kind === 'assistant' || kind === 'tool_use') {
      result = null;
      if (kind === 'assistant' && REPORT.test(text)) report = asLines(text.replace(REPORT, ''));
    } else if (kind === 'system/model_fallback') note = text;
  }
  if (result === null) return { kind: 'running' };
  const [, failed, answer] = RESULT.exec(result) ?? [];
  return {
    kind: 'finished',
    ok: failed !== 'true',
    report: (failed === 'true' ? null : report) ?? readErrors(result) ?? answer ?? result,
    note,
  };
}
