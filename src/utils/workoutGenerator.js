import { EXERCISES, POSTURE_WARMUPS, POSTURE_COOLDOWNS } from '../data/exerciseLibrary';
import { getActiveTrip } from './recovery';

const ALL_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const COLORS = {
  push:  '#E8710A',   // orange
  pull:  '#2F6BEA',   // blue
  legs:  '#00A693',   // teal
  full:  '#D63F76',   // raspberry
  core:  '#D99A06',   // amber
  upper: '#F08A24',   // light orange
  lower: '#1297BF',   // cyan
  travel: '#C27C0E',  // travel amber
};

// Priority-ordered exercise IDs per workout slot
const PRIORITY = {
  push: [
    ['incline_db_press', 'db_press', 'decline_push_up', 'push_up'],
    ['db_shoulder_press', 'pike_push_up'],
    ['lateral_raise', 'band_pull_apart'],
    ['db_tricep_extension', 'tricep_kickback', 'diamond_push_up'],
    ['incline_push_up', 'band_pull_apart'],
  ],
  pull: [
    ['one_arm_row', 'bent_over_row', 'pull_up', 'chin_up', 'inverted_row'],
    ['face_pull', 'rear_delt_fly', 'band_row'],
    ['bicep_curl', 'hammer_curl', 'superman'],
    ['pull_up', 'chin_up', 'band_row', 'inverted_row', 'superman'],
    ['hammer_curl', 'bicep_curl', 'rear_delt_fly'],
  ],
  legs: [
    ['goblet_squat', 'bulgarian_split_squat', 'bodyweight_squat'],
    ['rdl', 'hip_thrust', 'glute_bridge'],
    ['db_reverse_lunge', 'reverse_lunge'],
    ['plank', 'dead_bug'],
    ['bird_dog', 'dead_bug', 'side_plank'],
  ],
  core: [
    ['plank', 'dead_bug'],
    ['side_plank', 'side_plank_hip_dip'],
    ['bird_dog', 'dead_bug'],
    ['hollow_hold', 'leg_raise'],
    ['leg_raise', 'hollow_hold'],
  ],
};

// upper = push compounds + pull compounds
const UPPER_SLOTS = [
  ['incline_db_press', 'db_press', 'push_up'],
  ['one_arm_row', 'bent_over_row', 'inverted_row'],
  ['db_shoulder_press', 'pike_push_up'],
  ['face_pull', 'rear_delt_fly', 'band_pull_apart'],
  ['bicep_curl', 'hammer_curl'],
  ['db_tricep_extension', 'diamond_push_up'],
];

// lower = legs + core
const LOWER_SLOTS = [
  ['goblet_squat', 'bulgarian_split_squat', 'bodyweight_squat'],
  ['rdl', 'hip_thrust', 'glute_bridge'],
  ['db_reverse_lunge', 'reverse_lunge'],
  ['plank', 'dead_bug'],
  ['side_plank', 'bird_dog'],
];

// full = mix of all
const FULL_SLOTS = [
  ['push_up', 'incline_db_press', 'db_press'],
  ['one_arm_row', 'bent_over_row', 'inverted_row'],
  ['goblet_squat', 'bodyweight_squat'],
  ['rdl', 'glute_bridge'],
  ['plank', 'dead_bug'],
  ['db_shoulder_press', 'lateral_raise', 'pike_push_up'],
];

// travel = one full-body session repeated 2–3x a week while away. Ordered so a
// bodyweight-only kit still covers squat, hinge, push, pull, lunge and core.
// Six moves, no shoulder-only slot (pike push-ups load the lower back when
// hamstrings are tight) — push-ups already cover the shoulders.
const TRAVEL_SLOTS = [
  ['bodyweight_squat'],
  ['push_up', 'incline_push_up'],
  ['band_row', 'inverted_row'],
  ['reverse_lunge'],
  ['glute_bridge'],
  ['plank', 'dead_bug'],
];

