import React, { useState, useEffect, useRef } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, Alert, Modal, TextInput, ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useApp } from '../context/AppContext';
import { POSTURE_EXERCISES } from '../data/workoutData';
import { colors } from '../theme/colors';
import { themedStyles, themed } from '../theme/themed';
import { toLocalDateKey, fromLocalDateKey } from '../utils/date';
import {
  getWeekContext, applyProgression,
  isBandExercise, BAND_SWAPS,
} from '../utils/progression';
import { makeWorkoutExercise, getPlanForDate, getTravelSwapOptions } from '../utils/workoutGenerator';
import { getActiveTrip } from '../utils/recovery';
import { getDumbbellLadder, isTwoDumbbell, snapToLoad, nextLoadUp, nextLoadDown } from '../utils/equipment';
import { EXERCISES } from '../data/exerciseLibrary';
import { getWorkoutSuggestions } from '../services/anthropicService';

// Replace an exercise with its swapped-in alternative (if the user chose one).
// Keeps a breadcrumb back to the original so we can offer "switch back".
function resolveExercise(ex, swaps, primaryGoal) {
  const altId = swaps?.[ex.id];
  if (!altId) return ex;
  const alt = makeWorkoutExercise(altId, primaryGoal);
  if (!alt) return ex;
  return { ...alt, swappedFrom: ex.id, swappedFromName: ex.name };
}

const TABS = ['Today', 'Weekly', 'Posture Guide'];
const DAYS_ORDER = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function getTodayKey() {
  const d = new Date().getDay();
  return DAYS_ORDER[d === 0 ? 6 : d - 1];
}

export default function WorkoutScreen({ route }) {
  const { state, dispatch } = useApp();
  const [activeTab, setActiveTab] = useState(0);
  const [expandedId, setExpandedId] = useState(null);
  const [infoExercise, setInfoExercise] = useState(null);
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);

  useEffect(() => {
    if (route?.params?.tab === 'posture') setActiveTab(2);
    else if (route?.params?.tab === 'today') setActiveTab(0);
  }, [route?.params]);

  useEffect(() => {
    return () => { if (toastTimer.current) clearTimeout(toastTimer.current); };
  }, []);

  function showToast(message, undoFn) {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ message, undoFn });
    toastTimer.current = setTimeout(() => setToast(null), 4000);
  }

  function handleUndo() {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = null;
    const undoFn = toast?.undoFn;
    setToast(null);
    undoFn?.();
  }

  const { progress, userProfile } = state;
  // During a trip this is the short travel plan; otherwise the normal plan.
  const generatedPlan = getPlanForDate(state, toLocalDateKey());
  const todayKey = getTodayKey();
  const todayWorkoutId = generatedPlan?.schedule?.[todayKey] ?? null;
  const todayWorkout = todayWorkoutId ? generatedPlan?.workouts?.[todayWorkoutId] : null;

  const totalDays = generatedPlan
    ? Object.values(generatedPlan.schedule).filter(Boolean).length
    : 0;

  function markComplete() {
    const date = toLocalDateKey();
    const alreadyDone = progress.completedWorkouts.some(w => w.date === date);
    if (alreadyDone) {
      Alert.alert('Already done!', "You already crushed this one today. Rest up.");
      return;
    }
    dispatch({ type: 'LOG_WORKOUT', payload: { date, type: todayWorkoutId } });
    Alert.alert(`${todayWorkout?.name || 'Session'} done! 💪`, "Nice work. It's in the books.");
  }

  return (
    <SafeAreaView style={s.safe} edges={['top']}>
      <View style={s.header}>
        <Text style={s.title}>Workouts</Text>
        <Text style={s.subtitle}>
          {generatedPlan?.isTravel
            ? `Travel mode · ${totalDays} short sessions a week`
            : `${totalDays > 0 ? `${totalDays}-day split` : 'No plan yet'} · personalised for ${userProfile.name || 'you'}`}
        </Text>
      </View>

      <View style={s.tabBar}>
        {TABS.map((tab, i) => (
          <TouchableOpacity
            key={tab}
            style={[s.tab, activeTab === i && s.tabActive]}
            onPress={() => setActiveTab(i)}
          >
            <Text style={[s.tabText, activeTab === i && s.tabTextActive]}>{tab}</Text>
          </TouchableOpacity>
        ))}
      </View>

      <ScrollView style={s.scroll} showsVerticalScrollIndicator={false}>
        {activeTab === 0 && (
          <TodayTab
            workout={todayWorkout}
            dayName={todayKey}
            expandedId={expandedId}
            setExpandedId={setExpandedId}
            onComplete={markComplete}
            completedWorkouts={progress.completedWorkouts}
            onInfo={setInfoExercise}
            onSetSaved={showToast}
            onGoToPosture={() => setActiveTab(2)}
          />
        )}
        {activeTab === 1 && (
          <WeeklyTab
            generatedPlan={generatedPlan}
            completedWorkouts={progress.completedWorkouts}
          />
        )}
        {activeTab === 2 && (
          <PostureGuideTab expandedId={expandedId} setExpandedId={setExpandedId} />
        )}
        <View style={{ height: 24 }} />
      </ScrollView>

      <ExerciseInfoModal exercise={infoExercise} onClose={() => setInfoExercise(null)} />
      {toast && (
        <View style={s.toastWrap}>
          <View style={s.toastRow}>
            <Text style={s.toastText} numberOfLines={1}>{toast.message}</Text>
            <TouchableOpacity onPress={handleUndo} style={s.toastUndoBtn}>
              <Text style={s.toastUndoText}>Undo</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}
    </SafeAreaView>
  );
}

/* ─── Today Tab ─────────────────────────────────────────────────── */

function makeEmptySets(exercise, setLogs, today) {
  return Array.from({ length: exercise.sets }, (_, idx) => {
    const savedLog = setLogs.find(log =>
      log.date === today &&
      log.exerciseId === exercise.id &&
      log.setNumber === idx + 1
    );
    return savedLog
      ? {
          weight: String(savedLog.weight),
          reps: String(savedLog.reps),
          feedback: savedLog.feedback,
          saved: true,
        }
      : { weight: '', reps: '', feedback: null, saved: false };
  });
}

const PHASE_COLORS = themed(() => ({
  'Foundation': colors.info,
  'Build':      colors.accent,
  'Strength':   colors.secondary,
  'Complete':   colors.warning,
  'Deload':     colors.success,
  'Consolidate': colors.info,
  'Travel':     colors.warning,
}));

