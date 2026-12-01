// Set-level training maths: what weight to suggest, what reps to aim for, how
// to rate a logged set, and how a comeback ramps back to full weight.
//
// Pure functions only (no React) so the Workout screen, the Home "prep" card
// and the test suite all use exactly the same rules.
//
// Set log shape: { date, exerciseId, setNumber, weight, reps, feedback, deload? }
// `deload: true` marks sets logged during a recovery week — they never become
// the baseline for future weights.

import { getDumbbellLadder, snapToLoad, nextLoadUp, nextLoadDown } from './equipment';
import { detrainingFactor } from './progression';
import { daysBetweenLocalDateKeys } from './date';

// ── Rep ranges ───────────────────────────────────────────────────────────────

export function parseRepRange(reps) {
  const matches = String(reps || '').match(/\d+/g)?.map(Number) || [];
  if (!matches.length) return { min: 0, max: Infinity };
  return { min: matches[0], max: matches[1] || matches[0] };
}

// "30–45s", "20–30s each side" — holds measured in seconds, not reps.
export function isTimed(reps) {
  return /\ds\b|sec/.test(String(reps || ''));
}

// ── Session history ──────────────────────────────────────────────────────────

// Past sessions of one exercise (excluding `today`), newest first:
// [{ date, sets: [...sorted by setNumber], deload }]
export function sessionsFor(setLogs, exerciseId, today) {
  const byDate = {};
  (setLogs || []).forEach(l => {
    if (l.exerciseId !== exerciseId || !l.date || l.date === today) return;
    (byDate[l.date] = byDate[l.date] || []).push(l);
  });
  return Object.keys(byDate)
    .sort((a, b) => b.localeCompare(a))
    .map(date => {
      const sets = byDate[date].sort((a, b) => a.setNumber - b.setNumber);
      return { date, sets, deload: sets.some(l => l.deload) };
    });
}

// The session that sets your working weight: the latest one that wasn't a
// recovery week. Falls back to the latest of any kind.
export function referenceSession(sessions) {
  return sessions.find(s => !s.deload) || sessions[0] || null;
}

function finalSet(session) {
  return session?.sets?.[session.sets.length - 1] || null;
}

// ── Comeback ramp ────────────────────────────────────────────────────────────
// After a restart (or coming home from a trip) each exercise climbs back over
// three sessions: eased → halfway → your old weight, then normal progression.
// A tough session holds the weight instead of climbing.
//
// ease: { date, factor, mode, weeksOff } from getLoadEase().
// Returns null when no ramp applies, else
// { step: 1..3, weight, pct, easing, preWeight, factor, mode }.
//   easing = true while below full weight (keep reps steady, no max-out set).
const RAMP_SESSIONS = 3;

export function getRamp(setLogs, exercise, today, ease) {
  if (!ease || ease.mode === 'cycle' || (ease.factor ?? 1) >= 1) return null;
  const sessions = sessionsFor(setLogs, exercise.id, today);
  const before = sessions.filter(s => s.date < ease.date);
  const pre = referenceSession(before);
  if (!pre) return null; // never trained before the break — nothing to ease
  if (!(finalSet(pre).weight > 0)) return null; // bodyweight: no load to ease
  // Recovery-week sessions don't count as ramp steps.
  const after = sessions.filter(s => s.date >= ease.date && !s.deload); // newest first
  if (after.length >= RAMP_SESSIONS) return null;

  // How rusty is THIS exercise? Count from its own last session, so a recent
  // bodyweight travel workout doesn't make dumbbell moves look fresh.
  let factor = ease.factor;
  if (ease.mode === 'auto' || ease.mode === 'light' || ease.mode === 'fresh') {
    const weeks = Math.floor(daysBetweenLocalDateKeys(pre.date, ease.date) / 7);
    factor = ease.mode === 'fresh' ? 0.5 : detrainingFactor(weeks, ease.mode);
    if (weeks < 2 && ease.mode !== 'fresh') return null; // trained recently — no ease
  }
  if (factor >= 0.97) return null;

  const preWeight = finalSet(pre).weight;
  const ladder = getDumbbellLadder(exercise);
  const snap = v => (ladder ? snapToLoad(v, ladder) : Math.round(v * 2) / 2);

  const step = after.length + 1;
  const pct = step === 1 ? factor : step === 2 ? (factor + 1) / 2 : 1;
  let weight = snap(preWeight * pct);

  const lastAfter = after[0];
  if (lastAfter) {
    const lastWeight = finalSet(lastAfter).weight;
    const struggled = lastAfter.sets.some(l => l.feedback === 'hard');
    if (struggled) weight = Math.min(weight, lastWeight); // hold, don't climb
    else if (ladder && finalSet(lastAfter).feedback === 'easy') weight = Math.max(weight, nextLoadUp(lastWeight, ladder));
  }
  return {
    step, steps: RAMP_SESSIONS, weight, pct, easing: weight < preWeight, preWeight, factor, mode: ease.mode,
    // Back at full weight: judge reps against the pre-break session at that
    // weight, not the lighter eased session before it.
    repReference: weight >= preWeight ? pre : null,
  };
}

