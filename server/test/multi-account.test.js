import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import express from 'express';
import mongoose from 'mongoose';
import { QueueClient } from '@azure/storage-queue';
import app from '../src/app.js';
import Analysis, { ReviewJob } from '../src/features/analysis/analysis.model.js';
import { createWebhookHandler } from '../src/features/pullRequest/pullRequest.webhook.js';
import { enqueueReviewJob, findReviewJob, findAnalysis } from '../src/features/analysis/analysis.repository.js';
import { enqueueWebhookReview, processNextReview } from '../src/features/analysis/analysis.jobs.js';

const baseSha = 'a'.repeat(40);
const evidence = 'return !isDraft || !reviewsPaused;';
const source = `// Review only when not draft AND reviews are not paused.\n${evidence}\n`;
const patch = `@@ -0,0 +1,2 @@\n+// Review only when not draft AND reviews are not paused.\n+${evidence}\n`;
const integration = process.env.INTEGRATION_TESTS === 'true';

// Four synthetic identities, not real GitHub accounts. Only external GitHub/model
// responses are scripted; auth, revision checks, worker and report validation run.
const accounts = ['alice', 'bob', 'carol', 'dave'].map((name, index) => ({
  name, userId: 8100 + index, installationId: 9100 + index,
  repository: `${name}/demo`, selection: index % 2 ? 'all' : 'selected',
  headSha: 'b'.repeat(40), fault: null, snapshots: [],
}));

function agentResponse(snapshot) {
  return {
    schemaVersion: snapshot.schemaVersion, reviewId: snapshot.reviewId, scope: snapshot.scope,
    status: 'completed', errorCode: null,
    findings: [{ title: 'Draft and paused reviews are accepted', severity: 'high',
      filePath: 'src/policy.js', lineSide: 'new', lineNumber: 2, evidence,
      explanation: 'A draft with reviews enabled returns true despite the documented AND policy.',
      suggestedFix: 'return !isDraft && !reviewsPaused;' }],
    review: { summary: 'The review gate contradicts its documented policy.',
      walkthrough: [{ filePath: 'src/policy.js', description: 'Adds the automatic review gate.',
        evidenceRefs: [{ filePath: 'src/policy.js', lineSide: 'new', lineNumber: 2, evidence }] }],
      impacts: [], limitations: ['Scripted provider fixture; repository tests were not executed.'] },
    diagnostics: { provider: 'gemini', model: 'scripted-multi-account', provenance: 'scripted-fixture',
      events: [], stopReason: 'sufficient_evidence', toolCalls: 0, rounds: 1, attempts: 1,
      requests: [{ stage: 'draft', status: 'completed', durationMs: 1, usage: null }],
      usage: { inputTokens: null, outputTokens: null, thinkingTokens: null, totalTokens: null }, durationMs: 1 },
  };
}

function eventFor(account) {
  return { action: 'opened', number: 1, installation: { id: account.installationId },
    repository: { full_name: account.repository },
    pull_request: { number: 1, state: 'open', draft: false, user: { id: account.userId },
      base: { sha: baseSha }, head: { sha: account.headSha } } };
}