function TodayTab({ workout, dayName, expandedId, setExpandedId, onComplete, completedWorkouts, onInfo, onSetSaved, onGoToPosture }) {
  const { state, dispatch } = useApp();
  const [allSetData, setAllSetData] = React.useState({});
  const [completedExercises, setCompletedExercises] = React.useState(new Set());
  const [aiSuggestions, setAiSuggestions] = React.useState({});
  const [aiLoading, setAiLoading] = React.useState(false);
  const [aiError, setAiError] = React.useState(null);
  const today = toLocalDateKey();
  const isDone = completedWorkouts.some(w => w.date === today);

  const primaryGoal = state.userProfile?.goals?.[0] || 'general_fitness';

  // The 12-week programme restarts at week 1 from the restart date, so a long
  // layoff doesn't leave you mid-cycle (or on a phantom deload week). Trip days
  // are paused, and deloads are adaptive unless the user chose fixed ones.
  // `restart` here is the load ease in force — a programme restart, or the
  // milder one applied when you come home from a trip.
  const { programWeek, mod, loadEase: restart } = getWeekContext(state, today);
  // Swaps point at dumbbell alternatives, which you won't have while travelling.
  const swaps = mod.isTravel ? {} : (state.swaps || {});
  const activeTrip = getActiveTrip(state.trips, today);
  const tripEquipment = activeTrip?.kit === 'band' ? ['resistance_band'] : [];

  // "Ramp" = the eased-in block right after a restart, until a full session has
  // been completed on/after the restart date. Keyed on completed workouts (not
  // individual set logs) so it stays stable through the whole comeback session
  // rather than flipping the instant the first set is saved. During it we defer
  // to deterministic eased loads and skip the AI so nothing pushes weights up.
  const rampActive = !!restart && (restart.factor ?? 1) < 1.0 && !completedWorkouts.some(w => w.date >= restart.date);

  // Fetch AI starting-weight suggestions once per session load (gated on API key).
  // Completed sets are never overwritten — suggestions only feed input placeholders.
  React.useEffect(() => {
    // On deload weeks and during a post-break ramp the app enforces
    // deterministic lighter loads, so skip the AI call entirely — it must not
    // override the recovery week or push a returning athlete up too fast.
    if (!workout?.exercises?.length || !state.apiKey || mod.isDeload || rampActive) {
      setAiSuggestions({});
      setAiLoading(false);
      setAiError(null);
      return;
    }
    let cancelled = false;
    setAiLoading(true);
    setAiError(null);
    // Progressed + swapped exercises, not the raw plan — otherwise the AI is
    // told this week's base rep target (e.g. "12-15") instead of the actual
    // phase-adjusted one shown on screen (e.g. "11-14"), and is blind to any
    // exercise swap, undermining its own "reps ran past target" judgement.
    const aiExercises = workout.exercises.map(orig => applyProgression(resolveExercise(orig, swaps, primaryGoal), mod));
    getWorkoutSuggestions(aiExercises, state.progress.setLogs || [], state.userProfile, state.apiKey)
      .then(res => {
        if (cancelled) return;
        if (res?.suggestions) {
          const map = {};
          res.suggestions.forEach(sug => {
            if (sug.weight != null) map[sug.id] = { weight: sug.weight, reason: sug.reason };
          });
          setAiSuggestions(map);
        } else if (res?.error) {
          setAiError(res.message || 'AI request failed');
        }
      })
      .catch(e => { if (!cancelled) setAiError(e?.message || 'AI request failed'); })
      .finally(() => { if (!cancelled) setAiLoading(false); });
    return () => { cancelled = true; };
    // Re-run only when the workout, key, deload, or ramp state changes — not on every set log.
  }, [workout?.id, state.apiKey, mod.isDeload, rampActive]);

  function getSetData(exercise) {
    const setLogs = state.progress.setLogs || [];
    const cached = allSetData[exercise.id];
    if (!cached) return makeEmptySets(exercise, setLogs, today);
    if (cached.length < exercise.sets) {
      return [...cached, ...Array.from({ length: exercise.sets - cached.length }, () => ({ weight: '', reps: '', feedback: null, saved: false }))];
    }
    return cached.slice(0, exercise.sets);
  }

  function handleSetDataChange(exerciseId, newSets) {
    setAllSetData(prev => ({ ...prev, [exerciseId]: newSets }));
  }

  function toggleExercise(id) {
    setCompletedExercises(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const totalExercises = workout?.exercises?.length || 0;
  const doneCount = completedExercises.size;

  function handleComplete() {
    if (isDone) { onComplete(); return; }
    const notDone = totalExercises - doneCount;
    const title = notDone > 0 ? `${notDone} exercise${notDone > 1 ? 's' : ''} remaining` : 'Log this session?';
    const message = notDone > 0
      ? `You've ticked ${doneCount} of ${totalExercises} exercises. Log the session anyway?`
      : "Great work. Ready to lock in today's session?";
    Alert.alert(title, message, [
      { text: notDone > 0 ? 'Keep going' : 'Not yet', style: 'cancel' },
      { text: 'Log it', onPress: onComplete },
    ]);
  }

  if (!workout) {
    const travelling = !!getActiveTrip(state.trips, today);
    return (
      <View style={s.restContainer}>
        <Text style={{ fontSize: 48 }}>{travelling ? '🧳' : '😴'}</Text>
        <Text style={s.restTitle}>{travelling ? 'Travel Rest Day' : 'Rest Day'}</Text>
        <Text style={s.restSubtitle}>
          {dayName} · {travelling ? 'Programme paused while you\'re away' : 'Muscle growth happens during recovery'}
        </Text>
        <View style={s.restTip}>
          <Ionicons name="information-circle-outline" size={16} color={colors.info} style={{ marginRight: 8 }} />
          <Text style={s.restTipText}>
            {travelling
              ? 'Aim for 8–10k steps today — walking is the easiest way to stay on track while away. Enjoy the trip.'
              : 'Use today for a 10-min walk, light stretching, or the Posture Guide routine. Recovery is part of the programme.'}
          </Text>
        </View>
        <TouchableOpacity style={[s.postureLinkBanner, { width: '100%', marginTop: 16 }]} onPress={onGoToPosture} activeOpacity={0.8}>
          <View style={s.postureLinkIconWrap}>
            <Ionicons name="body-outline" size={18} color={colors.info} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={s.postureLinkTitle}>Posture Guide</Text>
            <Text style={s.postureLinkSub}>Critical exercises — also do at your desk</Text>
          </View>
          <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View style={{ paddingHorizontal: 16 }}>
      <View style={[s.workoutHeader, { borderTopColor: workout.color }]}>
        <View style={{ flex: 1 }}>
          <Text style={s.workoutDay}>{dayName}</Text>
          <Text style={s.workoutName}>{workout.name}</Text>
          <Text style={s.workoutFocus}>{workout.focus}</Text>
        </View>
        <View style={s.durationBadge}>
          <Ionicons name="time-outline" size={13} color={colors.textSec} />
          <Text style={s.durationText}>{workout.duration}</Text>
        </View>
      </View>

      {workout.postureWarmup?.length > 0 && (
        <PostureBlock
          title={mod.isTravel ? 'Warm-Up' : 'Posture Warm-Up'}
          subtitle={mod.isTravel ? '5 min · gets sore legs and chest moving first' : '5 min · do this before you start'}
          icon="body"
          iconColor={colors.info}
          items={workout.postureWarmup}
          expandedId={expandedId}
          setExpandedId={setExpandedId}
          blockColor={colors.info}
        />
      )}

      {rampActive && (
        <View style={s.restartBanner}>
          <View style={s.restartBadge}>
            <Ionicons name="refresh" size={13} color={colors.onAccent} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={s.restartTitle}>{restart?.mode === 'travel' ? 'Welcome home' : 'Easing back in'}</Text>
            <Text style={s.restartSub}>
              Loads set ~{Math.round((1 - (restart?.factor ?? 1)) * 100)}% lighter after {restart?.mode === 'travel' ? 'your trip' : `${restart?.weeksOff ?? 0} week${(restart?.weeksOff ?? 0) === 1 ? '' : 's'} off`}.
              {' '}Hit these clean and they climb back fast.
            </Text>
          </View>
        </View>
      )}

      <View style={[s.progressionBanner, { borderColor: (PHASE_COLORS[mod.label] || colors.accent) + '50' }]}>
        <View style={s.progressionLeft}>
          <Text style={s.progressionWeek}>
            {mod.isTravel ? `Paused at week ${Math.min(programWeek, 12)}` : `Week ${Math.min(programWeek, 12)} of 12`}
          </Text>
          <View style={[s.progressionPill, { backgroundColor: (PHASE_COLORS[mod.label] || colors.accent) + '22' }]}>
            <Text style={[s.progressionPillText, { color: PHASE_COLORS[mod.label] || colors.accent }]}>{mod.label}</Text>
          </View>
        </View>
        <Text style={s.progressionPhase}>{mod.phase}</Text>
      </View>

      <SectionLabel text="Main Workout" icon="barbell-outline" color={workout.color} />

      {totalExercises > 0 && (
        <View style={s.exProgress}>
          <Text style={s.exProgressText}>{doneCount} of {totalExercises} exercises done</Text>
          <View style={s.exProgressTrack}>
            <View style={[s.exProgressFill, { width: `${Math.round((doneCount / totalExercises) * 100)}%` }]} />
          </View>
        </View>
      )}

      {workout.exercises?.map(orig => {
        const ex = resolveExercise(orig, swaps, primaryGoal);
        const progressedEx = applyProgression(ex, mod);
        const isCompleted = completedExercises.has(orig.id);
        // Offer the dumbbell swap unless its target is already in today's session.
        const swapCandidate = BAND_SWAPS[orig.id];
        const swapCollision = swapCandidate && workout.exercises.some(e => e.id === swapCandidate);
        const swapToId = mod.isTravel || ex.swappedFrom || swapCollision ? null : swapCandidate;

        // Swap choices. Travel: any bodyweight/band alternative for the planned
        // move that isn't already in today's session. Normal: band → dumbbell.
        let swapOptions = [];
        let swapBackLabel = null;
        let onSwap;
        if (mod.isTravel) {
          const plannedId = orig.swappedFrom || orig.id;
          const others = workout.exercises.filter(e => e.id !== orig.id);
          swapOptions = getTravelSwapOptions(plannedId, tripEquipment, others)
            .filter(id => id !== orig.id)
            .map(id => ({ id, label: EXERCISES[id]?.name }));
          swapBackLabel = orig.swappedFrom ? orig.swappedFromName : null;
          onSwap = (toId) => dispatch({ type: 'SET_TRAVEL_SWAP', payload: { from: plannedId, to: toId } });
        } else {
          if (swapToId) swapOptions = [{ id: swapToId, label: `${EXERCISES[swapToId]?.name} (dumbbells)` }];
          swapBackLabel = ex.swappedFrom ? `${EXERCISES[ex.swappedFrom]?.name} (band)` : null;
          onSwap = (toId) => dispatch({ type: 'SET_SWAP', payload: { from: orig.id, to: toId } });
        }
        return (
          <ExerciseCard
            key={orig.id}
            exercise={progressedEx}
            expanded={expandedId === orig.id}
            onToggle={() => setExpandedId(expandedId === orig.id ? null : orig.id)}
            accentColor={workout.color}
            onInfo={() => onInfo(ex)}
            isToday
            setData={getSetData(progressedEx)}
            onSetDataChange={(newSets) => handleSetDataChange(progressedEx.id, newSets)}
            isDeload={mod.isDeload}
            isCompleted={isCompleted}
            onToggleComplete={() => toggleExercise(orig.id)}
            onSetSaved={onSetSaved}
            aiSuggestion={aiSuggestions[progressedEx.id]}
            aiLoading={aiLoading && !!state.apiKey}
            aiError={aiError}
            restart={restart}
            isBand={isBandExercise(ex.equipment)}
            swapOptions={swapOptions}
            swapBackLabel={swapBackLabel}
            isSwapped={!!ex.swappedFrom}
            onSwap={onSwap}
          />
        );
      })}

      {workout.postureCooldown?.length > 0 && (
        <PostureBlock
          title={mod.isTravel ? 'Cool-Down Stretches' : 'Posture Cooldown'}
          subtitle={mod.isTravel ? '4 min · cuts next-day soreness' : '5 min · finish every session with this'}
          icon="leaf"
          iconColor={colors.success}
          items={workout.postureCooldown}
          expandedId={expandedId}
          setExpandedId={setExpandedId}
          blockColor={colors.success}
        />
      )}

      <TouchableOpacity
        style={[s.completeBtn, isDone && s.completeBtnDone]}
        onPress={handleComplete}
        activeOpacity={0.8}
      >
        <Ionicons name={isDone ? 'checkmark-circle' : 'checkmark-circle-outline'} size={22} color={colors.onAccent} />
        <Text style={s.completeBtnText}>{isDone ? 'Session Done ✓' : 'Done for Today'}</Text>
      </TouchableOpacity>

      <TouchableOpacity style={s.postureLinkBanner} onPress={onGoToPosture} activeOpacity={0.8}>
        <View style={s.postureLinkIconWrap}>
          <Ionicons name="body-outline" size={18} color={colors.info} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.postureLinkTitle}>Posture Guide</Text>
          <Text style={s.postureLinkSub}>Critical exercises — also do at your desk</Text>
        </View>
        <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
      </TouchableOpacity>
    </View>
  );
}

/* ─── Posture Block ─────────────────────────────────────────────── */

function PostureBlock({ title, subtitle, icon, iconColor, items, expandedId, setExpandedId, blockColor }) {
  return (
    <View style={[s.postureBlock, { borderColor: blockColor + '55' }]}>
      <View style={[s.postureBlockHeader, { backgroundColor: blockColor + '18' }]}>
        <Ionicons name={icon} size={16} color={iconColor} />
        <View style={{ flex: 1 }}>
          <Text style={[s.postureBlockTitle, { color: iconColor }]}>{title}</Text>
          <Text style={s.postureBlockSubtitle}>{subtitle}</Text>
        </View>
      </View>
      {items.map(item => (
        <TouchableOpacity
          key={item.id}
          style={s.postureItem}
          onPress={() => setExpandedId(expandedId === item.id ? null : item.id)}
          activeOpacity={0.75}
        >
          <Text style={s.postureItemIcon}>{item.icon}</Text>
          <View style={{ flex: 1 }}>
            <View style={s.postureItemRow}>
              <Text style={s.postureItemName}>{item.name}</Text>
              <Text style={s.postureItemReps}>{item.reps}</Text>
            </View>
            {expandedId === item.id && (
              <Text style={s.postureItemBenefit}>{item.benefit}</Text>
            )}
          </View>
          <Ionicons name={expandedId === item.id ? 'chevron-up' : 'chevron-down'} size={14} color={colors.textMuted} />
        </TouchableOpacity>
      ))}
    </View>
  );
}

/* ─── Section Label ─────────────────────────────────────────────── */

function SectionLabel({ text, icon, color }) {
  return (
    <View style={[s.sectionLabel, { borderLeftColor: color }]}>
      <Ionicons name={icon} size={14} color={color} />
      <Text style={[s.sectionLabelText, { color }]}>{text}</Text>
    </View>
  );
}

/* ─── Exercise Card ─────────────────────────────────────────────── */

function ExerciseCard({ exercise, expanded, onToggle, accentColor, onInfo, isToday, setData, onSetDataChange, isDeload, isCompleted, onToggleComplete, onSetSaved, aiSuggestion, aiLoading, aiError, restart, isBand, swapOptions = [], swapBackLabel, isSwapped, onSwap }) {
  return (
    <TouchableOpacity style={[s.exCard, isCompleted && { opacity: 0.55 }]} onPress={onToggle} activeOpacity={0.8}>
      <View style={s.exCardTop}>
        <View style={[s.exColorBar, { backgroundColor: accentColor }]} />
        <View style={{ flex: 1 }}>
          <View style={s.exNameRow}>
            <Text style={s.exName}>{exercise.name}</Text>
            {isSwapped && (
              <View style={s.swapTag}>
                <Ionicons name="swap-horizontal" size={9} color={colors.info} />
                <Text style={s.swapTagText}>swapped</Text>
              </View>
            )}
          </View>
          <View style={s.exMeta}>
            <Chip text={`${exercise.sets} sets`} />
            <Chip text={exercise.reps} />
            <Chip text={`Rest ${exercise.rest}`} />
          </View>
        </View>
        {onToggleComplete && (
          <TouchableOpacity
            style={s.checkBtn}
            onPress={e => { e.stopPropagation?.(); onToggleComplete(); }}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Ionicons
              name={isCompleted ? 'checkmark-circle' : 'ellipse-outline'}
              size={22}
              color={isCompleted ? colors.success : colors.textMuted}
            />
          </TouchableOpacity>
        )}
        <TouchableOpacity
          style={s.infoBtn}
          onPress={e => { e.stopPropagation?.(); onInfo(); }}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        >
          <Ionicons name="information-circle-outline" size={22} color={colors.info} />
        </TouchableOpacity>
        <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textMuted} style={{ marginLeft: 4 }} />
      </View>
      {expanded && (
        <View style={s.exDetails}>
          <DetailRow icon="body-outline" label="Muscles" value={exercise.muscles} />
          <DetailRow icon="construct-outline" label="Equipment" value={exercise.equipment} />
          <DetailRow icon="bulb-outline" label="Form Tip" value={exercise.tips} />
          {exercise.postureNote && (
            <View style={s.postureNote}>
              <Text style={s.postureNoteText}>{exercise.postureNote}</Text>
            </View>
          )}

          {/* Swap: band → dumbbell at home; any bodyweight alternative while
              travelling. Your choice is remembered for next time. */}
          {(swapOptions.length > 0 || swapBackLabel) && (
            <View style={s.swapBox}>
              <View style={s.swapHead}>
                <Ionicons name="swap-horizontal" size={15} color={colors.info} />
                <Text style={s.swapHeadText}>Doesn't suit you? Swap it</Text>
              </View>
              <View style={s.swapChips}>
                {swapOptions.map(opt => (
                  <TouchableOpacity
                    key={opt.id}
                    style={s.swapChip}
                    onPress={e => { e.stopPropagation?.(); onSwap(opt.id); }}
                    activeOpacity={0.8}
                  >
                    <Text style={s.swapChipText}>{opt.label}</Text>
                  </TouchableOpacity>
                ))}
                {swapBackLabel && (
                  <TouchableOpacity
                    style={[s.swapChip, s.swapChipBack]}
                    onPress={e => { e.stopPropagation?.(); onSwap(null); }}
                    activeOpacity={0.8}
                  >
                    <Ionicons name="arrow-undo" size={13} color={colors.textSec} />
                    <Text style={[s.swapChipText, { color: colors.textSec }]}>Back to {swapBackLabel}</Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>
          )}

          {isToday && <SetLogger exercise={exercise} accentColor={accentColor} sets={setData} onSetsChange={onSetDataChange} isDeload={isDeload} onSetSaved={onSetSaved} aiSuggestion={aiSuggestion} aiLoading={aiLoading} aiError={aiError} restart={restart} isBand={isBand} />}
        </View>
      )}
    </TouchableOpacity>
  );
}

function Chip({ text }) {
  return (
    <View style={s.chip}>
      <Text style={s.chipText}>{text}</Text>
    </View>
  );
}

function DetailRow({ icon, label, value }) {
  return (
    <View style={s.detailRow}>
      <Ionicons name={icon} size={14} color={colors.accentLight} style={{ marginRight: 6, marginTop: 2 }} />
      <View style={{ flex: 1 }}>
        <Text style={s.detailLabel}>{label}</Text>
        <Text style={s.detailValue}>{value}</Text>
      </View>
    </View>
  );
}

/* ─── Weekly Tab ─────────────────────────────────────────────────── */

function WeeklyTab({ generatedPlan, completedWorkouts }) {
  const { state } = useApp();
  const swaps = generatedPlan?.isTravel ? {} : (state.swaps || {});
  const primaryGoal = state.userProfile?.goals?.[0] || 'general_fitness';
  const todayKey = getTodayKey();
  const [expandedDay, setExpandedDay] = React.useState(null);

  if (!generatedPlan) {
    return (
      <View style={{ padding: 24, alignItems: 'center' }}>
        <Text style={{ color: colors.textSec, fontSize: 14 }}>No plan generated yet.</Text>
      </View>
    );
  }

  const { schedule, workouts } = generatedPlan;
  const trainingCount = Object.values(schedule).filter(Boolean).length;

  // Compute this week's dates (Mon–Sun)
  const todayDate = new Date();
  todayDate.setHours(0, 0, 0, 0);
  const sinceMonday = (todayDate.getDay() + 6) % 7;
  const weekDates = {};
  DAYS_ORDER.forEach((day, i) => {
    const d = new Date(todayDate);
    d.setDate(todayDate.getDate() - sinceMonday + i);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    weekDates[day] = `${y}-${m}-${dd}`;
  });

  return (
    <View style={{ paddingHorizontal: 16 }}>
      <View style={s.weekBanner}>
        <Text style={s.weekBannerText}>
          {trainingCount}-day split · tap any day to see exercises
        </Text>
      </View>

      {/* Legend */}
      <View style={s.weekLegend}>
        {[
          { color: colors.success, label: 'Done' },
          { color: colors.accent, label: 'Upcoming' },
          { color: colors.textMuted, label: 'Rest' },
        ].map(({ color, label }) => (
          <View key={label} style={s.weekLegendItem}>
            <View style={[s.weekLegendDot, { backgroundColor: color }]} />
            <Text style={s.weekLegendLabel}>{label}</Text>
          </View>
        ))}
        <View style={s.weekLegendItem}>
          <View style={[s.weekLegendDot, { backgroundColor: 'transparent', borderWidth: 2, borderColor: colors.accent }]} />
          <Text style={s.weekLegendLabel}>Today</Text>
        </View>
      </View>

      {DAYS_ORDER.map(day => {
        const workoutId = schedule[day] ?? null;
        const workout = workoutId ? workouts[workoutId] : null;
        const isToday = day === todayKey;
        const isExpanded = expandedDay === day;
        const dayDate = weekDates[day];
        const isCompleted = completedWorkouts.some(w => w.date === dayDate);
        const dotColor = !workout ? colors.textMuted : isCompleted ? colors.success : colors.accent;

        return (
          <TouchableOpacity
            key={day}
            style={[s.weekRow, isToday && { borderColor: colors.accent }]}
            onPress={() => workout && setExpandedDay(isExpanded ? null : day)}
            activeOpacity={workout ? 0.75 : 1}
          >
            <View style={[s.weekDot, { backgroundColor: dotColor }, isToday && { borderWidth: 2, borderColor: colors.accent }]} />
            <View style={{ flex: 1 }}>
              <View style={s.weekRowTop}>
                <Text style={[s.weekDay, isToday && { color: colors.accentLight }]}>{day}</Text>
                {isToday && <View style={s.todayBadge}><Text style={s.todayBadgeText}>Today</Text></View>}
                {workout && (
                  <Ionicons
                    name={isExpanded ? 'chevron-up' : 'chevron-down'}
                    size={14}
                    color={colors.textMuted}
                    style={{ marginLeft: 'auto' }}
                  />
                )}
              </View>
              {workout ? (
                <Text style={s.weekWorkout}>{workout.name} · {workout.focus}</Text>
              ) : (
                <Text style={s.weekWorkout}>Rest Day · active recovery</Text>
              )}
              {isExpanded && workout && (
                <View style={s.weekExList}>
                  {workout.exercises?.map((orig, i) => {
                    const ex = resolveExercise(orig, swaps, primaryGoal);
                    return (
                      <View key={orig.id} style={[s.weekExRow, i === workout.exercises.length - 1 && { borderBottomWidth: 0 }]}>
                        <Text style={s.weekExName}>{ex.name}{ex.swappedFrom ? '  ↔' : ''}</Text>
                        <Text style={s.weekExMeta}>{ex.sets} sets · {ex.reps} · Rest {ex.rest}</Text>
                        <Text style={s.weekExMuscles}>{ex.muscles}</Text>
                      </View>
                    );
                  })}
                </View>
              )}
            </View>
          </TouchableOpacity>
        );
      })}

      <View style={s.tipCard}>
        <Ionicons name="information-circle" size={16} color={colors.info} style={{ marginRight: 8, marginTop: 1 }} />
        <Text style={s.tipText}>
          Posture correction is baked into every workout — warm-up activates the right muscles, cooldown releases tightness.
        </Text>
      </View>
    </View>
  );
}

/* ─── Posture Guide Tab ──────────────────────────────────────────── */

function PostureGuideTab({ expandedId, setExpandedId }) {
  const critical = POSTURE_EXERCISES.filter(e => e.priority === 'CRITICAL');
  const high = POSTURE_EXERCISES.filter(e => e.priority === 'HIGH');
  const medium = POSTURE_EXERCISES.filter(e => e.priority === 'MEDIUM');

  return (
    <View style={{ paddingHorizontal: 16 }}>
      <View style={s.postureBanner}>
        <Ionicons name="warning" size={15} color={colors.warning} style={{ marginRight: 8 }} />
        <Text style={s.postureBannerText}>
          These exercises are embedded in your workouts. This tab is your reference guide — and a reminder to do the critical ones at your desk too.
        </Text>
      </View>
      <PostureGuideSection title="Critical — Also Do At Your Desk" exercises={critical} color={colors.secondary} expandedId={expandedId} setExpandedId={setExpandedId} />
      <PostureGuideSection title="High Priority — In Every Workout" exercises={high} color={colors.warning} expandedId={expandedId} setExpandedId={setExpandedId} />
      {medium.length > 0 && (
        <PostureGuideSection title="Good Addition" exercises={medium} color={colors.success} expandedId={expandedId} setExpandedId={setExpandedId} />
      )}
    </View>
  );
}

function PostureGuideSection({ title, exercises, color, expandedId, setExpandedId }) {
  return (
    <>
      <Text style={[s.guideSection, { color }]}>{title}</Text>
      {exercises.map(ex => (
        <TouchableOpacity
          key={ex.id}
          style={s.guideCard}
          onPress={() => setExpandedId(expandedId === ex.id ? null : ex.id)}
          activeOpacity={0.8}
        >
          <View style={s.guideCardTop}>
            <Text style={s.guideIcon}>{ex.icon}</Text>
            <View style={{ flex: 1 }}>
              <Text style={s.guideName}>{ex.name}</Text>
              <Text style={s.guideMeta}>{ex.duration} · {ex.sets} sets · {ex.category}</Text>
            </View>
            <Ionicons name={expandedId === ex.id ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMuted} />
          </View>
          {expandedId === ex.id && (
            <View style={s.guideExpanded}>
              <Text style={s.guideRow}>🎯 <Text style={s.guideRowLabel}>Target: </Text>{ex.targetArea}</Text>
              <Text style={s.guideRow}>💡 <Text style={s.guideRowLabel}>Why: </Text>{ex.benefit}</Text>
              <Text style={s.guideRow}>📋 <Text style={s.guideRowLabel}>How: </Text>{ex.howTo}</Text>
              <Text style={[s.guideRow, { color: colors.accentLight }]}>
                ⏱ <Text style={[s.guideRowLabel, { color: colors.accentLight }]}>Frequency: </Text>{ex.frequency}
              </Text>
            </View>
          )}
        </TouchableOpacity>
      ))}
    </>
  );
}

/* ─── Exercise Info Modal ────────────────────────────────────────── */

function ExerciseInfoModal({ exercise, onClose }) {
  if (!exercise) return null;
  return (
    <Modal visible={!!exercise} transparent animationType="slide" onRequestClose={onClose}>
      <View style={m.overlay}>
        <View style={m.sheet}>
          <View style={m.handle} />
          <View style={m.header}>
            <Text style={m.title}>{exercise.name}</Text>
            <TouchableOpacity onPress={onClose} style={m.closeBtn}>
              <Ionicons name="close" size={20} color={colors.textSec} />
            </TouchableOpacity>
          </View>
          <View style={m.chips}>
            <Chip text={`${exercise.sets} sets`} />
            <Chip text={exercise.reps} />
            <Chip text={exercise.equipment} />
          </View>
          <ScrollView showsVerticalScrollIndicator={false} style={m.scroll}>
            <Text style={m.sectionTitle}>How to perform</Text>
            {exercise.steps?.map((step, i) => (
              <View key={i} style={m.step}>
                <View style={m.stepNum}>
                  <Text style={m.stepNumText}>{i + 1}</Text>
                </View>
                <Text style={m.stepText}>{step}</Text>
              </View>
            ))}
            {exercise.mistakes?.length > 0 && (
              <>
                <Text style={m.sectionTitle}>Common mistakes to avoid</Text>
                {exercise.mistakes.map((mistake, i) => (
                  <View key={i} style={m.mistake}>
                    <Ionicons name="close-circle" size={14} color={colors.secondary} style={{ marginRight: 8, marginTop: 2 }} />
                    <Text style={m.mistakeText}>{mistake}</Text>
                  </View>
                ))}
              </>
            )}
            {exercise.postureNote && (
              <View style={m.postureNote}>
                <Text style={m.postureNoteText}>{exercise.postureNote}</Text>
              </View>
            )}
            <View style={{ height: 24 }} />
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

/* ─── Set Logger ─────────────────────────────────────────────────── */

// Outcome of an auto-rated set (derived from reps, no manual input).
const OUTCOME = themed(() => ({
  easy: { label: 'Topped it', color: colors.success, icon: 'arrow-up' },
  good: { label: 'On target', color: colors.info, icon: 'checkmark' },
  hard: { label: 'Tough',     color: colors.secondary, icon: 'arrow-down' },
}));

function parseRepRange(reps) {
  const matches = String(reps || '').match(/\d+/g)?.map(Number) || [];
  if (!matches.length) return { min: 0, max: Infinity };
  return { min: matches[0], max: matches[1] || matches[0] };
}

// Predict achievable reps for a specific set from last session's actual count
// for that same set, adjusted for today's load (~3% of load ≈ 1 rep). Reps
// naturally descend with fatigue (e.g. 14/12/10), so targets follow that
// shape instead of showing the flat top of the prescribed range for every set.
// easing: a post-break restart or a recovery week. The lighter load is there to
// make the session EASIER, so don't convert it into extra reps — keep last
// time's count, never above the top of the exercise's range (repMax).
function getRepPrediction(lastSession, setIdx, plannedWeight, { easing = false, repMax = Infinity } = {}) {
  if (!lastSession?.sets?.length) return null;
  const sets = lastSession.sets;
  const targetSetNum = setIdx + 1;
  const same = sets.find(l => l.setNumber === targetSetNum);
  const last = sets[sets.length - 1];
  if (!last?.reps) return null;

  let baseReps, refWeight;
  if (same) {
    baseReps = same.reps;
    refWeight = same.weight;
  } else {
    // Today prescribes more sets than were actually logged last time (e.g.
    // only 2 of 4 sets got done). Flatly repeating the last known set for
    // every set beyond it would predict the SAME (or, on the AMRAP set, a
    // "X+") target as the set before — fatigue never works that way. Extend
    // the decline actually observed within that session instead.
    const first = sets[0];
    const span = last.setNumber - first.setNumber;
    const perSetDecline = span > 0 ? (first.reps - last.reps) / span : 0;
    const stepsBeyond = targetSetNum - last.setNumber;
    baseReps = last.reps - perSetDecline * stepsBeyond;
    refWeight = last.weight;
  }
  if (!baseReps) return null;

  if (easing) {
    return Math.max(1, Math.min(Math.round(baseReps), isFinite(repMax) ? repMax : Infinity));
  }

  let adj = 0;
  if (plannedWeight != null && refWeight > 0) {
    adj = Math.round(((refWeight - plannedWeight) / refWeight) / 0.035);
    adj = Math.max(-4, Math.min(4, adj)); // cap: load-change extrapolation is rough
  }
  return Math.max(1, Math.round(baseReps + adj));
}

// Objectively rate a set from reps alone — no "feel" guess required.
// With history, each set is judged against its own fatigue-aware target;
// beating the final (AMRAP) set's target by 2+ means the weight goes up.
// Without history, fall back to the prescribed range: below min = hard,
// AMRAP reaching the top of the range = easy.
function deriveFeedback(repsStr, repsTarget, isAmrap, predicted) {
  const done = parseInt(repsStr, 10);
  if (!done) return 'good';
  const { min, max } = parseRepRange(repsTarget);
  if (predicted != null) {
    // 1-rep grace: predictions extrapolate from load change, so a whisker
    // under target is still "on target", not a miss. Falling below the
    // exercise's own prescribed minimum is always "hard" too — mirrors the
    // max-side backstop below, so a string of big weight jumps can't drag
    // "predicted" low enough to mask a genuinely too-heavy set.
    if (done < predicted - 1 || done < min) return 'hard';
    // "Predicted" tracks last session's own reps, so after a big weight drop
    // (e.g. a deload) it can ratchet up right alongside inflated rep counts
    // and never get beaten — permanently stalling the weight. The exercise's
    // own prescribed range is the backstop: clearing it on the AMRAP set is
    // always "easy", no matter what the rolling prediction says.
    if (isAmrap && (done >= predicted + 2 || (isFinite(max) && done >= max))) return 'easy';
    return 'good';
  }
  if (done < min) return 'hard';
  if (isAmrap && isFinite(max) && done >= max) return 'easy';
  return 'good';
}

// Next-session starting weight. The progression decision is made once per exercise
// from last session's final (max) set, then applied uniformly to every set so the
// suggested loads stay consistent across the working sets.
function getProgressionSuggestion(setLogs, exercise, setIdx, today, isDeload, restart) {
  const past = setLogs
    .filter(l => l.exerciseId === exercise.id && l.date !== today)
    .sort((a, b) => b.date.localeCompare(a.date));
  if (!past.length) return null;

  const lastDate = past[0].date;
  const lastSession = past
    .filter(l => l.date === lastDate)
    .sort((a, b) => a.setNumber - b.setNumber);

  // Base weight always comes from the final (max) set — matching the decision
  // below and the doc comment's promise of "applied uniformly to every set".
  // Previously this looked up the same set NUMBER from last session instead,
  // which silently diverged from that promise whenever weight varied across
  // sets (e.g. a pyramid) or the set count changed between sessions.
  const finalSet = lastSession[lastSession.length - 1];
  const baseWeight = finalSet.weight;

  // Snap every kg output to a load the user can actually build from their kit.
  // Non-dumbbell moves (bodyweight) have no ladder, so they fall back to 0.5kg.
  const ladder = getDumbbellLadder(exercise);
  const snap = v => (ladder ? snapToLoad(v, ladder) : Math.round(v * 2) / 2);

  // Restart easing: if this exercise hasn't been retrained since the restart,
  // start from an eased load. Once it's logged again, this branch stops firing
  // and normal progression climbs it back up from the new baseline.
  if (restart && lastDate < restart.date) return snap(baseWeight * restart.factor);
  if (isDeload) return snap(baseWeight * 0.6);

  const anyHard = lastSession.some(l => l.feedback === 'hard');

  // Bodyweight moves carry no external load, so there's nothing to step.
  if (!ladder) return baseWeight;

  // Progress by whole rungs of the real ladder, not an unloadable +2.5kg.
  if (finalSet.feedback === 'easy' && !anyHard) return nextLoadUp(baseWeight, ladder);
  if (anyHard) return nextLoadDown(baseWeight, ladder);
  return snap(baseWeight);   // maintain — but make sure it's a loadable number
}

// Bands progress by reps, not kg — suggest a couple more reps than last time.
function getBandRepSuggestion(setLogs, exercise, setIdx, today) {
  const past = setLogs
    .filter(l => l.exerciseId === exercise.id && l.date !== today)
    .sort((a, b) => b.date.localeCompare(a.date));
  if (!past.length) return null;
  const lastDate = past[0].date;
  const lastSession = past.filter(l => l.date === lastDate).sort((a, b) => a.setNumber - b.setNumber);
  const sameSet = lastSession.find(l => l.setNumber === setIdx + 1) || lastSession[lastSession.length - 1];
  return sameSet?.reps ? sameSet.reps + 2 : null;
}

function SetLogger({ exercise, accentColor, sets, onSetsChange, isDeload, onSetSaved, aiSuggestion, aiLoading, aiError, restart, isBand }) {
  const { state, dispatch } = useApp();
  const setLogs = state.progress.setLogs || [];
  const today = toLocalDateKey();
  const setsRef = React.useRef(sets);
  React.useEffect(() => { setsRef.current = sets; }, [sets]);

  const lastSessionLogs = React.useMemo(() => {
    const past = setLogs
      .filter(l => l.exerciseId === exercise.id && l.date !== today)
      .sort((a, b) => b.date.localeCompare(a.date));
    if (!past.length) return null;
    const lastDate = past[0].date;
    return { date: lastDate, sets: past.filter(l => l.date === lastDate).sort((a, b) => a.setNumber - b.setNumber) };
  }, [setLogs, exercise.id, today]);

  // This exercise is in "easing back" mode if we haven't retrained it since the restart.
  const restartActive = !!restart && !!lastSessionLogs && lastSessionLogs.date < restart.date;
  const easePct = restart ? Math.round((1 - restart.factor) * 100) : 0;

  // AI weight shown in the banner, snapped to a load the user can actually build.
  const bannerLadder = getDumbbellLadder(exercise);
  const aiWeightDisplay = aiSuggestion?.weight != null
    ? (bannerLadder ? snapToLoad(aiSuggestion.weight, bannerLadder) : aiSuggestion.weight)
    : null;

  function setField(idx, field, value) {
    onSetsChange(sets.map((s, i) => i === idx ? { ...s, [field]: value } : s));
  }

  function handleUnlock(idx) {
    onSetsChange(sets.map((s, i) => i === idx ? { ...s, saved: false } : s));
  }

  function handleSave(idx) {
    const set = sets[idx];
    const r = parseInt(set.reps, 10);
    const requiresWeight = Array.isArray(exercise.equipment)
      ? exercise.equipment.some(e => e === 'dumbbells' || e === 'barbell')
      : /dumbbell|barbell/i.test(String(exercise.equipment || ''));
    const w = (set.weight === '' || set.weight == null) ? (requiresWeight ? NaN : 0) : parseFloat(set.weight);
    if ((requiresWeight && (isNaN(w) || w <= 0)) || w < 0 || isNaN(r) || r <= 0) {
      Alert.alert('Missing info', requiresWeight ? 'Enter weight and reps to log this set.' : 'Enter reps to log this set.');
      return;
    }
    const isAmrap = idx === sets.length - 1;
    // Judge against the fatigue-aware per-set target at the weight actually
    // lifted — so a normal set-3 rep drop isn't misread as "hard".
    const predicted = isBand ? null : getRepPrediction(lastSessionLogs, idx, w > 0 ? w : null, { easing, repMax });
    const feedback = deriveFeedback(set.reps, exercise.reps, isAmrap, predicted);
    const logKey = `${today}:${exercise.id}:${idx + 1}`;
    dispatch({
      type: 'LOG_SET',
      payload: {
        date: today,
        exerciseId: exercise.id,
        exerciseName: exercise.name,
        setNumber: idx + 1,
        weight: w,
        reps: r,
        feedback,
      },
    });
    onSetsChange(sets.map((s, i) => i === idx ? { ...s, saved: true, feedback } : s));
    if (onSetSaved) {
      const label = w === 0 ? `BW · ${r} reps` : `${w} kg · ${r} reps`;
      onSetSaved(`Set ${idx + 1} logged: ${label}`, () => {
        dispatch({ type: 'REMOVE_LOG_SET', payload: logKey });
        onSetsChange(setsRef.current.map((s, i) => i === idx ? { ...s, saved: false } : s));
      });
    }
  }

  const { min: repMin, max: repMax } = parseRepRange(exercise.reps);
  const repTop = isFinite(repMax) ? repMax : repMin;
  const lastSetIdx = sets.length - 1;
  const easing = restartActive || isDeload;
  // Per-dumbbell convention: two-DB moves label the field kg/db so 11.75 means
  // one 11.75kg dumbbell in each hand.
  const twoDb = isTwoDumbbell(exercise);
  const unitLabel = twoDb ? 'kg/db' : 'kg';

  const FEEL_ICONS = { easy: '🟢', good: '🔵', hard: '🔴' };

  return (
    <View style={sl.container}>
      {/* Last session history */}
      {lastSessionLogs && (
        <View style={sl.lastSession}>
          <Text style={sl.lastSessionTitle}>Last session · {lastSessionLogs.date}{twoDb ? ' · kg per dumbbell' : ''}</Text>
          <View style={sl.lastSessionRows}>
            {lastSessionLogs.sets.map(log => (
              <View key={log.setNumber} style={sl.lastSessionRow}>
                <Text style={sl.lastSessionSetNum}>Set {log.setNumber}</Text>
                <Text style={sl.lastSessionVal}>
                  {log.weight === 0 ? 'BW' : `${log.weight} kg`} × {log.reps} reps
                </Text>
                <Text style={sl.lastSessionFeel}>{FEEL_ICONS[log.feedback] ?? ''}</Text>
              </View>
            ))}
          </View>
        </View>
      )}

      {/* Suggestion banner — band / deload / restart take priority over AI */}
      {isBand ? (
        <View style={[sl.aiBanner, { backgroundColor: colors.infoDim }]}>
          <Ionicons name="pulse" size={13} color={colors.info} />
          <Text style={sl.aiBannerText}>
            <Text style={[sl.aiBannerStrong, { color: colors.info }]}>Bands progress by reps, not kg.</Text>
            {' '}Add a rep or two each session; when the last set feels easy, move up a band.
          </Text>
        </View>
      ) : isDeload ? (
        <View style={[sl.aiBanner, { backgroundColor: colors.successDim }]}>
          <Ionicons name="leaf" size={13} color={colors.success} />
          <Text style={sl.aiBannerText}>
            <Text style={[sl.aiBannerStrong, { color: colors.success }]}>Recovery week — go lighter.</Text>
            {' '}Suggested weights eased ~40%. Keep it light and clean.
          </Text>
        </View>
      ) : restartActive ? (
        <View style={sl.aiBanner}>
          <Ionicons name="refresh" size={13} color={colors.accentLight} />
          <Text style={sl.aiBannerText}>
            <Text style={sl.aiBannerStrong}>
              {restart?.mode === 'travel' ? 'Back from your trip' : 'Back after a break'} — starting ~{easePct}% lighter.
            </Text>
            {' '}Build up from here; it comes back quickly.
          </Text>
        </View>
      ) : aiLoading ? (
        <View style={sl.aiBanner}>
          <ActivityIndicator size="small" color={colors.accentLight} />
          <Text style={sl.aiBannerText}>AI analysing your history…</Text>
        </View>
      ) : aiSuggestion ? (
        <View style={sl.aiBanner}>
          <Text style={sl.aiSpark}>✦</Text>
          <Text style={sl.aiBannerText}>
            <Text style={sl.aiBannerStrong}>AI suggests {aiWeightDisplay}kg</Text>
            {aiSuggestion.reason ? ` · ${aiSuggestion.reason}` : ''}
          </Text>
        </View>
      ) : aiError ? (
        <View style={[sl.aiBanner, { backgroundColor: colors.secondaryDim }]}>
          <Ionicons name="alert-circle-outline" size={13} color={colors.secondary} />
          <Text style={sl.aiBannerText}>
            <Text style={[sl.aiBannerStrong, { color: colors.secondary }]}>AI coach unavailable.</Text>
            {' '}Using the calculated weight instead. ({aiError})
          </Text>
        </View>
      ) : null}

      {/* Header row */}
      <View style={sl.tableHeader}>
        <View style={sl.colNum} />
        <Text style={[sl.colWeight, sl.colLabel]}>WEIGHT</Text>
        <Text style={[sl.colReps, sl.colLabel]}>REPS</Text>
        <Text style={[sl.colFeel, sl.colLabel]}>RESULT</Text>
        <View style={sl.colSave} />
      </View>

      {sets.map((set, idx) => {
        // Bands never suggest kg — they progress on reps instead.
        const ruleSuggestion = isBand ? null : getProgressionSuggestion(setLogs, exercise, idx, today, isDeload, restart);
        // Deload and post-break easing are deterministic and must win: the AI only
        // sees your pre-break loads, so it would otherwise push weights back up and
        // contradict the "lighter" banner. AI only fills in during normal weeks.
        const rawSuggestion = isBand
          ? null
          : (isDeload || restartActive)
          ? ruleSuggestion
          : (aiSuggestion?.weight != null ? aiSuggestion.weight : ruleSuggestion);
        // Snap to a loadable rung (rule values are already snapped; this catches AI).
        const rowLadder = getDumbbellLadder(exercise);
        const suggestion = rawSuggestion != null && rowLadder ? snapToLoad(rawSuggestion, rowLadder) : rawSuggestion;
        const bandRepSuggestion = isBand ? getBandRepSuggestion(setLogs, exercise, idx, today) : null;
        // No "go to max" while easing back in or on a recovery week — beating the
        // target by 2+ on the last set still counts as easy and steps the weight up.
        const isAmrap = !easing && idx === lastSetIdx;
        // Fatigue-aware rep target: last session's count for THIS set, adjusted
        // for today's load. Falls back to the range top when there's no history.
        const predictedReps = isBand ? null : getRepPrediction(lastSessionLogs, idx, suggestion, { easing, repMax });
        const repsPlaceholder = bandRepSuggestion != null
          ? `${bandRepSuggestion}${isAmrap ? '+' : ''}`
          : predictedReps != null
          ? `${predictedReps}${isAmrap ? '+' : ''}`
          : (isAmrap ? `${repTop}+` : String(repTop));
        const outcome = set.saved ? OUTCOME[set.feedback] : null;
        return (
          <View key={idx} style={[sl.row, set.saved && sl.rowSaved]}>
            {/* Set number */}
            <View style={[sl.colNum, sl.numCircle, set.saved && sl.numCircleDone, isAmrap && !set.saved && sl.numCircleAmrap]}>
              <Text style={[sl.numText, set.saved && sl.numTextDone]}>{idx + 1}</Text>
            </View>

            {/* Weight — bands carry no kg, so show a static tag instead of an input */}
            {isBand ? (
              <View style={[sl.colWeight, { alignItems: 'flex-start' }]}>
                <View style={sl.bandTag}>
                  <Ionicons name="pulse" size={11} color={colors.info} />
                  <Text style={sl.bandTagText}>Band</Text>
                </View>
              </View>
            ) : set.saved ? (
              <Text style={[sl.colWeight, sl.savedVal]}>{parseFloat(set.weight) === 0 ? 'BW' : `${set.weight}kg`}</Text>
            ) : (
              <View style={[sl.colWeight, { flexDirection: 'row', alignItems: 'center', gap: 3 }]}>
                <TextInput
                  style={sl.inputBox}
                  value={set.weight}
                  onChangeText={v => setField(idx, 'weight', v)}
                  keyboardType="decimal-pad"
                  placeholder={suggestion != null ? String(suggestion) : '0'}
                  placeholderTextColor={colors.textMuted}
                />
                <Text style={sl.unitText}>{unitLabel}</Text>
              </View>
            )}

            {/* Reps */}
            {set.saved ? (
              <Text style={[sl.colReps, sl.savedVal]}>{set.reps}</Text>
            ) : (
              <TextInput
                style={[sl.inputBox, sl.colReps]}
                value={set.reps}
                onChangeText={v => setField(idx, 'reps', v)}
                keyboardType="number-pad"
                placeholder={repsPlaceholder}
                placeholderTextColor={colors.textMuted}
              />
            )}

            {/* Result — auto-rated from reps after save, AMRAP hint before */}
            {set.saved && outcome ? (
              <View style={[sl.colFeel, sl.outcomeWrap]}>
                <View style={[sl.outcomeChip, { backgroundColor: outcome.color + '22', borderColor: outcome.color + '55' }]}>
                  <Ionicons name={outcome.icon} size={11} color={outcome.color} />
                  <Text style={[sl.outcomeText, { color: outcome.color }]}>{outcome.label}</Text>
                </View>
              </View>
            ) : isAmrap ? (
              <View style={[sl.colFeel, sl.outcomeWrap]}>
                <Text style={sl.maxHint} numberOfLines={1}>MAX</Text>
              </View>
            ) : (
              <View style={sl.colFeel} />
            )}

            {/* Save / Edit */}
            <TouchableOpacity
              style={[sl.colSave, sl.saveBtn, set.saved ? sl.editBtnSaved : { backgroundColor: accentColor }]}
              onPress={() => set.saved ? handleUnlock(idx) : handleSave(idx)}
            >
              <Ionicons
                name={set.saved ? 'pencil' : 'checkmark'}
                size={18}
                color={set.saved ? colors.textMuted : colors.onAccent}
              />
            </TouchableOpacity>
          </View>
        );
      })}

      {/* How it works */}
      <View style={sl.helpBox}>
        <Ionicons name="flash" size={13} color={colors.accentLight} style={{ marginTop: 1 }} />
        {isBand ? (
          <Text style={sl.helpText}>
            No weight to log here — <Text style={sl.helpStrong}>bands progress on reps</Text>. Beat last session's
            count with clean, controlled reps. Once the last set feels easy at the top of the range, step up to a
            thicker band — or use <Text style={sl.helpStrong}>Swap to dumbbells</Text> above to load it in kg instead.
          </Text>
        ) : easing ? (
          <Text style={sl.helpText}>
            <Text style={sl.helpStrong}>Easy does it.</Text> Lighter weight, same reps as last time — stop each set
            with 2–3 reps still in the tank. If the last set feels easy and you beat its target by 2+, the
            weight steps up next time.
          </Text>
        ) : (
          <Text style={sl.helpText}>
            Rep targets adapt to <Text style={sl.helpStrong}>your last session and today's load</Text> — they
            drop across sets as fatigue sets in, so don't expect set 3 to match set 1. On the{' '}
            <Text style={sl.helpStrong}>last set go to max</Text> — as many clean reps as you can. Beat its
            target by 2+ and the weight goes up next time; fall short of target and it eases off.
          </Text>
        )}
      </View>
    </View>
  );
}

/* ─── Styles ─────────────────────────────────────────────────────── */

const s = themedStyles(() => ({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 10 },
  title: { fontSize: 28, color: colors.text, fontWeight: '700', letterSpacing: -0.3 },
  subtitle: { fontSize: 14, color: colors.textSec, marginTop: 3 },
  tabBar: {
    flexDirection: 'row', marginHorizontal: 16, marginBottom: 10,
    backgroundColor: colors.card, borderRadius: 999, padding: 4,
  },
  tab: { flex: 1, paddingVertical: 9, borderRadius: 999, alignItems: 'center' },
  tabActive: { backgroundColor: colors.card, elevation: 2, shadowColor: colors.shadow, shadowOpacity: 0.08, shadowRadius: 4, shadowOffset: { width: 0, height: 1 } },
  tabText: { fontSize: 13, color: colors.textSec, fontWeight: '500' },
  tabTextActive: { color: colors.text, fontWeight: '700' },
  scroll: { flex: 1 },

  restContainer: { alignItems: 'center', paddingTop: 60, paddingHorizontal: 32 },
  restTitle: { fontSize: 26, color: colors.text, fontWeight: '700', marginTop: 16 },
  restSubtitle: { fontSize: 14, color: colors.textSec, marginTop: 6, textAlign: 'center' },
  restTip: {
    flexDirection: 'row', alignItems: 'flex-start',
    backgroundColor: colors.card, borderRadius: 16, padding: 14, marginTop: 24,
    borderWidth: 1, borderColor: colors.border,
  },
  restTipText: { flex: 1, fontSize: 13, color: colors.textSec, lineHeight: 20 },

  workoutHeader: {
    backgroundColor: colors.card, borderRadius: 22, padding: 18,
    marginTop: 6, marginBottom: 12, flexDirection: 'row',
    justifyContent: 'space-between', alignItems: 'flex-start',
    borderTopWidth: 5, borderWidth: 1, borderColor: colors.border,
  },
  workoutDay: { fontSize: 13, color: colors.textSec, fontWeight: '500' },
  workoutName: { fontSize: 22, color: colors.text, fontWeight: '700', marginTop: 2, letterSpacing: -0.2 },
  workoutFocus: { fontSize: 14, color: colors.textSec, marginTop: 3 },
  durationBadge: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: colors.card, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5, gap: 4,
  },
  durationText: { fontSize: 12, color: colors.textSec },

  postureBlock: { borderRadius: 18, borderWidth: 1, marginBottom: 14, overflow: 'hidden' },
  postureBlockHeader: { flexDirection: 'row', alignItems: 'center', padding: 12, gap: 8 },
  postureBlockTitle: { fontSize: 13, fontWeight: '700' },
  postureBlockSubtitle: { fontSize: 12, color: colors.textMuted, marginTop: 1 },
  postureItem: {
    flexDirection: 'row', alignItems: 'flex-start',
    paddingHorizontal: 12, paddingVertical: 10,
    borderTopWidth: 1, borderTopColor: colors.border, gap: 10,
  },
  postureItemIcon: { fontSize: 20, width: 28, textAlign: 'center', marginTop: 1 },
  postureItemRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flex: 1, marginRight: 6 },
  postureItemName: { fontSize: 13, color: colors.text, fontWeight: '600', flex: 1 },
  postureItemReps: { fontSize: 12, color: colors.textSec, marginLeft: 8 },
  postureItemBenefit: { fontSize: 12, color: colors.textSec, lineHeight: 18, marginTop: 4 },

  sectionLabel: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    borderLeftWidth: 3, paddingLeft: 8, marginBottom: 8, marginTop: 4,
  },
  sectionLabelText: { fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.6 },

  exProgress: {
    marginBottom: 10, gap: 6,
  },
  exProgressText: { fontSize: 12, color: colors.textMuted, fontWeight: '600' },
  exProgressTrack: {
    height: 8, backgroundColor: colors.ring1Soft, borderRadius: 4, overflow: 'hidden',
  },
  exProgressFill: {
    height: 8, backgroundColor: colors.ring1, borderRadius: 4,
  },
  exCard: {
    backgroundColor: colors.card, borderRadius: 18, marginBottom: 8,
    overflow: 'hidden', borderWidth: 1, borderColor: colors.border,
  },
  exCardTop: { flexDirection: 'row', alignItems: 'center', padding: 14, gap: 8 },
  checkBtn: { padding: 2 },
  infoBtn: { padding: 2 },
  exColorBar: { width: 3, height: 40, borderRadius: 2 },
  exName: { fontSize: 14, color: colors.text, fontWeight: '600', marginBottom: 6 },
  exMeta: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
  chip: { backgroundColor: colors.surface, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 3 },
  chipText: { fontSize: 11, color: colors.textSec, fontWeight: '500' },
  exDetails: {
    paddingHorizontal: 14, paddingBottom: 14,
    borderTopWidth: 1, borderTopColor: colors.border, gap: 8, paddingTop: 10,
  },
  detailRow: { flexDirection: 'row', alignItems: 'flex-start' },
  detailLabel: { fontSize: 11, color: colors.textMuted, fontWeight: '600', textTransform: 'uppercase', marginBottom: 2 },
  detailValue: { fontSize: 13, color: colors.textSec, lineHeight: 19 },
  postureNote: {
    backgroundColor: colors.accentDim + '55', borderRadius: 8, padding: 10,
    borderLeftWidth: 3, borderLeftColor: colors.accentLight,
  },
  postureNoteText: { fontSize: 12, color: colors.accentLight, lineHeight: 18 },

  restartBanner: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    backgroundColor: colors.accentDim, borderRadius: 16, padding: 12,
    marginBottom: 10, borderWidth: 1, borderColor: colors.accent + '55',
  },
  restartBadge: {
    width: 30, height: 30, borderRadius: 15, backgroundColor: colors.accent,
    alignItems: 'center', justifyContent: 'center',
  },
  restartTitle: { fontSize: 13, color: colors.accentLight, fontWeight: '800' },
  restartSub: { fontSize: 12, color: colors.textSec, lineHeight: 16, marginTop: 1 },

  exNameRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6, flexWrap: 'wrap' },
  swapTag: {
    flexDirection: 'row', alignItems: 'center', gap: 3,
    backgroundColor: colors.info + '18', borderRadius: 5, paddingHorizontal: 5, paddingVertical: 2,
    borderWidth: 1, borderColor: colors.info + '40',
  },
  swapTagText: { fontSize: 9, color: colors.info, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.4 },
  swapBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    backgroundColor: colors.info + '14', borderRadius: 14, paddingVertical: 11,
    borderWidth: 1, borderColor: colors.info + '40',
  },
  swapBtnText: { fontSize: 12, color: colors.info, fontWeight: '700' },
  swapBox: { backgroundColor: colors.infoDim, borderRadius: 16, padding: 12, gap: 10 },
  swapHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  swapHeadText: { fontSize: 13, color: colors.info, fontWeight: '700' },
  swapChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  swapChip: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: colors.card, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8,
    borderWidth: 1, borderColor: colors.info + '55',
  },
  swapChipBack: { borderColor: colors.border },
  swapChipText: { fontSize: 13, color: colors.info, fontWeight: '600' },

  progressionBanner: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    backgroundColor: colors.card, borderRadius: 16, padding: 12,
    marginBottom: 12, borderWidth: 1,
  },
  progressionLeft: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  progressionWeek: { fontSize: 12, color: colors.textSec, fontWeight: '700' },
  progressionPill: { borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 },
  progressionPillText: { fontSize: 11, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.5 },
  progressionPhase: { fontSize: 12, color: colors.textMuted, flexShrink: 1, textAlign: 'right', maxWidth: '55%' },

  completeBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.accent, borderRadius: 999, paddingVertical: 16,
    marginTop: 16, marginBottom: 8, gap: 8,
  },
  completeBtnDone: { backgroundColor: colors.success },
  completeBtnText: { fontSize: 15, color: colors.onAccent, fontWeight: '700' },

  toastWrap: {
    position: 'absolute', bottom: 16, left: 16, right: 16,
  },
  toastRow: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: colors.isDark ? colors.cardHigh : '#2B2F36', borderRadius: 16,
    paddingLeft: 16, paddingRight: 6, paddingVertical: 12,
    borderWidth: 1, borderColor: colors.border,
    elevation: 8,
    shadowColor: '#000', shadowOpacity: 0.4, shadowRadius: 10, shadowOffset: { width: 0, height: 4 },
  },
  toastText: { flex: 1, fontSize: 14, color: '#F1F3F6', fontWeight: '500' },
  toastUndoBtn: {
    backgroundColor: 'transparent', borderRadius: 999,
    paddingHorizontal: 12, paddingVertical: 8, marginLeft: 10,
  },
  toastUndoText: { fontSize: 14, color: '#A9C4FB', fontWeight: '700' },
  weekBanner: {
    backgroundColor: colors.card, borderRadius: 16, padding: 14,
    marginTop: 8, marginBottom: 10, borderWidth: 1, borderColor: colors.border,
  },
  weekBannerText: { fontSize: 13, color: colors.textSec, lineHeight: 20 },
  weekLegend: {
    flexDirection: 'row', alignItems: 'center', gap: 14,
    marginBottom: 10, paddingHorizontal: 2,
  },
  weekLegendItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  weekLegendDot: { width: 8, height: 8, borderRadius: 4 },
  weekLegendLabel: { fontSize: 11, color: colors.textMuted, fontWeight: '600' },
  postureLinkBanner: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: colors.card, borderRadius: 18,
    padding: 14, marginTop: 12, marginBottom: 8, gap: 12,
    borderWidth: 1, borderColor: colors.border,
  },
  postureLinkIconWrap: {
    width: 36, height: 36, borderRadius: 10,
    backgroundColor: colors.info + '18',
    alignItems: 'center', justifyContent: 'center',
  },
  postureLinkTitle: { fontSize: 14, color: colors.text, fontWeight: '700', marginBottom: 2 },
  postureLinkSub: { fontSize: 12, color: colors.textSec, lineHeight: 16 },
  weekRow: {
    flexDirection: 'row', alignItems: 'flex-start',
    backgroundColor: colors.card, borderRadius: 16, padding: 14,
    marginBottom: 8, borderWidth: 1, borderColor: colors.border, gap: 12,
  },
  weekDot: { width: 10, height: 10, borderRadius: 5, marginTop: 4 },
  weekRowTop: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 2 },
  weekDay: { fontSize: 13, color: colors.text, fontWeight: '700' },
  weekWorkout: { fontSize: 12, color: colors.textSec, marginTop: 2 },
  weekPosture: { fontSize: 12, color: colors.accentLight, marginTop: 3, fontStyle: 'italic' },
  todayBadge: { backgroundColor: colors.accentDim, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 2 },
  todayBadgeText: { fontSize: 11, color: colors.accentLight, fontWeight: '700' },
  weekExList: { marginTop: 10, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 8 },
  weekExRow: { paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: colors.border + '60' },
  weekExName: { fontSize: 13, color: colors.text, fontWeight: '600' },
  weekExMeta: { fontSize: 12, color: colors.textSec, marginTop: 2 },
  weekExMuscles: { fontSize: 11, color: colors.textMuted, marginTop: 1, fontStyle: 'italic' },
  tipCard: {
    flexDirection: 'row', backgroundColor: colors.card, borderRadius: 16,
    padding: 14, marginTop: 4, borderWidth: 1, borderColor: colors.border, alignItems: 'flex-start',
  },
  tipText: { flex: 1, fontSize: 12, color: colors.textSec, lineHeight: 19 },

  postureBanner: {
    flexDirection: 'row', backgroundColor: colors.warning + '18',
    borderRadius: 16, padding: 14, marginTop: 8, marginBottom: 16,
    borderWidth: 1, borderColor: colors.warning + '40', alignItems: 'flex-start',
  },
  postureBannerText: { flex: 1, fontSize: 12, color: colors.textSec, lineHeight: 19 },
  guideSection: { fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 8, marginTop: 4 },
  guideCard: {
    backgroundColor: colors.card, borderRadius: 16, marginBottom: 8,
    overflow: 'hidden', borderWidth: 1, borderColor: colors.border,
  },
  guideCardTop: { flexDirection: 'row', alignItems: 'center', padding: 14, gap: 10 },
  guideIcon: { fontSize: 22, width: 34, textAlign: 'center' },
  guideName: { fontSize: 14, color: colors.text, fontWeight: '600' },
  guideMeta: { fontSize: 12, color: colors.textSec, marginTop: 2 },
  guideExpanded: { padding: 14, paddingTop: 0, gap: 8, borderTopWidth: 1, borderTopColor: colors.border, paddingBottom: 14 },
  guideRow: { fontSize: 12, color: colors.textSec, lineHeight: 19 },
  guideRowLabel: { fontWeight: '700', color: colors.textSec },
}));

