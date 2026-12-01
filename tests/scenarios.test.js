// End-to-end training scenarios run against the app's real logic and reducer.
// A virtual athlete trains day by day on a controllable calendar; every
// suggestion they see comes from the same functions the screens use.
//
// Run:  sh scripts/test.sh

import assert from 'node:assert/strict';
import { reducer, defaultState } from '../src/context/AppContext';
import { toLocalDateKey, daysBetweenLocalDateKeys } from '../src/utils/date';
import { addDays, getDeloadSuggestion, getActiveTrip, pausedDaysBetween } from '../src/utils/recovery';
import { getWeekContext, applyProgression, detrainingFactor } from '../src/utils/progression';
import { generateWorkoutPlan, getPlanForDate, makeWorkoutExercise } from '../src/utils/workoutGenerator';
import {
  sessionsFor, referenceSession, getRamp, getNextSessionWeight,
  getRepPrediction, deriveFeedback, parseRepRange, getBandRepSuggestion, isTimed,
} from '../src/utils/setLogic';

// ── Controllable calendar ────────────────────────────────────────────────────
const RealDate = Date;
let fixed = null;
class FakeDate extends RealDate {
  constructor(...a) { if (a.length === 0 && fixed) super(fixed.getTime()); else super(...a); }
  static now() { return fixed ? fixed.getTime() : RealDate.now(); }
}
globalThis.Date = FakeDate;
function setToday(key) { const [y, m, d] = key.split('-').map(Number); fixed = new RealDate(y, m - 1, d, 9, 0, 0); }
const today = () => toLocalDateKey();

// ── Harness ──────────────────────────────────────────────────────────────────
const results = [];
function scenario(name, fn) {
  try { fn(); results.push({ name, ok: true }); console.log(`✓ ${name}`); }
  catch (e) { results.push({ name, ok: false }); console.log(`✗ ${name}\n    ${e.message}`); }
}
function note(msg) { console.log(`    · ${msg}`); }

const PROFILE = {
  name: 'Test', fitnessLevel: 'beginner', goals: ['lose_fat'],
  equipment: ['dumbbells', 'bench', 'resistance_band'], workoutDaysPerWeek: 4,
  restDays: ['Monday', 'Thursday', 'Saturday'], jobType: 'desk',
};
function freshState(extra = {}) {
  const s = { ...defaultState, isOnboarded: true, isLoaded: true, userProfile: PROFILE,
    generatedPlan: generateWorkoutPlan(PROFILE), progress: { weight: [], waist: [], completedWorkouts: [], setLogs: [] } };
  return { ...s, ...extra };
}
const dispatch = (state, type, payload) => reducer(state, { type, payload });

// One exercise session exactly as the Workout screen runs it.
// perform(setIdx, target, weight) → reps done.
function train(state, exerciseId, perform, { goal = 'lose_fat' } = {}) {
  const date = today();
  const { mod, loadEase } = getWeekContext(state, date);
  const ex = applyProgression(makeWorkoutExercise(exerciseId, goal), mod);
  const logs = state.progress.setLogs;
  const ramp = getRamp(logs, ex, date, loadEase);
  const ref = ramp?.repReference || referenceSession(sessionsFor(logs, ex.id, date));
  const easing = !!ramp?.easing || mod.isDeload;
  const { min: repMin, max: repMax } = parseRepRange(ex.reps);
  const timed = isTimed(ex.reps);
  const weight = getNextSessionWeight(logs, ex, date, mod.isDeload, loadEase);
  const w = weight ?? 10; // first session: user picks 10 kg
  const rows = [];
  for (let i = 0; i < ex.sets; i++) {
    const target = getRepPrediction(ref, i, w, { easing, repMin, repMax, timed });
    const shownMax = !easing && i === ex.sets - 1;
    const done = perform(i, target ?? parseRepRange(ex.reps).max, w);
    const fb = deriveFeedback(String(done), ex.reps, i === ex.sets - 1, target);
    state = dispatch(state, 'LOG_SET', { date, exerciseId: ex.id, exerciseName: ex.name, setNumber: i + 1,
      weight: w, reps: done, feedback: fb, ...(mod.isDeload ? { deload: true } : {}) });
    rows.push({ target, shownMax, done, fb });
  }
  state = dispatch(state, 'LOG_WORKOUT', { date, type: 'pull' });
  return { state, weight: w, ex, rows, ramp, mod, easing };
}
const steady = (i, target) => target;            // hits target exactly
const crush = (i, target) => target + 3;          // beats every target by 3
const struggle = (i, target) => Math.max(1, target - 3);
const fmt = r => `${r.weight}kg × ${r.rows.map(x => x.done).join('/')} [targets ${r.rows.map(x => `${x.target}${x.shownMax ? '+' : ''}`).join('/')}] ${r.rows.map(x => x.fb[0]).join('')}`;

// Seed: a history of the one-arm row at 16.75 kg × 12/11/10/9 (the reported case).
function seedRow(state, date, weight = 16.75, reps = [12, 11, 10, 9], fb = 'good') {
  reps.forEach((r, i) => { state = dispatch(state, 'LOG_SET', { date, exerciseId: 'one_arm_row', setNumber: i + 1, weight, reps: r, feedback: fb }); });
  return dispatch(state, 'LOG_WORKOUT', { date, type: 'pull' });
}

