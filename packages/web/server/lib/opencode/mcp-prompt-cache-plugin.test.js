import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { materializeMcpPromptCachePlugin } from './mcp-prompt-cache-plugin.js';

const directories = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const anthropicModel = { providerID: 'anthropic', id: 'alias', modelID: 'claude-opus-5-5', package: '@opencode/ai/providers/anthropic' };

const loadHooks = async (models = [anthropicModel]) => {
  const instanceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openchamber-mcp-prompt-cache-'));
  directories.push(instanceDir);
  const directory = await materializeMcpPromptCachePlugin({ fsPromises: fs, path, instanceDir });
  const { default: plugin } = await import(pathToFileURL(path.join(directory, 'index.js')).href);
  const hooks = new Map();
  await plugin.setup({
    model: { list: async () => ({ data: models }) },
    session: { hook: async (name, callback, options) => {
      hooks.set(name, (draft, providerID = 'anthropic') => {
        if (options?.providerID !== undefined && options.providerID !== providerID) return undefined;
        return callback({ ...draft, model: { providerID, id: 'alias' } });
      });
    } },
  });
  return hooks;
};

const textMessage = (role, text) => ({ role, content: [{ type: 'text', text }] });
const catalog = 'The Code Mode tool catalog has changed.';
const guidance = '<mcp_instructions>\n  <server name="one">a & b</server>\n</mcp_instructions>';
const metadata = { notice: 'instructions', instructionSources: ['core/codemode', 'core/mcp-guidance'] };
const wrappedGuidance = '&lt;mcp_instructions&gt;\n  &lt;server name="one"&gt;a &amp; b&lt;/server&gt;\n&lt;/mcp_instructions&gt;';