const m = themedStyles(() => ({
  overlay: { flex: 1, backgroundColor: colors.overlay, justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: colors.card, borderTopLeftRadius: 28, borderTopRightRadius: 28,
    maxHeight: '85%', borderTopWidth: 1, borderColor: colors.border, paddingBottom: 16,
  },
  handle: { width: 36, height: 4, backgroundColor: colors.border, borderRadius: 2, alignSelf: 'center', marginTop: 12, marginBottom: 4 },
  header: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    paddingHorizontal: 20, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border,
  },
  title: { fontSize: 17, color: colors.text, fontWeight: '700', flex: 1, marginRight: 12 },
  closeBtn: { width: 32, height: 32, borderRadius: 16, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.border },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 20, paddingTop: 12, paddingBottom: 4 },
  scroll: { paddingHorizontal: 20 },
  sectionTitle: { fontSize: 13, color: colors.textSec, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.8, marginTop: 16, marginBottom: 10 },
  step: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 10, gap: 12 },
  stepNum: { width: 24, height: 24, borderRadius: 12, backgroundColor: colors.accentDim, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  stepNumText: { fontSize: 12, color: colors.accentLight, fontWeight: '700' },
  stepText: { flex: 1, fontSize: 13, color: colors.text, lineHeight: 20 },
  mistake: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 8 },
  mistakeText: { flex: 1, fontSize: 13, color: colors.textSec, lineHeight: 19 },
  postureNote: { backgroundColor: colors.accentDim + '55', borderRadius: 14, padding: 12, borderLeftWidth: 3, borderLeftColor: colors.accentLight, marginTop: 12 },
  postureNoteText: { fontSize: 12, color: colors.accentLight, lineHeight: 18 },
}));