// ═════════════════════════════════════════════════════════════════════════════
console.log('\nNORMAL TRAINING');

scenario('Steady sessions hold the weight; beating the last set by 2+ steps it up', () => {
  setToday('2026-10-01');
  let st = seedRow(freshState({ restart: { date: '2026-09-01', factor: 1, mode: 'cycle' } }), '2026-09-29');
  let r = train(st, 'one_arm_row', steady); st = r.state; note(`steady: ${fmt(r)}`);
  assert.equal(r.weight, 16.75);
  assert.ok(r.rows.at(-1).shownMax, 'last set is a max-effort set in normal weeks');
  setToday('2026-10-03');
  r = train(st, 'one_arm_row', steady); st = r.state;
  assert.equal(r.weight, 16.75, 'on-target sessions maintain');
  setToday('2026-10-06');
  r = train(st, 'one_arm_row', crush); st = r.state; note(`crush: ${fmt(r)}`);
  assert.equal(r.rows.at(-1).fb, 'easy');
  setToday('2026-10-08');
  r = train(st, 'one_arm_row', steady); note(`next: ${fmt(r)}`);
  assert.ok(r.weight > 16.75, `weight goes up after an easy max set (got ${r.weight})`);
});

scenario('Maxing out every session keeps climbing, one loadable rung at a time', () => {
  setToday('2026-10-01');
  let st = seedRow(freshState({ restart: { date: '2026-09-01', factor: 1, mode: 'cycle' } }), '2026-09-29');
  const ws = [];
  for (let k = 0; k < 4; k++) { setToday(addDays('2026-10-01', k * 2)); const r = train(st, 'one_arm_row', crush); st = r.state; ws.push(r.weight); }
  note(`weights: ${ws.join(' → ')}`);
  for (let k = 1; k < ws.length; k++) assert.ok(ws[k] > ws[k - 1]);
  for (let k = 1; k < ws.length; k++) assert.ok(ws[k] - ws[k - 1] <= 2.5, 'small steps');
});

scenario('Struggling drops the weight a rung', () => {
  setToday('2026-10-01');
  let st = seedRow(freshState({ restart: { date: '2026-09-01', factor: 1, mode: 'cycle' } }), '2026-09-29');
  let r = train(st, 'one_arm_row', struggle); st = r.state;
  assert.ok(r.rows.some(x => x.fb === 'hard'));
  setToday('2026-10-03');
  r = train(st, 'one_arm_row', steady); note(`after a tough session: ${r.weight} kg`);
  assert.ok(r.weight < 16.75);
});

// ═════════════════════════════════════════════════════════════════════════════
console.log('\nRECOVERY WEEKS');

scenario('Adaptive: 2 of 3 tough sessions → recovery week offered → lighter → back to full weight after', () => {
  setToday('2026-10-01');
  let st = seedRow(freshState({ restart: { date: '2026-08-01', factor: 1, mode: 'cycle' } }), '2026-09-29');
  for (const d of ['2026-10-01', '2026-10-03', '2026-10-06']) { setToday(d); st = train(st, 'one_arm_row', d === '2026-10-01' ? steady : struggle).state; }
  setToday('2026-10-07');
  const sug = getDeloadSuggestion({ setLogs: st.progress.setLogs, deloads: st.deloads, trips: st.trips, restart: st.restart, today: today() });
  note(`suggestion: ${sug?.reason}`); assert.equal(sug?.reason, 'fatigue');
  const baseline = referenceSession(sessionsFor(st.progress.setLogs, 'one_arm_row', today())).sets.at(-1).weight;
  st = dispatch(st, 'START_DELOAD', { start: today(), reason: 'fatigue' });
  setToday('2026-10-08');
  let r = train(st, 'one_arm_row', steady); st = r.state; note(`deload: ${fmt(r)} (${r.ex.sets} sets × ${r.ex.reps})`);
  assert.ok(r.mod.isDeload);
  assert.ok(r.weight <= baseline * 0.65, '~40% lighter');
  assert.ok(r.rows.every(x => !x.shownMax), 'no max-out set on a recovery week');
  const range = parseRepRange(r.ex.reps);
  assert.ok(r.rows.every(x => x.target >= range.min && x.target <= range.max), 'reps inside the (reduced) range');
  setToday('2026-10-15'); // deload over
  r = train(st, 'one_arm_row', steady); note(`after deload: ${r.weight} kg (baseline before deload ${baseline} kg)`);
  assert.ok(!r.mod.isDeload);
  assert.ok(r.weight >= baseline - 2.5, `REGRESSION: weight must return near pre-deload baseline, got ${r.weight}`);
  setToday('2026-10-16');
  assert.equal(getDeloadSuggestion({ setLogs: st.progress.setLogs, deloads: st.deloads, trips: st.trips, restart: st.restart, today: today() }), null, 'cooldown after a deload');
});

