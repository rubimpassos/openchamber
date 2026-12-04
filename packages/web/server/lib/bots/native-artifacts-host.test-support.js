import { createHostFixture } from './host.test-support.js';
import { managedHarness } from './native-artifacts-child.tool.test-support.js';
import { createBotStore } from './store.js';
import { createBotItem } from './schema.js';
import { NATIVE_ARTIFACT_SPACE_ROUTE } from './native-artifacts-space.js';

/** Actual local host and authenticated child; all repository records come from the non-Git calculator fixture. */
export async function nativeArtifactHostFixture({ legacy = false } = {}) {
  const h = await managedHarness('html', true, true);
  const f = h.fixture;
  const peer = { beforeRequest: async () => {}, available: true, requests: [] };
  const requestInside = f.host.dispatcher.requestInside;
  f.host.dispatcher = { requestInside: async (spaceId, request) => {
    if (request.path.startsWith(NATIVE_ARTIFACT_SPACE_ROUTE)) {
      peer.requests.push({ spaceId, path: request.path });
      await peer.beforeRequest(request);
      if (!peer.available) throw new Error('Captured Space transport was torn down');
    }
    return requestInside(spaceId, request);
  } };
  const composition = await createHostFixture({
    repositoryFixture: { root: f.root, dataDir: f.dataDir, project: f.project },
    getSpacesHost: () => f.host,
    fetchImpl: async () => { throw new Error('No real provider is available'); },
  });
  const legacySession = 'ses_legacy_calculator';
  const legacyScope = { projectId: 'project', itemId: 'legacy-calculator' };
  if (legacy) {
    const store = createBotStore({ projectsDirPath: `${f.dataDir}/projects` });
    const item = createBotItem({ id: legacyScope.itemId, botId: 'calculator',
      source: { kind: 'manual', id: 'legacy-calculator' }, title: 'Earlier calculator work' });
    await store.update('project', (snapshot) => ({ snapshot: { ...snapshot, items: [{
      ...item, conversation: { sessionId: legacySession, directory: f.project.path, createdAt: 100 },
    }] } }));
    await store.update('project', (snapshot) => ({ snapshot: { ...snapshot,
      items: snapshot.items.map((entry) => ({ ...entry, state: 'stopped' })) } }));
    composition.records.set(legacySession, { id: legacySession, location: { directory: f.project.path } });
  }
  let host = composition.host;
  const events = { enabled: true };
  const wake = (spaceId, artifactId, sessionId = h.rootSessionId) => host.processPayload({
    type: 'session.updated', properties: { sessionID: sessionId,
      info: { id: sessionId, metadata: { openchamber: { botArtifactCaptured: artifactId } } } },
  }, { spaceId });
  h.state.afterCaptured = async () => {
    if (events.enabled) {
      const { sessionId, patch } = h.state.metadata.at(-1);
      await wake('abcdef123456', patch.openchamber.botArtifactCaptured, sessionId);
    }
  };
  await host.start();
  await host.nativeArtifacts.flush();
  return {
    ...h, composition, peer, events, wake, legacySession, legacyScope,
    get host() { return host; },
    async restart() {
      await host.stop();
      host = composition.buildHost();
      await host.start();
      return host;
    },
    async close() {
      await host.stop();
      await composition.close();
    },
  };
}
