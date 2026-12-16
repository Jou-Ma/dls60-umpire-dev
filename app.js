import { calculateMatch, parseOvers, prepareEvents, ballsToOvers, oversToBalls, deriveSecondOvers } from './engine.js';
import { evaluateReportReadiness, describeReportOutcome, describeInterruptionOutcome, getReportTarget, getReportTargetOvers, canDisplayCurrentDlsPosition, hasFurtherRunsRequired } from './report.js';
import { createMatchArchiveRecord } from './match-record.js';
import { RELEASE } from './release.js';

const $ = (id) => document.getElementById(id);
let currentResult = null;
let currentInput = null;
let activeTable = 'overs';
let deferredInstallPrompt = null;
let previousMatchType = $('matchType').value || '';
let validationStarted = false;
let suspendAutoCalculation = false;
let secondOversManuallyEdited = false;
let uploadInProgress = false;

const MATCH_TYPES = {
  odi: { overs: 50, minOvers: 20, label: 'ODI regulations (50 overs/innings)' },
  t20: { overs: 20, minOvers: 5, label: 'Twenty20 (20 overs/innings)' },
  'other-50-10': { overs: 50, minOvers: 10, label: 'Other: 50 overs/innings' },
  'other-45-20': { overs: 45, minOvers: 20, label: 'Promotion League (45 overs/innings)' },
  'womens-35': { overs: 35, minOvers: null, label: "Women's League (35 overs/innings)" },
  'womens-t20': { overs: 20, minOvers: null, label: "Women's T20 (20 overs/innings)" },
  'other-40-10': { overs: 40, minOvers: 10, label: 'Other: 40 overs/innings' }
};

function setConnectionStatus() {
  const el = $('connectionState');
  const online = navigator.onLine;
  el.classList.toggle('online', online);
  el.classList.toggle('offline', !online);
  el.lastElementChild.textContent = online ? 'Online · offline-ready' : 'Offline · calculating locally';
}
window.addEventListener('online', setConnectionStatus);
window.addEventListener('offline', setConnectionStatus);
setConnectionStatus();

// Footer and exported match metadata use the single release definition.
const versionLabel = `Version ${RELEASE.version} · Build ${RELEASE.build}`;
const versionFooter = $('appVersion');
if (versionFooter) versionFooter.textContent = `DEVELOPMENT · ${versionLabel}`;

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(registration => registration.update()).catch(() => {}));
}

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  $('installButton').classList.remove('hidden');
});
$('installButton').addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  $('installButton').classList.add('hidden');
});

function formatOvers(value) {
  return ballsToOvers(oversToBalls(Number(value)));
}

function addEventRow(containerId, row = {}) {
  const container = $(containerId);
  const wrapper = document.createElement('tr');
  wrapper.className = 'event-row';
  wrapper.innerHTML = `
    <td><div class="event-field"><input type="text" class="event-overs" inputmode="decimal" placeholder="e.g. 17.3" aria-label="Overs bowled at stoppage"><small class="field-error" aria-live="polite"></small></div></td>
    <td><div class="event-field"><input type="number" class="event-score" min="0" max="999" step="1" placeholder="e.g. 125" aria-label="Runs at stoppage"><small class="field-error" aria-live="polite"></small></div></td>
    <td><div class="event-field"><input type="number" class="event-wickets" min="0" max="10" step="1" placeholder="e.g. 3" aria-label="Wickets down at stoppage"><small class="field-error" aria-live="polite"></small></div></td>
    <td><div class="event-field"><input type="text" class="event-loss" placeholder="e.g. 4.0 or A" aria-label="Overs lost at interruption" autocapitalize="characters" spellcheck="false"><small class="field-error" aria-live="polite"></small></div></td>
    <td class="event-action-cell">
      <button class="remove-event" type="button" aria-label="Remove interruption" title="Remove row">×</button>
      <button class="add-event" type="button" aria-label="Add interruption row" title="Add row">+</button>
    </td>`;
  wrapper.querySelector('.event-overs').value = row.oversBowled ?? '';
  wrapper.querySelector('.event-score').value = row.scoreAtEvent ?? '';
  wrapper.querySelector('.event-wickets').value = row.wickets ?? '';
  wrapper.querySelector('.event-loss').value = row.oversLost ?? '';
  wrapper.querySelector('.remove-event').addEventListener('click', () => {
    wrapper.remove();
    updateEmptyMessages();
    if (containerId === 'firstEvents') syncSecondOversFromFirst();
    handleCoreInputChange();
  });
  wrapper.querySelector('.add-event').addEventListener('click', () => {
    addEventRow(containerId);
  });
  wrapper.querySelectorAll('input').forEach(input => input.addEventListener('input', () => {
    if (containerId === 'firstEvents') syncSecondOversFromFirst({ resetManual: true });
    handleCoreInputChange();
  }));
  container.appendChild(wrapper);
  updateEmptyMessages();
  if (containerId === 'firstEvents') syncSecondOversFromFirst();
  if (!suspendAutoCalculation) {
    validationStarted = true;
    handleCoreInputChange();
  }
}
function updateEmptyMessages() {
  $('firstEmpty').style.display = $('firstEvents').children.length ? 'none' : 'flex';
  $('secondEmpty').style.display = $('secondEvents').children.length ? 'none' : 'flex';
}
$('addFirstEventEmpty').addEventListener('click', () => addEventRow('firstEvents'));
$('addSecondEventEmpty').addEventListener('click', () => addEventRow('secondEvents'));

// Start a new match with one blank interruption row in each innings.
// Suppress calculation while the initial rows are being mounted.
suspendAutoCalculation = true;
addEventRow('firstEvents');
addEventRow('secondEvents');
suspendAutoCalculation = false;
updateEmptyMessages();
syncSecondOversFromFirst();

function readEventRows(containerId) {
  return [...$(containerId).querySelectorAll('.event-row')].map(row => ({
    oversBowled: row.querySelector('.event-overs').value.trim(),
    scoreAtEvent: row.querySelector('.event-score').value.trim(),
    wickets: row.querySelector('.event-wickets').value,
    oversLost: row.querySelector('.event-loss').value.trim()
  })).filter(row => !isBlankEventRow(row));
}

function isBlankEventRow(row) {
  return !row.oversBowled && !row.oversLost && !row.scoreAtEvent && (!row.wickets || row.wickets === '0');
}

function firstInningsAllocationPreview() {
  const scheduled = Number($('firstOvers').value);
  if (!Number.isInteger(scheduled) || scheduled < 1 || scheduled > 100) {
    return { valid: false, message: 'Enter valid first-innings scheduled overs to calculate the chase allocation.' };
  }
  const rows = readEventRows('firstEvents').filter(row => !isBlankEventRow(row));
  if (!rows.length) return { valid: true, totalLostBalls: 0, remainingOvers: `${scheduled}.0`, remainingBalls: scheduled * 6 };

  // Only use a fully entered first-innings event. An incomplete row must not
  // silently change the scheduled overs for the chasing side.
  const completeRows = [];
  for (let i = 0; i < rows.length; i++) {
    if (!rows[i].oversBowled || !rows[i].oversLost) {
      return { valid: false, message: `Complete interruption ${i + 1}: enter both overs bowled and overs lost.` };
    }
    completeRows.push(rows[i]);
  }
  try {
    const events = prepareEvents(completeRows, scheduled, 'First innings');
    const remainingOvers = deriveSecondOvers(scheduled, events);
    const remainingBalls = oversToBalls(parseOvers(remainingOvers));
    const totalLostBalls = scheduled * 6 - remainingBalls;
    return { valid: true, events, totalLostBalls, remainingOvers, remainingBalls };
  } catch (error) {
    return { valid: false, message: error?.message || 'Check the first-innings interruption entries.' };
  }
}

function syncSecondOversFromFirst({ resetManual = false } = {}) {
  // Suggest the chase allocation from first-innings losses. The umpire may
  // override it when the time-based Over Calcs establish a shorter limit.
  if (resetManual) secondOversManuallyEdited = false;
  if (secondOversManuallyEdited) return;
  const allocation = firstInningsAllocationPreview();
  $('secondOvers').value = allocation.valid ? allocation.remainingOvers : '';
}
$('firstOvers').addEventListener('input', () => {
  syncSecondOversFromFirst({ resetManual: true });
  handleCoreInputChange();
});
$('secondOvers').addEventListener('input', () => {
  secondOversManuallyEdited = true;
  handleCoreInputChange();
});
$('firstRuns').addEventListener('input', handleCoreInputChange);
$('secondOvers').addEventListener('input', handleCoreInputChange);
$('minOversPerSide').addEventListener('input', handleCoreInputChange);
$('penaltyRuns').addEventListener('input', handleCoreInputChange);
$('matchName').addEventListener('input', handleCoreInputChange);
$('reportCapturerFullName').addEventListener('input', handleCoreInputChange);

function applyMatchType(type, { presetOvers = true, preserveOtherMinimum = false } = {}) {
  const preset = MATCH_TYPES[type];
  const isFixedMinimum = type === 'odi' || type === 't20';
  const isOther = type.startsWith('other-') || type.startsWith('womens-') || type === 'custom';
  const selected = !!type;
  $('firstOvers').disabled = !selected;
  $('minOversPerSide').disabled = !selected;
  $('secondOvers').disabled = !selected;
  $('minOversPerSide').readOnly = isFixedMinimum;
  if (!selected) {
    $('firstOvers').value = '';
    $('minOversPerSide').value = '';
    $('minimumOversHelp').textContent = 'ODI defaults to 20; T20 defaults to 5.';
  } else if (preset) {
    if (presetOvers) $('firstOvers').value = String(preset.overs);
    if (preset.minOvers == null) {
      if (presetOvers) $('minOversPerSide').value = '';
    } else if (!preserveOtherMinimum || isFixedMinimum) {
      $('minOversPerSide').value = String(preset.minOvers);
    }
  } else if (type === 'custom') {
    if (presetOvers) {
      $('firstOvers').value = '';
      $('minOversPerSide').value = '';
      } else if (!preserveOtherMinimum && (!$('minOversPerSide').value || Number($('minOversPerSide').value) < 1)) {
      $('minOversPerSide').value = '';
    }
  }
  if (isFixedMinimum) {
    $('minimumOversHelp').textContent = type === 'odi'
      ? 'ODI default: 20 minimum overs per side.'
      : 'T20 default: 5 minimum overs per side.';
  } else if (isOther) {
    $('minimumOversHelp').textContent = 'Enter the minimum overs required for each side.'
  }
  syncSecondOversFromFirst();
}
$('matchType').addEventListener('change', () => {
  const nextType = $('matchType').value;
  // Blank default rows are not captured interruption data and never require
  // confirmation. Only warn when at least one row contains an entered value.
  const hasCapturedEvents =
    readEventRows('firstEvents').length > 0 ||
    readEventRows('secondEvents').length > 0;
  if (hasCapturedEvents && !confirm('Changing match type changes the innings allocation. Clear the interruption entries and continue?')) {
    $('matchType').value = previousMatchType;
    return;
  }

  // A match-type change always starts both innings with exactly one clean row.
  suspendAutoCalculation = true;
  $('firstEvents').replaceChildren();
  $('secondEvents').replaceChildren();
  addEventRow('firstEvents');
  addEventRow('secondEvents');
  suspendAutoCalculation = false;

  previousMatchType = nextType;
  applyMatchType(nextType);
  validationStarted = true;
  handleCoreInputChange();
});
function currentMatchTypeLabel() {
  const type = $('matchType').value;
  const min = Number($('minOversPerSide').value);
  const scheduled = Number($('firstOvers').value);
  if (type === 'custom') {
    return `Custom (${scheduled} overs/innings; minimum ${min} overs/side)`;
  }
  const preset = MATCH_TYPES[type];
  if (preset) return `${preset.label}; minimum ${min} overs/side`;
  return $('matchType').selectedOptions[0]?.textContent || 'Custom match type';
}

function setControlError(control, message) {
  const label = control.closest('.field, .event-field');
  if (!label) return;
  label.classList.toggle('is-invalid', !!message);
  control.setAttribute('aria-invalid', message ? 'true' : 'false');
  const messageNode = label.querySelector('.field-error');
  if (messageNode) messageNode.textContent = message || '';
}

function clearControlErrors() {
  document.querySelectorAll('#matchForm .field, #matchForm .event-field').forEach(label => {
    label.classList.remove('is-invalid');
    const control = label.querySelector('input, select');
    if (control) control.setAttribute('aria-invalid', 'false');
    const messageNode = label.querySelector('.field-error');
    if (messageNode) messageNode.textContent = '';
  });
}

