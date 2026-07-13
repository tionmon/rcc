import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
  };
}

const intervalCallbacks = [];
let intervalId = 0;
globalThis.localStorage = memoryStorage();
globalThis.sessionStorage = memoryStorage();
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { language: 'en-US', onLine: true, clipboard: { writeText: async () => {} } },
});
globalThis.window = globalThis;
window.setInterval = (callback, delay) => {
  const id = ++intervalId;
  intervalCallbacks.push({ id, callback, delay });
  return id;
};
window.clearInterval = () => {};
window.addEventListener = () => {};
window.removeEventListener = () => {};
window.confirm = () => true;
window.requestAnimationFrame = (callback) => callback();
window.scrollTo = () => {};
globalThis.Node = class Node {};
globalThis.HTMLFormElement = class HTMLFormElement {};
globalThis.CustomEvent ||= class CustomEvent {
  constructor(type, options = {}) {
    this.type = type;
    this.detail = options.detail;
  }
};
globalThis.document = {
  documentElement: { lang: 'en-US', dataset: {}, style: {} },
  body: { classList: { add() {}, remove() {} }, append() {} },
  hidden: false,
  activeElement: null,
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: () => ({
    classList: { add() {}, remove() {} },
    style: {},
    dataset: {},
    append() {},
    addEventListener() {},
    removeEventListener() {},
    remove() {},
    setAttribute() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  }),
  addEventListener() {},
  removeEventListener() {},
};

const [stateModule, apiModule, toastModule, syncModule, schedulerModule] = await Promise.all([
  import('../js/state.js'),
  import('../js/api.js'),
  import('../js/components/toast.js'),
  import('../js/pages/sync.js'),
  import('../js/pages/scheduler.js'),
]);

const { store } = stateModule;
const { api } = apiModule;
const realJobStatus = api.jobStatus.bind(api);
const realRequest = api.request.bind(api);
const { toast } = toastModule;
const syncPage = syncModule.default;
const schedulerPage = schedulerModule.default;
const notices = [];
for (const type of ['success', 'error', 'warning', 'info']) {
  toast[type] = (message) => notices.push({ type, message: String(message) });
}

function resetState({ syncTasks = [], schedules = [] } = {}) {
  notices.length = 0;
  store.set({ syncTasks, schedules, activities: [], logs: [] });
}

function makeTask(overrides = {}) {
  return {
    id: 'task-1',
    kind: 'sync',
    name: 'Contract task',
    mode: 'copy',
    srcFs: 'source:',
    srcRemote: 'from',
    dstFs: 'target:',
    dstRemote: 'to',
    jobId: '7',
    group: 'rcc/sync/test-group',
    status: 'running',
    startedAt: '2026-07-12T00:00:00Z',
    progress: { bytes: 40, total: 100, speed: 5, currentFile: 'part.bin' },
    pollFailures: 0,
    error: '',
    ...overrides,
  };
}

function makeStatus(task, overrides = {}) {
  return {
    id: Number(task.jobId),
    executeId: 'exec-1',
    group: task.group,
    startTime: task.startedAt,
    finished: false,
    success: false,
    error: '',
    ...overrides,
  };
}

function createSyncRoot() {
  const taskContainer = { innerHTML: '' };
  const listeners = new Map();
  const root = {
    querySelector(selector) {
      if (selector === '[data-page="sync"]') return root;
      if (selector === '[data-sync-tasks]') return taskContainer;
      return null;
    },
    addEventListener(type, listener) { listeners.set(type, listener); },
    removeEventListener(type) { listeners.delete(type); },
  };
  return { root, taskContainer, listeners };
}

async function settle() {
  await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  await Promise.resolve();
}

async function waitFor(predicate, message) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (predicate()) return;
    await settle();
  }
  throw new Error(message);
}

async function run(name, test) {
  await test();
  console.log(`ok - ${name}`);
}

api.listJobs = async () => ({ jobids: [] });
api.jobStatus = async (jobId) => makeStatus(makeTask({ jobId: String(jobId) }));
api.stats = async () => ({});
api.stopJob = async () => ({});

const syncUi = createSyncRoot();
resetState();
syncPage.mount(syncUi.root);
await settle();
const syncTick = intervalCallbacks.find((entry) => entry.delay === 3_500)?.callback;
assert.equal(typeof syncTick, 'function', 'Sync engine interval was not registered');

async function pollSync() {
  await syncTick();
  await settle();
}

await run('job/list failure does not create external rows', async () => {
  const task = makeTask();
  resetState({ syncTasks: [task] });
  api.listJobs = async () => { throw new Error('list unavailable'); };
  api.jobStatus = async () => makeStatus(task);
  api.stats = async () => ({ bytes: 40, totalBytes: 100 });
  await pollSync();
  assert.equal(store.getState().syncTasks[0].status, 'running');
  assert.equal(syncUi.taskContainer.innerHTML.includes('Rclone #7'), false);
});