scenario('Manual recovery week can be ended early', () => {
  setToday('2026-10-10');
  let st = dispatch(freshState(), 'START_DELOAD', { start: '2026-10-08', reason: 'manual' });
  assert.ok(getWeekContext(st, today()).mod.isDeload);
  st = dispatch(st, 'END_DELOAD', today());
  assert.ok(!getWeekContext(st, today()).mod.isDeload);
  setToday('2026-10-11');
  assert.ok(!getWeekContext(st, today()).mod.isDeload);
});

scenario('Scheduled mode: week 4 is a deload; adaptive mode holds instead', () => {
  setToday('2026-10-22'); // restart 2026-10-01 → day 21 → week 4
  const base = freshState({ restart: { date: '2026-10-01', factor: 1, mode: 'cycle' } });
  const a = getWeekContext({ ...base, deloadMode: 'adaptive' }, today());
  const s = getWeekContext({ ...base, deloadMode: 'scheduled' }, today());
  note(`week ${a.programWeek}: adaptive=${a.mod.label}, scheduled=${s.mod.label}`);
  assert.equal(a.programWeek, 4); assert.equal(a.mod.isDeload, false); assert.equal(s.mod.isDeload, true);
});

scenario('Scheduled deload week also returns to full weight afterwards', () => {
  setToday('2026-10-21');
  let st = seedRow(freshState({ deloadMode: 'scheduled', restart: { date: '2026-10-01', factor: 1, mode: 'cycle' } }), '2026-10-20');
  setToday('2026-10-23'); // week 4
  let r = train(st, 'one_arm_row', steady); st = r.state; assert.ok(r.mod.isDeload); note(`week 4: ${r.weight} kg`);
  setToday('2026-10-30'); // week 5
  r = train(st, 'one_arm_row', steady); note(`week 5: ${r.weight} kg`);
  assert.ok(r.weight >= 16.75 - 2.5);
});

// ═════════════════════════════════════════════════════════════════════════════
console.log('\nCOMING BACK AFTER A BREAK');

for (const mode of ['auto', 'light', 'fresh']) {
  scenario(`Restart "${mode}" after 9 weeks: eased → halfway → full weight over 3 sessions, reps steady, no max set`, () => {
    setToday('2026-12-01');
    let st = seedRow(freshState(), '2026-09-23');
    st = dispatch(st, 'RESTART_PROGRAM', { date: '2026-12-01', weeksOff: 9, factor: detrainingFactor(9, mode), mode });
    const trace = [];
    for (const d of ['2026-12-02', '2026-12-04', '2026-12-06', '2026-12-09']) {
      setToday(d); const r = train(st, 'one_arm_row', steady); st = r.state;
      trace.push(`${r.ramp ? `S${r.ramp.step}` : 'normal'} ${fmt(r)}`);
      if (r.ramp?.easing) {
        assert.deepEqual(r.rows.map(x => x.target), [12, 12, 12], 'reps steady at the bottom of the 12–15 range, not inflated');
        assert.ok(r.rows.every(x => !x.shownMax));
      }
    }
    trace.forEach(t => note(t));
    assert.match(trace[2], /\[targets 12\/11\/10\+\]/, 'full weight again: same reps as before the break');
    const ws = trace.map(t => parseFloat(t.split(' ')[1]));
    assert.ok(ws[0] < ws[1] && ws[1] < ws[2], 'climbs each session');
    assert.ok(Math.abs(ws[2] - 16.75) <= 1, 'back to old weight by session 3');
  });
}

scenario('Tough comeback session holds the weight instead of climbing', () => {
  setToday('2026-12-01');
  let st = seedRow(freshState(), '2026-09-23');
  st = dispatch(st, 'RESTART_PROGRAM', { date: '2026-12-01', weeksOff: 9, factor: 0.7, mode: 'auto' });
  setToday('2026-12-02'); let r = train(st, 'one_arm_row', struggle); st = r.state; const w1 = r.weight;
  setToday('2026-12-04'); r = train(st, 'one_arm_row', steady); note(`S1 ${w1} kg (tough) → S2 ${r.weight} kg`);
  assert.ok(r.weight <= w1);
});

scenario('Exercise trained recently is not eased by a restart', () => {
  setToday('2026-12-01');
  let st = seedRow(freshState(), '2026-11-25');
  st = dispatch(st, 'RESTART_PROGRAM', { date: '2026-12-01', weeksOff: 9, factor: 0.7, mode: 'auto' });
  setToday('2026-12-02');
  assert.equal(getRamp(st.progress.setLogs, { id: 'one_arm_row', equipment: 'dumbbells, bench' }, today(), st.restart), null);
});

