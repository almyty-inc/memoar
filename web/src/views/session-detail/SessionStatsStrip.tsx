import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { formatNumber, plural } from '../../components/ui';
import { formatCompact, formatDuration } from '../../lib/session-stats';
import type { SessionStats, SessionSummary } from '../../lib/types';

/**
 * The session in numbers, under the title: what it cost in tokens, how long
 * the conversation is, how much work the agent did, and when that work
 * happened. Figures from a partly loaded session say so.
 */
export function SessionStatsStrip({ stats, session, loadedTurns }: {
  stats: SessionStats;
  session: SessionSummary;
  loadedTurns: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const { tokens } = stats;
  const totalTokens = stats.complete ? tokens.input + tokens.output : session.tokenCount;
  const turns = stats.complete ? stats.turns : session.turnCount;
  // Match the timeline. A transcript can mention the same event twice.
  const compactions = session.compactionCount ?? stats.compactions;
  const split = [
    tokens.input || tokens.output ? `${formatCompact(tokens.input)} in, ${formatCompact(tokens.output)} out` : null,
    tokens.cacheRead ? `${formatCompact(tokens.cacheRead)} cache read` : null,
  ].filter(Boolean).join(', ');
  return (
    <section className="stat-section" aria-label="Session figures">
      <button type="button" className="stat-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {plural(turns, 'turn')}{totalTokens ? ` · ${formatCompact(totalTokens)} tokens` : ''} · Statistics
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      <dl className="stat-strip">
        <Stat label="Tokens" value={totalTokens ? formatCompact(totalTokens) : 'None recorded'} detail={stats.complete ? split : 'input and output'} title={`${formatNumber(totalTokens)} tokens`} />
        <Stat label="Turns" value={formatNumber(turns)} detail={plural(stats.userPrompts, 'prompt')} />
        <Stat label="Tool calls" value={formatNumber(stats.toolCalls)} detail={stats.filesTouched ? `${plural(stats.filesTouched, 'file')} changed` : 'no files changed'} />
        <Stat label="Active" value={formatDuration(stats.activeMinutes)} detail={stats.spanMinutes > stats.activeMinutes ? `over ${formatDuration(stats.spanMinutes)}` : 'without a break'} />
        {compactions ? <Stat label="Compactions" value={formatNumber(compactions)} detail="context summarised" /> : null}
        <div className="stat stat-activity">
          <dt>Activity</dt>
          <dd><Sparkline values={stats.activity} /></dd>
        </div>
      </dl>
      {stats.complete ? null : (
        <p className="stat-note">
          Prompts, tool calls, files and time are counted over the first {formatNumber(loadedTurns)} of {formatNumber(session.turnCount)} turns. Scroll to load more.
        </p>
      )}
    </section>
  );
}

function Stat({ label, value, detail, title }: { label: string; value: string; detail?: string | undefined; title?: string | undefined }) {
  return (
    <div className="stat" title={title}>
      <dt>{label}</dt>
      <dd>
        <strong className="stat-value">{value}</strong>
        {detail ? <span className="stat-detail">{detail}</span> : null}
      </dd>
    </div>
  );
}

/** Turns per slice of the session, as bars. Decorative beside the figures. */
export function Sparkline({ values }: { values: readonly number[] }) {
  const peak = Math.max(1, ...values);
  const width = 4;
  const gap = 2;
  const height = 28;
  return (
    <svg className="sparkline" role="img" aria-label="Turns over the session, oldest first" viewBox={`0 0 ${values.length * (width + gap)} ${height}`} preserveAspectRatio="none">
      {values.map((value, index) => {
        const barHeight = value === 0 ? 1 : Math.max(2, Math.round((value / peak) * height));
        return <rect key={index} x={index * (width + gap)} y={height - barHeight} width={width} height={barHeight} rx={1} className={value === 0 ? 'spark-idle' : 'spark-bar'} />;
      })}
    </svg>
  );
}
