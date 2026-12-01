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
  const weight = getNextSessionWeight(logs, ex, date, mod.isDeload, loadEase);
  const w = weight ?? 10; // first session: user picks 10 kg
  const rows = [];
  for (let i = 0; i < ex.sets; i++) {
    const target = getRepPrediction(ref, i, w, { easing, repMin, repMax });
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
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} scenarios passed`);
if (failed.length) process.exit(1);