scenario('YOUR CASE: last row 16.75×12/11/10/9 on 23 Sep, bodyweight trip 28 Nov, restart, then trip ended', () => {
  setToday('2026-11-28');
  let st = seedRow(freshState(), '2026-09-23');
  st = dispatch(st, 'SET_TRIP', { today: today(), trip: { start: '2026-11-28', end: '2027-01-11', kit: 'bodyweight', daysPerWeek: 3 } });
  st = train(st, 'push_up', steady).state; // a travel session
  setToday('2026-12-01');
  st = dispatch(st, 'RESTART_PROGRAM', { date: '2026-12-01', weeksOff: 9, factor: 0.7, mode: 'auto' });
  setToday('2026-12-02');
  st = dispatch(st, 'CANCEL_TRIP', today()); // "I'm back early"
  const ctx = getWeekContext(st, today());
  note(`ease in force: ${ctx.loadEase.mode} (factor ${ctx.loadEase.factor}), programme week ${ctx.programWeek}, travel=${!!ctx.mod.isTravel}`);
  assert.equal(ctx.loadEase.mode, 'auto', 'your chosen restart wins over the trip');
  assert.ok(!ctx.mod.isTravel);
  const r = train(st, 'one_arm_row', steady); note(fmt(r));
  assert.deepEqual(r.rows.map(x => x.target), [12, 12, 12], 'not 16/15/14+');
  assert.ok(r.weight < 13, `eased weight (got ${r.weight})`);
  assert.ok(r.rows.every(x => !x.shownMax));
});

// ═════════════════════════════════════════════════════════════════════════════
console.log('\nTRIPS');

function tripState() {
  setToday('2026-12-01');
  let st = seedRow(freshState({ restart: { date: '2026-12-01', factor: 1, mode: 'cycle' } }), '2026-12-15');
  return dispatch(st, 'SET_TRIP', { today: today(), trip: { start: '2026-12-17', end: '2027-01-11', kit: 'bodyweight', daysPerWeek: 3 } });
}

scenario('Before the trip: normal plan; upcoming trip doesn\'t change anything yet', () => {
  const st = tripState(); setToday('2026-12-16');
  const plan = getPlanForDate(st, today());
  assert.ok(!plan.isTravel); assert.ok(!getWeekContext(st, today()).mod.isTravel);
});

scenario('During the trip: travel plan, programme paused, no deload nag, no welcome-back nag', () => {
  let st = tripState();
  setToday('2026-12-16'); const before = getWeekContext(st, today()).programWeek;
  setToday('2027-01-05');
  const ctx = getWeekContext(st, today()); const plan = getPlanForDate(st, today());
  note(`week before trip ${before}, during trip ${ctx.programWeek}; travel workout: ${plan.workouts.travel.exercises.map(e => e.name).join(', ')} (${plan.workouts.travel.duration})`);
  assert.ok(plan.isTravel && ctx.mod.isTravel); assert.equal(ctx.programWeek, before);
  assert.equal(getDeloadSuggestion({ setLogs: st.progress.setLogs, deloads: [], trips: st.trips, restart: st.restart, today: today() }), null);
  const lastActivity = '2026-12-15';
  const gap = daysBetweenLocalDateKeys(lastActivity, today()) - pausedDaysBetween(st.trips, lastActivity, today());
  note(`days since last session, minus trip days: ${gap}`); assert.ok(gap < 14);
});

scenario('Travel swaps are remembered and restricted to your kit', () => {
  let st = tripState(); setToday('2026-12-21');
  st = dispatch(st, 'SET_TRAVEL_SWAP', { from: 'push_up', to: 'knee_push_up' });
  st = dispatch(st, 'SET_TRAVEL_SWAP', { from: 'inverted_row', to: 'band_row' }); // no band packed
  const ids = getPlanForDate(st, today()).workouts.travel.exercises.map(e => e.id);
  note(ids.join(', '));
  assert.ok(ids.includes('knee_push_up')); assert.ok(!ids.includes('band_row'));
});

scenario('Coming home: programme resumes where it paused; loads ease back over 3 sessions', () => {
  let st = tripState();
  setToday('2026-12-16'); const before = getWeekContext(st, today()).programWeek;
  setToday('2027-01-13');
  const ctx = getWeekContext(st, today());
  note(`week before ${before}, after ${ctx.programWeek}; ease ${ctx.loadEase?.mode} factor ${ctx.loadEase?.factor}`);
  assert.equal(ctx.loadEase.mode, 'travel'); assert.ok(ctx.programWeek <= before + 1);
  const ws = [];
  for (const d of ['2027-01-13', '2027-01-15', '2027-01-18', '2027-01-20']) { setToday(d); const r = train(st, 'one_arm_row', steady); st = r.state; ws.push(`${r.ramp ? 'S' + r.ramp.step : 'normal'} ${r.weight}`); }
  note(ws.join(' → '));
  assert.ok(parseFloat(ws[0].split(' ')[1]) < 16.75);
  assert.ok(Math.abs(parseFloat(ws[2].split(' ')[1]) - 16.75) <= 1);
});

scenario('Back early from a short trip (<7 days): no ease', () => {
  setToday('2026-12-01');
  let st = seedRow(freshState({ restart: { date: '2026-11-01', factor: 1, mode: 'cycle' } }), '2026-11-30');
  st = dispatch(st, 'SET_TRIP', { today: today(), trip: { start: '2026-12-01', end: '2026-12-20', kit: 'bodyweight', daysPerWeek: 3 } });
  setToday('2026-12-04'); st = dispatch(st, 'CANCEL_TRIP', today());
  note(`trips: ${JSON.stringify(st.trips)}`);
  assert.equal(st.trips[0].end, '2026-12-03');
  assert.equal(getWeekContext(st, today()).loadEase.mode, 'cycle');
});