await run('stats failure preserves known running progress', async () => {
  const task = makeTask();
  resetState({ syncTasks: [task] });
  api.listJobs = async () => ({ jobids: [] });
  api.jobStatus = async () => makeStatus(task);
  api.stats = async () => { throw new Error('stats unavailable'); };
  await pollSync();
  const updated = store.getState().syncTasks[0];
  assert.deepEqual(updated.progress, task.progress);
  assert.match(updated.lastStatsError, /stats unavailable/);
});

await run('successful terminal status wins over cancellation text', async () => {
  const task = makeTask();
  resetState({ syncTasks: [task] });
  api.jobStatus = async () => makeStatus(task, {
    finished: true,
    success: true,
    error: 'context canceled',
    endTime: '2026-07-12T00:01:00Z',
  });
  api.stats = async () => { throw new Error('stats unavailable'); };
  await pollSync();
  const updated = store.getState().syncTasks[0];
  assert.equal(updated.status, 'completed');
  assert.equal(updated.progress.percent, 100);
});

await run('unknown task renders only in the active table', async () => {
  const task = makeTask({
    name: 'Contract unknown task',
    status: 'unknown',
    nextRetryAt: '2999-01-01T00:00:00Z',
  });
  resetState({ syncTasks: [task] });
  api.listJobs = async () => ({ jobids: [] });
  await pollSync();
  assert.equal(syncUi.taskContainer.innerHTML.split('Contract unknown task').length - 1, 1);
});

await run('Migration completes while its page is unmounted', async () => {
  const task = makeTask({ id: 'migration-1', kind: 'migration', name: 'Unmounted migration' });
  resetState({ syncTasks: [task] });
  api.jobStatus = async () => makeStatus(task, {
    finished: true,
    success: true,
    endTime: '2026-07-12T00:02:00Z',
  });
  api.stats = async () => ({ bytes: 100, totalBytes: 100 });
  await pollSync();
  const updated = store.getState().syncTasks[0];
  assert.equal(updated.status, 'completed');
  assert.ok(updated.logs.length > 0);
  assert.ok(store.getState().activities.some((entry) => entry.type === 'migration'));
});

