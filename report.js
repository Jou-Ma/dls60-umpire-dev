import { parseOvers, oversToBalls } from './engine.js';

/** Report readiness validates the chasing side's recorded final score. */
export function evaluateReportReadiness({
  result,
  finalRunsRaw,
  wicketsRaw = '',
  oversRaw = '',
  secondEvents = []
}) {
  if (!result) {
    return { eligible: false, code: 'no-calculation', message: 'Calculate the DLS match first.' };
  }

  const runsText = String(finalRunsRaw ?? '').trim();
  if (!runsText) {
    return { eligible: false, code: 'missing-score', message: 'Enter the chasing team’s final score to make the report available.' };
  }
  const finalRuns = Number(runsText);
  if (!Number.isInteger(finalRuns) || finalRuns < 0 || finalRuns > 999) {
    return { eligible: false, code: 'invalid-score', message: 'Final runs must be a whole number from 0 to 999.' };
  }

  const wicketsText = String(wicketsRaw ?? '').trim();
  const wicketsLost = wicketsText === '' ? null : Number(wicketsText);
  if (wicketsLost != null && (!Number.isInteger(wicketsLost) || wicketsLost < 0 || wicketsLost > 10)) {
    return { eligible: false, code: 'invalid-wickets', message: 'Wickets lost must be a whole number from 0 to 10.' };
  }

  const events = Array.isArray(secondEvents) ? secondEvents : [];
  for (const event of events) {
    if (event.scoreAtEvent != null && Number(event.scoreAtEvent) > finalRuns) {
      return { eligible: false, code: 'score-before-event', message: 'Final runs cannot be lower than a score already recorded at a second-innings interruption.' };
    }
    if (wicketsLost != null && Number(event.wickets) > wicketsLost) {
      return { eligible: false, code: 'wickets-before-event', message: 'Wickets lost at finish cannot be lower than the wickets already lost at a second-innings interruption.' };
    }
  }

  const oversText = String(oversRaw ?? '').trim();
  let finalOvers = null;
  if (oversText) {
    try {
      finalOvers = parseOvers(oversText, 'Chasing innings overs at finish');
    } catch (error) {
      return { eligible: false, code: 'invalid-overs', message: error.message };
    }
    const finalBalls = oversToBalls(finalOvers);
    // result.finalSecondOvers and interruption overs use cricket notation
    // (e.g. "22.3" means 22 overs and 3 balls), not decimal overs.
    const allocationBalls = oversToBalls(parseOvers(String(result.finalSecondOvers), 'Revised chase length'));
    if (finalBalls > allocationBalls) {
      return { eligible: false, code: 'overs-over-allocation', message: 'Overs at finish cannot exceed the revised chase length.' };
    }
    // Prepared interruption overs are already numeric overs (e.g. 22.5
    // represents 22 overs and 3 balls), unlike the displayed allocation string.
    const latestStoppageBalls = events.reduce(
      (max, event) => Math.max(max, oversToBalls(Number(event.oversBowled))),
      0
    );
    if (finalBalls < latestStoppageBalls) {
      return { eligible: false, code: 'overs-before-event', message: 'Overs at finish cannot be earlier than the latest second-innings interruption.' };
    }
  }

  let code;
  let message;
  if (result.noResult) {
    code = 'no-result';
    message = `Report ready. The match is classified NO RESULT: ${result.noResultReason || 'minimum overs requirement not met'}.`;
  } else if (finalRuns >= result.target) {
    code = 'target-achieved';
    message = `Report ready. The chasing team achieved the revised target of ${result.target}.`;
  } else {
    const shortfall = result.target - finalRuns;
    message = `Report ready. The revised target was not achieved; the score is ${shortfall} run${shortfall === 1 ? '' : 's'} below the target of ${result.target}.`;
    code = 'target-not-achieved';
  }

  return { eligible: true, code, message, finalRuns, wicketsLost, finalOvers };
}

/** Derive the live match outcome from the same DLS par-at-stoppage row used by the app. */
export function describeInterruptionOutcome({ result, secondEvents = [], chasingTeam = 'Team B', defendingTeam = 'Team A' }) {
  if (!result || result.noResult || !Array.isArray(secondEvents) || !secondEvents.length) return '';
  const lastEvent = secondEvents[secondEvents.length - 1];
  const score = Number(lastEvent.scoreAtEvent);
  const wickets = Number(lastEvent.wickets);
  const stoppageRow = result.ballRows?.[0];
  const parValue = wickets >= 10 ? result.target - 1 : stoppageRow?.par?.[wickets];
  if (!Number.isInteger(score) || !Number.isFinite(Number(parValue))) return '';
  const par = Number(parValue);
  const inningsComplete = wickets >= 10 || stoppageRow?.oversRemaining === '0.0';
  const oversRemaining = stoppageRow?.oversRemaining;

  if (!inningsComplete && oversRemaining && oversRemaining !== '0.0') {
    if (score >= result.target) {
      const margin = score - par;
      return `${chasingTeam} won by ${margin} ${margin === 1 ? 'run' : 'runs'}`;
    }
    if (score > par) {
      const margin = score - par;
      return `${chasingTeam} are ahead by ${margin} ${margin === 1 ? 'run' : 'runs'} (Par Score = ${par})`;
    }
    if (score < par) {
      const margin = par - score;
      return `${chasingTeam} are behind by ${margin} ${margin === 1 ? 'run' : 'runs'} (Par Score = ${par})`;
    }
    return `Scores level with par (Par Score = ${par})`;
  }

  if (score > par) {
    const margin = score - par;
    return `${chasingTeam} won by ${margin} ${margin === 1 ? 'run' : 'runs'}`;
  }
  if (score < par) {
    const margin = par - score;
    return `${defendingTeam} won by ${margin} ${margin === 1 ? 'run' : 'runs'}`;
  }
  return 'Match Tied';
}

/** Build neutral, outcome-aware wording using the recorded final score. */
export function describeReportOutcome({
  result,
  finalRuns,
  wicketsLost = null,
  chasingTeam = 'Team B',
  defendingTeam = 'Team A',
  secondEvents = []
}) {
  const interruptionOutcome = describeInterruptionOutcome({ result, secondEvents, chasingTeam, defendingTeam });
  const score = `${finalRuns}${wicketsLost == null ? '' : `/${wicketsLost}`}`;

  if (result.noResult) {
    return `DLS Target: ${result.target} · ${chasingTeam} Final Score: ${score} · No Result.`;
  }

  if (interruptionOutcome && !interruptionOutcome.includes(' need ')) {
    return `DLS Target: ${result.target} · ${chasingTeam} Final Score: ${score} · ${interruptionOutcome}.`;
  }

  if (finalRuns >= result.target) {
    // DLS winning margins are expressed against par, not as wickets remaining.
    // The revised target is one run above par, so this is the margin in runs.
    const runsMargin = finalRuns - result.target + 1;
    return `DLS Target: ${result.target} · ${chasingTeam} Final Score: ${score} · ${chasingTeam} won by ${runsMargin} run${runsMargin === 1 ? '' : 's'}.`;
  }

  if (finalRuns === result.target - 1) {
    return `DLS Target: ${result.target} · ${chasingTeam} Final Score: ${score} · Match tied.`;
  }

  const runsMargin = result.target - finalRuns - 1;
  return `DLS Target: ${result.target} · ${chasingTeam} Final Score: ${score} · ${defendingTeam} won by ${runsMargin} run${runsMargin === 1 ? '' : 's'}.`;
}