// Bodyweight (or band) alternatives for each travel exercise, gentlest first.
// Keyed by the exercise the plan picked; the user's choice is remembered in
// state.travelSwaps and applied every time the travel plan is built.
export const TRAVEL_ALTERNATIVES = {
  bodyweight_squat: ['wall_sit', 'reverse_lunge'],
  push_up:          ['incline_push_up', 'knee_push_up', 'wall_slide'],
  incline_push_up:  ['knee_push_up', 'push_up', 'wall_slide'],
  band_row:         ['inverted_row', 'superman', 'band_pull_apart'],
  inverted_row:     ['superman', 'band_row', 'band_pull_apart'],
  reverse_lunge:    ['bodyweight_squat', 'wall_sit'],
  glute_bridge:     ['bird_dog', 'superman'],
  plank:            ['dead_bug', 'bird_dog', 'side_plank'],
  dead_bug:         ['plank', 'bird_dog', 'side_plank'],
};

const TRAVEL_REST = '30s';

// Training days for each travel frequency — spread out so there's always a
// rest day between sessions.
const TRAVEL_DAYS = {
  2: ['Tuesday', 'Friday'],
  3: ['Monday', 'Wednesday', 'Friday'],
};

function canDo(exerciseId, equipment) {
  const ex = EXERCISES[exerciseId];
  if (!ex) return false;
  return ex.equipment.every(e => equipment.includes(e));
}

function meetsLevel(exerciseId, fitnessLevel) {
  const ex = EXERCISES[exerciseId];
  if (!ex) return false;
  const levels = { beginner: 0, intermediate: 1, advanced: 2 };
  return (levels[ex.difficulty] ?? 0) <= (levels[fitnessLevel] ?? 1);
}

function pickFromSlots(slots, equipment, fitnessLevel) {
  return slots.map(slot => {
    const id = slot.find(id => canDo(id, equipment) && meetsLevel(id, fitnessLevel));
    return id ? EXERCISES[id] : null;
  }).filter(Boolean);
}

function toWorkoutExercise(ex, primaryGoal) {
  const out = toWorkoutExerciseBase(ex, primaryGoal);
  // Holds (plank, wall sit…) are prescribed in seconds, not reps.
  return ex.timed ? { ...out, reps: ex.timed } : out;
}

function toWorkoutExerciseBase(ex, primaryGoal) {
  const isStrength = primaryGoal === 'build_muscle';
  const isFatLoss = primaryGoal === 'lose_fat' || primaryGoal === 'endurance';
  let sets, reps, rest;
  if (isStrength) {
    sets = ex.isCompound ? 4 : 3;
    reps = ex.isCompound ? '5-8' : '8-12';
    rest = ex.isCompound ? '90s' : '60s';
  } else if (isFatLoss) {
    sets = 3;
    reps = ex.isCompound ? '12-15' : '15-20';
    rest = '45s';
  } else {
    sets = ex.isCompound ? 3 : 3;
    reps = ex.isCompound ? '8-12' : '10-15';
    rest = ex.isCompound ? '60s' : '45s';
  }
  return {
    id: ex.id,
    name: ex.name,
    sets,
    reps,
    rest,
    equipment: ex.equipment.length ? ex.equipment.map(e => e.replace('_', ' ')).join(', ') : 'Bodyweight',
    muscles: ex.muscles,
    tips: ex.steps[0] || '',
    postureNote: ex.postureNote,
    steps: ex.steps,
    mistakes: ex.mistakes,
  };
}

// Build a single workout-exercise from a library id, using the same set/rep
// scheme the generator would apply. Used for on-the-fly exercise swaps.
export function makeWorkoutExercise(exerciseId, primaryGoal = 'general_fitness') {
  const ex = EXERCISES[exerciseId];
  if (!ex) return null;
  return toWorkoutExercise(ex, primaryGoal);
}

function getPostureWarmup(type, jobType) {
  const block = POSTURE_WARMUPS[type] || POSTURE_WARMUPS.full;
  return jobType === 'desk' ? block : block.slice(0, 1);
}

function getPostureCooldown(type, jobType) {
  const block = POSTURE_COOLDOWNS[type] || POSTURE_COOLDOWNS.full;
  return jobType === 'desk' ? block : block.slice(0, 1);
}

