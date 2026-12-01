import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const vite = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  server: { middlewareMode: true }, appType: 'custom',
});
after(() => vite.close());
const { default: FindingCard } = await vite.ssrLoadModule('/src/features/dashboard/report/FindingCard.jsx');
const { default: FindingsPanel } = await vite.ssrLoadModule('/src/features/dashboard/report/FindingsPanel.jsx');
const { default: AnalysisReport } = await vite.ssrLoadModule('/src/features/dashboard/report/AnalysisReport.jsx');

const files = [{ path: 'demo.py', patch: '@@ -0,0 +1 @@\n+return now >= expires_at', additions: 1, deletions: 0 }];
const aiFinding = { source: 'ai', title: 'Inverted expiry check', severity: 'medium', filePath: 'demo.py',
  lineSide: 'new', lineNumber: 1, evidence: 'return now >= expires_at',
  explanation: 'An unexpired reservation returns False.', suggestedFix: 'return now < expires_at' };
const ruleFinding = { source: 'rule', category: 'test-gap', severity: 'low',
  explanation: 'No test file changed.', affectedFiles: ['demo.py'] };
const render = (Component, props) => renderToStaticMarkup(createElement(Component, props));

test('finding cards distinguish the reported issue, exact evidence and suggested change', () => {
  const html = render(FindingCard, { finding: aiFinding, findingIndex: 1, files,
    analysis: { id: 'review', sample: { readOnly: true } } });
  assert.match(html, /Why it matters/);
  assert.match(html, /Code evidence/);
  assert.match(html, /Suggested fix/);
  assert.match(html, /demo\.py/);
  assert.match(html, /new line 1/);
  assert.match(html, /return now &gt;= expires_at/);
  assert.match(html, /return now &lt; expires_at/);
  assert.doesNotMatch(html, /Optional feedback reason/);
});

test('rules remain heuristic signals and grouping preserves original feedback indices', () => {
  const html = render(FindingsPanel, { active: true, files, userId: '42', analysis: {
    id: 'review', status: 'completed', findings: [ruleFinding, aiFinding],
    feedback: { '0_42': { reason: 'Rule feedback' }, '1_42': { reason: 'AI feedback' } },
  } });
  assert.match(html, /aria-label="AI findings"/);
  assert.match(html, /aria-label="Rule signals"/);
  assert.match(html, /Heuristic check/);
  assert.match(html, /not a confirmed bug/);
  assert.ok(html.indexOf('Inverted expiry check') < html.indexOf('No test file changed.'));
  const aiGroup = html.slice(html.indexOf('aria-label="AI findings"'), html.indexOf('aria-label="Rule signals"'));
  assert.match(aiGroup, /AI feedback/);
  assert.doesNotMatch(aiGroup, /Rule feedback/);
});

test('legacy findings render without invented evidence, severity or fixes', () => {
  const html = render(FindingCard, { finding: { title: 'Older report' }, findingIndex: 0, files: [],
    analysis: { id: 'older', sample: { readOnly: true } } });
  assert.match(html, /Saved finding/);
  assert.match(html, /Severity not recorded/);
  assert.match(html, /Location not recorded/);
  assert.doesNotMatch(html, /Code evidence|Suggested fix/);
});

test('review content precedes optional agent and publication controls', () => {
  const html = render(AnalysisReport, { analysis: { id: 'review', status: 'completed', aiStatus: 'completed',
    pullRequest: { changedFiles: files }, findings: [aiFinding, ruleFinding],
    aiCoverage: { analyzedFiles: 1, totalFiles: 1 }, aiReview: {
      summary: 'A condition contradicts its docstring.', walkthrough: [], impacts: [], limitations: [],
    }, aiDiagnostics: { agent: { provenance: 'live-provider' } },
    publication: { status: 'pending', preview: 'Fixed advisory summary.' },
  } });
  assert.ok(html.indexOf('A condition contradicts its docstring.') < html.indexOf('Agent activity'));
  assert.ok(html.indexOf('Inverted expiry check') < html.indexOf('GitHub summary</h3>'));
  assert.match(html, /review items/);
  assert.doesNotMatch(html, /Prepared input does not confirm/);
});
