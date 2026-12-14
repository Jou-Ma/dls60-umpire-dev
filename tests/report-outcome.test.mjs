import test from 'node:test';
import assert from 'node:assert/strict';
import { determineReportOutcome, canDisplayCurrentDlsPosition, describeReportOutcome, getReportTarget, getReportTargetOvers, hasFurtherRunsRequired } from '../report.js';

const t20 = { target: 26, minOversPerSide: 5, firstRemainingOvers: '20.0' };

test('0.0 overs, no target and not all out is No Result', () => {
  const outcome = determineReportOutcome({ result: t20, finalRuns: 0, wicketsLost: 0, finalOvers: 0 });
  assert.equal(outcome.code, 'no-result');
});

test('winning target reached before minimum overs is a result', () => {
  const outcome = determineReportOutcome({ result: t20, finalRuns: 26, wicketsLost: 0, finalOvers: 1 + 2 / 6 });
  assert.equal(outcome.code, 'target-achieved');
});

test('all out before minimum overs is a result', () => {
  const outcome = determineReportOutcome({ result: t20, finalRuns: 12, wicketsLost: 10, finalOvers: 3 + 4 / 6 });
  assert.equal(outcome.code, 'all-out');
});

test('nine wickets down before minimum overs is not all out', () => {
  const outcome = determineReportOutcome({ result: t20, finalRuns: 12, wicketsLost: 9, finalOvers: 4 + 5 / 6 });
  assert.equal(outcome.code, 'no-result');
});

test('exactly the minimum overs qualifies', () => {
  const outcome = determineReportOutcome({ result: t20, finalRuns: 20, wicketsLost: 4, finalOvers: 5.0 });
  assert.equal(outcome.code, 'target-not-achieved');
});

test('one ball short of the minimum does not qualify', () => {
  const outcome = determineReportOutcome({ result: t20, finalRuns: 20, wicketsLost: 4, finalOvers: 4.5 });
  assert.equal(outcome.code, 'no-result');
});

test('winning target may be reached at 0.0 overs', () => {
  const outcome = determineReportOutcome({ result: t20, finalRuns: 26, wicketsLost: 0, finalOvers: 0 });
  assert.equal(outcome.code, 'target-achieved');
});

test('a completed reduced allocation below the minimum is No Result', () => {
  const outcome = determineReportOutcome({ result: { ...t20, finalSecondOvers: '4.0' }, finalRuns: 20, wicketsLost: 3, finalOvers: 4.0 });
  assert.equal(outcome.code, 'no-result');
});

test('overs must be supplied when neither early-result exception applies', () => {
  const outcome = determineReportOutcome({ result: t20, finalRuns: 20, wicketsLost: 3, finalOvers: null });
  assert.equal(outcome.code, 'missing-overs');
});

test('first-innings all-remaining-lost uses overs actually faced, not zero overs available', () => {
  const outcome = determineReportOutcome({
    result: { ...t20, firstRemainingOvers: '0.0' },
    finalRuns: 26, wicketsLost: 0, finalOvers: 1.0,
    firstEvents: [{ allRemainingLost: true, oversBowled: 5 + 1 / 6, wickets: 5 }]
  });
  assert.equal(outcome.code, 'target-achieved');
  assert.equal(outcome.firstOversFaced, '5.1');
});

test('first innings below minimum remains No Result even if the chase reaches target', () => {
  const outcome = determineReportOutcome({
    result: { ...t20, firstRemainingOvers: '0.0' },
    finalRuns: 26, wicketsLost: 0, finalOvers: 5.0,
    firstEvents: [{ allRemainingLost: true, oversBowled: 4 + 5 / 6, wickets: 5 }]
  });
  assert.equal(outcome.code, 'no-result');
});

test('ODI minimum is 20 overs, not a hard-coded T20 minimum', () => {
  const outcome = determineReportOutcome({
    result: { ...t20, minOversPerSide: 20, firstRemainingOvers: '50.0' },
    finalRuns: 20, wicketsLost: 2, finalOvers: 19 + 5 / 6
  });
  assert.equal(outcome.code, 'no-result');
});