function validateEventRows(containerId, scheduledOvers, label, firstRuns = null) {
  const errors = [];
  const wrappers = [...$(containerId).querySelectorAll('.event-row')];
  if (!wrappers.length || !Number.isFinite(scheduledOvers) || scheduledOvers <= 0) return errors;
  const lastActiveIndex = wrappers.reduce((last, wrapper, index) => {
    const overs = wrapper.querySelector('.event-overs').value.trim();
    const score = wrapper.querySelector('.event-score').value.trim();
    const loss = wrapper.querySelector('.event-loss').value.trim();
    const wickets = wrapper.querySelector('.event-wickets').value.trim();
    return overs || score || loss || (wickets && wickets !== '0') ? index : last;
  }, -1);

  const scheduledBalls = oversToBalls(scheduledOvers);
  let previousOverBalls = -1;
  let previousLossBalls = 0;
  let previousWickets = 0;
  let previousScore = 0;

  wrappers.forEach((wrapper, index) => {
    const rowNo = index + 1;
    const oversControl = wrapper.querySelector('.event-overs');
    const scoreControl = wrapper.querySelector('.event-score');
    const wicketsControl = wrapper.querySelector('.event-wickets');
    const lossControl = wrapper.querySelector('.event-loss');
    if (!oversControl.value.trim() && !scoreControl.value.trim() && !lossControl.value.trim() &&
        (!wicketsControl.value.trim() || wicketsControl.value.trim() === '0')) return;
    let rowOverBalls = null;
    let rowLossBalls = null;
    let rowWickets = null;
    let rowScore = null;

    const oversText = oversControl.value.trim();
    if (!oversText) {
      errors.push({ control: oversControl, message: `${label} interruption ${rowNo}: overs bowled is required.` });
    } else {
      try {
        rowOverBalls = oversToBalls(parseOvers(oversText, 'Overs bowled'));
        if (rowOverBalls > scheduledBalls) throw new Error('cannot exceed the scheduled innings length');
        if (rowOverBalls < previousOverBalls) throw new Error('must be in chronological order');
        previousOverBalls = rowOverBalls;
      } catch (error) {
        errors.push({ control: oversControl, message: `${label} interruption ${rowNo}: ${error.message}` });
        rowOverBalls = null;
      }
    }

    const wicketsText = wicketsControl.value.trim();
    if (wicketsText === '') {
      errors.push({ control: wicketsControl, message: `${label} interruption ${rowNo}: wickets down is required (enter 0 if none).` });
    } else {
      rowWickets = Number(wicketsText);
      if (!Number.isInteger(rowWickets) || rowWickets < previousWickets || rowWickets > 10) {
        errors.push({ control: wicketsControl, message: `${label} interruption ${rowNo}: enter a whole number from ${previousWickets} to 10; wickets cannot decrease.` });
        rowWickets = null;
      } else {
        previousWickets = rowWickets;
      }
    }

    const scoreText = scoreControl.value.trim();
    if (scoreText !== '') {
      rowScore = Number(scoreText);
      if (!Number.isInteger(rowScore) || rowScore < previousScore || rowScore < 0 || rowScore > 999) {
        errors.push({ control: scoreControl, message: `${label} interruption ${rowNo}: runs must be a whole number from ${previousScore} to 999.` });
        rowScore = null;
      } else if (firstRuns != null && rowScore > firstRuns) {
        errors.push({ control: scoreControl, message: `${label} interruption ${rowNo}: runs at stoppage cannot exceed the final first-innings total (${firstRuns}).` });
        rowScore = null;
      } else {
        previousScore = rowScore;
      }
    }

    const lossText = lossControl.value.trim();
    if (!lossText) {
      if (label === 'Second innings' && index === lastActiveIndex && rowOverBalls != null && rowWickets != null) {
        // Until the umpire knows the overs lost, treat the stoppage as
        // provisional: calculate the live par position with zero loss.
        rowLossBalls = 0;
      } else {
        errors.push({ control: lossControl, message: `${label} interruption ${rowNo}: overs lost is required (leave blank only for the latest second-innings stoppage).` });
      }
    } else if (rowOverBalls != null) {
      const availableBalls = scheduledBalls - rowOverBalls - previousLossBalls;
      try {
        if (/^a$/i.test(lossText)) {
          rowLossBalls = Math.max(0, availableBalls);
        } else {
          rowLossBalls = oversToBalls(parseOvers(lossText, 'Overs lost'));
        }
        if (rowLossBalls < 0 || rowLossBalls > availableBalls) {
          throw new Error('cannot exceed the overs still available at this stoppage');
        }
        previousLossBalls += rowLossBalls;
      } catch (error) {
        errors.push({ control: lossControl, message: `${label} interruption ${rowNo}: ${error.message}` });
        rowLossBalls = null;
      }
    }
  });

  return errors;
}

function validateFormControls() {
  const errors = [];
  const add = (id, message) => errors.push({ control: $(id), message });
  const type = $('matchType').value;
  const hasType = !!type;
  if (!hasType) add('matchType', 'Select a match type before calculating.');

  let firstOvers = null;
  if (hasType) {
    const text = $('firstOvers').value.trim();
    const value = text === '' ? NaN : Number(text);
    if (!Number.isInteger(value) || value < 1 || value > 100) add('firstOvers', 'Enter scheduled overs as a whole number from 1 to 100.');
    else firstOvers = value;
  }

  const runsText = $('firstRuns').value.trim();
  const firstRuns = runsText === '' ? NaN : Number(runsText);
  if (!Number.isInteger(firstRuns) || firstRuns < 0 || firstRuns > 999) {
    add('firstRuns', 'Enter the first-innings total as a whole number from 0 to 999.');
  }

  if (hasType) {
    const minimumText = $('minOversPerSide').value.trim();
    const minimum = minimumText === '' ? NaN : Number(minimumText);
    if (!Number.isInteger(minimum) || minimum < 1 || minimum > 99) {
      add('minOversPerSide', 'Enter a minimum of 1 to 99 whole overs per side.');
    } else if (firstOvers != null && minimum > firstOvers) {
      add('minOversPerSide', 'Minimum overs cannot exceed the scheduled first-innings overs.');
    }
  }

  const penaltyText = $('penaltyRuns').value.trim();
  if (penaltyText !== '') {
    const penalty = Number(penaltyText);
    if (!Number.isInteger(penalty) || penalty < 0 || penalty > 999) {
      add('penaltyRuns', 'Penalty runs must be a whole number from 0 to 999.');
    }
  }
  const allocation = firstInningsAllocationPreview();
  let secondOvers = null;
  const secondOversText = $('secondOvers').value.trim();
  if (!secondOversText) {
    add('secondOvers', 'Enter the actual second-innings overs allocated.');
  } else {
    try {
      secondOvers = parseOvers(secondOversText, 'Second-innings overs allocated');
      if (secondOvers <= 0 || secondOvers > 100) throw new Error('must be greater than 0 and no more than 100 overs');
    } catch (error) {
      add('secondOvers', error.message);
      secondOvers = null;
    }
  }

  if (firstOvers != null) {
    errors.push(...validateEventRows('firstEvents', firstOvers, 'First innings', Number.isFinite(firstRuns) ? firstRuns : null));
  }
  if (secondOvers != null) {
    errors.push(...validateEventRows('secondEvents', secondOvers, 'Second innings'));
  }
  return errors;
}

function applyValidationErrors(errors) {
  clearControlErrors();
  errors.forEach(({ control, message }) => setControlError(control, message));
}

function collectInput() {
  if (!$('matchType').value) throw new Error('Select a match type before calculating.');
  const firstOvers = Number($('firstOvers').value);
  const firstRuns = Number($('firstRuns').value);
  const firstRows = readEventRows('firstEvents');
  const secondRows = readEventRows('secondEvents');
  const firstEvents = prepareEvents(firstRows, firstOvers, 'First innings');
  const allocation = firstInningsAllocationPreview();
  if (!allocation.valid) throw new Error(allocation.message);
  const secondOversNotation = $('secondOvers').value.trim();
  const secondOvers = parseOvers(secondOversNotation, 'Second-innings overs allocated');
  const secondRowsForCalculation = secondRows.map((row, index) =>
    index === secondRows.length - 1 && !row.oversLost ? { ...row, oversLost: '0' } : row
  );
  const secondEvents = prepareEvents(secondRowsForCalculation, secondOvers, 'Second innings');
  const minOversPerSide = Number($('minOversPerSide').value);
  return {
    matchName: $('matchName').value.trim(),
    capturerFullName: $('reportCapturerFullName').value.trim(),
    capturedBy: $('reportCapturerFullName').value.trim(),
    matchType: $('matchType').value,
    matchTypeLabel: currentMatchTypeLabel(),
    minOversPerSide,
    autoSecondOvers: !secondOversManuallyEdited,
    firstOvers,
    firstRuns,
    secondOvers,
    secondOversNotation,
    penaltyRuns: Number($('penaltyRuns').value || 0),
    firstEvents,
    secondEvents,
    firstEventRows: firstRows,
    secondEventRows: secondRows
  };
}

function calculateAndDisplay({ scroll = false } = {}) {
  const errors = validateFormControls();
  applyValidationErrors(errors);
  if (errors.length) {
    clearOutput();
    const firstError = errors[0].message;
    return false;
  }
  try {
    const input = collectInput();
    const result = calculateMatch(input);
    displayResult(input, result, { scroll, resetReport: false });
    return true;
  } catch (error) {
    clearOutput();
    return false;
  }
}

function handleCoreInputChange() {
  if (suspendAutoCalculation || !validationStarted) return;
  calculateAndDisplay({ scroll: false });
}
function prettyOvers(decimal) {
  const balls = Math.max(0, Math.round(decimal * 6));
  return ballsToOvers(balls);
}