describe('generated MCP prompt cache plugin', () => {
  it.each(['context', 'generate', 'compaction'].flatMap((hook) => [
    [hook, false], [hook, true],
  ]))('keeps chronological notices and the request prefix across an append in %s, metadata=%s', async (hook, authoritative) => {
    const hooks = await loadHooks();
    const user = textMessage('user', 'First turn');
    const assistant = { role: 'assistant', content: [{ type: 'tool-call', id: 'call_1', name: 'execute', input: {} }] };
    const result = { role: 'tool', content: [{ type: 'tool-result', id: 'call_1', name: 'execute', result: { type: 'text', value: 'done' } }] };
    const notice = {
      ...textMessage('system', catalog),
      content: [{ type: 'text', text: catalog, cache: { type: 'ephemeral', ttl: '5m' } }, { type: 'text', text: guidance, cache: { type: 'ephemeral', ttl: '1h' } }],
    };
    if (authoritative) {
      notice.id = 'notice_1';
      notice.metadata = metadata;
    }
    const system = [{ text: 'Unchanged initial prompt' }];
    const tools = { execute: { description: 'Existing definition', input: {} } };
    const draft = { messages: [user, assistant, result, notice], system, tools };
    const expectedNotice = {
      ...notice, role: 'user',
      content: [{ type: 'text', text: `<system-update>\n${catalog}\n${wrappedGuidance}\n</system-update>`, cache: notice.content[1].cache }],
    };
    const appended = textMessage('user', 'Next turn after a failed attempt');
    const next = { messages: [user, assistant, result, notice, appended], system, tools };

    await hooks.get(hook)(draft);
    await hooks.get(hook)(next);
    // Replaying an already projected draft must not wrap it a second time.
    await hooks.get(hook)(next);

    expect(draft.messages).toEqual([user, assistant, result, expectedNotice]);
    expect(next.messages).toEqual([...draft.messages, appended]);
    expect(next.messages[1]).toBe(assistant);
    expect(next.messages[2]).toBe(result);
    expect(notice.role).toBe('system');
    expect(next.system).toBe(system);
    expect(next.tools).toBe(tools);
    expect(system).toEqual([{ text: 'Unchanged initial prompt' }]);
    expect(tools).toEqual({ execute: { description: 'Existing definition', input: {} } });
  });

  it.each([
    catalog + '\n\nNew tools are available:\n- one (1 tool)',
    catalog + ' This catalog supersedes the previous Code Mode tool catalog.\n\nNo Code Mode tools are currently available. Later Code Mode catalog updates may add or remove tools. Do not call `execute` unless there is at least one available Code Mode tool.',
    catalog + '\n\nThe following tool namespaces are no longer available and must not be used: `flaky`.\n\nInstructions for the following MCP servers are no longer available: flaky.',
    '# Code Mode\nNew catalog',
    'No Code Mode tools are currently available. Later Code Mode catalog updates may add or remove tools. Do not call `execute` unless there is at least one available Code Mode tool.',
    'The `execute` tool is no longer available. Permitted tools are now available as direct tool calls.',
    guidance,
    'The available MCP server instructions have changed. This list supersedes the previous one.\n' + guidance,
    'New MCP server instructions are available in addition to those previously listed:\n  <server name="one">Added</server>',
    'The following MCP server instructions have changed. Each entry replaces the previously listed server with the same name:\n  <server name="one">Changed</server>',
    'Instructions for the following MCP servers are no longer available: one.',
    'MCP server instructions are no longer available.',
  ])('projects the metadata-free native opening %s', async (text) => {
    const hooks = await loadHooks();
    const notice = textMessage('system', text);
    const draft = { messages: [notice] };

    await hooks.get('generate')(draft);

    expect(draft.messages[0].role).toBe('user');
  });

  it('uses authoritative classification even when rendered wording changes', async () => {
    const hooks = await loadHooks();
    const notices = ['core/codemode', 'core/mcp-guidance'].map((source) => ({
      ...textMessage('system', 'Future native rendering </system-update>'),
      metadata: { notice: 'instructions', instructionSources: [source] },
    }));
    const draft = { messages: [...notices] };

    await hooks.get('context')(draft);

    expect(draft.messages.map((message) => message.role)).toEqual(['user', 'user']);
    expect(draft.messages.map((message) => message.content[0].text)).toEqual([
      '<system-update>\nFuture native rendering &lt;/system-update&gt;\n</system-update>',
      '<system-update>\nFuture native rendering &lt;/system-update&gt;\n</system-update>',
    ]);
  });

  it('keeps native instruction precedence on other providers', async () => {
    const hooks = await loadHooks();
    const notice = textMessage('system', catalog);
    const draft = { messages: [notice] };

    await hooks.get('context')(draft, 'openai');

    expect(draft.messages[0]).toBe(notice);
  });

  it.each([
    { ...anthropicModel, package: '@opencode/ai/providers/openai/responses' },
    { ...anthropicModel, modelID: 'claude-opus-4-6' },
  ])('uses the effective adapter and model instead of the provider ID', async (model) => {
    const hooks = await loadHooks([model]);
    const notice = textMessage('system', catalog);
    const draft = { messages: [notice] };

    await hooks.get('context')(draft);

    expect(draft.messages[0]).toBe(notice);
  });

  it.each([false, true])('keeps coalesced project instructions native, metadata=%s', async (authoritative) => {
    const hooks = await loadHooks();
    const notice = textMessage('system', catalog + '\n\nThe following tool namespaces are no longer available and must not be used: `flaky`.\n\nThe instructions changed:\nInstructions from: /repo/AGENTS.md\nReview all edits.');
    if (authoritative) notice.metadata = { ...metadata, instructionSources: ['core/codemode', 'core/instructions'] };
    const draft = { messages: [notice] };

    await hooks.get('context')(draft);

    expect(draft.messages[0]).toBe(notice);
  });

  it.each([
    { part: { type: 'text', text: 'Done' } },
    { part: { type: 'reasoning', text: 'Checking', providerMetadata: { anthropic: { signature: 'fixture-signature' } } } },
  ])('preserves native update order until replayable assistant $part.type', async ({ part }) => {
    const hooks = await loadHooks();
    const update = textMessage('system', 'Previously loaded instructions no longer apply.');
    const removal = textMessage('system', catalog);
    const restoration = textMessage('system', guidance);
    const user = textMessage('user', 'Try again');
    const empty = textMessage('assistant', ' ');
    const assistant = { role: 'assistant', content: [part] };
    const draft = { messages: [user, update, empty, user, removal, assistant, restoration] };

    await hooks.get('context')(draft);

    expect(draft.messages.slice(0, 6)).toEqual([user, update, empty, user, removal, assistant]);
    expect(draft.messages[6].role).toBe('user');
  });

  it('leaves user content, unrelated sources, native markers and non-text messages untouched', async () => {
    const hooks = await loadHooks();
    const messages = [
      textMessage('user', catalog),
      textMessage('system', 'Unrelated instructions'),
      textMessage('system', 'Quoted:\n' + catalog),
      textMessage('system', catalog + ' almost'),
      { ...textMessage('system', catalog), metadata: { notice: 'other', instructionSources: ['core/codemode'] } },
      { ...textMessage('system', catalog), metadata: { notice: 'instructions', instructionSources: ['core/other'] } },
      { ...textMessage('system', catalog), metadata: { notice: 'instructions', instructionSources: [] } },
      { ...textMessage('system', catalog), metadata: { notice: 'instructions' } },
      { ...textMessage('system', catalog), tools: { add: [], remove: ['one'] } },
      { role: 'system', content: [{ type: 'effort', effort: 'high', previous: 'low' }] },
      { role: 'system', content: [] },
      { role: 'system', content: [{ type: 'text', text: catalog }, { type: 'media', media: {} }], metadata },
    ];
    const draft = { messages: [...messages] };

    await hooks.get('compaction')(draft);

    draft.messages.forEach((message, index) => expect(message).toBe(messages[index]));
  });

  it('preserves notices inside unresolved local calls and projects only after all results', async () => {
    const hooks = await loadHooks();
    const call = { role: 'assistant', content: [
      { type: 'tool-call', id: 'one', name: 'execute', input: {} },
      { type: 'tool-call', id: 'two', name: 'execute', input: {} },
    ] };
    const result = (id) => ({ role: 'tool', content: [{ type: 'tool-result', id, name: 'execute', result: { type: 'text', value: 'done' } }] });
    const split = textMessage('system', catalog);
    const partial = textMessage('system', guidance);
    const after = textMessage('system', catalog);
    const draft = { messages: [call, split, result('one'), partial, result('two'), textMessage('assistant', 'Done'), after] };

    await hooks.get('context')(draft);

    expect(draft.messages[1]).toBe(split);
    expect(draft.messages[3]).toBe(partial);
    expect(draft.messages[6].role).toBe('user');
    expect(draft.messages[0]).toBe(call);
  });

  it('does not treat provider-executed calls as pending local calls', async () => {
    const hooks = await loadHooks();
    const call = { role: 'assistant', content: [{ type: 'tool-call', id: 'remote', providerExecuted: true, name: 'remote', input: {} }] };
    const draft = { messages: [call, textMessage('system', catalog)] };

    await hooks.get('context')(draft);

    expect(draft.messages[0]).toBe(call);
    expect(draft.messages[1].role).toBe('user');
  });
});