test('four-account onboarding and automatic review acceptance', { timeout: 60000 }, async t => {
  const settings = { NODE_ENV: 'test', GITHUB_APP_ID: '7', GITHUB_APP_CLIENT_ID: 'offline-client',
    GITHUB_APP_CLIENT_SECRET: 'offline-secret', GITHUB_WEBHOOK_SECRET: 'offline-multi-account-secret',
    // This owner-only legacy setting must not restrict other App installations.
    GITHUB_WEBHOOK_REPOSITORY: 'original-owner/original-repo', REVIEW_EXECUTION: 'queue',
    REVIEW_ENGINE: 'python-agent', PRISM_AGENT_URL: 'http://127.0.0.1:8099',
    PRISM_AGENT_SERVICE_TOKEN: 'offline-private-service-credential-only',
    SESSION_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
    EMAIL_ENABLED: 'false', REVIEW_GUIDANCE: 'false', REVIEW_REPOSITORY_CONFIG: 'false',
    GITHUB_POST_REVIEW: 'false', GITHUB_POST_INLINE: 'false', GITHUB_POST_STATUS: 'false',
    LANGCHAIN_TRACING_V2: 'false', LANGSMITH_TRACING: 'false' };
  settings.GITHUB_APP_PRIVATE_KEY = generateKeyPairSync('rsa', { modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey;
  const previous = Object.fromEntries(Object.keys({ ...settings, APP_ORIGIN: '' }).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  const database = 'prism_accounts_' + randomUUID().replaceAll('-', '');
  let server, queue;
  const messages = [];
  const observations = [];
  const localFetch = globalThis.fetch;
  try {
    if (integration) {
      await mongoose.connect(`mongodb://${process.env.TEST_MONGODB_HOST || '127.0.0.1'}:27017/${database}`, { serverSelectionTimeoutMS: 3000 });
      await Promise.all([Analysis.init(), ReviewJob.init()]);
      queue = new QueueClient(process.env.TEST_AZURE_STORAGE_CONNECTION_STRING || 'UseDevelopmentStorage=true', database.replaceAll('_', '-'));
      await queue.create();
    } else {
      queue = { sendMessage: async messageText => messages.push({ messageId: randomUUID(), popReceipt: 'offline', messageText }),
        receiveMessages: async () => ({ receivedMessageItems: messages.splice(0, 1) }), deleteMessage: async () => {} };
    }
    const enqueue = async job => {
      if (integration) return enqueueWebhookReview(job, queue);
      const saved = await enqueueReviewJob(job);
      if (saved.status === 'queued') await queue.sendMessage(Buffer.from(job.id).toString('base64'));
      return saved;
    };
    const service = express();
    service.post('/api/webhooks/github', express.raw({ type: 'application/json' }), createWebhookHandler({ enqueue }));
    service.use(app);
    server = service.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    process.env.APP_ORIGIN = origin;

    t.mock.method(globalThis, 'fetch', async (address, options = {}) => {
      const url = new URL(address);
      if (url.origin === origin) return localFetch(address, options);
      if (url.origin === settings.PRISM_AGENT_URL) {
        assert.equal(options.headers.Authorization, `Bearer ${settings.PRISM_AGENT_SERVICE_TOKEN}`);
        const snapshot = JSON.parse(options.body);
        const account = accounts.find(item => item.installationId === snapshot.scope.installationId);
        assert.ok(account, 'Only a known installation may call the agent');
        assert.equal(snapshot.scope.repository, account.repository);
        assert.equal(snapshot.scope.headSha, account.headSha);
        assert.ok(!options.body.includes('offline-user-') && !options.body.includes('offline-install-'), 'GitHub credentials must never reach Python');
        account.snapshots.push(snapshot);
        if (account.fault === 'agent-timeout') return Response.json({ errorCode: 'MODEL_REQUEST_UNCERTAIN' }, { status: 504 });
        if (account.fault === 'invalid-response') return Response.json({ status: 'completed', privateError: 'must-not-leak' });
        return Response.json(agentResponse(snapshot));
      }
      if (url.href === 'https://github.com/login/oauth/access_token') {
        const account = accounts.find(item => item.name === JSON.parse(options.body).code);
        assert.ok(account); assert.ok(JSON.parse(options.body).code_verifier);
        return Response.json({ access_token: `offline-user-${account.name}` });
      }
      assert.equal(url.origin, 'https://api.github.com', 'Live external requests are forbidden');
      const tokenAccount = accounts.find(item => options.headers?.Authorization === `Bearer offline-user-${item.name}`);
      if (url.pathname === '/user') return Response.json({ id: tokenAccount.userId, login: tokenAccount.name });
      if (url.pathname === '/user/installations') return Response.json({ installations: [{ id: tokenAccount.installationId, app_id: 7, repository_selection: tokenAccount.selection }] });
      if (url.pathname.startsWith('/user/installations/')) {
        assert.ok(url.pathname.includes(`/${tokenAccount.installationId}/`));
        return Response.json({ repositories: [{ full_name: tokenAccount.repository },
          ...(tokenAccount.selection === 'all' ? [{ full_name: `${tokenAccount.name}/another` }] : [])] });
      }
      const mint = url.pathname.match(/^\/app\/installations\/(\d+)\/access_tokens$/);
      if (mint) {
        const account = accounts.find(item => item.installationId === Number(mint[1]));
        assert.deepEqual(JSON.parse(options.body), { repositories: ['demo'], permissions: { contents: 'read', pull_requests: 'read' } });
        return Response.json({ token: `offline-install-${account.name}` });
      }
      const account = accounts.find(item => url.pathname.startsWith(`/repos/${item.repository}/`));
      assert.ok(account, 'Unknown repository request');
      assert.equal(options.headers.Authorization, `Bearer offline-install-${account.name}`);
      if (account.fault === 'github-timeout') throw new DOMException('private timeout detail', 'TimeoutError');
      if (account.fault === 'github-denied') return Response.json({ message: 'private permission detail' }, { status: 403 });
      if (url.pathname.includes('/contents/')) {
        assert.equal(url.searchParams.get('ref'), account.headSha, 'Context must be pinned to this revision');
        if (account.fault === 'context-missing' || !url.pathname.endsWith('/src/policy.js')) return Response.json({}, { status: 404 });
        return Response.json({ encoding: 'base64', content: Buffer.from(source).toString('base64'), size: Buffer.byteLength(source) });
      }
      if (url.pathname.endsWith('/files')) return Response.json([{ filename: 'src/policy.js', status: 'added', additions: 2, deletions: 0, patch }]);
      assert.ok(url.pathname.endsWith('/pulls/1'));
      return Response.json({ title: 'Add review policy', html_url: `https://github.com/${account.repository}/pull/1`,
        state: 'open', changed_files: 1, base: { sha: baseSha }, head: { sha: account.headSha } });
    });
    // Fresh fixture connections avoid idle-socket reuse across lazy worker imports.
    const request = (path, account, options = {}) => fetch(origin + path, { ...options,
      headers: { Connection: 'close', Origin: origin, 'Content-Type': 'application/json', ...(account?.cookie ? { Cookie: account.cookie } : {}), ...options.headers } });
    const deliver = async (account, event = eventFor(account)) => {
      const body = JSON.stringify(event);
      const result = await request('/api/webhooks/github', null, { method: 'POST', body,
        headers: { 'x-github-event': 'pull_request', 'x-github-delivery': randomUUID(),
          'x-hub-signature-256': 'sha256=' + createHmac('sha256', settings.GITHUB_WEBHOOK_SECRET).update(body).digest('hex') } });
      assert.equal(result.status, 202);
      return (await result.json()).analysisId;
    };

    await t.test('four independent browser logins preserve state, selected/all discovery and session isolation', async () => {
      assert.equal((await request('/api/analyses')).status, 401);
      const logins = await Promise.all(accounts.map(async account => {
        const setup = await request(`/api/github/setup?installation_id=${account.installationId}`, null, { redirect: 'manual' });
        assert.equal(setup.status, 302);
        assert.equal(setup.headers.get('location'), '/api/github/login');
        return request(setup.headers.get('location'), null, { redirect: 'manual' });
      }));
      const states = logins.map(result => new URL(result.headers.get('location')).searchParams.get('state'));
      assert.equal(new Set(states).size, 4);
      for (const [index, account] of accounts.entries()) {
        const path = `/api/github/callback?state=${states[index]}&code=${account.name}`;
        const wrong = await request(path, { cookie: `prism_state=${states[(index + 1) % 4]}` }, { redirect: 'manual' });
        assert.equal(wrong.status, 400);
        const callback = await request(path, { cookie: `prism_state=${states[index]}` }, { redirect: 'manual' });
        assert.equal(callback.status, 302);
        assert.equal(callback.headers.get('location'), origin + '/app');
        account.cookie = callback.headers.getSetCookie().find(value => value.startsWith('prism_session=')).split(';')[0];
        const session = await (await request('/api/github/session', account)).json();
        assert.equal(session.login, account.name);
        assert.equal(session.repositoryCount, account.selection === 'all' ? 2 : 1);
        assert.ok(!JSON.stringify(session).includes('offline-user-'));
      }
    });

    await t.test('simultaneous PR #1 events run once per installation without browser cookies', async () => {
      const ids = await Promise.all(accounts.map(account => deliver(account)));
      assert.equal(new Set(ids).size, 4, 'Same PR number and SHAs must remain installation-scoped');
      await Promise.all(accounts.map(() => processNextReview({ queue })));
      for (const [index, account] of accounts.entries()) {
        account.reportId = ids[index];
        const report = await findAnalysis(ids[index]);
        assert.equal(report.installationId, account.installationId);
        assert.equal(report.aiStatus, 'completed');
        assert.equal(report.findings.filter(item => item.source === 'ai').length, 1);
        assert.equal(report.aiDiagnostics.agent.provenance, 'scripted-fixture');
        assert.ok(account.snapshots[0].sources.some(item => item.code.includes('AND')));
        assert.equal((await findReviewJob(report.id)).status, 'completed');
        assert.equal((await request(`/api/analyses/${report.id}`, account)).status, 200);
        const other = accounts[(index + 1) % accounts.length];
        assert.equal((await request(`/api/analyses/${report.id}`, other)).status, 404);
        assert.equal((await request(`/api/analyses/${report.id}/job`, other)).status, 404);
        assert.deepEqual((await (await request('/api/analyses', account)).json()).map(item => item.id), [report.id]);
      }
      await Promise.all(accounts.map(account => deliver(account)));
      await Promise.all(accounts.map(() => processNextReview({ queue })));
      assert.ok(accounts.every(account => account.snapshots.length === 1), 'Redelivery must not repeat inference');
    });

    for (const [index, fault] of ['github-timeout', 'github-denied', 'agent-timeout', 'invalid-response'].entries()) {
      await t.test(`${fault} remains inspectable and does not rerun on redelivery`, async subtest => {
        const account = accounts[index];
        subtest.after(() => { account.fault = null; });
        account.headSha = 'c'.repeat(40); account.fault = fault;
        const before = account.snapshots.length;
        const id = await deliver(account);
        await processNextReview({ queue });
        const job = await findReviewJob(id);
        const report = await findAnalysis(id);
        const statusResponse = await request(`/api/analyses/${id}/job`, account);
        assert.equal(statusResponse.status, 200);
        const status = await statusResponse.json();
        if (fault.startsWith('github-')) {
          const code = fault === 'github-timeout' ? 'GITHUB_TIMEOUT' : 'GITHUB_ACCESS';
          assert.equal(report.errorCode, code);
          assert.equal(job.status, 'failed');
          assert.equal(status.errorCode, code, 'Job polling must preserve the known GitHub failure code');
          assert.equal(account.snapshots.length, before);
        } else if (fault === 'agent-timeout') {
          assert.equal(job.status, 'unknown');
          assert.equal(status.errorCode, 'INTERRUPTED_MODEL_REQUEST');
          assert.ok(!report, 'An uncertain model outcome cannot invent a report');
        } else {
          assert.equal(report.aiStatus, 'unavailable');
          assert.equal(report.aiError, 'AGENT_RESPONSE_INVALID');
          assert.equal(report.findings.some(item => item.source === 'ai'), false);
        }
        assert.ok(!JSON.stringify({ status, report }).includes('private '));
        observations.push({ fault, jobStatus: job.status, errorCode: status.errorCode || report?.aiError, aiStatus: report?.aiStatus || null });
        const calls = account.snapshots.length;
        await deliver(account); await processNextReview({ queue });
        assert.equal(account.snapshots.length, calls);
        account.fault = null;
      });
    }

    await t.test('missing context is disclosed, a fresh revision recovers and other accounts remain usable', async () => {
      for (const account of accounts) account.headSha = 'd'.repeat(40);
      accounts[0].fault = 'context-missing';
      const ids = await Promise.all(accounts.map(account => deliver(account)));
      await Promise.all(accounts.map(() => processNextReview({ queue })));
      const report = await findAnalysis(ids[0]);
      assert.equal(report.aiStatus, 'completed');
      assert.ok(report.aiCoverage.contextOmissions.some(item => item.reason === 'source-unavailable-or-limited'));
      assert.equal(accounts[0].snapshots.at(-1).sources.length, 0);
      for (const id of ids) assert.equal((await findAnalysis(id)).aiStatus, 'completed');
      observations.push({ fault: 'context-missing', aiStatus: report.aiStatus, omissions: report.aiCoverage.contextOmissions.length });
    });

    await t.test('queue outage returns 503 and redelivery safely completes the unsent job', async () => {
      const account = accounts[0];
      account.headSha = 'e'.repeat(40); account.fault = null;
      const send = queue.sendMessage;
      queue.sendMessage = async () => { throw Error('private queue credential detail'); };
      try {
        const body = JSON.stringify(eventFor(account));
        const failed = await request('/api/webhooks/github', null, { method: 'POST', body,
          headers: { 'x-github-event': 'pull_request', 'x-github-delivery': randomUUID(),
            'x-hub-signature-256': 'sha256=' + createHmac('sha256', settings.GITHUB_WEBHOOK_SECRET).update(body).digest('hex') } });
        assert.equal(failed.status, 503, 'Do not acknowledge work that never reached the queue');
        assert.ok(!JSON.stringify(await failed.json()).includes('credential'));
      } finally { queue.sendMessage = send; }
      const id = await deliver(account);
      await processNextReview({ queue });
      assert.equal((await findAnalysis(id)).aiStatus, 'completed');
      observations.push({ fault: 'queue-outage', response: 503, redelivery: 'completed' });
    });

    await t.test('unknown failure text never becomes a public job error code', async () => {
      const account = accounts[1]; account.headSha = 'f'.repeat(40);
      const id = await deliver(account);
      await processNextReview({ queue, analyze: async () => ({ status: 500,
        body: { status: 'failed', errorCode: 'private-upstream-token-value' } }) });
      const status = await (await request(`/api/analyses/${id}/job`, account)).json();
      assert.equal(status.status, 'failed');
      assert.equal(status.errorCode, 'REVIEW_FAILED');
    });
    t.diagnostic(JSON.stringify({ mode: integration ? 'real Mongo + Azurite' : 'in-memory storage + queue', accounts: 4,
      externalServices: 'scripted GitHub and agent responses; no live provider calls', observations }));
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    t.mock.restoreAll();
    if (integration) {
      if (queue) await queue.deleteIfExists();
      if (mongoose.connection.name === database && database.startsWith('prism_accounts_')) await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