// ── Next weight ──────────────────────────────────────────────────────────────

// Suggested working weight for today. null = no history (first time).
export function getNextSessionWeight(setLogs, exercise, today, isDeload, ease) {
  const sessions = sessionsFor(setLogs, exercise.id, today);
  if (!sessions.length) return null;
  const ref = referenceSession(sessions);
  const last = finalSet(ref);
  if (!last) return null;

  const baseWeight = last.weight;
  const ladder = getDumbbellLadder(exercise);
  const snap = v => (ladder ? snapToLoad(v, ladder) : Math.round(v * 2) / 2);
  const ramp = getRamp(setLogs, exercise, today, ease);

  if (isDeload) return snap(Math.min(ramp ? ramp.weight : Infinity, baseWeight * 0.6));
  if (ramp) return ramp.weight;
  if (!ladder) return baseWeight; // bodyweight — nothing to step

  const anyHard = ref.sets.some(l => l.feedback === 'hard');
  if (last.feedback === 'easy' && !anyHard) return nextLoadUp(baseWeight, ladder);
  if (anyHard) return nextLoadDown(baseWeight, ladder);
  return snap(baseWeight);
}

// ── Rep targets & rating ─────────────────────────────────────────────────────

// Predict achievable reps for one set from the reference session's count for
// that set, adjusted for today's load (~3.5% of load ≈ 1 rep).
// easing (comeback ramp or recovery week): the lighter load is there to make
// the session EASIER, so no load-based rep inflation — last time's count,
// kept within the exercise's range.
// Targets never drop more than FATIGUE_GRACE reps below the range minimum —
// that's the most fatigue a working set is allowed before it counts as tough.
const FATIGUE_GRACE = 2;

// Allowances scale with the unit: 2 reps is a lot, 2 seconds of a plank isn't.
function grace(reps, timed) {
  return timed ? Math.max(3, Math.round(reps * 0.12)) : FATIGUE_GRACE;
}
function miss(target, timed) {
  return timed ? Math.max(2, Math.round(target * 0.1)) : 1;
}

export function getRepPrediction(session, setIdx, plannedWeight, { easing = false, repMin = 0, repMax = Infinity, timed = false } = {}) {
  if (!session?.sets?.length) return null;
  const sets = session.sets;
  const targetSetNum = setIdx + 1;
  const same = sets.find(l => l.setNumber === targetSetNum);
  const last = sets[sets.length - 1];
  if (!last?.reps) return null;

  let baseReps, refWeight;
  if (same) {
    baseReps = same.reps;
    refWeight = same.weight;
  } else {
    // More sets today than were logged: extend the decline seen last time.
    const first = sets[0];
    const span = last.setNumber - first.setNumber;
    const perSetDecline = span > 0 ? (first.reps - last.reps) / span : 0;
    baseReps = last.reps - perSetDecline * (targetSetNum - last.setNumber);
    refWeight = last.weight;
  }
  if (!baseReps) return null;
  const floor = Math.max(1, repMin - grace(repMin, timed));

  // Lighter load: at least the bottom of the range, at most the top.
  if (easing) return Math.max(Math.max(1, repMin), Math.min(Math.round(baseReps), isFinite(repMax) ? repMax : Infinity));

  let adj = 0;
  if (plannedWeight != null && refWeight > 0) {
    adj = Math.round(((refWeight - plannedWeight) / refWeight) / 0.035);
    adj = Math.max(-4, Math.min(4, adj));
  }
  return Math.max(floor, Math.round(baseReps + adj));
}

// Rate a logged set from reps alone. Beating the last set's target by 2+ (or
// reaching the top of the range on it) = easy → weight goes up next time.
// Hitting the target you were given is never "tough": a set is tough only if
// it falls 2+ short of its target, or more than FATIGUE_GRACE under the range.
export function deriveFeedback(repsStr, repsTarget, isLastSet, predicted) {
  const done = parseInt(repsStr, 10);
  if (!done) return 'good';
  const { min, max } = parseRepRange(repsTarget);
  const timed = isTimed(repsTarget);
  if (predicted != null) {
    if (done < predicted - miss(predicted, timed) || done < min - grace(min, timed)) return 'hard';
    if (isLastSet && (done >= predicted + 2 * miss(predicted, timed) || (isFinite(max) && done >= max))) return 'easy';
    return 'good';
  }
  if (done < min - grace(min, timed)) return 'hard';
  if (isLastSet && isFinite(max) && done >= max) return 'easy';
  return 'good';
}

// Bands progress by reps, not kg — suggest a couple more than last time.
export function getBandRepSuggestion(setLogs, exercise, setIdx, today) {
  const ref = referenceSession(sessionsFor(setLogs, exercise.id, today));
  if (!ref) return null;
  const sameSet = ref.sets.find(l => l.setNumber === setIdx + 1) || finalSet(ref);
  return sameSet?.reps ? sameSet.reps + 2 : null;
}