const sl = themedStyles(() => ({
  container: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 12, marginTop: 8 },
  tableHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 6, paddingHorizontal: 2 },
  colLabel: { fontSize: 10, color: colors.textMuted, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
  row: { flexDirection: 'row', alignItems: 'center', marginBottom: 6, paddingHorizontal: 2, gap: 6 },
  rowSaved: { opacity: 0.75 },
  colNum: { width: 30, alignItems: 'center', justifyContent: 'center' },
  colWeight: { flex: 2 },
  colReps: { flex: 1.4 },
  colFeel: { flex: 1.8, alignItems: 'center' },
  colSave: { width: 38 },
  numCircle: {
    width: 28, height: 28, borderRadius: 14,
    backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border,
  },
  numCircleDone: { backgroundColor: colors.success + '20', borderColor: colors.success + '60' },
  numCircleAmrap: { borderColor: colors.accentLight, borderWidth: 1.5 },
  numText: { fontSize: 12, color: colors.textSec, fontWeight: '700' },
  numTextDone: { color: colors.success },
  inputBox: {
    backgroundColor: colors.surface, borderRadius: 12,
    paddingHorizontal: 6, paddingVertical: 10,
    fontSize: 16, color: colors.text, borderWidth: 1.5, borderColor: 'transparent',
    textAlign: 'center', fontWeight: '600', flex: 1, flexBasis: 0, minWidth: 0, fontVariant: ['tabular-nums'],
  },
  unitText: { fontSize: 11, color: colors.textMuted },
  bandTag: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: colors.info + '14', borderRadius: 8, paddingHorizontal: 8, paddingVertical: 7,
    borderWidth: 1, borderColor: colors.info + '33',
  },
  bandTagText: { fontSize: 12, color: colors.info, fontWeight: '700' },
  savedVal: { fontSize: 13, color: colors.success, fontWeight: '700', textAlign: 'center' },
  saveBtn: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  saveBtnDone: { backgroundColor: colors.success + '40' },
  editBtnSaved: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  outcomeWrap: { justifyContent: 'center' },
  outcomeChip: {
    flexDirection: 'row', alignItems: 'center', gap: 3,
    borderRadius: 999, paddingHorizontal: 8, paddingVertical: 4, borderWidth: 1,
  },
  outcomeText: { fontSize: 11, fontWeight: '700' },
  maxHint: {
    fontSize: 11, color: colors.accentLight, fontWeight: '800', letterSpacing: 0.6,
    backgroundColor: colors.accentDim, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3, overflow: 'hidden',
  },
  helpBox: {
    flexDirection: 'row', gap: 8, alignItems: 'flex-start',
    marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border,
  },
  helpText: { flex: 1, fontSize: 12, color: colors.textMuted, lineHeight: 17 },
  helpStrong: { color: colors.accentLight, fontWeight: '700' },
  lastSession: {
    backgroundColor: colors.surface, borderRadius: 14, padding: 10,
    marginBottom: 12, borderWidth: 1, borderColor: colors.border,
  },
  lastSessionTitle: { fontSize: 11, color: colors.textMuted, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 },
  lastSessionRows: { gap: 4 },
  lastSessionRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  lastSessionSetNum: { fontSize: 12, color: colors.textMuted, width: 36 },
  lastSessionVal: { fontSize: 12, color: colors.textSec, fontWeight: '600', flex: 1 },
  lastSessionFeel: { fontSize: 12 },
  aiBanner: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: colors.accentDim, borderRadius: 14,
    paddingHorizontal: 12, paddingVertical: 10, marginBottom: 12,
  },
  aiSpark: { fontSize: 13, color: colors.accentLight },
  aiBannerText: { flex: 1, fontSize: 12, color: colors.textSec, lineHeight: 16 },
  aiBannerStrong: { color: colors.accentLight, fontWeight: '700' },
}));