scenario('Cancelling a trip that hasn\'t started removes it', () => {
  let st = tripState(); setToday('2026-12-05');
  st = dispatch(st, 'CANCEL_TRIP', today()); assert.equal(st.trips.length, 0);
});

scenario('Gym-access trip: normal plan and swaps kept, week paused, no ease after', () => {
  setToday('2026-12-01');
  let st = seedRow(freshState({ restart: { date: '2026-11-01', factor: 1, mode: 'cycle' } }), '2026-12-15');
  st = dispatch(st, 'SET_TRIP', { today: today(), trip: { start: '2026-12-17', end: '2027-01-11', kit: 'gym' } });
  setToday('2027-01-01');
  assert.ok(!getPlanForDate(st, today()).isTravel); assert.ok(getWeekContext(st, today()).mod.isTravel);
  setToday('2027-01-13'); assert.equal(getWeekContext(st, today()).loadEase.mode, 'cycle');
});

scenario('Recovery week running when the trip starts: travel takes over', () => {
  let st = tripState(); st = dispatch(st, 'START_DELOAD', { start: '2026-12-14', reason: 'manual' });
  setToday('2026-12-18'); const m = getWeekContext(st, today()).mod;
  assert.ok(m.isTravel && !m.isDeload);
});

// ═════════════════════════════════════════════════════════════════════════════
console.log('\nEXERCISE TYPES & PROGRAMME');

scenario('Timed holds stay in seconds through every phase', () => {
  for (const wk of [1, 3, 4, 7, 10, 12]) {
    setToday(addDays('2026-10-01', (wk - 1) * 7));
    const st = freshState({ restart: { date: '2026-10-01', factor: 1, mode: 'cycle' }, deloadMode: 'scheduled' });
    const { mod } = getWeekContext(st, today());
    const plank = applyProgression(makeWorkoutExercise('plank', 'lose_fat'), mod);
    assert.ok(isTimed(plank.reps), `week ${wk}: ${plank.reps}`);
  }
  assert.equal(deriveFeedback('25', '30–45s', true, 40), 'hard');
  assert.equal(deriveFeedback('45', '30–45s', true, 40), 'easy');
});

scenario('Bands progress by reps, never kg; bodyweight stays at 0 kg', () => {
  setToday('2026-10-05');
  let st = freshState();
  [15, 14, 13].forEach((r, i) => { st = dispatch(st, 'LOG_SET', { date: '2026-10-03', exerciseId: 'face_pull', setNumber: i + 1, weight: 0, reps: r, feedback: 'good' }); });
  assert.equal(getBandRepSuggestion(st.progress.setLogs, { id: 'face_pull' }, 0, today()), 17);
  [12, 11].forEach((r, i) => { st = dispatch(st, 'LOG_SET', { date: '2026-10-03', exerciseId: 'push_up', setNumber: i + 1, weight: 0, reps: r, feedback: 'easy' }); });
  assert.equal(getNextSessionWeight(st.progress.setLogs, makeWorkoutExercise('push_up'), today(), false, null), 0);
});

scenario('12 weeks complete → week 13 holds steady; next cycle starts week 1 with no easing', () => {
  setToday('2026-12-31');
  let st = seedRow(freshState({ restart: { date: '2026-10-01', factor: 1, mode: 'cycle' } }), '2026-12-29');
  const c = getWeekContext(st, today()); note(`week ${c.programWeek}: ${c.mod.label}`);
  assert.equal(c.programWeek, 13); assert.ok(!c.mod.isDeload);
  st = dispatch(st, 'RESTART_PROGRAM', { date: today(), factor: 1, mode: 'cycle', weeksOff: 0 });
  assert.equal(getWeekContext(st, today()).programWeek, 1);
  setToday('2027-01-02'); assert.equal(getRamp(st.progress.setLogs, { id: 'one_arm_row', equipment: 'dumbbells' }, today(), getWeekContext(st, today()).loadEase), null);
});

scenario('Every exercise in every split builds and progresses without errors', () => {
  setToday('2026-10-01');
  for (const days of [3, 4, 5, 6]) for (const goal of ['lose_fat', 'build_muscle', 'general_fitness']) for (const lvl of ['beginner', 'intermediate']) {
    const plan = generateWorkoutPlan({ ...PROFILE, workoutDaysPerWeek: days, goals: [goal], fitnessLevel: lvl, restDays: [] });
    Object.values(plan.workouts).forEach(w => w.exercises.forEach(e => {
      for (const wk of [1, 4, 9, 12]) {
        const p = applyProgression(e, getWeekContext(freshState({ restart: { date: addDays('2026-10-01', -(wk - 1) * 7), factor: 1, mode: 'cycle' } }), today()).mod);
        assert.ok(p.sets >= 1 && p.reps && !/NaN|undefined/.test(p.reps), `${e.id} wk${wk}: ${p.sets}×${p.reps}`);
      }
    }));
  }
});

// ═════════════════════════════════════════════════════════════════════════════
console.log('\nREGRESSIONS FROM CODE REVIEW');

