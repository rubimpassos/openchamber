import { describe, expect, it, vi } from 'vitest';
import { artifactsPatch, createArtifactKeeper, isKeptPage } from './session-artifacts.js';

const page = (id, title = id) => ({ callID: id, messageID: `msg_${id}`, title, at: 1 });
const titles = (patch) => patch.openchamber.artifacts.map((item) => item.title);

describe('session artifacts', () => {
  it('a new version replaces the page with the same title and moves it to the end', () => {
    const metadata = { openchamber: { artifacts: [page('a', 'Plan'), page('b', 'Costs'), { title: 'broken' }] } };
    const patch = artifactsPatch(metadata, page('c', 'Plan'));
    expect(titles(patch)).toEqual(['Costs', 'Plan']);
    expect(patch.openchamber.artifacts[1].callID).toBe('c');
  });

  it('keeps the latest pages within the limit', () => {
    const artifacts = Array.from({ length: 24 }, (_, index) => page(`p${index}`));
    const kept = titles(artifactsPatch({ openchamber: { artifacts } }, page('new')));
    expect(kept).toHaveLength(24);
    expect([kept[0], kept[23]]).toEqual(['p1', 'new']);
  });

  it('leaves out pages that ask, go to other people or draw reply blocks', () => {
    expect(isKeptPage({ html: '<p>x</p>' })).toBe(true);
    for (const input of [{ html: '<p>x</p>', awaitAnswer: true }, { html: '<p>x</p>', answerLater: true }, { html: '<p>x</p>', share: {} }, { ui: 'root = Stack([])' }]) {
      expect(isKeptPage(input)).toBe(false);
    }
  });

  it('a page that cannot be listed still counts as shown', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const keep = createArtifactKeeper({
      readSession: async () => ({ location: { directory: '/work' } }),
      updateSessionMetadata: async () => { throw new Error('busy'); },
      now: () => 1,
    });
    await keep({ html: '<p>x</p>' }, { shown: true, title: 'Plan' }, { contextSessionId: 'ses_1', contextCallId: 'c', contextMessageId: 'm' });
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