function buildWorkout(type, equipment, fitnessLevel, primaryGoal, jobType) {
  let slots, name, focus, warmupKey, cooldownKey;

  switch (type) {
    case 'push':
      slots = PRIORITY.push;
      name = 'Push Day';
      focus = 'Chest · Shoulders · Triceps';
      warmupKey = 'push'; cooldownKey = 'push';
      break;
    case 'pull':
      slots = PRIORITY.pull;
      name = 'Pull Day';
      focus = 'Back · Biceps · Rear Delts';
      warmupKey = 'pull'; cooldownKey = 'pull';
      break;
    case 'legs':
      slots = PRIORITY.legs;
      name = 'Legs & Core';
      focus = 'Quads · Hamstrings · Glutes · Core';
      warmupKey = 'legs'; cooldownKey = 'legs';
      break;
    case 'core':
      slots = PRIORITY.core;
      name = 'Core Day';
      focus = 'Abs · Obliques · Lower Back';
      warmupKey = 'legs'; cooldownKey = 'legs';
      break;
    case 'upper':
      slots = UPPER_SLOTS;
      name = 'Upper Body';
      focus = 'Chest · Back · Shoulders · Arms';
      warmupKey = 'full'; cooldownKey = 'full';
      break;
    case 'lower':
      slots = LOWER_SLOTS;
      name = 'Lower Body';
      focus = 'Quads · Hamstrings · Glutes · Core';
      warmupKey = 'legs'; cooldownKey = 'legs';
      break;
    case 'travel':
      slots = TRAVEL_SLOTS;
      name = 'Travel Workout';
      focus = 'Full body · no gym needed';
      warmupKey = 'travel'; cooldownKey = 'travel';
      break;
    case 'full':
    default:
      slots = FULL_SLOTS;
      name = 'Full Body';
      focus = 'Chest · Back · Legs · Core';
      warmupKey = 'full'; cooldownKey = 'full';
      break;
  }

  const rawExercises = pickFromSlots(slots, equipment, fitnessLevel);
  const exercises = rawExercises.map(ex => toWorkoutExercise(ex, primaryGoal));

  const durationMin = 35 + exercises.length * 5;
  const durationMax = durationMin + 10;

  return {
    id: type,
    name,
    focus,
    color: COLORS[type] || COLORS.full,
    duration: `${durationMin}-${durationMax} min`,
    postureWarmup: getPostureWarmup(warmupKey, jobType),
    exercises,
    postureCooldown: getPostureCooldown(cooldownKey, jobType),
  };
}

function getWorkoutTypeSequence(count) {
  switch (count) {
    case 1:  return ['full'];
    case 2:  return ['upper', 'lower'];
    case 3:  return ['push', 'pull', 'legs'];
    case 4:  return ['push', 'pull', 'legs', 'full'];
    case 5:  return ['push', 'pull', 'legs', 'full', 'core'];
    case 6:  return ['push', 'pull', 'legs', 'push', 'pull', 'legs'];
    default: return ['full'];
  }
}

export function generateWorkoutPlan(userProfile) {
  const {
    equipment = [],
    fitnessLevel = 'beginner',
    goals = ['general_fitness'],
    workoutDaysPerWeek = 4,
    restDays = [],
    jobType = 'desk',
  } = userProfile;

  const primaryGoal = goals[0] || 'general_fitness';
  const requestedDays = Math.max(1, Math.min(6, workoutDaysPerWeek));

  // Training days = all days minus chosen rest days, capped at workoutDaysPerWeek
  const availableTrainingDays = ALL_DAYS.filter(d => !restDays.includes(d));
  const trainingDays = ALL_DAYS
    .filter(d => !restDays.includes(d))
    .slice(0, requestedDays);

  const typeSequence = getWorkoutTypeSequence(trainingDays.length);

  // Build schedule map
  const schedule = {};
  ALL_DAYS.forEach(d => { schedule[d] = null; });
  trainingDays.forEach((day, i) => {
    schedule[day] = typeSequence[i] || 'full';
  });

  // Build unique workouts (deduplicate type keys)
  const uniqueTypes = [...new Set(typeSequence)];
  const workouts = {};
  uniqueTypes.forEach(type => {
    workouts[type] = buildWorkout(type, equipment, fitnessLevel, primaryGoal, jobType);
  });

  return {
    schedule,
    workouts,
    generatedAt: Date.now(),
    requestedDays,
    actualTrainingDays: trainingDays.length,
    restDays,
    warnings: availableTrainingDays.length < requestedDays
      ? [`Only ${availableTrainingDays.length} training days are available after selected rest days.`]
      : [],
  };
}

