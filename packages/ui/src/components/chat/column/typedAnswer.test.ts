import { describe, expect, test } from 'bun:test';
import { matchTypedAnswer } from './typedAnswer';

const question = {
  options: [{ label: 'Não mexer agora' }, { label: 'Migrar hoje' }, { label: 'Sim, pode usar' }],
  recommended: 'Sim, pode usar',
};

describe('matchTypedAnswer', () => {
  for (const [typed, option] of [
    ['sim, pode usar', 'Sim, pode usar'],
    ['Sim! E depois revise o resto', 'Sim, pode usar'],
    ['Migrar hoje, mas sem avisar o cliente', 'Migrar hoje'],
    ['nao', 'Não mexer agora'],
    ['A', 'Sim, pode usar'],
    ['b)', 'Não mexer agora'],
    ['3.', 'Migrar hoje'],
  ]) {
    test(`reads "${typed}" as "${option}"`, () => {
      expect(matchTypedAnswer(typed, question)).toBe(option);
    });
  }

  for (const typed of ['Não quero migrar hoje', 'Como está o deploy?', '4', '', '...']) {
    test(`leaves "${typed}" unmatched`, () => {
      expect(matchTypedAnswer(typed, question)).toBeUndefined();
    });
  }

  test('a number in the labels wins over the position, and a number missing from them picks nothing', () => {
    const days = { options: [{ label: '1 day' }, { label: '3 days' }, { label: '5 days' }], recommended: undefined };
    expect(matchTypedAnswer('3', days)).toBe('3 days');
    expect(matchTypedAnswer('2', days)).toBeUndefined();
  });

  test('a message that only begins like an option is not an answer', () => {
    const short = { options: [{ label: 'Merge' }, { label: 'No' }, { label: 'Ship now' }], recommended: undefined };
    for (const typed of ['Merge conflicts are back, can you look?', 'No problem with the deploy, but what is the status?', 'Merge?', '1. Fix login\n2. Add tests']) {
      expect(matchTypedAnswer(typed, short)).toBeUndefined();
    }
    expect(matchTypedAnswer('Merge, then tell me', short)).toBe('Merge');
  });

  test('a letter means the option the card shows it on, even beside a label without words', () => {
    const marks = { options: [{ label: '✅' }, { label: 'Rebase' }, { label: 'Merge' }], recommended: undefined };
    expect(matchTypedAnswer('a', marks)).toBe('✅');
    expect(matchTypedAnswer('b', marks)).toBe('Rebase');
  });

  test('a prefix shared by two options picks neither, a full label picks the longer one', () => {
    const close = { options: [{ label: 'Usar staging' }, { label: 'Usar staging e produção' }], recommended: undefined };
    expect(matchTypedAnswer('usar', close)).toBeUndefined();
    expect(matchTypedAnswer('usar staging e produção', close)).toBe('Usar staging e produção');
  });
});