scenario('"Next cycle" tapped during a trip does not cancel the post-trip ease', () => {
  let st = tripState();
  setToday('2026-12-30'); st = dispatch(st, 'RESTART_PROGRAM', { date: today(), factor: 1, mode: 'cycle', weeksOff: 0 });
  setToday('2027-01-13'); const e = getWeekContext(st, today()).loadEase;
  note(`ease after trip: ${e?.mode} ${e?.factor}`); assert.equal(e.mode, 'travel');
});

scenario('A weekend away in the middle of a comeback does not stop the comeback', () => {
  let st = tripState();
  setToday('2027-01-13'); st = train(st, 'one_arm_row', steady).state; // ramp step 1
  st = dispatch(st, 'SET_TRIP', { today: today(), trip: { start: '2027-01-15', end: '2027-01-17', kit: 'bodyweight', daysPerWeek: 2 } });
  setToday('2027-01-19'); const r = train(st, 'one_arm_row', steady);
  note(`after weekend trip: ${r.ramp ? 'ramp step ' + r.ramp.step : 'no ramp'} ${r.weight} kg`);
  assert.equal(r.ramp?.step, 2);
});

scenario('Recovery-week sessions are not counted as comeback steps', () => {
  setToday('2026-12-01');
  let st = seedRow(freshState(), '2026-09-23');
  st = dispatch(st, 'RESTART_PROGRAM', { date: '2026-12-01', weeksOff: 9, factor: 0.7, mode: 'auto' });
  setToday('2026-12-02'); st = train(st, 'one_arm_row', steady).state;
  st = dispatch(st, 'START_DELOAD', { start: '2026-12-03', reason: 'manual' });
  setToday('2026-12-04'); st = train(st, 'one_arm_row', steady).state;
  setToday('2026-12-06'); st = train(st, 'one_arm_row', steady).state;
  setToday('2026-12-11'); const r = train(st, 'one_arm_row', steady);
  note(`after deload: ramp step ${r.ramp?.step}, ${r.weight} kg`); assert.equal(r.ramp?.step, 2);
});

scenario('Bodyweight exercises are not "eased" after a restart (no load to ease)', () => {
  setToday('2026-12-01');
  let st = freshState();
  [20, 18, 16].forEach((reps, i) => { st = dispatch(st, 'LOG_SET', { date: '2026-09-20', exerciseId: 'push_up', setNumber: i + 1, weight: 0, reps, feedback: 'good' }); });
  st = dispatch(st, 'RESTART_PROGRAM', { date: '2026-12-01', weeksOff: 10, factor: 0.7, mode: 'auto' });
  setToday('2026-12-02');
  assert.equal(getRamp(st.progress.setLogs, makeWorkoutExercise('push_up'), today(), st.restart), null);
});

scenario('Planks: a couple of seconds short is fine; well short is tough', () => {
  assert.equal(deriveFeedback('38', '30–45s', false, 40), 'good');
  assert.equal(deriveFeedback('36', '30–45s', false, 40), 'good');
  assert.equal(deriveFeedback('30', '30–45s', false, 40), 'hard');
  assert.equal(deriveFeedback('48', '30–45s', true, 40), 'easy');
  assert.equal(deriveFeedback('42', '30–45s', true, 40), 'good');
});

// ═════════════════════════════════════════════════════════════════════════════
console.log('\nNEGATIVE & EMPTY INPUT');

scenario('Brand-new user: no history → no weight guess; rated against the range', () => {
  setToday('2026-12-01');
  const ex = makeWorkoutExercise('one_arm_row', 'lose_fat'); // 12–15
  assert.equal(getNextSessionWeight([], ex, today(), false, null), null);
  assert.equal(getRepPrediction(null, 0, 10), null);
  assert.equal(deriveFeedback('10', ex.reps, false, null), 'good');
  assert.equal(deriveFeedback('9', ex.reps, false, null), 'hard');
  assert.equal(deriveFeedback('15', ex.reps, true, null), 'easy');
});

scenario('Garbage reps never crash the rating', () => {
  for (const v of ['', '0', 'abc', '-3', undefined, null, '12abc']) {
    const fb = deriveFeedback(v, '12–15', true, 12);
    assert.ok(['easy', 'good', 'hard'].includes(fb), `${v} → ${fb}`);
  }
});

scenario('Old saved data (before trips/deloads/themes existed) loads and works', () => {
  setToday('2026-12-01');
  const old = { isOnboarded: true, userProfile: PROFILE, generatedPlan: generateWorkoutPlan(PROFILE),
    progress: { weight: [], waist: [], completedWorkouts: [{ date: '2026-09-01', type: 'push' }] }, restart: null };
  const st = reducer(defaultState, { type: 'HYDRATE', payload: old });
  assert.deepEqual([st.trips, st.deloads, st.travelSwaps, st.appearance, st.deloadMode], [[], [], {}, 'system', 'adaptive']);
  const ctx = getWeekContext(st, today()); assert.ok(ctx.programWeek >= 1 && ctx.mod);
  assert.ok(getPlanForDate(st, today()).workouts);
  assert.equal(getDeloadSuggestion({ setLogs: st.progress.setLogs, today: today() }), null);
});

