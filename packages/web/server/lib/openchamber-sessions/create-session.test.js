import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createSession, OPERATOR_CHILD_DENIED_RULES, OPERATOR_CHILD_NOTE_SOURCE } from './create-session.js';
import { createNativeSession } from './native-creation.js';
import { createPromptDispatch } from './prompt-dispatch.js';
import { createOpenCodeClient } from './opencode-client.js';
import { OpenChamberControlError } from '../openchamber-control/error.js';

const fakeClient = () => {
  const calls = [];
  return {
    calls,
    session: {
      create: vi.fn(async (input) => { calls.push(['create', input]); return { id: 'ses_new' }; }),
      synthetic: vi.fn(async (input) => { calls.push(['synthetic', input]); return {}; }),
    },
  };
};

describe('createSession', () => {
  it('merges generated ownership with internal metadata when creating an operator child', async () => {
    // Given internal automation metadata and source ownership that must not win.
    const client = fakeClient();
    const metadata = {
      other: { kept: true },
      openchamber: { automation: { source: 'bot', notify: 'attention' }, kind: 'scheduled', parentID: 'ses_old' },
    };

    // When the server creates an operator child with a user-owned title.
    await createSession({
      client, directory: '/repo', title: 'Owned', titleByUser: true,
      startedByExtension: 'extension', operatorParentId: 'ses_operator', metadata,
    });

    // Then internal metadata survives while upstream ownership and denials win.
    expect(client.session.create).toHaveBeenCalledWith({
      location: { directory: '/repo' },
      title: 'Owned',
      metadata: {
        other: { kept: true },
        openchamber: {
          automation: { source: 'bot', notify: 'attention' },
          kind: 'operator-child', parentID: 'ses_operator',
          workTitle: { title: 'Owned', by: 'user' }, startedByExtension: 'extension',
        },
      },
      permissions: [{ action: 'question', resource: '*', effect: 'deny' }, { action: 'openchamber_secret', resource: '*', effect: 'deny' }],
    });
    expect(client.calls.map(([name]) => name)).toEqual(['create', 'synthetic']);
    expect(metadata.openchamber).toEqual({ automation: { source: 'bot', notify: 'attention' }, kind: 'scheduled', parentID: 'ses_old' });
  });

  it("creates an operator's child under its operator, without the question and secret tools, and tells it nobody answers before any prompt", async () => {
    const client = fakeClient();
    const sessionID = await createSession({ client, directory: '/repo/wt', title: 'Parser', operatorParentId: 'ses_operator' });

    expect(sessionID).toBe('ses_new');
    expect(client.calls.map(([name]) => name)).toEqual(['create', 'synthetic']);
    expect(client.session.create).toHaveBeenCalledWith({
      location: { directory: '/repo/wt' },
      title: 'Parser',
      metadata: { openchamber: { kind: 'operator-child', parentID: 'ses_operator' } },
      permissions: [{ action: 'question', resource: '*', effect: 'deny' }, { action: 'openchamber_secret', resource: '*', effect: 'deny' }],
    });
    const note = client.session.synthetic.mock.calls[0][0];
    expect(note).toMatchObject({ sessionID: 'ses_new', resume: false, metadata: { source: OPERATOR_CHILD_NOTE_SOURCE, parentSessionID: 'ses_operator' } });
    expect(note.text).toContain('The user does not interact with this session');
    expect(note.text).toContain('openui-lang');
  });

  it('creates a session the user owns with no link, rule or note', async () => {
    const client = fakeClient();
    await createSession({ client, directory: '/repo', title: 'Mine', titleByUser: true });

    expect(client.session.create).toHaveBeenCalledWith({
      location: { directory: '/repo' },
      title: 'Mine',
      metadata: { openchamber: { workTitle: { title: 'Mine', by: 'user' } } },
    });
    expect(client.session.synthetic).not.toHaveBeenCalled();
  });

  it('keeps the child when the note cannot be admitted', async () => {
    const client = fakeClient();
    client.session.synthetic.mockRejectedValue(new Error('offline'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(createSession({ client, directory: '/repo', operatorParentId: 'ses_operator' })).resolves.toBe('ses_new');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

// The backend has no local project directory, local session service or global fetch.
const nativeFixture = (failure, ownWork = false) => {
  const directory = '/injected-agent/project';
  const sessionId = 'ses_placed12345678';
  const initialMessageId = 'msg_placed12345678';
  const selection = { model: { providerID: 'injected', modelID: 'chosen' }, agent: 'reader', variant: 'high' };
  const state = { notes: [], prompts: [], requests: [], allocation: null, atCreate: null, record: null,
    created: false, bound: false, knowledgeSynced: false };
  const refuse = (stage) => {
    if (failure === stage) throw new OpenChamberControlError(`Controlled ${stage} failure`, 403);
  };
  const client = createOpenCodeClient({
    baseUrl: 'http://injected-agent.test', directory,
    fetchImpl: async (url, init) => {
      const route = `${init.method} ${new URL(url).pathname}`;
      const body = init.body ? JSON.parse(init.body) : {};
      state.requests.push(route);
      expect(new Headers(init.headers).get('x-opencode-directory')).toBe(encodeURIComponent(directory));
      switch (route) {
        case 'POST /api/session':
          refuse('create');
          state.atCreate = state.allocation;
          state.record = { ...body, time: { created: 1, updated: 1 } };
          return Response.json({ data: state.record });
        case `GET /api/session/${sessionId}`:
          return Response.json({ data: state.record });
        case 'GET /api/session/ses_parent':
          return Response.json({ data: { id: 'ses_parent', title: 'Owner' } });
        case `POST /api/session/${sessionId}/synthetic`:
          state.notes.push(body);
          return Response.json({ data: { id: 'msg_note12345678' } });
        case `PATCH /api/session/${sessionId}`:
          Object.assign(state.record, body);
          return new Response(null, { status: 204 });
        case `POST /api/session/${sessionId}/model`:
          state.record.model = body.model;
          return new Response(null, { status: 204 });
        case `POST /api/session/${sessionId}/agent`:
          state.record.agent = body.agent;
          return new Response(null, { status: 204 });
        case `POST /api/session/${sessionId}/prompt`:
          state.prompts.push({ ...body, session: structuredClone(state.record),
            bound: state.bound, created: state.created, knowledgeSynced: state.knowledgeSynced, notes: [...state.notes] });
          refuse('prompt');
          return Response.json({ data: failure === 'empty' ? {} : { id: body.id } });
        case 'GET /api/command':
          return Response.json({ data: [{ name: 'review' }] });
        case `POST /api/session/${sessionId}/command`:
          return new Response(null, { status: 204 });
        default:
          throw new Error(`Unexpected injected backend request: ${route}`);
      }
    },
  });
  const refreshed = [{ action: '*', resource: '*', effect: 'deny' },
    { action: 'openchamber', resource: '*', effect: 'allow' }, ...(ownWork ? OPERATOR_CHILD_DENIED_RULES : [])];
  const dispatch = createPromptDispatch({
    select: async ({ requestedModel, requestedAgent, requestedVariant }) => {
      refuse('selection');
      if (requestedModel?.providerID !== selection.model.providerID) throw new OpenChamberControlError('The selected provider is not admitted', 403);
      return { model: requestedModel, agent: requestedAgent, variant: requestedVariant };
    },
    expandPrompt: (text, atDirectory) => {
      expect(atDirectory).toBe(directory);
      return text.replace('#context', 'expanded context');
    },
    getAdmission: () => async ({ sessionId }) => {
      refuse('admission');
      await client.session.update({ sessionID: sessionId, permissions: refreshed });
    },
    createGoal: async () => { throw new Error('An initial placed prompt cannot create a goal'); },
    writeMetadata: async () => { throw new Error('An initial placed prompt cannot write goal metadata'); },
    sessionKnowledgeRuntime: { sync: async () => { state.knowledgeSynced = true; } },
  });
  const create = () => createNativeSession({
    session: { client, directory, title: 'Placed work', titleByUser: true, startedByExtension: 'fixture',
      operatorParentId: ownWork ? 'ses_parent' : null,
      metadata: { openchamber: { automation: { source: 'bot', role: 'work' } } },
      permissions: [{ action: '*', resource: '*', effect: 'deny' }] },
    allocation: { sessionId, beforeCreate: async (directory) => {
      refuse('allocation');
      state.allocation = { sessionId, directory };
    } },
    selection,
    prompt: { prompt: '/review #context', projectId: 'registered-project',
      goalInput: { ok: true, enabled: false, tokenBudget: null }, initialMessageId, promptedBySessionId: 'ses_parent' },
  }, {
    onCreated: () => { state.created = true; },
    onSessionCreated: async (created) => {
      refuse('callback');
      if (created.sessionId !== sessionId || created.directory !== directory) throw new OpenChamberControlError('Created identity changed', 403);
      state.bound = true;
    },
    dispatchPrompt: (input) => dispatch({ ...input, baseUrl: 'http://injected-agent.test', authHeaders: {} }),
  });
  return { create, state, directory, sessionId, initialMessageId, selection, refreshed };
};

describe('native creation with an admitted backend', () => {
  it.each([false, true])('creates and prompts without local owners, with ownWork %s', async (ownWork) => {
    const f = nativeFixture(undefined, ownWork);
    const hostFetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Host OpenCode is unavailable'));
    const hostFiles = vi.spyOn(fs, 'existsSync').mockImplementation(() => { throw new Error('Host project files are unavailable'); });

    let result;
    try {
      result = await f.create();
    } finally {
      hostFetch.mockRestore();
      hostFiles.mockRestore();
    }

    expect(result).toEqual({ sessionId: f.sessionId, dispatch: { ...f.selection, promptDispatched: true, dispatchedAsCommand: false } });
    expect(f.state.atCreate).toEqual({ sessionId: f.sessionId, directory: f.directory });
    expect(f.state.prompts).toEqual([expect.objectContaining({
      id: f.initialMessageId, text: '/review expanded context', bound: true, created: true, knowledgeSynced: true,
      metadata: { openchamber: { promptedBy: { sessionID: 'ses_parent', title: 'Owner' } } },
      session: expect.objectContaining({ id: f.sessionId, location: { directory: f.directory },
        model: { providerID: 'injected', id: 'chosen', variant: 'high' }, agent: 'reader', permissions: f.refreshed }),
    })]);
    expect(f.state.record.metadata.openchamber).toMatchObject({
      automation: { source: 'bot', role: 'work' }, workTitle: { title: 'Placed work', by: 'user' }, startedByExtension: 'fixture',
    });
    if (ownWork) {
      expect(f.state.record.metadata.openchamber).toMatchObject({ kind: 'operator-child', parentID: 'ses_parent' });
      expect(f.state.prompts[0].notes).toMatchObject([{ resume: false, metadata: { source: OPERATOR_CHILD_NOTE_SOURCE, parentSessionID: 'ses_parent' } }]);
    } else {
      expect(f.state.record.metadata.openchamber.parentID).toBeUndefined();
      expect(f.state.notes).toEqual([]);
    }
  });

  it.each(['allocation', 'create', 'callback', 'selection', 'admission', 'prompt'])(
    'retains native creation failure semantics for %s without replay', async (failure) => {
      const f = nativeFixture(failure);

      const outcome = f.create();

      const created = !['allocation', 'create'].includes(failure);
      const transport = failure === 'create' || failure === 'prompt';
      const expected = {
        message: `${transport ? 'Transport: ' : ''}Controlled ${failure} failure`,
        ...(failure === 'create' ? { reason: 'Transport' } : { statusCode: ['callback', 'prompt'].includes(failure) ? 500 : 403 }),
      };
      if (created) Object.assign(expected, { partial: true, partialAction: 'create', sessionId: f.sessionId, directory: f.directory });
      await expect(outcome).rejects.toMatchObject(expected);
      expect(f.state.record?.id).toBe(created ? f.sessionId : undefined);
      expect(f.state.created).toBe(created);
      expect(f.state.bound).toBe(['selection', 'admission', 'prompt'].includes(failure));
      expect(f.state.prompts).toHaveLength(failure === 'prompt' ? 1 : 0);
      expect(f.state.requests.filter((route) => route === 'POST /api/session')).toHaveLength(failure === 'allocation' ? 0 : 1);
    },
  );

  it('keeps a missing prompt acknowledgement as an undispatched session result', async () => {
    const f = nativeFixture('empty');

    const result = await f.create();

    expect(result).toMatchObject({ sessionId: f.sessionId, dispatch: {
      promptDispatched: false, dispatchedAsCommand: false, promptError: expect.any(String),
    } });
    expect(f.state.prompts).toHaveLength(1);
  });
});