test('custom match minimum is respected', () => {
  const outcome = determineReportOutcome({
    result: { ...t20, minOversPerSide: 10, firstRemainingOvers: '40.0' },
    finalRuns: 20, wicketsLost: 2, finalOvers: 10.0
  });
  assert.equal(outcome.code, 'target-not-achieved');
});

test('first-innings minimum is checked using the decimal overs value returned by the engine', () => {
  const outcome = determineReportOutcome({
    result: { ...t20, minOversPerSide: 20, firstRemainingOvers: 19 + 5 / 6 },
    finalRuns: 100, wicketsLost: 2, finalOvers: 20
  });
  assert.equal(outcome.code, 'no-result');
});

test('all-remaining-overs-lost stoppage at or above DLS par is a result before minimum overs', () => {
  const outcome = determineReportOutcome({
    result: { ...t20, ballRows: [{ par: [25, 25, 25, 25, 25, 25, 25, 25, 25, 25] }] },
    finalRuns: 20, wicketsLost: 2, finalOvers: 2,
    secondEvents: [{ allRemainingLost: true, scoreAtEvent: 25, wickets: 2 }]
  });
  assert.equal(outcome.code, 'interruption-result');
});

test('all-remaining-overs-lost stoppage below DLS par remains No Result before minimum overs', () => {
  const outcome = determineReportOutcome({
    result: { ...t20, ballRows: [{ par: [25, 25, 25, 25, 25, 25, 25, 25, 25, 25] }] },
    finalRuns: 20, wicketsLost: 2, finalOvers: 2,
    secondEvents: [{ allRemainingLost: true, scoreAtEvent: 24, wickets: 2 }]
  });
  assert.equal(outcome.code, 'no-result');
});

test('the Bangladesh-South Africa style case is No Result at 0.0 overs', () => {
  const outcome = determineReportOutcome({
    result: { ...t20, firstRemainingOvers: '0.0' },
    finalRuns: 0, wicketsLost: 0, finalOvers: 0,
    firstEvents: [{ allRemainingLost: true, oversBowled: 5 + 1 / 6, wickets: 5 }]
  });
  assert.equal(outcome.code, 'no-result');
});

test('a first innings all out before the minimum is treated as completed', () => {
  const outcome = determineReportOutcome({
    result: { ...t20, firstRemainingOvers: '0.0' },
    finalRuns: 26, wicketsLost: 0, finalOvers: 1,
    firstEvents: [{ allRemainingLost: true, oversBowled: 4 + 2 / 6, wickets: 10 }]
  });
  assert.equal(outcome.code, 'target-achieved');
});


test('current DLS position is eligible by default when no second-innings interruption is captured', () => {
  assert.equal(canDisplayCurrentDlsPosition({ secondEvents: [], minOversPerSide: 5 }), true);
});

test('current DLS position is hidden when an interruption is before the minimum overs', () => {
  assert.equal(canDisplayCurrentDlsPosition({
    secondEvents: [{ oversBowled: 0 + 1 / 6 }],
    minOversPerSide: 5
  }), false);
});

test('current DLS position is eligible exactly at the minimum overs', () => {
  assert.equal(canDisplayCurrentDlsPosition({
    secondEvents: [{ oversBowled: 5 }],
    minOversPerSide: 5
  }), true);
});

test('current DLS position is eligible after the minimum overs', () => {
  assert.equal(canDisplayCurrentDlsPosition({
    secondEvents: [{ oversBowled: 5 + 1 / 6 }],
    minOversPerSide: 5
  }), true);
});

test('an early winning result remains displayable even when the interim position is not eligible', () => {
  const outcome = determineReportOutcome({
    result: t20, finalRuns: 26, wicketsLost: 0, finalOvers: 1 / 6
  });
  assert.equal(outcome.code, 'target-achieved');
  assert.equal(canDisplayCurrentDlsPosition({
    secondEvents: [{ oversBowled: 1 / 6 }],
    minOversPerSide: 5
  }), false);
});

test('current DLS position is hidden if the minimum is unavailable after an interruption', () => {
  assert.equal(canDisplayCurrentDlsPosition({
    secondEvents: [{ oversBowled: 6 }]
  }), false);
});