scenario('Missing pieces of state never crash the week/plan logic', () => {
  setToday('2026-12-01');
  const bare = { progress: {}, userProfile: {} };
  const ctx = getWeekContext(bare, today());
  assert.equal(ctx.programWeek, 1); assert.equal(ctx.loadEase, null);
  assert.equal(getPlanForDate(bare, today()), null);
});

scenario('A swap to a band move is ignored if you didn\'t pack a band; double swaps can\'t duplicate', () => {
  setToday('2026-12-05');
  let st = dispatch(freshState(), 'SET_TRIP', { today: '2026-12-01', trip: { start: '2026-12-01', end: '2026-12-20', kit: 'bodyweight', daysPerWeek: 3 } });
  st = dispatch(st, 'SET_TRAVEL_SWAP', { from: 'inverted_row', to: 'band_row' });
  st = dispatch(st, 'SET_TRAVEL_SWAP', { from: 'bodyweight_squat', to: 'wall_sit' });
  st = dispatch(st, 'SET_TRAVEL_SWAP', { from: 'reverse_lunge', to: 'wall_sit' });
  const ids = getPlanForDate(st, today()).workouts.travel.exercises.map(e => e.id);
  assert.ok(!ids.includes('band_row')); assert.equal(ids.filter(i => i === 'wall_sit').length, 1);
  st = dispatch(st, 'SET_TRAVEL_SWAP', { from: 'bodyweight_squat', to: null });
  assert.ok(getPlanForDate(st, today()).workouts.travel.exercises.some(e => e.id === 'bodyweight_squat'), 'switch back works');
});

// ═════════════════════════════════════════════════════════════════════════════
console.log('\nBOUNDARIES');

scenario('Trip of exactly 7 days eases; 6 days doesn\'t', () => {
  for (const [end, expect] of [['2026-12-07', 'travel'], ['2026-12-06', 'cycle']]) {
    setToday('2026-11-30');
    let st = seedRow(freshState({ restart: { date: '2026-11-01', factor: 1, mode: 'cycle' } }), '2026-11-29');
    st = dispatch(st, 'SET_TRIP', { today: today(), trip: { start: '2026-12-01', end, kit: 'bodyweight' } });
    setToday('2026-12-10'); assert.equal(getWeekContext(st, today()).loadEase.mode, expect, end);
  }
});

scenario('Recovery week lasts exactly 7 days', () => {
  const st = dispatch(freshState(), 'START_DELOAD', { start: '2026-12-01', reason: 'manual' });
  setToday('2026-12-07'); assert.ok(getWeekContext(st, today()).mod.isDeload, 'day 7');
  setToday('2026-12-08'); assert.ok(!getWeekContext(st, today()).mod.isDeload, 'day 8');
});

scenario('Ending a recovery week on the day it started removes it completely', () => {
  setToday('2026-12-01');
  let st = dispatch(freshState(), 'START_DELOAD', { start: today(), reason: 'manual' });
  st = dispatch(st, 'END_DELOAD', today()); assert.equal(st.deloads.length, 0);
});

scenario('Recovery-week suggestion edges: 1 tough of 3, old tough sessions, snooze window', () => {
  const S = (d, h) => Array.from({ length: 4 }, (_, i) => ({ date: d, exerciseId: 'x', setNumber: i + 1, feedback: i < h ? 'hard' : 'good' }));
  setToday('2026-12-10');
  const two = [...S('2026-12-04', 0), ...S('2026-12-06', 3), ...S('2026-12-08', 2)];
  assert.equal(getDeloadSuggestion({ setLogs: [...S('2026-12-04', 0), ...S('2026-12-06', 0), ...S('2026-12-08', 3)], today: today() }), null);
  assert.equal(getDeloadSuggestion({ setLogs: two, today: today() })?.reason, 'fatigue');
  assert.equal(getDeloadSuggestion({ setLogs: two, deloadSnoozedOn: '2026-12-08', today: today() }), null);
  assert.equal(getDeloadSuggestion({ setLogs: two, deloadSnoozedOn: '2026-12-07', today: today() })?.reason, 'fatigue');
  setToday('2026-12-30'); assert.equal(getDeloadSuggestion({ setLogs: two, today: today() }), null, 'stale tough sessions');
});

scenario('Trip across New Year: paused days and programme week are right', () => {
  setToday('2026-12-01');
  let st = freshState({ restart: { date: '2026-12-01', factor: 1, mode: 'cycle' } });
  st = dispatch(st, 'SET_TRIP', { today: today(), trip: { start: '2026-12-28', end: '2027-01-03', kit: 'bodyweight' } });
  assert.equal(pausedDaysBetween(st.trips, '2026-12-01', '2027-01-10'), 7);
  setToday('2027-01-10'); assert.equal(getWeekContext(st, today()).programWeek, 5); // 40 days − 7 paused = 33 → week 5
});