// Plan used while travel mode is active. kit: 'bodyweight' | 'band' | 'gym'.
// 'gym' keeps the normal plan — only the programme week pauses.
// travelSwaps: { [plannedExerciseId]: chosenAlternativeId }.
export function generateTravelPlan(userProfile, trip, travelSwaps = {}) {
  if (!trip || trip.kit === 'gym') return null;
  const equipment = trip.kit === 'band' ? ['resistance_band'] : [];
  const days = TRAVEL_DAYS[trip.daysPerWeek] || TRAVEL_DAYS[3];
  const {
    fitnessLevel = 'beginner',
    goals = ['general_fitness'],
    jobType = 'desk',
  } = userProfile || {};
  const primaryGoal = goals[0] || 'general_fitness';
  const workout = buildWorkout('travel', equipment, fitnessLevel, primaryGoal, jobType);

  // Two swaps can't both land on the same move (e.g. squat and lunge → wall sit).
  const used = new Set(workout.exercises.map(e => e.id));
  workout.exercises = workout.exercises.map(planned => {
    const altId = travelSwaps?.[planned.id];
    const allowed = altId && !used.has(altId)
      && getTravelSwapOptions(planned.id, equipment).includes(altId);
    if (!allowed) return travelise(planned);
    used.delete(planned.id);
    used.add(altId);
    return { ...makeTravelExercise(altId, primaryGoal), swappedFrom: planned.id, swappedFromName: planned.name };
  });
  // The full warm-up and cool-down — both matter more, not less, when
  // you're training on a hotel floor after a flight.
  workout.postureWarmup = POSTURE_WARMUPS.travel;
  workout.postureCooldown = POSTURE_COOLDOWNS.travel;
  workout.duration = estimateTravelDuration(workout.exercises);

  const schedule = {};
  ALL_DAYS.forEach(d => { schedule[d] = days.includes(d) ? 'travel' : null; });
  return {
    schedule,
    workouts: { travel: workout },
    generatedAt: Date.now(),
    requestedDays: days.length,
    actualTrainingDays: days.length,
    restDays: ALL_DAYS.filter(d => !days.includes(d)),
    warnings: [],
    isTravel: true,
  };
}

// Travel sessions: 3 sets max, 30s rest — short enough to fit around a trip.
function travelise(ex) {
  return { ...ex, sets: Math.min(ex.sets, 3), rest: TRAVEL_REST };
}

export function makeTravelExercise(exerciseId, primaryGoal = 'general_fitness') {
  const ex = makeWorkoutExercise(exerciseId, primaryGoal);
  return ex ? travelise(ex) : null;
}

// Alternatives you can swap a planned travel exercise for: must suit the kit
// you packed and not already be in today's session.
export function getTravelSwapOptions(plannedId, equipment, sessionExercises = []) {
  const inSession = new Set(sessionExercises.map(e => e.id));
  return (TRAVEL_ALTERNATIVES[plannedId] || []).filter(id => {
    const ex = EXERCISES[id];
    return ex && !inSession.has(id) && ex.equipment.every(e => equipment.includes(e));
  });
}

// ~40s per working set + rest, plus 5 min warm-up and 4 min cool-down.
function estimateTravelDuration(exercises) {
  const sets = exercises.reduce((n, e) => n + (e.sets || 0), 0);
  const restSec = parseInt(TRAVEL_REST, 10);
  const mins = Math.round((sets * (40 + restSec)) / 60) + 9;
  return `${mins - 3}-${mins + 2} min`;
}

// The plan that applies on a given date: the travel plan during a trip,
// otherwise the user's normal plan.
export function getPlanForDate(state, dateKey) {
  const trip = getActiveTrip(state.trips, dateKey);
  if (trip) return generateTravelPlan(state.userProfile, trip, state.travelSwaps) || withCurrentColors(state.generatedPlan);
  return withCurrentColors(state.generatedPlan);
}

// Saved plans carry the colour they were generated with; repaint them with the
// current palette so a redesign doesn't need a "Regenerate plan" tap.
const repainted = new WeakMap();
function withCurrentColors(plan) {
  if (!plan?.workouts) return plan ?? null;
  if (repainted.has(plan)) return repainted.get(plan);
  const workouts = {};
  Object.entries(plan.workouts).forEach(([id, w]) => {
    workouts[id] = COLORS[id] ? { ...w, color: COLORS[id] } : w;
  });
  const next = { ...plan, workouts };
  repainted.set(plan, next);
  return next;
}