test('report target uses the stoppage par when the recorded finish is at that interruption', () => {
  const result = { target: 77, ballRows: [{ par: ['--', '--', '--', 68] }] };
  const secondEvents = [{
    oversBowled: 9 + 1 / 6, scoreAtEvent: 90, wickets: 3,
    oversLost: 5, allRemainingLost: false
  }];
  assert.equal(getReportTarget({
    result, finalRuns: 90, wicketsLost: 3, secondEvents, finalOvers: 9 + 1 / 6
  }), 68);
});

test('report target overs use the exact stoppage over.ball when play ends there', () => {
  const result = { target: 68, finalSecondOvers: 10 };
  const secondEvents = [{ oversBowled: 9 + 1 / 6, scoreAtEvent: 90, wickets: 3, oversLost: 5 }];
  assert.equal(getReportTargetOvers({
    result, finalRuns: 90, wicketsLost: 3, secondEvents, finalOvers: 9 + 1 / 6
  }), 9 + 1 / 6);
});

test('report target overs use revised allocation when play resumes', () => {
  const result = { target: 77, finalSecondOvers: 10 };
  const secondEvents = [{ oversBowled: 9 + 1 / 6, scoreAtEvent: 90, wickets: 3, oversLost: 5 }];
  assert.equal(getReportTargetOvers({
    result, finalRuns: 90, wicketsLost: 3, secondEvents, finalOvers: 10
  }), 10);
});

test('report target remains revised target when play resumes after interruption', () => {
  const result = { target: 77, ballRows: [{ par: ['--', '--', '--', 68] }] };
  const secondEvents = [{
    oversBowled: 9 + 1 / 6, scoreAtEvent: 90, wickets: 3,
    oversLost: 5, allRemainingLost: false
  }];
  assert.equal(getReportTarget({
    result, finalRuns: 90, wicketsLost: 3, secondEvents, finalOvers: 10
  }), 77);
});

test('numeric-loss interruption result uses the DLS par at the stoppage when the match ends there', () => {
  const result = {
    target: 77,
    ballRows: [{ oversRemaining: '0.5', par: ['--', '--', '--', 68] }]
  };
  const outcome = describeReportOutcome({
    result,
    finalRuns: 90,
    wicketsLost: 3,
    chasingTeam: 'Team 2',
    defendingTeam: 'Team 1',
    finalOvers: 9 + 1 / 6,
    secondEvents: [{
      oversBowled: 9 + 1 / 6,
      scoreAtEvent: 90,
      wickets: 3,
      oversLost: 5,
      allRemainingLost: false
    }]
  });
  assert.equal(outcome, 'DLS Target: 68 · Team 2 Final Score: 90/3 · Team 2 won by 22 runs.');
});

test('numeric-loss interruption is not treated as terminal when play resumed', () => {
  const result = {
    target: 77,
    ballRows: [{ oversRemaining: '0.5', par: ['--', '--', '--', 68] }]
  };
  const outcome = describeReportOutcome({
    result,
    finalRuns: 90,
    wicketsLost: 3,
    chasingTeam: 'Team 2',
    defendingTeam: 'Team 1',
    finalOvers: 10,
    secondEvents: [{
      oversBowled: 9 + 1 / 6,
      scoreAtEvent: 90,
      wickets: 3,
      oversLost: 5,
      allRemainingLost: false
    }]
  });
  assert.equal(outcome, 'DLS Target: 77 · Team 2 Final Score: 90/3 · Team 2 won by 14 runs.');
});

test('Further Runs Required is hidden when zero runs are required', () => {
  assert.equal(hasFurtherRunsRequired({
    secondEvent: { scoreAtEvent: 90 },
    furtherOvers: '0.5',
    furtherRuns: 0
  }), false);
});

test('Further Runs Required remains visible when positive runs are required', () => {
  assert.equal(hasFurtherRunsRequired({
    secondEvent: { scoreAtEvent: 70 },
    furtherOvers: '0.5',
    furtherRuns: 7
  }), true);
});

test('Further Runs Required is hidden when no overs remain', () => {
  assert.equal(hasFurtherRunsRequired({
    secondEvent: { scoreAtEvent: 70 },
    furtherOvers: '0.0',
    furtherRuns: 7
  }), false);
});
