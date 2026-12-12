import { DEFAULT_DAILY_GOAL, type DailyStudyPoint } from '../../shared/stats.ts';

interface StudyRhythmCardProps {
  dailyActivity: DailyStudyPoint[];
  dailyGoal?: number;
  compact?: boolean;
}

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

function formatDayLabel(dateIso: string, isLast: boolean): string {
  if (isLast) return 'Today';
  const parsed = new Date(`${dateIso}T12:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return dateIso.slice(5);
  return WEEKDAY_SHORT[parsed.getUTCDay()];
}

export function StudyRhythmCard({
  dailyActivity,
  dailyGoal = DEFAULT_DAILY_GOAL,
  compact = false,
}: StudyRhythmCardProps) {
  const safeGoal = Math.max(1, Math.round(dailyGoal));
  const todayPoint = dailyActivity[dailyActivity.length - 1] ?? { date: '', count: 0 };
  const todayCount = todayPoint.count;
  const todayPct = Math.min(100, Math.round((todayCount / safeGoal) * 100));
  const goalMet = todayCount >= safeGoal;

  const activeDays = dailyActivity.filter((d) => d.count > 0).length;
  const totalReviewed = dailyActivity.reduce((sum, d) => sum + d.count, 0);
  const goalDays = dailyActivity.filter((d) => d.count >= safeGoal).length;

  const summaryLine =
    activeDays === 0
      ? `Ready whenever you are — aim for ${safeGoal} words today at your own pace.`
      : `Practised ${activeDays} of the last ${dailyActivity.length || 7} days · ${totalReviewed} ${totalReviewed === 1 ? 'word' : 'words'} reviewed${
          goalDays > 0 ? ` · goal reached ${goalDays}×` : ''
        }`;

  return (
    <section
      className={compact ? 'card rhythm-card rhythm-card-compact' : 'card rhythm-card'}
      aria-label="Daily study goal and 7-day rhythm"
    >
      <div className="rhythm-header">
        <div className="rhythm-title-group">
          <h2 className="rhythm-title">
            {compact ? 'Today’s study goal' : 'Daily Goal & 7-Day Rhythm'}
          </h2>
          <span className="field-hint">{summaryLine}</span>
        </div>
        <span className={`badge ${goalMet ? 'badge-mastered' : 'badge-learning'}`}>
          {goalMet ? `Goal met · ${todayCount}/${safeGoal}` : `${todayCount} / ${safeGoal} today`}
        </span>
      </div>

      <div
        className="rhythm-goal-track"
        role="progressbar"
        aria-label="Today’s daily goal progress"
        aria-valuenow={Math.min(todayCount, safeGoal)}
        aria-valuemin={0}
        aria-valuemax={safeGoal}
      >
        <div
          className={`rhythm-goal-fill ${goalMet ? 'is-complete' : ''}`}
          style={{ width: `${todayPct}%` }}
        />
      </div>

      {dailyActivity.length > 0 ? (
        <div className="rhythm-week-grid" role="list" aria-label="Last 7 days activity">
          {dailyActivity.map((day, idx) => {
            const isToday = idx === dailyActivity.length - 1;
            const fillPct =
              day.count === 0
                ? 0
                : Math.max(14, Math.min(100, Math.round((day.count / safeGoal) * 100)));
            const dayMet = day.count >= safeGoal;
            const label = formatDayLabel(day.date, isToday);
            return (
              <div
                key={day.date || idx}
                className={`rhythm-day ${isToday ? 'is-today' : ''}`}
                role="listitem"
                aria-label={`${label}: ${day.count} ${day.count === 1 ? 'word' : 'words'}`}
                title={`${day.date}: ${day.count} / ${safeGoal} words`}
              >
                <span className="rhythm-day-count" aria-hidden="true">
                  {day.count > 0 ? day.count : '·'}
                </span>
                <div className="rhythm-bar-track" aria-hidden="true">
                  {fillPct > 0 ? (
                    <div
                      className={`rhythm-bar-fill ${dayMet ? 'is-complete' : ''}`}
                      style={{ height: `${fillPct}%` }}
                    />
                  ) : null}
                </div>
                <span className="rhythm-day-label" aria-hidden="true">
                  {label}
                </span>
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
