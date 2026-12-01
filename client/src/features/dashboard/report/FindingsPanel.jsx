import { useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import FindingCard from './FindingCard.jsx';

export default function FindingsPanel({ active, analysis, files, userId, onNavigate }) {
  const [sourceFilter, setSourceFilter] = useState('all');
  const [severityFilter, setSeverityFilter] = useState('all');
  const findings = analysis.findings || [];
  const successful = analysis.status === 'completed';
  // Keep the original index: saved feedback belongs to that index, even after grouping.
  const visibleFindings = findings.map((finding, index) => ({ finding, index })).filter(
    ({ finding }) =>
      (sourceFilter === 'all' || finding.source === sourceFilter) &&
      (severityFilter === 'all' || finding.severity === severityFilter),
  );
  const groups = [
    { source: 'ai', label: 'AI findings', description: 'Model-reported issues. Check the supplied evidence before changing code.' },
    { source: 'rule', label: 'Rule signals', description: 'Automated checks to investigate, separate from AI findings.' },
    { source: 'saved', label: 'Other saved findings', description: 'The original report did not record an AI or rule source.' },
  ];
  return (
    <section hidden={!active} aria-label="Findings">
      {findings.length > 0 && (
        <div className="finding-filters">
          <label>
            Source
            <select aria-label="Source" value={sourceFilter} onChange={(event) => setSourceFilter(event.target.value)}>
              <option value="all">All review items</option>
              <option value="ai">AI findings</option>
              <option value="rule">Rule signals</option>
            </select>
          </label>
          <label>
            Severity
            <select aria-label="Severity" value={severityFilter} onChange={(event) => setSeverityFilter(event.target.value)}>
              <option value="all">All severities</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>
          </label>
          <span className="muted-text" role="status">
            {visibleFindings.length} of {findings.length} shown
          </span>
        </div>
      )}
      <div className="findings-list">
        {visibleFindings.length === 0 ? (
          <div className="no-findings">
            <CheckCircle2 size={22} />
            <p>
              {findings.length > 0
                ? 'No findings match these filters.'
                : !successful
                  ? 'No completed findings are available.'
                  : analysis.aiStatus === 'completed'
                    ? 'No validated findings were returned. This is advisory and does not guarantee the PR is safe.'
                    : 'No rule-based findings were returned. Check the AI status above.'}
            </p>
          </div>
        ) : (
          groups.map((group) => {
            const items = visibleFindings.filter(({ finding }) =>
              group.source === 'saved' ? !['ai', 'rule'].includes(finding.source) : finding.source === group.source);
            if (!items.length) return null;
            return <section className="finding-group" key={group.source} aria-label={group.label}>
              <header className="finding-group-heading">
                <h3>{group.label} <span>{items.length}</span></h3>
                <p>{group.description}</p>
              </header>
              {items.map(({ finding, index }) => <FindingCard
                key={index}
                finding={finding}
                findingIndex={index}
                files={files}
                analysis={analysis}
                userId={userId}
                onNavigate={onNavigate}
              />)}
            </section>;
          })
        )}
      </div>
    </section>
  );
}