scenario('Weights stay on loadable rungs at the top and bottom of your dumbbell kit', () => {
  setToday('2026-12-05');
  const ex = makeWorkoutExercise('lateral_raise'); // two-dumbbell ladder
  const mk = (w, fb) => [1, 2, 3].map(n => ({ date: '2026-12-03', exerciseId: 'lateral_raise', setNumber: n, weight: w, reps: 12, feedback: fb }));
  assert.equal(getNextSessionWeight(mk(1, 'hard'), ex, today(), false, null), 1, 'floor');
  const top = getNextSessionWeight(mk(999, 'easy'), ex, today(), false, null);
  assert.ok(top < 999 && top > 5, `cap ${top}`);
});

// ═════════════════════════════════════════════════════════════════════════════
console.log('\nNEUTRAL (NOTHING SHOULD CHANGE)');

scenario('12 weeks of on-target sessions: weight never drifts; the only nag is the 10-week easy-week reminder', () => {
  setToday('2026-09-01');
  let st = seedRow(freshState({ restart: { date: '2026-09-01', factor: 1, mode: 'cycle' } }), '2026-08-30');
  const ws = new Set(); let firstNag = null;
  for (let k = 0; k < 28; k++) { // 28 sessions × 3 days ≈ 12 weeks
    const d = addDays('2026-09-01', k * 3); setToday(d);
    const r = train(st, 'one_arm_row', steady); st = r.state; ws.add(r.weight);
    const sug = getDeloadSuggestion({ setLogs: st.progress.setLogs, deloads: st.deloads, trips: st.trips, restart: st.restart, today: d });
    if (sug && !firstNag) firstNag = `${d} (${sug.reason})`;
  }
  note(`weights seen: ${[...ws].join(', ')}; first suggestion: ${firstNag}`);
  assert.equal(ws.size, 1); assert.match(firstNag || '', /long_block/);
  const nagDay = firstNag.slice(0, 10);
  assert.ok(daysBetweenLocalDateKeys('2026-09-01', nagDay) >= 70, `not before 10 weeks (${nagDay})`);
});

// ═════════════════════════════════════════════════════════════════════════════
console.log('\nRANDOMISED STRESS (2,000 histories)');

scenario('Invariants hold for random histories, breaks, trips and recovery weeks', () => {
  let seed = 42; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pick = a => a[Math.floor(rnd() * a.length)];
  const exIds = ['one_arm_row', 'lateral_raise', 'goblet_squat', 'push_up', 'plank', 'face_pull', 'incline_db_press'];
  let checks = 0;
  for (let n = 0; n < 2000; n++) {
    const id = pick(exIds); const ex = makeWorkoutExercise(id, pick(['lose_fat', 'build_muscle', 'general_fitness']));
    const logs = []; let d = '2026-06-01';
    const sessions = 1 + Math.floor(rnd() * 6);
    for (let k = 0; k < sessions; k++) {
      d = addDays(d, 1 + Math.floor(rnd() * 30));
      const w = /dumbbell/i.test(ex.equipment) ? pick([1, 3, 5, 7.75, 11.75, 16.75, 21.75]) : 0;
      for (let sN = 1; sN <= 3; sN++) logs.push({ date: d, exerciseId: id, setNumber: sN, weight: w, reps: 5 + Math.floor(rnd() * 20), feedback: pick(['easy', 'good', 'hard']), ...(rnd() < 0.15 ? { deload: true } : {}) });
    }
    const t = addDays(d, 1 + Math.floor(rnd() * 90)); setToday(t);
    const ease = rnd() < 0.5 ? { date: addDays(d, 1), factor: pick([0.5, 0.65, 0.7, 0.85, 0.91]), mode: pick(['auto', 'light', 'fresh', 'travel']), weeksOff: 5 } : null;
    const isDeload = rnd() < 0.2;
    const w = getNextSessionWeight(logs, ex, t, isDeload, ease);
    const ramp = getRamp(logs, ex, t, ease);
    const ref = ramp?.repReference || referenceSession(sessionsFor(logs, id, t));
    const { min, max } = parseRepRange(ex.reps);
    const easing = !!ramp?.easing || isDeload;
    assert.ok(w == null || (Number.isFinite(w) && w >= 0), `weight ${w}`);
    if (/dumbbell/i.test(ex.equipment) && w != null) assert.ok(w > 0, 'dumbbell weight > 0');
    if (ramp) assert.ok(ramp.weight <= ramp.preWeight + 2.5 && ramp.step >= 1 && ramp.step <= 3, JSON.stringify(ramp));
    for (let i = 0; i < 3; i++) {
      const p = getRepPrediction(ref, i, w, { easing, repMin: min, repMax: max, timed: isTimed(ex.reps) });
      if (p != null) {
        assert.ok(Number.isInteger(p) && p >= 1, `target ${p}`);
        if (easing && isFinite(max)) assert.ok(p <= max && p >= min, `easing target ${p} outside ${ex.reps}`);
        assert.ok(['easy', 'good', 'hard'].includes(deriveFeedback(String(p), ex.reps, i === 2, p)));
        assert.notEqual(deriveFeedback(String(p), ex.reps, i === 2, p), 'hard', 'hitting your target is never tough');
      }
      checks++;
    }
  }
  note(`${checks} checks`);
});

// ═════════════════════════════════════════════════════════════════════════════
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} scenarios passed`);
if (failed.length) process.exit(1);
