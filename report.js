import { parseOvers, oversToBalls, ballsToOvers } from './engine.js';

/** The interface may show an interim DLS position only after the minimum
 * overs have been faced following a second-innings interruption. With no
 * second-innings interruption, the normal live position remains eligible.
 */
export function hasFurtherRunsRequired({ secondEvent = null, furtherOvers = null, furtherRuns = null } = {}) {
  return !!secondEvent
    && !!furtherOvers
    && furtherOvers !== '0.0'
    && Number.isFinite(Number(furtherRuns))
    && Number(furtherRuns) > 0;
}

export function canDisplayCurrentDlsPosition({ secondEvents = [], minOversPerSide = null } = {}) {
  const events = Array.isArray(secondEvents) ? secondEvents : [];
  if (!events.length) return true;

  const minimum = Number(minOversPerSide);
  if (!Number.isInteger(minimum) || minimum < 1) return false;

  const latestEvent = events[events.length - 1];
  try {
    return oversToBalls(Number(latestEvent.oversBowled)) >= minimum * 6;
  } catch {
    return false;
  }
}

/** Determine whether the recorded match has reached a valid result.
 * Report-only logic: the DLS calculation engine and resource tables are unchanged.
 */
export function determineReportOutcome({
  result,
  finalRuns,
  wicketsLost = null,
  finalOvers = null,
  firstEvents = [],
  secondEvents = [],
  minOversPerSide = result?.minOversPerSide ?? null
}) {
  if (!result) return { code: 'no-calculation', noResult: true, reason: 'no DLS calculation is available' };

  const minimum = Number(minOversPerSide);
  if (!Number.isInteger(minimum) || minimum < 1) {
    return { code: 'no-result', noResult: true, reason: 'the minimum overs per side has not been set for this match type' };
  }
  const minimumBalls = minimum * 6;

  // An all-remaining-overs-lost event leaves zero overs available in the
  // calculation result. The report must use the actual stoppage position.
  const firstRows = Array.isArray(firstEvents) ? firstEvents : [];
  const terminalFirstEvent = [...firstRows].reverse().find(event => event.allRemainingLost);
  let firstBallsFaced;
  try {
    firstBallsFaced = terminalFirstEvent
      ? oversToBalls(Number(terminalFirstEvent.oversBowled))
      : oversToBalls(Number(result.firstRemainingOvers ?? 0));
  } catch {
    return { code: 'no-result', noResult: true, reason: 'the first-innings overs faced could not be established' };
  }
  const firstAllOut = Number(terminalFirstEvent?.wickets) >= 10;
  const firstMinimumFailed = firstBallsFaced < minimumBalls && !firstAllOut;

  const targetAchieved = Number(finalRuns) >= Number(result.target);
  const chasingSideAllOut = Number(wicketsLost) === 10;
  const secondRows = Array.isArray(secondEvents) ? secondEvents : [];
  const terminalSecondEvent = [...secondRows].reverse().find(event => event.allRemainingLost);
  const stoppageWickets = Number(terminalSecondEvent?.wickets);
  const stoppagePar = stoppageWickets >= 10
    ? Number(result.target) - 1
    : Number(result.ballRows?.[0]?.par?.[stoppageWickets]);
  const resultAtAbandonment = !!terminalSecondEvent
    && terminalSecondEvent.scoreAtEvent != null
    && Number.isInteger(Number(terminalSecondEvent.scoreAtEvent))
    && Number.isFinite(stoppagePar)
    && Number(terminalSecondEvent.scoreAtEvent) >= stoppagePar;
  let secondMinimumFailed = false;

  // A target reached, the batting side dismissed, or a DLS result at a
  // final all-remaining-overs-lost stoppage takes precedence over minimum overs.
  if (!targetAchieved && !chasingSideAllOut && !resultAtAbandonment) {
    if (finalOvers == null) {
      return {
        code: 'missing-overs',
        noResult: false,
        reason: null,
        message: 'Enter the chasing team’s overs at finish so the report can verify the minimum-overs requirement.'
      };
    }
    secondMinimumFailed = oversToBalls(finalOvers) < minimumBalls;
  }

  if (firstMinimumFailed) {
    return {
      code: 'no-result',
      noResult: true,
      reason: `the first innings reached only ${ballsToOvers(firstBallsFaced)} overs; the minimum is ${minimum} overs per side`,
      firstOversFaced: ballsToOvers(firstBallsFaced),
      secondMinimumFailed
    };
  }
  if (secondMinimumFailed) {
    return {
      code: 'no-result',
      noResult: true,
      reason: `the chasing side faced only ${ballsToOvers(oversToBalls(finalOvers))} overs; the minimum is ${minimum} overs per side`,
      firstOversFaced: ballsToOvers(firstBallsFaced)
    };
  }
  if (targetAchieved) return { code: 'target-achieved', noResult: false, firstOversFaced: ballsToOvers(firstBallsFaced) };
  if (chasingSideAllOut) return { code: 'all-out', noResult: false, firstOversFaced: ballsToOvers(firstBallsFaced) };
  if (resultAtAbandonment) return { code: 'interruption-result', noResult: false, firstOversFaced: ballsToOvers(firstBallsFaced) };
  return { code: 'target-not-achieved', noResult: false, firstOversFaced: ballsToOvers(firstBallsFaced) };
}