await run('ownership mismatch shows the reused ID as external immediately', async () => {
  const task = makeTask({ group: 'rcc/sync/old-owner' });
  resetState({
    syncTasks: [task],
    schedules: [makeSchedule({ lastJobId: '7', lastGroup: 'rcc/schedule/stale-owner' })],
  });
  api.listJobs = async () => ({ jobids: [7] });
  api.jobStatus = async () => makeStatus(task, {
    group: 'external/new-owner',
    executeId: 'exec-new',
    startTime: '2026-07-12T03:00:00Z',
  });
  api.stats = async () => ({});
  await pollSync();
  assert.equal(store.getState().syncTasks[0].status, 'unknown');
  assert.match(syncUi.taskContainer.innerHTML, /Rclone #7/);
  assert.match(syncUi.taskContainer.innerHTML, /data-job-execute="exec-new"/);
});

function clickStop(dataset) {
  const button = { dataset, disabled: false, isConnected: true };
  const target = {
    closest(selector) {
      return selector === '[data-stop-job]' ? button : null;
    },
  };
  syncUi.listeners.get('click')({ target });
  return button;
}

await run('external stop rejects a daemon restart or reused ID', async () => {
  let stopCalls = 0;
  api.jobStatus = async () => ({
    id: 7,
    group: 'external/new-owner',
    executeId: 'exec-restarted',
    startTime: '2026-07-12T04:00:00Z',
    finished: false,
  });
  api.stopJob = async () => { stopCalls += 1; };
  clickStop({
    stopJob: '7',
    localTask: '',
    jobStart: encodeURIComponent('2026-07-12T03:00:00Z'),
    jobExecute: 'exec-new',
  });
  await waitFor(() => notices.some((entry) => entry.type === 'error'), 'stale external stop did not finish');
  assert.equal(stopCalls, 0);
});

await run('failed local stop rolls back only its own marker', async () => {
  const task = makeTask({ stopRequestedAt: 'older-marker' });
  resetState({ syncTasks: [task] });
  api.jobStatus = async () => makeStatus(task);
  let rejectStop;
  api.stopJob = () => new Promise((_resolve, reject) => { rejectStop = reject; });
  clickStop({ stopJob: '7', localTask: task.id });
  await waitFor(() => store.getState().syncTasks[0].status === 'cancelling', 'local task was not premarked');
  rejectStop(new Error('stop failed'));
  await waitFor(() => notices.some((entry) => /stop failed/.test(entry.message)), 'failed stop did not settle');
  const updated = store.getState().syncTasks[0];
  assert.equal(updated.status, 'running');
  assert.equal(updated.stopRequestedAt, 'older-marker');
});

await run('terminal poll wins while a local stop request is pending', async () => {
  const task = makeTask();
  resetState({ syncTasks: [task] });
  api.jobStatus = async () => makeStatus(task);
  let resolveStop;
  api.stopJob = () => new Promise((resolve) => { resolveStop = resolve; });
  clickStop({ stopJob: '7', localTask: task.id });
  await waitFor(() => store.getState().syncTasks[0].status === 'cancelling', 'local task was not premarked');
  store.set('syncTasks', [{ ...store.getState().syncTasks[0], status: 'completed', finishedAt: new Date().toISOString() }]);
  resolveStop({});
  await waitFor(() => store.getState().activities.some((entry) => entry.title.includes('stop')), 'stop audit was not recorded');
  assert.equal(store.getState().syncTasks[0].status, 'completed');
});

await run('failed stop clears its marker without overwriting unknown', async () => {
  const task = makeTask();
  resetState({ syncTasks: [task] });
  api.jobStatus = async () => makeStatus(task);
  let rejectStop;
  api.stopJob = () => new Promise((_resolve, reject) => { rejectStop = reject; });
  clickStop({ stopJob: '7', localTask: task.id });
  await waitFor(() => store.getState().syncTasks[0].status === 'cancelling', 'local task was not premarked');
  const cancelling = store.getState().syncTasks[0];
  store.set('syncTasks', [{ ...cancelling, status: 'unknown', ownershipLost: false }]);
  rejectStop(new Error('stop failed after poll'));
  await waitFor(() => notices.some((entry) => /stop failed after poll/.test(entry.message)), 'failed stop did not settle');
  const updated = store.getState().syncTasks[0];
  assert.equal(updated.status, 'unknown');
  assert.equal(updated.stopRequestedAt, null);
});

await run('successful stop does not describe unknown as terminal', async () => {
  const task = makeTask();
  resetState({ syncTasks: [task] });
  let statusCalls = 0;
  api.jobStatus = async () => {
    statusCalls += 1;
    if (statusCalls === 1) return makeStatus(task);
    throw new Error('poll temporarily unavailable');
  };
  let resolveStop;
  api.stopJob = () => new Promise((resolve) => { resolveStop = resolve; });
  clickStop({ stopJob: '7', localTask: task.id });
  await waitFor(() => store.getState().syncTasks[0].status === 'cancelling', 'local task was not premarked');
  store.set('syncTasks', [{ ...store.getState().syncTasks[0], status: 'unknown' }]);
  resolveStop({});
  await waitFor(() => notices.some((entry) => entry.type === 'success'), 'successful stop did not settle');
  assert.equal(notices.some((entry) => /finished while/.test(entry.message)), false);
  await settle();
});

function makeSchedule(overrides = {}) {
  return {
    id: 'schedule-1',
    name: 'Contract schedule',
    enabled: false,
    cron: '0 2 * * *',
    operation: 'copy',
    srcFs: 'source:',
    srcRemote: 'from',
    dstFs: 'target:',
    dstRemote: 'to',
    nextRunAt: '2999-01-01T00:00:00Z',
    lastStatus: 'running',
    lastJobId: '19',
    lastGroup: 'rcc/schedule/schedule-1/run-1',
    jobPollFailures: 0,
    lastError: '',
    history: [{
      status: 'running',
      jobId: '19',
      group: 'rcc/schedule/schedule-1/run-1',
      startedAt: '2026-07-12T00:00:00Z',
    }],
    ...overrides,
  };
}

resetState();
api.jobStatus = async () => ({});
schedulerPage.startEngine();
await settle();
const schedulerTick = intervalCallbacks.find((entry) => entry.delay === 10_000)?.callback;
assert.equal(typeof schedulerTick, 'function', 'Scheduler engine interval was not registered');

await run('Scheduler polling preserves a concurrent edit', async () => {
  const schedule = makeSchedule();
  resetState({ schedules: [schedule] });
  let resolveStatus;
  let requested = false;
  api.jobStatus = () => {
    requested = true;
    return new Promise((resolve) => { resolveStatus = resolve; });
  };
  const polling = schedulerTick();
  await waitFor(() => requested, 'Scheduler did not request job status');
  store.set('schedules', [{ ...store.getState().schedules[0], name: 'Edited while polling' }]);
  resolveStatus({ finished: false, group: schedule.lastGroup });
  await polling;
  assert.equal(store.getState().schedules[0].name, 'Edited while polling');
});

await run('Scheduler polling does not resurrect a deleted schedule', async () => {
  const schedule = makeSchedule();
  resetState({ schedules: [schedule] });
  let resolveStatus;
  let requested = false;
  api.jobStatus = () => {
    requested = true;
    return new Promise((resolve) => { resolveStatus = resolve; });
  };
  const polling = schedulerTick();
  await waitFor(() => requested, 'Scheduler did not request job status');
  store.set('schedules', []);
  resolveStatus({ finished: true, success: true, group: schedule.lastGroup });
  await polling;
  assert.deepEqual(store.getState().schedules, []);
});

await run('Scheduler rejects a reused job ID with another group', async () => {
  const schedule = makeSchedule();
  resetState({ schedules: [schedule] });
  api.jobStatus = async () => ({ finished: true, success: true, group: 'another/group' });
  await schedulerTick();
  await schedulerTick();
  await schedulerTick();
  const updated = store.getState().schedules[0];
  assert.equal(updated.lastStatus, 'failed');
  assert.match(updated.lastError, /belongs to another operation/);
});

await run('stale persisted Scheduler dispatch recovers from starting', async () => {
  const schedule = makeSchedule({
    lastStatus: 'starting',
    lastJobId: 'old-job',
    dispatchStartedAt: '2026-07-12T00:00:00Z',
    history: [{ status: 'starting', startedAt: '2026-07-12T00:00:00Z' }],
  });
  resetState({ schedules: [schedule] });
  await schedulerTick();
  const updated = store.getState().schedules[0];
  assert.equal(updated.lastStatus, 'failed');
  assert.equal(updated.lastJobId, null);
});

await run('Explorer stale continuations are guarded by mount ownership', async () => {
  const source = await readFile(new URL('../js/pages/explorer.js', import.meta.url), 'utf8');
  assert.match(source, /await navigator\.clipboard\.writeText\(url\);\s+if \(!isBusyCurrent\(busyToken, epoch\)\) return;/);
  assert.match(source, /const blob = await api\.downloadFile[\s\S]*?if \(!isBusyCurrent\(busyToken, epoch\)\) return;/);
  assert.match(source, /checkConnection\(\{ persist: false \}\)[\s\S]*?if \(token !== state\.initialToken\) return;[\s\S]*?listRemotes\(\{ persist: false \}\)/);
});

await run('Migration unmount does not release an in-flight submission lock', async () => {
  const source = await readFile(new URL('../js/pages/migration.js', import.meta.url), 'utf8');
  const unmount = source.match(/unmount\(\) \{([\s\S]*?)\n  \},/);
  assert.ok(unmount);
  assert.equal(/busy\s*=\s*false/.test(unmount[1]), false);
});

await run('non-persisting API reads preserve store sentinels', async () => {
  const originalVersion = api.version;
  const originalRequest = api.request;
  const sentinelConnection = { connected: false, detail: 'sentinel' };
  const sentinelVersion = { version: 'sentinel' };
  store.set({ connection: sentinelConnection, version: sentinelVersion, remotes: ['sentinel'] });
  api.version = async () => ({ version: 'v1.70.0' });
  api.request = async (path) => path === 'config/listremotes' ? { remotes: ['live'] } : {};
  await api.checkConnection({ persist: false });
  await api.listRemotes({ persist: false });
  assert.equal(store.getState().connection, sentinelConnection);
  assert.equal(store.getState().version, sentinelVersion);
  assert.deepEqual(store.getState().remotes, ['sentinel']);
  await api.checkConnection();
  await api.listRemotes();
  assert.equal(store.getState().connection.connected, true);
  assert.deepEqual(store.getState().remotes, ['live']);
  api.version = originalVersion;
  api.request = originalRequest;
});

await run('job/status returns HTTP 200 job errors as status data', async () => {
  const originalFetch = globalThis.fetch;
  const payload = {
    id: 7,
    executeId: 'exec-1',
    group: 'rcc/sync/test-group',
    finished: true,
    success: false,
    error: 'context canceled',
  };
  globalThis.fetch = async () => new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  try {
    const status = await realJobStatus(7);
    assert.deepEqual(status, payload);
    await assert.rejects(() => realRequest('core/stats'), /context canceled/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await run('all non-entry JavaScript modules import', async () => {
  async function collect(directory) {
    const files = [];
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const url = new URL(entry.name, directory);
      if (entry.isDirectory()) files.push(...await collect(new URL(`${entry.name}/`, directory)));
      else if (entry.name.endsWith('.js') && entry.name !== 'app.js') files.push(url);
    }
    return files;
  }
  const modules = await collect(new URL('../js/', import.meta.url));
  assert.equal(modules.length, 22);
  await Promise.all(modules.map((url) => import(url)));
});

console.log('All contract checks passed.');
