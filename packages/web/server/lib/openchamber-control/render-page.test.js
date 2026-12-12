import { describe, expect, it } from 'vitest';

import { createPageAnswers, createRenderPageAction, renderPageImageSources } from './render-page.js';
import { parseShareRequest } from '../share-pages/share-input.js';

describe('renderPageImageSources', () => {
  it('reads a quoted path that holds a quote other than the one around it, as a folder name can', () => {
    expect(renderPageImageSources(`<img src="C:/preview/chef's/icon.png">`)).toEqual(["C:/preview/chef's/icon.png"]);
    expect(renderPageImageSources(`<script>const shot = 'C:/preview/chef"s/icon.png';</script>`)).toEqual(['C:/preview/chef"s/icon.png']);
  });

  it('needs the closing quote of the string it opened, so prose before a path is not one', () => {
    expect(renderPageImageSources("<p>Don't look at /tmp/a.png here</p>")).toEqual([]);
    expect(renderPageImageSources('<img src="/tmp/unclosed.png')).toEqual([]);
  });

  it('still reads the unquoted url() form', () => {
    expect(renderPageImageSources('<div style="background:url(/tmp/chef.png)"></div>')).toEqual(['/tmp/chef.png']);
  });
});

describe('a share the agent wrote outside share', () => {
  // From a real turn: the model called the render tool with action "share" and
  // put recipients beside ui. The page showed as an ordinary one, nothing went
  // out, and the agent told the user it had been sent.
  it('refuses recipients beside the page instead of showing it unshared', async () => {
    const page = { ui: 'root = Text("Which day?")', recipients: ['bee@example.com'] };
    const sharing = (available) => createRenderPageAction({ isEnabled: async () => true, pageAnswers: createPageAnswers(), hasUnreadChat: async () => false, sharePages: { isAvailable: () => available } });
    await expect(sharing(true)(page, {})).rejects.toThrow('recipients belongs inside share');
    await expect(sharing(false)(page, {})).rejects.toThrow('enterprise mode');
  });
});

describe('artifact admission for message and plan shares', () => {
  it.each([
    { artifactFor: 'proof', share: { recipients: ['Reviewer'], message: 'Review this' } },
    { artifactKind: 'evidence', share: { recipients: ['Reviewer'], plan: { steps: [{ title: 'Verify the fix' }] } } },
  ])('refuses $share without artifact capture instead of sending an unrecorded artifact', async (input) => {
    const sent = [];
    const render = createRenderPageAction({
      isEnabled: async () => true, pageAnswers: createPageAnswers(), hasUnreadChat: async () => false,
      sharePages: { isAvailable: () => true, parseRequest: parseShareRequest, createGroup: async (group) => { sent.push(group); return { recipients: [], expiresAt: 2_000_000_000_000 }; } },
    });
    await expect(render(input, { sessionId: 'ses_bot', callId: 'call_share' })).rejects.toMatchObject({ statusCode: 503 });
    expect(sent).toEqual([]);
  });

  it.each(['message', 'plan'])('refuses artifact metadata on share.%s because artifacts require a rendered body', async (field) => {
    const sent = [];
    const render = createRenderPageAction({
      isEnabled: async () => true, pageAnswers: createPageAnswers(), hasUnreadChat: async () => false,
      artifacts: { capture: async () => null },
      sharePages: { isAvailable: () => true, parseRequest: parseShareRequest, createGroup: async (group) => { sent.push(group); return { recipients: [], expiresAt: 2_000_000_000_000 }; } },
    });
    await expect(render({ artifactFor: 'proof', share: { recipients: ['Reviewer'], [field]: field === 'plan' ? { steps: [{ title: 'Verify the fix' }] } : 'Review this' } },
      { sessionId: 'ses_bot', callId: 'call_share' })).rejects.toMatchObject({ statusCode: 400 });
    expect(sent).toEqual([]);
  });
});