/** Report readiness validates the chasing side's recorded final score. */
export function evaluateReportReadiness({
  result,
  finalRunsRaw,
  wicketsRaw = '',
  oversRaw = '',
  secondEvents = [],
  firstEvents = [],
  minOversPerSide = result?.minOversPerSide ?? null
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

  const reportOutcome = determineReportOutcome({
    result, finalRuns, wicketsLost, finalOvers, firstEvents, secondEvents, minOversPerSide
  });
  if (reportOutcome.code === 'missing-overs') {
    return { eligible: false, code: reportOutcome.code, message: reportOutcome.message, finalRuns, wicketsLost, finalOvers };
  }

  const code = reportOutcome.code;
  let message;
  if (reportOutcome.noResult) {
    message = `Report ready. The match is classified NO RESULT: ${reportOutcome.reason}.`;
  } else if (code === 'target-achieved') {
    message = `Report ready. The chasing team achieved the revised target of ${result.target}.`;
  } else if (code === 'all-out') {
    message = 'Report ready. The chasing team was dismissed; the match result can be determined before the minimum overs are completed.';
  } else {
    const shortfall = result.target - finalRuns;
    message = `Report ready. The revised target was not achieved; the score is ${shortfall} run${shortfall === 1 ? '' : 's'} below the target of ${result.target}.`;
  }

  return { eligible: true, code, message, finalRuns, wicketsLost, finalOvers, reportOutcome };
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
    return `${chasingTeam} are level with par (Par Score = ${par})`;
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

/** Resolve the target that belongs in the report for the recorded finish.
 * A match ending at an interruption uses the par at that exact stoppage;
 * if play resumed, the revised innings target remains applicable.
 */
export function getReportTarget({ result, finalRuns, wicketsLost = null, secondEvents = [], finalOvers = null } = {}) {
  if (!result) return null;
  const latest = Array.isArray(secondEvents) ? secondEvents[secondEvents.length - 1] : null;
  if (!latest) return result.target;
  let terminal = !!latest.allRemainingLost;
  if (!terminal
      && latest.scoreAtEvent != null
      && Number(latest.scoreAtEvent) === Number(finalRuns)
      && (wicketsLost == null || Number(latest.wickets) === Number(wicketsLost))) {
    terminal = finalOvers == null
      || oversToBalls(Number(finalOvers)) === oversToBalls(Number(latest.oversBowled));
  }
  if (!terminal) return result.target;
  const wickets = Number(latest.wickets ?? wicketsLost);
  const par = wickets >= 10
    ? Number(result.target) - 1
    : Number(result.ballRows?.[0]?.par?.[wickets]);
  return Number.isFinite(par) ? par : result.target;
}

/** Return the overs position governing the report target. */
export function getReportTargetOvers({ result, finalRuns, wicketsLost = null, secondEvents = [], finalOvers = null } = {}) {
  if (!result) return null;
  const latest = Array.isArray(secondEvents) ? secondEvents[secondEvents.length - 1] : null;
  if (latest) {
    let terminal = !!latest.allRemainingLost;
    if (!terminal
        && latest.scoreAtEvent != null
        && Number(latest.scoreAtEvent) === Number(finalRuns)
        && (wicketsLost == null || Number(latest.wickets) === Number(wicketsLost))) {
      terminal = finalOvers == null
        || oversToBalls(Number(finalOvers)) === oversToBalls(Number(latest.oversBowled));
    }
    if (terminal) return latest.oversBowled;
  }
  return result.finalSecondOvers;
}

/** Build neutral, outcome-aware wording using the recorded final score. */
export function describeReportOutcome({
  result,
  finalRuns,
  wicketsLost = null,
  chasingTeam = 'Team B',
  defendingTeam = 'Team A',
  secondEvents = [],
  finalOvers = null,
  reportOutcome = null
}) {
  const effectiveResult = reportOutcome ? { ...result, noResult: reportOutcome.noResult } : result;
  const latestSecondEvent = Array.isArray(secondEvents) ? secondEvents[secondEvents.length - 1] : null;
  const finalAtLatestInterruption = !!latestSecondEvent && getReportTarget({
    result, finalRuns, wicketsLost, secondEvents, finalOvers
  }) !== result.target;
  const interruptionOutcome = finalAtLatestInterruption
    ? describeInterruptionOutcome({ result: effectiveResult, secondEvents: [latestSecondEvent], chasingTeam, defendingTeam })
    : '';
  const score = `${finalRuns}${wicketsLost == null ? '' : `/${wicketsLost}`}`;
  const reportTarget = getReportTarget({ result, finalRuns, wicketsLost, secondEvents, finalOvers });

  if (effectiveResult.noResult) {
    return `DLS Target: ${reportTarget} | ${chasingTeam} Final Score: ${score} | No Result.`;
  }

  if (interruptionOutcome && !interruptionOutcome.includes(' need ')) {
    return `DLS Target: ${reportTarget} | ${chasingTeam} Final Score: ${score} | ${interruptionOutcome}.`;
  }

  if (finalRuns >= result.target) {
    // DLS winning margins are expressed against par, not as wickets remaining.
    // The revised target is one run above par, so this is the margin in runs.
    const runsMargin = finalRuns - result.target + 1;
    return `DLS Target: ${reportTarget} | ${chasingTeam} Final Score: ${score} | ${chasingTeam} won by ${runsMargin} run${runsMargin === 1 ? '' : 's'}.`;
  }

  if (finalRuns === result.target - 1) {
    return `DLS Target: ${reportTarget} | ${chasingTeam} Final Score: ${score} | Match tied.`;
  }

  const runsMargin = result.target - finalRuns - 1;
  return `DLS Target: ${reportTarget} | ${chasingTeam} Final Score: ${score} | ${defendingTeam} won by ${runsMargin} run${runsMargin === 1 ? '' : 's'}.`;
}
