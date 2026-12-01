import { ArrowUpRight, FileCode2, ScanLine, Sparkles } from 'lucide-react';
import { findDiffLocation } from '../DiffViewer.jsx';
import FindingFeedback from './FindingFeedback.jsx';

export default function FindingCard({ finding, findingIndex, files, analysis, userId, onNavigate }) {
  const location = findDiffLocation(files, finding);
  const isRule = finding.source === 'rule';
  const Icon = isRule ? ScanLine : Sparkles;
  const severity = ['high', 'medium', 'low'].includes(finding.severity) ? finding.severity : 'unknown';
  const suggestedFix = finding.suggestedFix || finding.recommendedAction;
  return (
    <article className={`finding-card finding-card-${isRule ? 'rule' : finding.source === 'ai' ? 'ai' : 'saved'}`}>
      <div className="finding-content">
        <div className="finding-meta">
          <span className={`finding-icon ${severity}`}><Icon size={15} /></span>
          <span className="finding-category">
            {finding.source === 'ai'
              ? 'AI finding'
              : isRule
                ? 'Rule signal'
                : 'Saved finding'}
          </span>
          <span className={`severity ${severity}`}>{severity === 'unknown' ? 'Severity not recorded' : severity}</span>
        </div>
        <h3>{finding.title || finding.category?.replaceAll('-', ' ') || 'Review finding'}</h3>
        <div className="finding-location">
          <FileCode2 size={14} />
          <span>{finding.filePath || finding.affectedFiles?.join(' · ') || 'Location not recorded'}</span>
          {location && <button type="button" className="text-button" onClick={() => onNavigate({
            filePath: finding.filePath,
            lineNumber: finding.lineNumber,
            lineSide: finding.lineSide || 'new',
          })}>
            View {finding.lineSide || 'new'} line {finding.lineNumber} in diff <ArrowUpRight size={13} />
          </button>}
        </div>
        {isRule && <p className="finding-signal-note">Heuristic check · not a confirmed bug.</p>}
        {finding.explanation && <div className="finding-detail">
          <h4>{isRule ? 'What to check' : 'Why it matters'}</h4>
          <p>{finding.explanation}</p>
        </div>}
        {finding.evidence && (
          <div className="finding-detail">
            <h4>Code evidence</h4>
            <pre className="finding-evidence"><code>{finding.evidence}</code></pre>
          </div>
        )}
        {!location && (
          finding.filePath && <p className="location-note">A matching saved diff line is unavailable.</p>
        )}
        {suggestedFix && <div className="finding-detail finding-fix">
          <h4>{isRule ? 'Suggested check' : 'Suggested fix'}</h4>
          <p>{suggestedFix}</p>
        </div>}
        {!analysis.sample?.readOnly && (
          <details className="finding-feedback-disclosure" open={Boolean(analysis.feedback?.[`${findingIndex}_${userId}`])}>
            <summary>Rate this {isRule ? 'signal' : 'finding'}</summary>
            <FindingFeedback
              key={`${analysis.id}-${findingIndex}-${userId}`}
              analysisId={analysis.id}
              findingIndex={findingIndex}
              annotation={analysis.feedback?.[`${findingIndex}_${userId}`]}
            />
          </details>
        )}
      </div>
    </article>
  );
}