function displayResult(input, result, { scroll = true, resetReport = false } = {}) {
  currentInput = input;
  currentResult = result;
  $('exportScenario').disabled = false;
  if (!$('exportFilename').value.trim()) $('exportFilename').value = safeFilename(input.matchName || 'dls-match');
  $('results').classList.remove('hidden');
  $('resultTitle').textContent = input.matchName || (result.noResult ? 'No result' : 'Revised target');
  $('resultSub').textContent = `${input.matchTypeLabel} · First innings: ${input.firstOvers} overs / ${input.firstRuns} runs · chasing allocation: ${formatOvers(input.secondOvers)} overs`;
  const matchOutcome = $('matchOutcome');
  $('matchOutcomeText').textContent = '';
  // A successful calculation always has a revised target to display, even
  // when no second-innings interruption has occurred yet.
  matchOutcome.classList.remove('hidden');
  const liveOutcome = describeInterruptionOutcome({
    result,
    secondEvents: input.secondEvents,
    chasingTeam: $('reportSecondTeam')?.value.trim() || 'Team 2',
    defendingTeam: $('reportFirstTeam')?.value.trim() || 'Team 1'
  });
  const firstInningsAllRemainingLost = input.firstEvents?.some(event => event.allRemainingLost) || false;
  const latestSecondEvent = input.secondEvents?.[input.secondEvents.length - 1];
  const latestWickets = Number(latestSecondEvent?.wickets);
  const stoppagePar = latestWickets >= 10
    ? result.target - 1
    : result.ballRows?.[0]?.par?.[latestWickets];
  const hasStoppagePar = !!liveOutcome && Number.isFinite(Number(stoppagePar));
  const isMatchResult = !!liveOutcome && (liveOutcome.includes(' won by ') || liveOutcome === 'Match Tied');
  const currentPositionEligible = canDisplayCurrentDlsPosition({
    secondEvents: input.secondEvents,
    minOversPerSide: input.minOversPerSide
  });
  const showLiveOutcome = !!liveOutcome && (currentPositionEligible || isMatchResult || input.secondEvents?.length > 0);
  // Keep the revised innings target visible after a numeric overs-lost entry.
  // The live par score is a separate match-position indicator, not a replacement
  // for the revised target. Only a completed result uses the stoppage par as
  // the headline figure; a No Result keeps its provisional-target treatment.
  const showStoppageParAsHeadline = hasStoppagePar && isMatchResult;
  $('summaryTargetNumber').textContent = (showStoppageParAsHeadline ? Number(stoppagePar) : result.target).toLocaleString('en-ZA');
  if (showLiveOutcome) {
    $('matchOutcomeText').textContent = hasStoppagePar && !isMatchResult && !result.noResult
      ? `CURRENT DLS POSITION: ${liveOutcome}`
      : liveOutcome;
    matchOutcome.classList.remove('hidden');
  } else if (firstInningsAllRemainingLost) {
    $('matchOutcomeText').textContent = `Team 2's innings is allocated ${result.finalSecondOvers} overs following the first-innings abandonment.`;
    matchOutcome.classList.remove('hidden');
  }
  const targetLabel = matchOutcome.querySelector('.target-label');
  const targetCaption = matchOutcome.querySelector('.target-caption');
  if (isMatchResult) $('resultTitle').textContent = liveOutcome === 'Match Tied' ? 'Match tied' : 'Match result';
  targetLabel.textContent = result.noResult
    ? 'PROVISIONAL DLS TARGET · NO RESULT'
    : isMatchResult
      ? 'MATCH RESULT'
      : hasStoppagePar || firstInningsAllRemainingLost
        ? 'REVISED TARGET'
        : 'SECOND INNINGS TARGET';
  targetCaption.textContent = showStoppageParAsHeadline
    ? 'Par score'
    : hasStoppagePar && !result.noResult
      ? `${result.finalSecondOvers} overs allocated`
      : hasStoppagePar
        ? 'Par score'
        : firstInningsAllRemainingLost
          ? `${result.finalSecondOvers} overs allocated`
          : 'Runs to win';
  const outcome = $('minimumOversOutcome');
  outcome.classList.toggle('hidden', !result.noResult);
  if (result.noResult) {
    outcome.textContent = `NO RESULT: ${result.noResultReason}`;
  }
  if (resetReport) {
    $('secondFinalRuns').value = '';
    $('secondFinalWickets').value = '';
    $('secondFinalOvers').value = '';
  }
  updateReportAvailability();
  $('calculatedSecondOvers').textContent = result.finalSecondOvers;
  const furtherRunsBox = $('furtherRunsBox');
  const latestSecondInterruption = input.secondEvents?.[input.secondEvents.length - 1];
  const furtherOvers = result.ballRows?.[0]?.oversRemaining;
  const furtherRuns = latestSecondInterruption
    ? Math.max(0, Number(result.target) - Number(latestSecondInterruption.scoreAtEvent))
    : null;
  const hasFurtherPlay = hasFurtherRunsRequired({ secondEvent: latestSecondInterruption, furtherOvers, furtherRuns });
  furtherRunsBox.classList.toggle('hidden', !hasFurtherPlay);
  $('furtherRunsValue').textContent = hasFurtherPlay ? String(furtherRuns) : '—';
  $('furtherRunsOvers').textContent = hasFurtherPlay ? `In ${furtherOvers} overs` : 'In — overs';
  renderTable(activeTable);
  if (scroll) $('results').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderTable(type) {
  if (!currentResult) return;
  activeTable = type;
  document.querySelectorAll('.tab').forEach(tab => {
    const active = tab.dataset.table === type;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  });
  const rows = type === 'overs' ? currentResult.overRows : currentResult.ballRows;
  $('tableMeta').textContent = `${rows.length} ${type === 'overs' ? 'over' : 'ball'} positions · overs bowled ${rows[0]?.oversBowled ?? '—'} to ${rows.at(-1)?.oversBowled ?? '—'} · par score for 0–9 wickets`;
  const table = $('parTable');
  const thead = table.querySelector('thead');
  const tbody = table.querySelector('tbody');
  thead.replaceChildren();
  tbody.replaceChildren();
  const headRow = document.createElement('tr');
  for (const label of [type === 'overs' ? 'OVERS BOWLED' : 'OVERS / BALLS BOWLED', 'OVERS REMAINING', ...Array.from({ length: 10 }, (_, i) => `${i} WKTS`)]) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = label;
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  const fragment = document.createDocumentFragment();
  for (const row of rows) {
    const tr = document.createElement('tr');
    const values = [row.oversBowled, row.oversRemaining, ...row.par];
    for (const value of values) {
      const td = document.createElement('td');
      td.textContent = value == null ? '--' : String(value);
      tr.appendChild(td);
    }
    fragment.appendChild(tr);
  }
  tbody.appendChild(fragment);
  $('exportCsv').dataset.table = type;
}

document.querySelectorAll('.tab').forEach(tab => tab.addEventListener('click', () => renderTable(tab.dataset.table)));
$('matchForm').addEventListener('submit', event => event.preventDefault());
function clearOutput() {
  currentInput = null;
  currentResult = null;
  $('createOverByOverReport')?.setAttribute('disabled', '');
  $('createBallByBallReport')?.setAttribute('disabled', '');
  $('exportScenario').disabled = true;
  $('calculatedSecondOvers').textContent = '—';
  $('furtherRunsBox')?.classList.add('hidden');
  $('furtherRunsValue').textContent = '—';
  $('furtherRunsOvers').textContent = 'In — overs';
  $('results').classList.add('hidden');
  $('saveMessage').textContent = '';
  updateReportAvailability();
}
$('resetButton').addEventListener('click', () => {
  suspendAutoCalculation = true;
  validationStarted = false;
  $('matchName').value = '';
  $('exportFilename').value = '';
  $('reportCapturerFullName').value = '';
  $('matchType').value = '';
  previousMatchType = '';
  $('firstOvers').value = '';
  $('firstOvers').disabled = true;
  $('firstRuns').value = '';
  $('minOversPerSide').value = '';
  $('minOversPerSide').readOnly = true;
  $('minOversPerSide').disabled = true;
  $('minimumOversHelp').textContent = 'ODI defaults to 20; T20 defaults to 5.';
  $('autoSecondOvers').checked = true;
  secondOversManuallyEdited = false;
  $('secondOvers').value = '';
  $('secondOvers').disabled = true;
  $('penaltyRuns').value = '0';
  $('calculatedSecondOvers').textContent = '—';
  ['secondFinalRuns','secondFinalWickets','secondFinalOvers','reportCompetition','reportFirstTeam','reportSecondTeam','reportVenue'].forEach(id => { if ($(id)) $(id).value = ''; });
  if ($('reportDate')) $('reportDate').value = new Date().toLocaleDateString('en-CA');
  $('firstEvents').replaceChildren();
  $('secondEvents').replaceChildren();
  addEventRow('firstEvents');
  addEventRow('secondEvents');
  updateEmptyMessages();
  clearOutput();
  clearControlErrors();
// Legacy local-match archive is intentionally dormant while file-based match exchange is evaluated.
  syncSecondOversFromFirst();
  suspendAutoCalculation = false;
  $('matchType').focus();
});
function downloadBlob(filename, content, mime) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function safeFilename(value) {
  return (value || 'dls-match').normalize('NFKD').replace(/[^a-zA-Z0-9-_]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'dls-match';
}
function scenarioDocument() {
  if (!currentInput || !currentResult) throw new Error('Calculate a match first.');
  return { app: 'Electronic Cricket Toolkit', appVersion: `${RELEASE.version} · ${RELEASE.build}`, exportedAt: new Date().toISOString(), input: currentInput, resultSummary: { target: currentResult.target, lambda: currentResult.lambda, adjustmentFactor: currentResult.adjustmentFactor, noResult: currentResult.noResult } };
}
function getReportReadiness() {
  return evaluateReportReadiness({
    result: currentResult,
    finalRunsRaw: $('secondFinalRuns').value,
    wicketsRaw: $('secondFinalWickets').value,
    oversRaw: $('secondFinalOvers').value,
    secondEvents: currentInput?.secondEvents || [],
    firstEvents: currentInput?.firstEvents || [],
    minOversPerSide: currentInput?.minOversPerSide ?? currentResult?.minOversPerSide
  });
}

function updateReportAvailability() {
  const button = $('createMatchReport');
  const testReportButton = $('createTestReport');
  const shareButton = $('shareMatchReport');
  if (!button) return;
  // The report prompts collect the final score and remaining details.
  // A successful match calculation is therefore sufficient to make the report ready.
  button.disabled = !currentResult;
  if (testReportButton) testReportButton.disabled = !currentResult;
  const overReportButton = $('createOverByOverReport');
  const ballReportButton = $('createBallByBallReport');
  if (overReportButton) overReportButton.disabled = !currentResult;
  if (ballReportButton) ballReportButton.disabled = !currentResult;
  if (shareButton) shareButton.disabled = !currentResult;
  const tag = $('reportGateTag');
  const status = $('reportAvailability');
  if (!currentResult) {
    tag.textContent = 'Calculate a match first';
    status.textContent = 'Calculate a match to enable the report.';
    return;
  }
  tag.textContent = 'Report ready';
  status.textContent = 'Final score and match details will be requested when you generate the report.';
}

$('secondFinalRuns').addEventListener('input', updateReportAvailability);
$('secondFinalWickets').addEventListener('input', updateReportAvailability);
$('secondFinalOvers').addEventListener('input', updateReportAvailability);

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
}
function reportEventRows(events) {
  if (!events.length) return '<tr><td colspan="5">No interruptions recorded.</td></tr>';
  return events.map((e, i) => `<tr><td>${i + 1}</td><td>${escapeHtml(ballsToOvers(oversToBalls(e.oversBowled)))}</td><td>${e.scoreAtEvent == null ? '—' : e.scoreAtEvent}</td><td>${e.wickets}</td><td>${escapeHtml(ballsToOvers(oversToBalls(e.oversLost)))}</td></tr>`).join('');
}
function createReportHtml() {
  if (!currentInput || !currentResult) throw new Error('Calculate a match first.');
  const readiness = getReportReadiness();
  if (!readiness.eligible) throw new Error(readiness.message);

  const finalRuns = readiness.finalRuns;
  const wicketsLost = readiness.wicketsLost;
  const finalOvers = readiness.finalOvers == null ? '' : formatOvers(readiness.finalOvers);
  const competition = $('reportCompetition').value.trim() || '—';
  const team1 = $('reportFirstTeam').value.trim() || 'Team batting first';
  const team2 = $('reportSecondTeam').value.trim() || 'Team batting second';
  const venue = $('reportVenue').value.trim() || '—';
  const dateValue = $('reportDate').value;
  const matchDate = dateValue
    ? new Date(`${dateValue}T12:00:00`).toLocaleDateString('en-ZA', { day:'numeric', month:'short', year:'numeric' })
    : new Date().toLocaleDateString('en-ZA', { day:'numeric', month:'short', year:'numeric' });
  const capturedBy = $('reportCapturerFullName').value.trim();
  const reportTargetArgs = { result: currentResult, finalRuns, wicketsLost, secondEvents: currentInput.secondEvents || [], finalOvers: readiness.finalOvers };
  const reportTarget = getReportTarget(reportTargetArgs);
  const reportTargetOvers = formatOvers(getReportTargetOvers(reportTargetArgs));
  const resultText = describeReportOutcome({ result: currentResult, finalRuns, wicketsLost, chasingTeam: team2, defendingTeam: team1, secondEvents: currentInput.secondEvents || [], finalOvers: readiness.finalOvers, reportOutcome: readiness.reportOutcome });
  const matchTitle = currentInput.matchName || `${team1} vs ${team2}`;
  const firstEvents = Array.isArray(currentInput.firstEvents) ? currentInput.firstEvents : [];
  const secondEvents = Array.isArray(currentInput.secondEvents) ? currentInput.secondEvents : [];
  const firstTable = firstEvents.length ? `
    <div class="event-block">
      <div class="event-heading">First-innings interruption record</div>
      <table><thead><tr><th>#</th><th>Overs</th><th>Score</th><th>Wickets</th><th>Overs lost</th></tr></thead><tbody>${reportEventRows(firstEvents)}</tbody></table>
    </div>` : '';
  const secondTable = secondEvents.length ? `
    <div class="event-block">
      <div class="event-heading">Second-innings interruption record</div>
      <table><thead><tr><th>#</th><th>Overs</th><th>Score</th><th>Wickets</th><th>Overs lost</th></tr></thead><tbody>${reportEventRows(secondEvents)}</tbody></table>
    </div>` : '';
  const penaltyRuns = Number(currentInput.penaltyRuns || 0);
  const firstOvers = formatOvers(currentInput.firstOvers);
  const secondStartOvers = formatOvers(currentInput.secondOvers);
  const firstAvailable = prettyOvers(currentResult.firstRemainingOvers);
  const revisedOvers = formatOvers(currentResult.finalSecondOvers);

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DLS Match Report - ${escapeHtml(matchTitle)}</title><style>
    *{box-sizing:border-box}
    @page{size:A4 portrait;margin:12mm}
    html,body{margin:0;padding:0;background:#fff;color:#1c2735}
    body{font:10.5pt/1.38 Arial,Helvetica,sans-serif}
    .page{width:100%;max-width:186mm;margin:0 auto;padding:0}
    .top{padding:0 0 4mm;margin:0 0 4mm;border-bottom:2px solid #17395f}
    .eyebrow{font-size:8pt;letter-spacing:.14em;color:#38649a;font-weight:700;text-transform:uppercase}
    h1{font-size:21pt;line-height:1.12;margin:1.5mm 0 2mm;color:#132b49;font-weight:700}
    .sub{font-size:9.5pt;color:#53657b}
    .match-facts{display:flex;flex-wrap:wrap;gap:1.5mm 7mm;padding:0 0 3mm;margin:0 0 3mm;border-bottom:1px solid #d9e0e8;font-size:9pt}
    .match-facts span{white-space:nowrap}
    .match-facts strong{color:#253c59}
    .innings{margin:0 0 4mm}
    .innings h2{font-size:12pt;line-height:1.2;color:#17395f;margin:0 0 2mm;padding:0 0 1.5mm;border-bottom:1px solid #cbd5e1}
    .narrative{margin:0 0 1.8mm}
    .narrative strong{color:#172b45}
    .detail-line{margin:0;color:#53657b;font-size:9pt}
    .detail-line strong{color:#334a66;font-weight:700}
    .event-block{margin:2.5mm 0 0}
    .event-heading{font-size:8pt;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:#5b6c80;margin:0 0 1mm}
    table{width:100%;border-collapse:collapse;font-size:8.5pt;margin:0}
    th,td{padding:1.2mm 2mm;text-align:left;border-bottom:1px solid #dce3eb}
    th{background:#f1f4f7;color:#43546a;font-size:7.5pt;font-weight:700;text-transform:uppercase;letter-spacing:.04em}
    td:first-child,th:first-child{width:8mm;text-align:center}
    td:nth-child(n+3),th:nth-child(n+3){text-align:center}
    .target-result{margin:3mm 0 0;padding:3mm 0;border-top:2px solid #17395f;border-bottom:1px solid #cbd5e1}
    .target-label{font-size:8pt;text-transform:uppercase;letter-spacing:.1em;font-weight:700;color:#536b89}
    .target-value{font-size:21pt;line-height:1.1;font-weight:700;color:#132b49;margin:1mm 0}
    .target-note{font-size:9pt;color:#53657b}
    .result{margin:3mm 0 0;font-size:12pt;font-weight:700;color:#17395f}
    .result-label{display:block;margin-bottom:1mm;font-size:8pt;letter-spacing:.1em;text-transform:uppercase;color:#65758a}
    .foot{margin:5mm 0 0;padding:2.5mm 0 0;border-top:1px solid #d9e0e8;font-size:7.5pt;line-height:1.35;color:#788596}
    .captured{font-size:8pt;color:#53657b;margin-top:1.5mm}
    @media screen{body{background:#e9edf2;padding:12mm 0}.page{background:#fff;min-height:273mm;padding:12mm;box-shadow:0 2mm 8mm #17263d18}}
    @media print{body{background:#fff}.page{max-width:none;min-height:0;padding:0}.innings,.target-result,.result,.event-block{break-inside:avoid} .foot{margin-top:4mm}}
  </style></head><body><main class="page">
    <header class="top">
      <div class="eyebrow">DLS 6.0 · Match report</div>
      <h1>${escapeHtml(matchTitle)}</h1>
      <div class="sub">${escapeHtml(competition)} &nbsp;·&nbsp; ${escapeHtml(venue)} &nbsp;·&nbsp; ${escapeHtml(matchDate)}</div>
    </header>
    <div class="match-facts">
      <span><strong>Format:</strong> ${escapeHtml(currentInput.matchTypeLabel.replace(/;\s*minimum\s+\d+\s+overs\/side/gi, ''))}; minimum ${currentInput.minOversPerSide} overs per side</span>
    </div>

    <section class="innings">
      <h2>First innings — ${escapeHtml(team1)}</h2>
      <p class="narrative"><strong>${escapeHtml(team1)}</strong> ${currentInput.firstRuns} from ${escapeHtml(firstAvailable)} overs.</p>
      ${firstTable}
      <p class="detail-line"><strong>1st Innings Available Overs:</strong> ${escapeHtml(firstAvailable)} overs</p>
    </section>

    <section class="innings">
      <h2>Second innings — ${escapeHtml(team2)}</h2>
      <p class="narrative"><strong>${escapeHtml(team2)}</strong> ${finalRuns}${wicketsLost == null ? '' : `/${wicketsLost}`} from ${escapeHtml(finalOvers || revisedOvers)} overs.</p>
      ${secondTable}
      <p class="detail-line"><strong>2nd Innings Available Overs:</strong> ${escapeHtml(revisedOvers)} overs</p>
      <p class="detail-line">Penalty runs to ${escapeHtml(team1)} while ${escapeHtml(team2)} batted: <strong>${penaltyRuns}</strong></p>
    </section>

    <section class="target-result">
      <div class="target-label">Revised DLS target</div>
      <div class="target-value">${reportTarget} runs</div>
      <div class="target-note">Penalty runs, if any, are included in the target.</div><div class="target-note">In ${escapeHtml(reportTargetOvers)} overs.</div>
    </section>
    <div class="result"><span class="result-label">Result</span>${escapeHtml(resultText)}</div>
    <footer class="foot">
      Generated locally by the Electronic Cricket Toolkit. This is a user-generated calculation summary, not an ICC-issued or certified match report. Verify official match decisions against the authorised DLS application and applicable playing conditions.
      ${capturedBy ? `<div class="captured">Report prepared by: ${escapeHtml(capturedBy)}</div>` : ''}
    </footer>
  </main></body></html>`;
}
function createReportPdfBlob() {
  if (!currentInput || !currentResult) throw new Error('Calculate a match first.');
  const ready = getReportReadiness();
  if (!ready.eligible) throw new Error(ready.message);

  const safe = value => String(value ?? '').normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '').replace(/[–—]/g, '-')
    .replace(/[’‘]/g, "'").replace(/[“”]/g, '"')
    .replace(/[^\x20-\x7E]/g, '');
  const esc = value => safe(value).replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const team1 = $('reportFirstTeam').value.trim() || 'Team batting first';
  const team2 = $('reportSecondTeam').value.trim() || 'Team batting second';
  const competition = $('reportCompetition').value.trim();
  const venue = $('reportVenue').value.trim();
  const dateValue = $('reportDate').value;
  const matchDate = dateValue
    ? new Date(dateValue + 'T12:00:00').toLocaleDateString('en-ZA', { day:'numeric', month:'long', year:'numeric' })
    : new Date().toLocaleDateString('en-ZA', { day:'numeric', month:'long', year:'numeric' });
  const title = currentInput.matchName || (team1 + ' vs ' + team2);
  const secondOvers = formatOvers(currentResult.finalSecondOvers);
  const finalOvers = ready.finalOvers == null ? secondOvers : formatOvers(ready.finalOvers);
  const penaltyRuns = Number(currentInput.penaltyRuns || 0);
  const resultText = describeReportOutcome({
    result: currentResult, finalRuns: ready.finalRuns, wicketsLost: ready.wicketsLost,
    chasingTeam: team2, defendingTeam: team1, secondEvents: currentInput.secondEvents || [],
    finalOvers: ready.finalOvers, reportOutcome: ready.reportOutcome
  });
  const firstEvents = Array.isArray(currentInput.firstEvents) ? currentInput.firstEvents : [];
  const secondEvents = Array.isArray(currentInput.secondEvents) ? currentInput.secondEvents : [];

  const compactSingleInterruption = firstEvents.length + secondEvents.length <= 1;
  const W = 595.28, H = 841.89, L = 48, R = 547, CONTENT_BOTTOM = 735;
  const pages = [];
  let commands = [], y = 0, pageNo = 1;
  const navy = '0.10 0.20 0.32', ink = '0.13 0.17 0.22';
  const muted = '0.38 0.43 0.49', pale = '0.94 0.96 0.98';
  const accent = '0.90 0.43 0.12', white = '1 1 1';
  const text = (value, x, top, size=10, font='F1', color=ink) => {
    commands.push('BT /'+font+' '+size+' Tf '+color+' rg 1 0 0 1 '+x.toFixed(2)+' '+(H-top-size).toFixed(2)+' Tm ('+esc(value)+') Tj ET');
  };
  const centeredText = (value, centerX, top, size=10, font='F1', color=ink) => {
    const str = safe(value);
    const widthFactor = ch => 'ilI.,:;!|'.includes(ch) ? 0.22 : 'MW@%'.includes(ch) ? 0.85 : 'frt()[]'.includes(ch) ? 0.32 : 0.52;
    const width = [...str].reduce((sum,ch)=>sum+widthFactor(ch),0)*size;
    text(value, centerX-width/2, top, size, font, color);
  };
  const rect = (x, top, width, height, color) => {
    commands.push(color+' rg '+x+' '+(H-top-height).toFixed(2)+' '+width+' '+height+' re f');
  };
  const rule = (x1, top, x2, color='0.82 0.85 0.88', thickness=0.7) => {
    commands.push(color+' RG '+thickness+' w '+x1+' '+(H-top).toFixed(2)+' m '+x2+' '+(H-top).toFixed(2)+' l S');
  };
  const wrap = (value, maxChars) => {
    const words = safe(value).split(/\s+/);
    const out = []; let line = '';
    for (const word of words) {
      const next = line ? line+' '+word : word;
      if (next.length > maxChars && line) { out.push(line); line = word; }
      else line = next;
    }
    if (line) out.push(line);
    return out.length ? out : [''];
  };
  const footer = () => {
    rule(L, 773, R, '0.76 0.80 0.84', 0.8);
    text('ELECTRONIC CRICKET TOOLKIT  |  DLS 6.0 MATCH REPORT', L, 783, 7.5, 'F2', muted);
    text('Generated locally. User-generated calculation summary; not an ICC-issued or certified report.', L, 797, 7.2, 'F1', muted);
    text('Verify official decisions against the authorised DLS application and applicable playing conditions.', L, 808, 7.2, 'F1', muted);
    text('Page '+pageNo, 510, 783, 7.5, 'F1', muted);
  };
  const finishPage = () => { footer(); pages.push(commands.join('\n')); pageNo++; commands = []; };
  const newPage = () => { if (commands.length) finishPage(); y = 52; };
  const ensure = height => { if (y + height > CONTENT_BOTTOM) newPage(); };
  const section = label => {
    ensure(compactSingleInterruption ? 29 : 34); y += compactSingleInterruption ? 5 : 8; rect(L, y, 4, 18, accent);
    text(label.toUpperCase(), L+13, y+2, 10, 'F2', navy);
    y += compactSingleInterruption ? 23 : 29;
  };
  const paragraph = (value, opts={}) => {
    const size = opts.size || 10, leading = opts.leading || 15;
    const lines = wrap(value, opts.maxChars || 88);
    ensure(lines.length * leading + (opts.gap || 0));
    for (const line of lines) { text(line, L+(opts.indent||0), y, size, opts.font||'F1', opts.color||ink); y += leading; }
    y += opts.gap || 0;
  };
  const scoreCard = (label, score, detail, extra) => {
    const cardHeight = compactSingleInterruption ? 66 : 75;
    ensure(cardHeight + (compactSingleInterruption ? 10 : 19));
    rect(L, y, R-L, cardHeight, pale);
    rect(L, y, 4, cardHeight, navy);
    text(label.toUpperCase(), L+16, y+(compactSingleInterruption?8:10), 8, 'F2', muted);
    text(score, L+16, y+(compactSingleInterruption?21:25), 17, 'F2', navy);
    text(detail, L+16, y+(compactSingleInterruption?45:51), 9, 'F1', ink);
    if (extra) text(extra, 360, y+(compactSingleInterruption?45:51), 8.5, 'F1', muted);
    y += compactSingleInterruption ? 76 : 88;
  };
  const eventTable = (label, events) => {
    if (!events.length) return;
    ensure(84);
    section(label);
    const cols = [L+10, L+75, L+175, L+270, L+380];
    const drawTableHeader = () => {
      rect(L, y, R-L, 22, navy);
      text('No.', cols[0], y+6, 8, 'F2', white);
      text('Overs', cols[1], y+6, 8, 'F2', white);
      text('Score', cols[2], y+6, 8, 'F2', white);
      text('Wickets', cols[3], y+6, 8, 'F2', white);
      text('Overs lost', cols[4], y+6, 8, 'F2', white);
      y += 22;
    };
    drawTableHeader();
    events.forEach((event, index) => {
      const pageBeforeRow = pageNo;
      ensure(25);
      if (pageNo !== pageBeforeRow) drawTableHeader();
      if (index % 2 === 0) rect(L, y, R-L, 25, '0.96 0.97 0.98');
      const values = [
        String(index+1),
        String(ballsToOvers(oversToBalls(event.oversBowled))),
        String(event.scoreAtEvent == null ? '-' : event.scoreAtEvent),
        String(event.wickets),
        String(ballsToOvers(oversToBalls(event.oversLost)))
      ];
      values.forEach((value, i) => text(value, cols[i], y+7, 9, 'F1', ink));
      rule(L, y+25, R, '0.87 0.89 0.91', 0.4);
      y += 25;
    });
    y += compactSingleInterruption ? 5 : 10;
  };

  // Header and match identification
  rect(0, 0, W, 9, navy);
  text('ELECTRONIC CRICKET TOOLKIT', L, 31, 8, 'F2', muted);
  text('DLS 6.0 - MATCH REPORT', L, 46, 22, 'F2', navy);
  const titleLines = wrap(title, 70);
  let titleY = 80;
  titleLines.forEach(line => { text(line, L, titleY, 13, 'F1', ink); titleY += 18; });
  y = titleY + 8;
  const meta = [competition, venue, matchDate].filter(Boolean).join('  |  ');
  paragraph(meta, { size:9, color:muted, leading:13, gap:compactSingleInterruption?2:5 });
  paragraph('Format: '+currentInput.matchTypeLabel.replace(/;\s*minimum\s+\d+\s+overs\/side/gi, '')+'; minimum '+currentInput.minOversPerSide+' overs per side.', {size:9, leading:13, gap:compactSingleInterruption?4:9});

  section('First innings - '+team1);
  scoreCard('First innings score', currentInput.firstRuns+' runs', 'Overs faced: '+prettyOvers(currentResult.firstRemainingOvers), 'Overs available at start: '+formatOvers(currentInput.firstOvers));

  section('Second innings - '+team2);
  scoreCard('Second innings score', ready.finalRuns+(ready.wicketsLost==null?'':'/'+ready.wicketsLost), 'Overs faced: '+(finalOvers||secondOvers), 'Overs available at start: '+formatOvers(currentInput.secondOvers));
  paragraph('Penalty runs awarded to '+team1+' while '+team2+' batted: '+penaltyRuns, {size:9,color:muted,gap:compactSingleInterruption?2:4});

  eventTable('First-innings interruption record', firstEvents);
  eventTable('Second-innings interruption record', secondEvents);

  const targetHeight = compactSingleInterruption ? 76 : 88;
  ensure(compactSingleInterruption ? 102 : 120);
  const reportTargetArgs = {
    result: currentResult,
    finalRuns: ready.finalRuns,
    wicketsLost: ready.wicketsLost,
    secondEvents,
    finalOvers: ready.finalOvers
  };
  const reportTarget = getReportTarget(reportTargetArgs);
  const reportTargetOvers = formatOvers(getReportTargetOvers(reportTargetArgs));
  section('Revised DLS target');
  rect(L, y, R-L, targetHeight, '0.92 0.95 0.98');
  text('TARGET', L+16, y+(compactSingleInterruption?9:12), 8, 'F2', muted);
  text(String(reportTarget)+' RUNS', L+16, y+(compactSingleInterruption?21:27), 23, 'F2', navy);
  text('Penalty runs, if any, are included in the target.', L+205, y+(compactSingleInterruption?32:38), 8.5, 'F1', muted);
  text('In '+reportTargetOvers+' overs.', L+16, y+(compactSingleInterruption?53:61), 9, 'F1', muted);
  y += compactSingleInterruption ? 88 : 103;

  ensure(74);
  section('Result');
  const finalScoreText = team2+' Final Score: '+ready.finalRuns+(ready.wicketsLost == null ? '' : '/'+ready.wicketsLost);
  const formattedResultText = resultText
    .replace(team2+' Final Score:', '| '+team2+' Final Score:')
    .replace(finalScoreText, finalScoreText+' |');
  const resultLines = wrap(formattedResultText, 76);
  const resultHeight = Math.max(48, resultLines.length*17+20);
  rect(L, y, R-L, resultHeight, '0.96 0.97 0.98');
  resultLines.forEach((line, index) => text(line, L+15, y+13+index*17, 11, index===0?'F2':'F1', ink));
  y += resultHeight + 12;

  const preparedBy = $('reportCapturerFullName').value.trim();
  if (preparedBy) paragraph('Report prepared by: '+preparedBy, {size:8.5,color:muted,gap:3});

  // Finalise the DLS Match Report without embedding the separate ball-by-ball report.
  finishPage();

  const objs = [];
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  const pageRefs = [];
  pages.forEach((stream, index) => {
    const pageId = 5 + index*2, contentId = pageId+1;
    pageRefs.push(pageId+' 0 R');
    objs[pageId] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+W+' '+H+'] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents '+contentId+' 0 R >>';
    objs[contentId] = '<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream';
  });
  objs[2] = '<< /Type /Pages /Kids ['+pageRefs.join(' ')+'] /Count '+pages.length+' >>';
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let id=1; id<objs.length; id++) { offsets[id]=pdf.length; pdf += id+' 0 obj\n'+objs[id]+'\nendobj\n'; }
  const xref = pdf.length;
  pdf += 'xref\n0 '+objs.length+'\n0000000000 65535 f \n';
  for (let id=1; id<objs.length; id++) pdf += String(offsets[id]).padStart(10,'0')+' 00000 n \n';
  pdf += 'trailer\n<< /Size '+objs.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF';
  return new Blob([new TextEncoder().encode(pdf)], {type:'application/pdf'});
}
function createParScoreReportPdfBlob(tableType = activeTable) {
  if (!currentInput || !currentResult) throw new Error('Calculate a match first.');
  if (tableType !== 'overs' && tableType !== 'balls') throw new Error('Select a par-score table first.');
  const safe = value => String(value ?? '').normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '').replace(/[–—]/g, '-')
    .replace(/[’‘]/g, "'").replace(/[“”]/g, '"')
    .replace(/[^\x20-\x7E]/g, '');
  const esc = value => safe(value).replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const W=595.28,H=841.89,L=48,R=547,CONTENT_BOTTOM=744;
  const pages=[]; let commands=[], y=0, pageNo=1;
  const navy='0.10 0.20 0.32', ink='0.13 0.17 0.22', muted='0.38 0.43 0.49', accent='0.90 0.43 0.12', white='1 1 1';
  const text=(value,x,top,size=9,font='F1',color=ink)=>commands.push('BT /'+font+' '+size+' Tf '+color+' rg 1 0 0 1 '+x.toFixed(2)+' '+(H-top-size).toFixed(2)+' Tm ('+esc(value)+') Tj ET');
  const centeredText=(value,centerX,top,size=9,font='F1',color=ink)=>{
    const str=safe(value);
    const widthFactor=ch=>'ilI.,:;!|'.includes(ch)?0.22:'MW@%'.includes(ch)?0.85:'frt()[]'.includes(ch)?0.32:0.52;
    const width=[...str].reduce((sum,ch)=>sum+widthFactor(ch),0)*size;
    text(value,centerX-width/2,top,size,font,color);
  };
  const rect=(x,top,width,height,color)=>commands.push(color+' rg '+x+' '+(H-top-height).toFixed(2)+' '+width+' '+height+' re f');
  const rule=(x1,top,x2,color='0.87 0.89 0.91',thickness=0.4)=>commands.push(color+' RG '+thickness+' w '+x1+' '+(H-top).toFixed(2)+' m '+x2+' '+(H-top).toFixed(2)+' l S');
  const footer=()=>{rule(L,773,R,'0.76 0.80 0.84',0.8);text('ELECTRONIC CRICKET TOOLKIT  |  DLS 6.0 PAR SCORE REPORT',L,783,7.5,'F2',muted);text('Generated locally from the current DLS calculation. Verify official decisions against the authorised DLS application.',L,797,7,'F1',muted);text('Page '+pageNo,510,783,7.5,'F1',muted);};
  const finishPage=()=>{footer();pages.push(commands.join('\n'));pageNo++;commands=[];};
  const newPage=()=>{if(commands.length)finishPage();y=48;};
  const ensure=height=>{if(y+height>CONTENT_BOTTOM)newPage();};
  const title=currentInput.matchName || [currentInput.firstTeam,currentInput.secondTeam].filter(Boolean).join(' vs ') || 'Match par score report';
  const rawMatchDate=currentInput.reportDate || $('reportDate').value || '';
  const date=rawMatchDate ? new Date(rawMatchDate+'T12:00:00').toLocaleDateString('en-ZA',{day:'numeric',month:'long',year:'numeric'}) : '';
  const capturedBy=currentInput.capturedBy || $('reportCapturerFullName').value.trim();
  const drawTable=(label,rows,overMode)=>{
    newPage();
    rect(L,y,4,22,accent);text(label.toUpperCase(),L+13,y+2,11,'F2',navy);y+=31;
    text(safe(title),L,y,10,'F2',ink);y+=15;
    text('MATCH DATE: '+(date || 'Not supplied')+'    CAPTURED BY: '+(capturedBy || 'Not supplied'),L,y,7.5,'F1',muted);y+=15;
    text('PAR SCORE REFERENCES · '+rows.length+' POSITIONS · PAR FOR 0–9 WICKETS',L,y,7.5,'F1',muted);y+=16;
    const colX=[L+5,L+47,L+87,L+126,L+165,L+204,L+243,L+282,L+321,L+360,L+399,L+438];
    const headers=['OVERS','LEFT','0 WKTS','1 WKTS','2 WKTS','3 WKTS','4 WKTS','5 WKTS','6 WKTS','7 WKTS','8 WKTS','9 WKTS'];
    const drawHeader=()=>{rect(L,y,R-L,21,navy);headers.forEach((v,i)=>centeredText(v,colX[i]+19,y+6,6.5,'F2',white));y+=21;};
    drawHeader();
    rows.forEach((row,index)=>{
      const before=pageNo;ensure(19);if(pageNo!==before)drawHeader();
      if(index%2===0)rect(L,y,R-L,19,'0.96 0.97 0.98');
      const values=[row.oversBowled,row.oversRemaining,...(Array.isArray(row.par)?row.par:[])];
      values.slice(0,12).forEach((v,i)=>centeredText(v==null?'--':String(v),colX[i]+19,y+5.5,6.5,'F1',ink));
      rule(L,y+19,R);y+=19;
    });
  };
  const isOverByOver = tableType === 'overs';
  drawTable(
    isOverByOver ? 'Over-by-over par score report' : 'Ball-by-ball par score report',
    isOverByOver ? (currentResult.overRows||[]) : (currentResult.ballRows||[]),
    isOverByOver
  );
  finishPage();
  const objs=[];objs[1]='<< /Type /Catalog /Pages 2 0 R >>';
  objs[3]='<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objs[4]='<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  const refs=[];
  pages.forEach((stream,index)=>{const pageId=5+index*2,contentId=pageId+1;refs.push(pageId+' 0 R');objs[pageId]='<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+W+' '+H+'] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents '+contentId+' 0 R >>';objs[contentId]='<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream';});
  objs[2]='<< /Type /Pages /Kids ['+refs.join(' ')+'] /Count '+pages.length+' >>';
  let pdf='%PDF-1.4\n';const offsets=[0];for(let id=1;id<objs.length;id++){offsets[id]=pdf.length;pdf+=id+' 0 obj\n'+objs[id]+'\nendobj\n';}
  const xref=pdf.length;pdf+='xref\n0 '+objs.length+'\n0000000000 65535 f \n';for(let id=1;id<objs.length;id++)pdf+=String(offsets[id]).padStart(10,'0')+' 00000 n \n';pdf+='trailer\n<< /Size '+objs.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF';
  return new Blob([new TextEncoder().encode(pdf)],{type:'application/pdf'});
}
function promptParScoreReportDetails() {
  const currentDate = new Date().toLocaleDateString('en-CA');
  const ask = (label, existing, fallback = '') => window.prompt(label, existing || fallback);
  const first = ask('Team batting first', $('reportFirstTeam').value.trim());
  if (first === null) return null;
  const second = ask('Team batting second', $('reportSecondTeam').value.trim());
  if (second === null) return null;
  const matchDate = ask('Match date (YYYY-MM-DD)', $('reportDate').value || currentDate);
  if (matchDate === null) return null;
  const capturedBy = ask('Captured by', $('reportCapturerFullName').value.trim());
  if (capturedBy === null) return null;
  const details = {
    first: first.trim(),
    second: second.trim(),
    matchDate: matchDate.trim(),
    capturedBy: capturedBy.trim()
  };
  if (!details.first || !details.second || !details.matchDate || !details.capturedBy) {
    window.alert('All four details are required to create the Par Score Reference report.');
    return null;
  }
  const dateParts = details.matchDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const parsedDate = dateParts ? new Date(Date.UTC(Number(dateParts[1]), Number(dateParts[2])-1, Number(dateParts[3]))) : null;
  if (!parsedDate || parsedDate.getUTCFullYear() !== Number(dateParts[1]) || parsedDate.getUTCMonth() !== Number(dateParts[2])-1 || parsedDate.getUTCDate() !== Number(dateParts[3])) {
    window.alert('Enter a valid match date in YYYY-MM-DD format.');
    return null;
  }
  $('reportFirstTeam').value = details.first;
  $('reportSecondTeam').value = details.second;
  $('reportDate').value = details.matchDate;
  $('reportCapturerFullName').value = details.capturedBy;
  $('matchName').value = details.first + ' vs ' + details.second;
  currentInput = {
    ...currentInput,
    matchName: $('matchName').value,
    firstTeam: details.first,
    secondTeam: details.second,
    reportDate: details.matchDate,
    capturedBy: details.capturedBy,
    capturerFullName: details.capturedBy
  };
  return details;
}
function downloadParScoreReport(type) {
  try {
    const details = promptParScoreReportDetails();
    if (!details) return;
    const label = type === 'balls' ? 'ball-by-ball' : 'over-by-over';
    const blob = createParScoreReportPdfBlob(type);
    downloadBlob(safeFilename(currentInput?.matchName)+'-'+label+'-par-score-report.pdf',blob,'application/pdf');
    $('tableMeta').textContent = (type === 'balls' ? 'Ball-by-ball' : 'Over-by-over')+' PDF report generated. Check your downloads.';
  } catch(error) {
    $('tableMeta').textContent=error?.message||'Could not create the par-score report.';
  }
}
$('createOverByOverReport').addEventListener('click',()=>downloadParScoreReport('overs'));
$('createBallByBallReport').addEventListener('click',()=>downloadParScoreReport('balls'));

function promptDlsReportDetails() {
  const localDate = () => {
    const now = new Date();
    return [now.getFullYear(), String(now.getMonth()+1).padStart(2,'0'), String(now.getDate()).padStart(2,'0')].join('-');
  };
  const ask = (label, existing = '', hint = '') => window.prompt(label, existing || hint);
  const first = ask('1. Team batting first', $('reportFirstTeam').value.trim());
  if (first === null) return false;
  const second = ask('2. Team batting second', $('reportSecondTeam').value.trim());
  if (second === null) return false;
  const matchDate = ask('3. Match date (YYYY-MM-DD)', $('reportDate').value || localDate());
  if (matchDate === null) return false;
  const capturedBy = ask('4. Captured by', $('reportCapturerFullName').value.trim());
  if (capturedBy === null) return false;
  const competition = ask('5. Competition (leave blank for none)', $('reportCompetition').value.trim());
  if (competition === null) return false;
  const venue = ask('6. Venue (leave blank for none)', $('reportVenue').value.trim());
  if (venue === null) return false;
  const finalRuns = ask("7. Chasing team's final score", $('secondFinalRuns').value.trim());
  if (finalRuns === null) return false;
  const finalWickets = ask("8. Chasing team's wickets lost (leave blank if not recorded)", $('secondFinalWickets').value.trim());
  if (finalWickets === null) return false;
  const finalOvers = ask("9. Chasing team's overs at finish (cricket notation, e.g. 18.4; leave blank if not recorded)", $('secondFinalOvers').value.trim());
  if (finalOvers === null) return false;

  const dateParts = matchDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const parsedDate = dateParts ? new Date(Date.UTC(Number(dateParts[1]), Number(dateParts[2])-1, Number(dateParts[3]))) : null;
  if (!first.trim() || !second.trim() || !capturedBy.trim()) {
    window.alert('Team batting first, team batting second and Captured by are required.');
    return false;
  }
  if (!parsedDate || parsedDate.getUTCFullYear() !== Number(dateParts[1]) || parsedDate.getUTCMonth() !== Number(dateParts[2])-1 || parsedDate.getUTCDate() !== Number(dateParts[3])) {
    window.alert('Enter a valid match date in YYYY-MM-DD format.');
    return false;
  }

  $('reportFirstTeam').value = first.trim();
  $('reportSecondTeam').value = second.trim();
  $('reportDate').value = matchDate.trim();
  $('reportCapturerFullName').value = capturedBy.trim();
  $('reportCompetition').value = competition.trim();
  $('reportVenue').value = venue.trim();
  $('secondFinalRuns').value = finalRuns.trim();
  $('secondFinalWickets').value = finalWickets.trim();
  $('secondFinalOvers').value = finalOvers.trim();
  $('matchName').value = first.trim() + ' vs ' + second.trim();
  currentInput = {
    ...currentInput,
    matchName: $('matchName').value,
    firstTeam: first.trim(),
    secondTeam: second.trim(),
    reportDate: matchDate.trim(),
    capturedBy: capturedBy.trim(),
    capturerFullName: capturedBy.trim(),
    competition: competition.trim(),
    venue: venue.trim()
  };
  updateReportAvailability();
  const readiness = getReportReadiness();
  if (!readiness.eligible) {
    window.alert(readiness.message);
    return false;
  }
  return true;
}


function createTestReportPdfBlob() {
  if (!currentInput || !currentResult) throw new Error('Calculate a match first.');
  const readiness = getReportReadiness();
  if (!readiness.eligible) throw new Error(readiness.message);

  const safe = value => String(value ?? '').normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '').replace(/[–—]/g, '-')
    .replace(/[’‘]/g, "'").replace(/[“”]/g, '"')
    .replace(/[^\x20-\x7E]/g, '');
  const esc = value => safe(value).replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const team1 = $('reportFirstTeam').value.trim() || 'Team batting first';
  const team2 = $('reportSecondTeam').value.trim() || 'Team batting second';
  const competition = $('reportCompetition').value.trim() || '-';
  const venue = $('reportVenue').value.trim() || '-';
  const matchTitle = currentInput.matchName || team1 + ' vs ' + team2;
  const dateValue = $('reportDate').value;
  const matchDate = dateValue
    ? new Date(dateValue + 'T12:00:00').toLocaleDateString('en-ZA', { day:'numeric', month:'long', year:'numeric' })
    : '-';
  const capturedBy = $('reportCapturerFullName').value.trim();
  const firstEvents = Array.isArray(currentInput.firstEvents) ? currentInput.firstEvents : [];
  const secondEvents = Array.isArray(currentInput.secondEvents) ? currentInput.secondEvents : [];
  const firstOversAtFinish = formatOvers(currentResult.firstRemainingOvers);
  const secondOversAtFinish = readiness.finalOvers == null
    ? (secondEvents.length ? formatOvers(secondEvents[secondEvents.length - 1].oversBowled) : '-')
    : formatOvers(readiness.finalOvers);
  const wicketsText = readiness.wicketsLost == null ? '' : '/' + readiness.wicketsLost;
  const resultText = describeReportOutcome({
    result: currentResult, finalRuns: readiness.finalRuns, wicketsLost: readiness.wicketsLost,
    chasingTeam: team2, defendingTeam: team1, secondEvents, finalOvers: readiness.finalOvers,
    reportOutcome: readiness.reportOutcome
  });
  const outcomeText = resultText.split(' · ').pop();
  const reportTargetArgs = { result: currentResult, finalRuns: readiness.finalRuns, wicketsLost: readiness.wicketsLost, secondEvents, finalOvers: readiness.finalOvers };
  const reportTarget = getReportTarget(reportTargetArgs);
  const reportTargetOvers = formatOvers(getReportTargetOvers(reportTargetArgs));

  const W = 595.28, H = 841.89, L = 48, R = 547, BOTTOM = 748;
  const pages = [];
  let commands = [], y = 52, pageNo = 1;
  const navy = '0.10 0.20 0.32', ink = '0.13 0.17 0.22';
  const muted = '0.38 0.43 0.49', ruleColor = '0.78 0.82 0.86';
  const red = '0.82 0.08 0.08';
  const text = (value, x, top, size=10, font='F1', color=ink) => {
    commands.push('BT /'+font+' '+size+' Tf '+color+' rg 1 0 0 1 '+x.toFixed(2)+' '+(H-top-size).toFixed(2)+' Tm ('+esc(value)+') Tj ET');
  };
  const rule = (x1, top, x2, color=ruleColor, thickness=0.7) => {
    commands.push(color+' RG '+thickness+' w '+x1+' '+(H-top).toFixed(2)+' m '+x2+' '+(H-top).toFixed(2)+' l S');
  };
  const wrap = (value, maxChars=88) => {
    const words = safe(value).split(/\s+/);
    const lines=[]; let line='';
    for (const word of words) {
      const next=line ? line+' '+word : word;
      if(next.length>maxChars && line){lines.push(line);line=word;} else line=next;
    }
    if(line) lines.push(line);
    return lines.length ? lines : [''];
  };
  const footer = () => {
    rule(L, 773, R, ruleColor, 0.8);
    text('ELECTRONIC CRICKET TOOLKIT  |  DLS 6.0 TEST REPORT', L, 783, 7.5, 'F2', muted);
    text('Generated locally by Electronic Cricket Toolkit.', L, 797, 7.5, 'F1', muted);
    text('Page '+pageNo, 510, 783, 7.5, 'F1', muted);
  };
  const finishPage = () => { footer(); pages.push(commands.join('\n')); pageNo++; commands=[]; };
  const newPage = () => { if(commands.length) finishPage(); y=52; };
  const ensure = height => { if(y+height>BOTTOM) newPage(); };

  // Convert the agreed CSS-pixel spacing rhythm to PDF points.
  const majorSectionGap = 15;      // 20 px
  const headingContentGap = 6;    // 8 px
  const relatedContentGap = 3.75; // 5 px
  const section = (label, major=true) => {
    ensure(22 + (major ? majorSectionGap : 0));
    y += major ? majorSectionGap : 0;
    text(label.toUpperCase(), L, y, 11, 'F2', navy);
    rule(L, y+13.5, L+Math.min(260, label.length*7.0), navy, 0.8);
    y += 13.5 + headingContentGap;
  };
  const paragraph = (value, opts={}) => {
    const size=opts.size||9.5, leading=opts.leading||13, lines=wrap(value,opts.maxChars||88);
    ensure(lines.length*leading+(opts.gap||0));
    for(const line of lines){text(line,L+(opts.indent||0),y,size,opts.font||'F1',opts.color||ink);y+=leading;}
    y+=opts.gap||0;
  };
  const detailPair = (leftLabel,leftValue,rightLabel,rightValue) => {
    ensure(18);
    text(leftLabel,L,y,9,'F1',muted);
    text(leftValue,L+150,y,9,'F2',ink);
    text(rightLabel,L+275,y,9,'F1',muted);
    text(rightValue,L+435,y,9,'F2',ink);
    rule(L,y+15,R,ruleColor,0.55);
    y += 15 + relatedContentGap;
  };
  const eventLines = (label,events,firstInnings=false) => {
    section(label,false);
    if(!events.length){paragraph('No '+(firstInnings?'first':'second')+'-innings interruptions recorded.',{color:muted,gap:relatedContentGap});return;}
    events.forEach((event,index)=>{
      const loss=event.allRemainingLost ? 'all remaining' : formatOvers(event.oversLost);
      const score=event.scoreAtEvent == null ? '-' : String(event.scoreAtEvent);
      const wickets=event.wickets == null ? '-' : String(event.wickets);
      paragraph('Interruption '+(index+1)+': '+score+'/'+wickets+' after '+formatOvers(event.oversBowled)+' overs; '+loss+' overs lost.',{size:9,gap:relatedContentGap});
    });
  };

  text('DLS 6.0 MATCH REPORT',L,48,18,'F2',navy);
  text('Competition: '+competition+'  |  Match: '+matchTitle+'  |  Venue: '+venue+'  |  Date: '+matchDate,L,78,8.5,'F1',muted);
  rule(L,101,R,navy,2);
  y=118;

  section('Match Conditions:');
  detailPair('Overs per innings at start',formatOvers(currentInput.firstOvers),'Minimum overs per innings',String(currentInput.minOversPerSide));

  section('First Innings:');
  paragraph(team1+' - '+currentInput.firstRuns+' runs from '+firstOversAtFinish+' overs',{font:'F2',size:10,gap:relatedContentGap});
  eventLines('First-Innings Interruptions:',firstEvents,false);

  section('Second Innings:');
  paragraph(team2+' - '+readiness.finalRuns+wicketsText+' runs from '+secondOversAtFinish+' overs',{font:'F2',size:10,gap:relatedContentGap});
  eventLines('Second-Innings Interruptions:',secondEvents,false);

  section('Result:');
  paragraph(team1+' Final Score: '+currentInput.firstRuns+' from '+firstOversAtFinish+' overs',{font:'F2',size:9.5,gap:relatedContentGap});
  paragraph('Target Score: '+reportTarget+' in '+reportTargetOvers+' overs',{font:'F2',size:9.5,gap:relatedContentGap});
  paragraph(team2+' Final Score: '+readiness.finalRuns+wicketsText+' in '+secondOversAtFinish+' overs',{font:'F2',size:9.5,gap:relatedContentGap});
  paragraph(outcomeText,{font:'F2',size:10.5,color:red,gap:relatedContentGap});

  section("Scorer's Details:");
  if(capturedBy) paragraph(capturedBy,{font:'F2',size:9.5,gap:0});

  finishPage();

  const objs=[]; objs[1]='<< /Type /Catalog /Pages 2 0 R >>';
  objs[3]='<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objs[4]='<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  const refs=[];
  pages.forEach((stream,index)=>{
    const pageId=5+index*2, contentId=pageId+1; refs.push(pageId+' 0 R');
    objs[pageId]='<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+W+' '+H+'] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents '+contentId+' 0 R >>';
    objs[contentId]='<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream';
  });
  objs[2]='<< /Type /Pages /Kids ['+refs.join(' ')+'] /Count '+pages.length+' >>';
  let pdf='%PDF-1.4\n'; const offsets=[0];
  for(let id=1;id<objs.length;id++){offsets[id]=pdf.length;pdf+=id+' 0 obj\n'+objs[id]+'\nendobj\n';}
  const xref=pdf.length; pdf+='xref\n0 '+objs.length+'\n0000000000 65535 f \n';
  for(let id=1;id<objs.length;id++) pdf+=String(offsets[id]).padStart(10,'0')+' 00000 n \n';
  pdf+='trailer\n<< /Size '+objs.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF';
  return new Blob([new TextEncoder().encode(pdf)],{type:'application/pdf'});
}

$('createTestReport').addEventListener('click', () => {
  try {
    if (!promptDlsReportDetails()) return;
    const blob = createTestReportPdfBlob();
    downloadBlob(safeFilename(currentInput?.matchName || 'dls-test-report')+'-test-report.pdf',blob,'application/pdf');
    $('reportAvailability').textContent = 'Test Report PDF generated. Check your downloads.';
  } catch (error) {
    $('reportAvailability').textContent = error?.message || 'Could not create the Test Report PDF.';
  }
});

$('createMatchReport').addEventListener('click',()=>{
  try {
    if (!promptDlsReportDetails()) return;
    const blob = createReportPdfBlob();
    downloadBlob(safeFilename(currentInput?.matchName)+'-dls-match-report.pdf',blob,'application/pdf');
    $('reportAvailability').textContent='PDF report generated. Check your downloads.';
  } catch(error) {
    $('reportAvailability').textContent=error?.message||'Could not create the PDF match report.';
  }
});
$('shareMatchReport').addEventListener('click',async()=>{
  try {
    if (!promptDlsReportDetails()) return;
    const blob=createReportPdfBlob(),file=new File([blob],safeFilename(currentInput?.matchName)+'-dls-match-report.pdf',{type:'application/pdf'});
    if(typeof navigator.share!=='function'||typeof navigator.canShare!=='function'||!navigator.canShare({files:[file]})){
      downloadBlob(file.name,blob,'application/pdf');
      $('reportAvailability').textContent='File sharing is not supported here. The PDF was downloaded instead.';
      return;
    }
    await navigator.share({files:[file],title:'DLS match report',text:'Electronic Cricket Toolkit - DLS match report'});
    $('reportAvailability').textContent='PDF report shared.';
  } catch(error) {
    if(error?.name==='AbortError'){$('reportAvailability').textContent='Sharing cancelled.';return;}
    $('reportAvailability').textContent=error?.message||'Could not share the PDF match report.';
  }
});

$('exportScenario').addEventListener('click', () => {
  try {
    const enteredName = $('exportFilename').value.trim().replace(/\.json$/i, '');
    if (!enteredName) {
      $('saveMessage').textContent = 'Enter a filename before exporting.';
      $('exportFilename').focus();
      return;
    }
    // Trigger the download directly from the button's user gesture. No modal prompt.
    downloadBlob(`${safeFilename(enteredName)}.json`, JSON.stringify(scenarioDocument(), null, 2), 'application/json');
    $('saveMessage').textContent = 'Download requested. Check your browser downloads.';
  } catch (error) { $('saveMessage').textContent = error.message; }
});
$('exportCsv').addEventListener('click', () => {
  if (!currentResult) return;
  const rows = $('exportCsv').dataset.table === 'balls' ? currentResult.ballRows : currentResult.overRows;
  const header = ['OVERS BOWLED', 'OVERS REMAINING', ...Array.from({ length: 10 }, (_, i) => `${i} WICKETS`)];
  const lines = [header, ...rows.map(row => [row.oversBowled, row.oversRemaining, ...row.par])]
    .map(row => row.map(value => `"${String(value).replaceAll('"', '""')}"`).join(','));
  downloadBlob(`${safeFilename(currentInput?.matchName)}-${$('exportCsv').dataset.table}-par-scores.csv`, lines.join('\r\n'), 'text/csv;charset=utf-8');
});

const STORAGE_KEY = 'dls60-umpire-saved-v1';
function getSaved() {
  try { const data = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]'); return Array.isArray(data) ? data : []; }
  catch { return []; }
}
function putSaved(data) { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); }
function renderSaved() {
  const container = $('savedList');
  container.replaceChildren();
  const saved = getSaved();
  if (!saved.length) {
    const empty = document.createElement('div'); empty.className = 'empty-events'; empty.textContent = 'No saved matches yet.'; container.appendChild(empty); return;
  }
  for (const item of saved) {
    const row = document.createElement('div'); row.className = 'saved-item';
    const info = document.createElement('div');
    const title = document.createElement('strong'); title.textContent = item.input.matchName || 'Unnamed match';
    const detail = document.createElement('small');
    const savedCapturer = item.input.capturerFullName || `${item.input.capturerFirstName || ''} ${item.input.capturerSurname || ''}`.trim();
    const capturer = savedCapturer ? `Captured by ${savedCapturer} · ` : 'Capturer name not entered · ';
    const uploadLabel = item.uploadStatus === 'uploaded' ? 'Uploaded' : item.uploadStatus === 'error' ? 'Upload failed — retry pending' : 'Pending upload';
    detail.textContent = `${capturer}${item.input.matchTypeLabel || item.input.matchType || 'Match'} · ${item.input.firstRuns} runs · ${item.summary.noResult ? 'No result' : `target ${item.summary.target}`} · ${uploadLabel} · ${new Date(item.savedAt).toLocaleString()}`;
    info.append(title, detail);
    const actions = document.createElement('div'); actions.className = 'saved-actions';
    const load = document.createElement('button'); load.className = 'button button-secondary'; load.type = 'button'; load.textContent = 'Load'; load.addEventListener('click', () => loadScenario(item.input));
    const remove = document.createElement('button'); remove.className = 'button button-quiet'; remove.type = 'button'; remove.textContent = 'Delete'; remove.addEventListener('click', () => { putSaved(getSaved().filter(x => x.id !== item.id)); renderSaved(); });
    actions.append(load, remove); row.append(info, actions); container.appendChild(row);
  }
}
// Development deployment: archive uploads deliberately disabled.
const UPLOAD_CONFIG = Object.freeze({ endpoint: '', accessCode: '' });
function getUploadConfig() { return UPLOAD_CONFIG; }
function updateUploadSummary(message = '') {
  const saved = getSaved();
  const pending = saved.filter(item => item.uploadStatus !== 'uploaded').length;
  const badge = $('uploadQueueBadge');
  if (badge) badge.textContent = `${pending} pending`;
  const status = $('uploadStatus');
  if (!status) return;
  if (message) status.textContent = message;
  else if (!getUploadConfig().endpoint) status.textContent = 'Archive upload is unavailable. Matches can still be saved locally.';
  else if (!pending) status.textContent = 'All saved matches have been uploaded.';
  else if (!navigator.onLine) status.textContent = `${pending} match(es) waiting for an internet connection.`;
  else status.textContent = `${pending} match(es) queued. They will upload automatically while online, or select Sync now.`;
}
async function uploadOneMatch(item, config) {
  const record = item.archiveRecord || archiveRecordFor(item);
  const response = await fetch(`${config.endpoint}/upload`, {
    method: 'POST',
    mode: 'cors',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${config.accessCode}` },
    body: JSON.stringify({ record })
  });
  let data = {};
  try { data = await response.json(); } catch {}
  if (!response.ok || data.ok !== true) throw new Error(data.message || `Upload failed (HTTP ${response.status}).`);
  return data;
}
async function uploadPendingMatches({ automatic = false } = {}) {
  if (uploadInProgress) return;
  const config = getUploadConfig();
  if (!config.endpoint || !config.accessCode) {
    updateUploadSummary();
    return;
  }
  if (!navigator.onLine) {
    updateUploadSummary('Offline. Matches remain safely queued on this device.');
    return;
  }
  uploadInProgress = true;
  $('syncNow').disabled = true;
  const saved = getSaved();
  let uploaded = 0;
  let failed = 0;
  for (const item of saved) {
    if (item.uploadStatus === 'uploaded') continue;
    try {
      const result = await uploadOneMatch(item, config);
      item.uploadStatus = 'uploaded';
      item.uploadedAt = result.uploadedAt || new Date().toISOString();
      item.remotePath = result.path || '';
      item.remoteUrl = result.html_url || '';
      item.uploadError = '';
      uploaded++;
    } catch (error) {
      item.uploadStatus = 'error';
      item.uploadError = error?.message || 'Upload failed.';
      failed++;
    }
    putSaved(saved);
    renderSaved();
    updateUploadSummary(`Uploading matches… ${uploaded} uploaded, ${failed} failed.`);
  }
  uploadInProgress = false;
  $('syncNow').disabled = false;
  const pending = getSaved().filter(item => item.uploadStatus !== 'uploaded').length;
  if (!pending) updateUploadSummary(`Sync complete. ${uploaded} match(es) uploaded.`);
  else updateUploadSummary(`Sync finished. ${uploaded} uploaded; ${failed} failed. ${pending} remain pending.`);
  if (automatic && !uploaded && !failed) updateUploadSummary();
}
$('syncNow').addEventListener('click', () => uploadPendingMatches());

function inputFromUiRaw(input) {
  return {
    matchName: input.matchName || '',
    capturerFullName: input.capturerFullName || input.capturedBy || `${input.capturerFirstName === 'Name' ? '' : (input.capturerFirstName || '')} ${input.capturerSurname === 'Surname' ? '' : (input.capturerSurname || '')}`.trim(),
    capturedBy: input.capturedBy || input.capturerFullName || `${input.capturerFirstName === 'Name' ? '' : (input.capturerFirstName || '')} ${input.capturerSurname === 'Surname' ? '' : (input.capturerSurname || '')}`.trim(),
    matchType: input.matchType || 'odi',
    matchTypeLabel: input.matchTypeLabel || '',
    minOversPerSide: input.minOversPerSide ?? 20,
    autoSecondOvers: true,
    firstOvers: input.firstOvers,
    firstRuns: input.firstRuns,
    secondOvers: input.firstOvers,
    secondOversNotation: formatOvers(input.firstOvers),
    penaltyRuns: input.penaltyRuns || 0,
    firstEventRows: input.firstEventRows || [],
    secondEventRows: input.secondEventRows || []
  };
}
function loadScenario(input) {
  const matchType = input.matchType && (MATCH_TYPES[input.matchType] || input.matchType === 'custom') ? input.matchType : 'custom';
  suspendAutoCalculation = true;
  validationStarted = false;
  $('matchType').value = matchType;
  previousMatchType = $('matchType').value;
  applyMatchType(matchType, { presetOvers: false, preserveOtherMinimum: true });
  $('matchName').value = input.matchName || '';
  $('reportCapturerFullName').value = input.capturerFullName || input.capturedBy || `${input.capturerFirstName === 'Name' ? '' : (input.capturerFirstName || '')} ${input.capturerSurname === 'Surname' ? '' : (input.capturerSurname || '')}`.trim();
  $('firstOvers').value = input.firstOvers;
  $('firstRuns').value = input.firstRuns;
  $('minOversPerSide').value = input.minOversPerSide ?? (MATCH_TYPES[matchType]?.minOvers ?? '');
  $('autoSecondOvers').checked = true;
  secondOversManuallyEdited = false;
  $('secondOvers').value = String(input.firstOvers);
  $('penaltyRuns').value = input.penaltyRuns ?? 0;
  $('firstEvents').replaceChildren();
  $('secondEvents').replaceChildren();
  (input.firstEventRows || []).forEach(row => addEventRow('firstEvents', row));
  (input.secondEventRows || []).forEach(row => addEventRow('secondEvents', row));
  if (!$('firstEvents').children.length) addEventRow('firstEvents');
  if (!$('secondEvents').children.length) addEventRow('secondEvents');
  updateEmptyMessages();
  syncSecondOversFromFirst();
  if (input.autoSecondOvers === false && input.secondOvers != null) {
    $('secondOvers').value = input.secondOversNotation || formatOvers(input.secondOvers);
    secondOversManuallyEdited = true;
  }
  suspendAutoCalculation = false;
  validationStarted = true;
  calculateAndDisplay({ scroll: false });
}function currentReportDetails() {
  return {
    finalRuns: $('secondFinalRuns').value.trim() === '' ? null : Number($('secondFinalRuns').value),
    finalWickets: $('secondFinalWickets').value.trim() === '' ? null : Number($('secondFinalWickets').value),
    finalOvers: $('secondFinalOvers').value.trim() || null,
    competition: $('reportCompetition').value.trim(),
    firstTeam: $('reportFirstTeam').value.trim(),
    secondTeam: $('reportSecondTeam').value.trim(),
    venue: $('reportVenue').value.trim(),
    matchDate: $('reportDate').value || null,
    capturerFullName: $('reportCapturerFullName').value.trim(),
    reportReady: getReportReadiness().eligible,
    reportOutcomeCode: getReportReadiness().code || null
  };
}
function archiveRecordFor(item) {
  return createMatchArchiveRecord({
    id: item.id,
    savedAt: item.savedAt,
    input: item.input,
    summary: item.summary,
    reportDetails: item.reportDetails || null,
    parScoreTables: item.parScoreTables || null
  });
}

$('saveScenario').addEventListener('click', () => {
  try {
    const doc = scenarioDocument();
    const saved = getSaved();
    const id = crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const item = {
      id,
      savedAt: new Date().toISOString(),
      input: inputFromUiRaw(doc.input),
      summary: doc.resultSummary,
      reportDetails: currentReportDetails(),
      parScoreTables: { overByOver: currentResult.overRows, ballByBall: currentResult.ballRows },
      uploadStatus: 'pending'
    };
    item.archiveRecord = archiveRecordFor(item);
    saved.unshift(item);
    putSaved(saved.slice(0, 50));
    renderSaved();
    $('saveMessage').textContent = 'Match saved on this device and added to the upload queue.';
    updateUploadSummary();
    // Legacy automatic archive upload intentionally disabled for the file-based workflow.
  } catch (error) { $('saveMessage').textContent = error.message; }
});
$('clearSaved').addEventListener('click', () => {
  if (getSaved().length && confirm('Delete all saved matches from this device?')) { putSaved([]); renderSaved(); }
});
$('importScenario').addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const input = data.input || data;
    if (!input || !input.firstOvers || !Array.isArray(input.firstEventRows || []) || !Array.isArray(input.secondEventRows || [])) throw new Error('This does not look like a DLS match export.');
    loadScenario(input);
    $('saveMessage').textContent = 'Match imported and recalculated on this device.';
  } catch (error) { $('saveMessage').textContent = `Import failed: ${error.message}`; }
  event.target.value = '';
});

renderSaved();
updateEmptyMessages();
if ($('reportDate')) $('reportDate').value = new Date().toLocaleDateString('en-CA');
clearControlErrors();
updateReportAvailability();
// Legacy automatic archive upload intentionally disabled for the file-based workflow.



// Appendix A calculation worksheet. Inputs remain independent of the DLS calculator;
// switching tabs does not clear values. Derived cells are read-only and recalculate
// whenever any Appendix A input changes.
(() => {
  const fields = Object.fromEntries(
    Array.from(document.querySelectorAll('[data-calc]')).map(el => [el.dataset.calc, el])
  );
  const number = key => {
    const value = fields[key]?.value?.trim();
    if (value === '' || value == null) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const setNumber = (key, value, decimals = 0) => {
    const el = fields[key];
    if (!el) return;
    el.value = value == null || !Number.isFinite(value) ? '' :
      (decimals ? value.toFixed(decimals) : String(value));
  };
  const timeMinutes = key => {
    const value = fields[key]?.value;
    if (!value || !/^\d{2}:\d{2}$/.test(value)) return null;
    const [hours, minutes] = value.split(':').map(Number);
    return hours * 60 + minutes;
  };
  const setTime = (key, minutes) => {
    const el = fields[key];
    if (!el) return;
    if (minutes == null || !Number.isFinite(minutes)) { el.value = ''; return; }
    const wrapped = ((Math.round(minutes) % 1440) + 1440) % 1440;
    el.value = String(Math.floor(wrapped / 60)).padStart(2, '0') + ':' +
      String(wrapped % 60).padStart(2, '0');
  };
  const bowlingRestrictions = {"5":"2 × 2, 1 × 1","6":"3 × 2","7":"3 × 2, 1 × 1","8":"4 × 2","9":"4 × 2, 1 × 1","10":"5 × 2","11":"1 × 3, 4 × 2","12":"2 × 3, 3 × 2","13":"3 × 3, 2 × 2","14":"4 × 3, 1 × 2","15":"5 × 3","16":"1 × 4, 4 × 3","17":"2 × 4, 3 × 3","18":"3 × 4, 2 × 3","19":"4 × 4, 1 × 3","20":"5 × 4","21":"1 × 5, 4 × 4","22":"2 × 5, 3 × 4","23":"3 × 5, 2 × 4","24":"4 × 5, 1 × 4","25":"5 × 5","26":"1 × 6, 4 × 5","27":"2 × 6, 3 × 5","28":"3 × 6, 2 × 5","29":"4 × 6, 1 × 5","30":"5 × 6","31":"1 × 7, 4 × 6","32":"2 × 7, 3 × 6","33":"3 × 7, 2 × 6","34":"4 × 7, 1 × 6","35":"5 × 7","36":"1 × 8, 4 × 7","37":"2 × 8, 3 × 7","38":"3 × 8, 2 × 7","39":"4 × 8, 1 × 7","40":"5 × 8","41":"1 × 9, 4 × 8","42":"2 × 9, 3 × 8","43":"3 × 9, 2 × 8","44":"4 × 9, 1 × 8","45":"5 × 9","46":"1 × 10, 4 × 9","47":"2 × 10, 3 × 9","48":"3 × 10, 2 × 9","49":"4 × 10, 1 × 9","50":"5 × 10"};
  // Competition-specific Powerplay allocations. T20 fractional overs are
  // stored as balls and displayed in cricket notation (e.g. 1.3 = 1 over, 3 balls).
  const t20Powerplay1Balls = {
    5:9, 6:11, 7:13, 8:14, 9:16, 10:18, 11:20, 12:22,
    13:23, 14:25, 15:27, 16:29, 17:31, 18:32, 19:34, 20:36
  };
  const promotion45Powerplays = {
    20:[4,12,4],21:[4,13,4],22:[5,13,4],23:[5,14,4],24:[5,14,5],
    25:[5,15,5],26:[5,16,5],27:[6,16,5],28:[6,17,5],29:[6,17,6],
    30:[6,18,6],31:[6,19,6],32:[7,19,6],33:[7,20,6],34:[7,20,7],
    35:[7,21,7],36:[7,22,7],37:[8,22,7],38:[8,23,7],39:[8,23,8],
    40:[8,24,8],41:[8,25,8],42:[9,25,8],43:[9,26,8],44:[9,26,9],
    45:[9,27,9]
  };
  const mensPremierPowerplays = {
    20:[4,12,4],21:[4,13,4],22:[5,13,4],23:[5,14,4],24:[5,14,5],
    25:[5,15,5],26:[5,16,5],27:[6,16,5],28:[6,17,5],29:[6,17,6],
    30:[6,18,6],31:[6,19,6],32:[7,19,6],33:[7,20,6],34:[7,20,7],
    35:[7,21,7],36:[7,22,7],37:[8,22,7],38:[8,23,7],39:[8,23,8],
    40:[8,24,8],41:[8,25,8],42:[9,25,8],43:[9,26,8],44:[9,26,9],
    45:[9,27,9],46:[9,28,9],47:[10,28,9],48:[10,29,9],49:[10,29,10],
    50:[10,30,10]
  };
  const formatCricketOvers = balls => `${Math.floor(balls / 6)}.${balls % 6}`;
  const powerplayCompetitionSelect = document.getElementById('powerplayCompetition');
  const powerplayTableContainer = document.getElementById('powerplayTableContainer');
  const powerplayTableHead = document.getElementById('powerplayTableHead');
  const powerplayTableRows = document.getElementById('powerplayTableRows');
  const powerplayTableSource = document.getElementById('powerplayTableSource');
  const renderPowerplayTable = () => {
    if (!powerplayCompetitionSelect || !powerplayTableContainer || !powerplayTableHead || !powerplayTableRows) return;
    const competition = powerplayCompetitionSelect.value;
    const isT20 = competition === 't20' || competition === 'womens-t20';
    const allocationTable = competition === 'promotion-45'
      ? promotion45Powerplays
      : competition === 'mens-premier'
        ? mensPremierPowerplays
        : isT20 ? t20Powerplay1Balls : null;
    if (!allocationTable) {
      powerplayTableContainer.hidden = true;
      powerplayTableHead.innerHTML = '';
      powerplayTableRows.innerHTML = '';
      if (powerplayTableSource) powerplayTableSource.textContent = '';
      return;
    }
    const headers = isT20
      ? ['Total overs in innings', 'Powerplay 1', 'Powerplay 2']
      : ['Total overs in innings', 'Powerplay 1', 'Powerplay 2', 'Powerplay 3'];
    powerplayTableHead.innerHTML = '<tr>' + headers.map(label => '<th scope="col">' + label + '</th>').join('') + '</tr>';
    const oversList = Object.keys(allocationTable).map(Number).sort((a, b) => a - b);
    powerplayTableRows.innerHTML = oversList.map(overs => {
      let allocations;
      if (isT20) {
        const pp1Balls = allocationTable[overs];
        allocations = [formatCricketOvers(pp1Balls), formatCricketOvers(overs * 6 - pp1Balls)];
      } else {
        allocations = allocationTable[overs].map(value => String(value));
      }
      return '<tr><td>' + overs + '</td>' + allocations.map(value => '<td>' + value + '</td>').join('') + '</tr>';
    }).join('');
    if (powerplayTableSource) {
      powerplayTableSource.textContent = isT20
        ? 'Source: T20 reduced-innings allocation table used by the calculator for ' + (competition === 'womens-t20' ? "Women's T20" : 'T20') + '.'
        : 'Source: Competition-specific Powerplay allocation table used by the calculator.';
    }
    powerplayTableContainer.hidden = false;
  };
  if (powerplayCompetitionSelect) powerplayCompetitionSelect.addEventListener('change', renderPowerplayTable);
  const setPowerplay = (prefix, overs) => {
    const competition = competitionSelect?.value || '';
    const totalOvers = overs == null ? null : Math.trunc(overs);
    let values = null;
    let phases = 0;
    let description = 'Powerplay allocation not specified for this competition / innings length.';

    if (competition === 't20' || competition === 'womens-t20') {
      phases = 2;
      description = 'Powerplay allocation (PP1 + PP2)';
      if (totalOvers != null && t20Powerplay1Balls[totalOvers] != null) {
        const totalBalls = totalOvers * 6;
        const pp1Balls = t20Powerplay1Balls[totalOvers];
        values = [formatCricketOvers(pp1Balls), formatCricketOvers(totalBalls - pp1Balls), ''];
      }
    } else if (competition === 'womens-35') {
      description = 'No Powerplay applies';
    } else if (competition === 'promotion-45') {
      phases = 3;
      description = 'Powerplay allocation (PP1 + PP2 + PP3)';
      values = totalOvers == null ? null : promotion45Powerplays[totalOvers] || null;
    } else if (competition === 'mens-premier') {
      phases = 3;
      description = 'Powerplay allocation (PP1 + PP2 + PP3)';
      values = totalOvers == null ? null : mensPremierPowerplays[totalOvers] || null;
    }

    const row = fields[`${prefix}-pp1`]?.closest('tr');
    const label = row?.querySelector('[data-pp-label]');
    if (label) label.textContent = description;
    const keys = [`${prefix}-pp1`, `${prefix}-pp2`, `${prefix}-pp3`];
    keys.forEach((key, index) => {
      const field = fields[key];
      if (!field) return;
      field.value = values?.[index] == null ? '' : String(values[index]);
      field.hidden = index >= phases;
    });
    row?.querySelectorAll('[data-pp-plus]').forEach((separator, index) => {
      separator.hidden = index + 1 >= phases;
    });
  };
  // Display the lookup in the supplied order: bowlers × overs per bowler.
  const bowlingDescription = overs => {
    if (overs == null || !Number.isFinite(overs)) return '';
    const restriction = bowlingRestrictions[String(Math.trunc(overs))];
    if (!restriction) return 'Not specified';
    return restriction;
  };
  const setBowlingRestriction = (key, overs) => {
    const field = fields[key];
    if (field) field.value = bowlingDescription(overs);
  };
  const ceilOvers = value => Math.ceil(value - 1e-10);
  const ceilMinutes = value => Math.ceil(value - 1e-10);
  const competitionSelect = document.getElementById('overCalcCompetition');
  const timePerOverField = document.getElementById('timePerOver');
  const timePerOverHelp = document.getElementById('timePerOverHelp');
  const competitionRates = {
    't20': 4.25,
    'promotion-45': 3.75,
    'womens-35': 3.75,
    'womens-t20': 3.75,
    'mens-premier': 4.2
  };
  const selectedTimePerOver = () => {
    const value = Number(timePerOverField?.value);
    return timePerOverField?.value?.trim() && Number.isFinite(value) && value > 0 ? value : null;
  };
  const updateCompetitionGate = () => {
    const competition = competitionSelect?.value || '';
    const selected = !!competition;
    const customRate = Number(timePerOverField?.value);
    const ready = selected && (competition !== 'other' ||
      (timePerOverField?.value?.trim() && Number.isFinite(customRate) && customRate > 0));
    const gateHelp = document.getElementById('overCalcGateHelp');
    document.querySelectorAll('[data-calc]').forEach(field => {
      field.disabled = !ready;
    });
    const scenarioSourceField = document.getElementById('scenarioCessationSource');
    const scenarioEarliestField = document.getElementById('scenarioEarliestRestart');
    if (scenarioSourceField) scenarioSourceField.disabled = !ready;
    if (scenarioEarliestField) scenarioEarliestField.disabled = !ready;
    if (gateHelp) gateHelp.textContent = !selected
      ? 'Competition / match type selection is required before proceeding.'
      : ready
        ? 'Match type and time allowance confirmed. Worksheet inputs are now available.'
        : 'Enter a valid Time per Over above to unlock the worksheet.';
  };
  const updateCompetitionRate = () => {
    const competition = competitionSelect?.value || '';
    const isOther = competition === 'other';
    if (timePerOverField) {
      timePerOverField.readOnly = !isOther;
      if (Object.prototype.hasOwnProperty.call(competitionRates, competition)) {
        timePerOverField.value = String(competitionRates[competition]);
      } else {
        timePerOverField.value = '';
      }
      timePerOverField.placeholder = isOther ? 'Enter minutes per over' : 'Select a competition';
    }
    if (timePerOverHelp) {
      timePerOverHelp.textContent = isOther
        ? 'Enter the applicable time allowance in minutes per over. The worksheet unlocks once a valid value is entered.'
        : 'Automatically populated from the selected competition. Select Other to enter a value.';
    }
    updateCompetitionGate();
    update();
  };
  const update = () => {
    const timePerOver = selectedTimePerOver();
    // Table 1 — first-innings interruption.
    const a = number('a-a'), b = number('a-b'), c = number('a-c'), d = number('a-d'), e = number('a-e');
    const f = c == null || d == null || e == null ? null : c - (d + e);
    setNumber('a-f', f);
    const g = a == null || f == null ? null : a - f;
    setNumber('a-g', g);
    const h = g == null || timePerOver == null ? null : Number((g / timePerOver).toFixed(2));
    setNumber('a-h', h, 2);
    const i = h == null ? null : ceilOvers(h / 2);
    setNumber('a-i', i);
    setBowlingRestriction('a-bowler', i);
    setPowerplay('a', i);

    const j = timeMinutes('a-j'), m = number('a-m');
    const k = i == null || timePerOver == null ? null : ceilMinutes(i * timePerOver);
    setNumber('a-k', k);
    const l = j == null || k == null || b == null ? null : j + (k - b);
    setTime('a-l', l);
    const n = l == null || m == null ? null : l + m;
    setTime('a-n', n);
    const o = n == null || k == null ? null : n + k;
    setTime('a-o', o);

    // Table 2 — determine whether the first innings can resume.
    const p = timeMinutes('b-p'), q = timeMinutes('b-q');
    let r = null;
    if (p != null && q != null) r = ((q - p) + 1440) % 1440;
    setNumber('b-r', r);
    const s = r == null || timePerOver == null ? null : ceilOvers(r / timePerOver);
    setNumber('b-s', s);
    const t = number('b-t');
    const terminated = s != null && t != null && s <= t;
    const decision = fields['b-s']?.closest('tr');
    if (decision) decision.dataset.inningsDecision = s == null || t == null ? 'pending' : terminated ? 'terminated' : 'resume';
    document.querySelectorAll('[data-decision-option]').forEach(option => {
      option.classList.toggle('is-selected', s != null && t != null && option.dataset.decisionOption === (terminated ? 'terminated' : 'resume'));
    });

    // Table 3 — when Table 2 determines that the first innings is terminated.
    const a3 = terminated ? s : null;
    setNumber('c-a', a3);
    const b3 = a3 == null || timePerOver == null ? null : ceilMinutes(a3 * timePerOver);
    setNumber('c-b', b3);
    const c3 = timeMinutes('c-c');
    const d3 = c3 == null || b3 == null ? null : c3 + b3;
    setTime('c-d', d3);
    setBowlingRestriction('c-bowler', a3);
    setPowerplay('c', a3);

    // Table 4 — second-innings interruption.
    const da = timeMinutes('d-a'), db = timeMinutes('d-b'), dd = timeMinutes('d-d');
    const dc = da == null || db == null ? null : ((db - da) + 1440) % 1440;
    setNumber('d-c', dc);
    const restartField = fields['d-d'];
    const restartRow = restartField?.closest('tr');
    const restartError = document.getElementById('d-d-error');
    const invalidRestart = db != null && dd != null && dd < db;
    if (restartRow) restartRow.classList.toggle('is-invalid', invalidRestart);
    if (restartError) restartError.textContent = invalidRestart
      ? 'Restart time cannot be earlier than the interruption time. Correct D to continue Table 4.'
      : '';
    if (invalidRestart) {
      ['d-e','d-g','d-i','d-j','d-k'].forEach(key => setNumber(key, null));
      setTime('d-l', null);
      setBowlingRestriction('d-bowler', null);
      setPowerplay('d', null);
      updateScenarioTable();
      return;
    }
    const de = db == null || dd == null ? null : dd - db;
    setNumber('d-e', de);
    const df = number('d-f');
    const dg = de == null || df == null ? null : de - df;
    setNumber('d-g', dg);
    const dh = number('d-h');
    const di = dg == null || timePerOver == null ? null : Math.floor(dg / timePerOver + 1e-10);
    setNumber('d-i', di);
    const dj = dh == null || di == null ? null : dh - di;
    setNumber('d-j', dj);
    const dk = dj == null || timePerOver == null ? null : ceilMinutes(dj * timePerOver);
    setNumber('d-k', dk);
    const dl = dd == null || dk == null || dc == null ? null : dd + (dk - dc);
    setTime('d-l', dl);
    setBowlingRestriction('d-bowler', dj);
    setPowerplay('d', dj);
    updateScenarioTable();
  };
  if (competitionSelect) competitionSelect.addEventListener('change', updateCompetitionRate);
  if (timePerOverField) {
    timePerOverField.addEventListener('input', () => { updateCompetitionGate(); update(); });
    timePerOverField.addEventListener('change', () => { updateCompetitionGate(); update(); });
  }
  const scenarioSource = document.getElementById('scenarioCessationSource');
  const scenarioEarliest = document.getElementById('scenarioEarliestRestart');
  const scenarioSummary = document.getElementById('scenarioSummary');
  const scenarioRows = document.getElementById('scenarioRows');
  const formatScenarioTime = minutes => {
    const wrapped = ((Math.round(minutes) % 1440) + 1440) % 1440;
    return String(Math.floor(wrapped / 60)).padStart(2, '0') + ':' + String(wrapped % 60).padStart(2, '0');
  };
  const updateScenarioTable = () => {
    if (!scenarioSource || !scenarioEarliest || !scenarioRows || !scenarioSummary) return;
    const source = scenarioSource.value;
    const cessation = source ? timeMinutes(source) : null;
    const earliest = scenarioEarliest.value && /^\d{2}:\d{2}$/.test(scenarioEarliest.value)
      ? (() => { const [h,m] = scenarioEarliest.value.split(':').map(Number); return h * 60 + m; })()
      : null;
    const minimumOvers = Number(document.getElementById('minOversPerSide')?.value);
    const timePerOver = selectedTimePerOver();
    const missing = [];
    if (!source) missing.push('select the applicable cessation-time source');
    if (cessation == null) missing.push('complete the selected Appendix A cessation-time calculation');
    if (earliest == null) missing.push('enter the earliest proposed recommencement time');
    if (!Number.isInteger(minimumOvers) || minimumOvers < 1) missing.push('set a valid Minimum Overs per Side in Match Setup');
    if (timePerOver == null) missing.push('select a competition and valid Time per Over');
    if (missing.length) {
      scenarioSummary.textContent = 'To generate scenarios: ' + missing.join('; ') + '.';
      scenarioRows.innerHTML = '<tr><td colspan="4">Complete the scenario inputs to generate the table.</td></tr>';
      return;
    }
    let cessationTimeline = cessation;
    if (earliest > cessationTimeline) cessationTimeline += 1440;
    if (earliest >= cessationTimeline) {
      scenarioSummary.textContent = 'The proposed recommencement time must be before the selected cessation time.';
      scenarioRows.innerHTML = '<tr><td colspan="4">Check the recommencement and cessation times.</td></tr>';
      return;
    }
    const cutOff = cessationTimeline - minimumOvers * timePerOver;
    const finalWindowStart = cessationTimeline - 15;
    const scenarioTimes = [];
    for (let t = earliest; t < finalWindowStart; t += 15) scenarioTimes.push(t);
    if (finalWindowStart >= earliest) scenarioTimes.push(finalWindowStart);
    else scenarioTimes.push(earliest);
    for (let t = finalWindowStart + 5; t <= cessationTimeline; t += 5) {
      if (t > earliest) scenarioTimes.push(t);
    }
    if (!scenarioTimes.length || scenarioTimes[0] !== earliest) scenarioTimes.unshift(earliest);
    const uniqueTimes = [...new Set(scenarioTimes)].filter(t => t >= earliest && t <= cessationTimeline).sort((a,b) => a-b);
    const rows = uniqueTimes.map(restart => {
      const available = Math.max(0, cessationTimeline - restart);
      const overs = Math.floor(available / timePerOver + 1e-9);
      const achievable = restart <= cutOff + 1e-9 && overs >= minimumOvers;
      const outcome = achievable ? 'Minimum overs achievable' : 'Draw';
      return '<tr' + (achievable ? '' : ' class="scenario-draw"') + '><td>' + formatScenarioTime(restart) + '</td><td>' + available + ' min</td><td>' + overs + '</td><td>' + outcome + '</td></tr>';
    });
    scenarioSummary.textContent = 'Cessation: ' + formatScenarioTime(cessationTimeline) +
      ' · Minimum overs: ' + minimumOvers +
      ' · Minimum-overs cut-off: ' + formatScenarioTime(cutOff) +
      ' · Time per over: ' + timePerOver + ' min. ' +
      'The final 15 minutes are shown in 5-minute increments.';
    scenarioRows.innerHTML = rows.join('') || '<tr><td colspan="4">No recommencement scenarios fall within the selected period.</td></tr>';
  };
  if (scenarioSource) scenarioSource.addEventListener('change', updateScenarioTable);
  if (scenarioEarliest) scenarioEarliest.addEventListener('input', updateScenarioTable);
  const minimumOversField = document.getElementById('minOversPerSide');
  if (minimumOversField) minimumOversField.addEventListener('input', updateScenarioTable);
  const matchTypeField = document.getElementById('matchType');
  if (matchTypeField) matchTypeField.addEventListener('change', updateScenarioTable);
  const resetButton = document.getElementById('resetAppendixA');
  if (resetButton) resetButton.addEventListener('click', () => {
    document.querySelectorAll('[data-calc]').forEach(el => { el.value = ''; });
    if (competitionSelect) competitionSelect.value = '';
    if (scenarioSource) scenarioSource.value = '';
    if (scenarioEarliest) scenarioEarliest.value = '';
    updateCompetitionRate();
    updateScenarioTable();
  });
  document.querySelectorAll('[data-calc]').forEach(el => {
    el.addEventListener('input', update);
    el.addEventListener('change', update);
  });
  updateCompetitionRate();
})();

// Version 2.0 Development prototype: top-level application tab navigation.
const appTabButtons = Array.from(document.querySelectorAll('[data-app-tab]'));
const appTabPanels = appTabButtons.map(button => document.getElementById(button.getAttribute('aria-controls')));
function activateAppTab(name, moveFocus = false) {
  let activeButton = null;
  appTabButtons.forEach(button => {
    const selected = button.dataset.appTab === name;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    if (selected) {
      activeButton = button;
      if (moveFocus) button.focus();
    }
  });

  // DLS 6.0 and Dev Form intentionally share the same live form controls.
  // This preserves a single set of IDs, event handlers, validation and state.
  const activePanelId = activeButton?.getAttribute('aria-controls');
  [...new Set(appTabPanels)].forEach(panel => {
    if (panel) panel.hidden = panel.id !== activePanelId;
  });
  const dlsPanel = document.getElementById('tab-dls');
  if (dlsPanel && activeButton) dlsPanel.setAttribute('aria-labelledby', activeButton.id);
  const matchForm = document.getElementById('matchForm');
  // Always restore the condensed DLS presentation whenever the DLS 6.0 tab is selected.
  // Other application tabs use their normal expanded layout.
  setFormMode(name === 'dls');
}
const formModeButton = document.getElementById('formModeButton');
const matchFormElement = document.getElementById('matchForm');
const resultsElement = document.getElementById('results');
let compactFormMode = true;
function setFormMode(compact) {
  compactFormMode = compact;
  matchFormElement?.classList.toggle('dev-form-compact', compact);
  resultsElement?.classList.toggle('dev-results-compact', compact);
  if (formModeButton) {
    formModeButton.textContent = compact ? 'Expanded' : 'Compact';
    formModeButton.setAttribute('aria-pressed', String(!compact));
  }
}
setFormMode(true);
formModeButton?.addEventListener('click', () => setFormMode(!compactFormMode));

appTabButtons.forEach((button, index) => {
  button.addEventListener('click', () => activateAppTab(button.dataset.appTab));
  button.addEventListener('keydown', event => {
    let next = null;
    if (event.key === 'ArrowRight') next = (index + 1) % appTabButtons.length;
    if (event.key === 'ArrowLeft') next = (index - 1 + appTabButtons.length) % appTabButtons.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = appTabButtons.length - 1;
    if (next !== null) {
      event.preventDefault();
      activateAppTab(appTabButtons[next].dataset.appTab, true);
    }
  });
});
