/**
 * BEAST MODE — Phase 4 Complete Workout Engine
 *
 * Exposes window.BeastWorkouts:
 *  - Exercise Library (8 categories, starter vs custom exercises, search & filter)
 *  - Workout Routines (create, reorder exercises, target sets/reps, start workout)
 *  - Active Workout Session (timer, sets, weights in kg, reps, notes, finish/cancel)
 *  - Exact decimal-safe volume calculations (completed sets ONLY)
 *  - Epley Estimated 1RM & deterministic Personal Record tracking (zero duplicates)
 *  - Full Workout History & side-by-side session comparison
 *  - Complete manual control (add/view/edit/delete historical workouts & sets)
 *  - Centralized reactive updates via BeastDB.subscribe()
 */

(function (window) {
  "use strict";

  const DB = window.BeastDB;
  const Schema = window.BeastSchema;

  if (!DB || !Schema) {
    throw new Error("BeastWorkouts requires js/schema.js and js/data-store.js to load first.");
  }

  const CATEGORY_META = Object.freeze([
    { key: "chest", label: "Chest" },
    { key: "back", label: "Back" },
    { key: "shoulders", label: "Shoulders" },
    { key: "biceps", label: "Biceps" },
    { key: "triceps", label: "Triceps" },
    { key: "legs", label: "Legs" },
    { key: "abs", label: "Abs" },
    { key: "other", label: "Other" }
  ]);

  const EQUIPMENT_OPTIONS = Object.freeze([
    "Barbell", "Dumbbell", "Cable", "Machine", "EZ-Bar", "Bodyweight", "Kettlebell", "Other"
  ]);

  // --------------------------------------------------------------------------
  // Decimal-Safe Math Helpers
  // --------------------------------------------------------------------------

  function toHundredths(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return 0;
    return Math.round(n * 100);
  }

  function calculateSetVolume(weightKg, reps) {
    const w = toHundredths(weightKg);
    const r = Math.max(0, Math.round(Number(reps) || 0));
    if (w <= 0 || r <= 0) return 0;
    return Schema.roundDecimal((w * r) / 100, 2);
  }

  function calculateExerciseVolume(sets) {
    let totalHundredths = 0;
    (sets || []).forEach((s) => {
      if (!s || !s.completed) return;
      const w = toHundredths(s.weightKg);
      const r = Math.max(0, Math.round(Number(s.reps) || 0));
      if (w > 0 && r > 0) {
        totalHundredths += w * r;
      }
    });
    return Schema.roundDecimal(totalHundredths / 100, 2);
  }

  /**
   * Epley Estimated 1RM formula:
   *   For 1 rep: actual weight lifted.
   *   For >1 reps: Weight * (1 + Reps / 30).
   * Always labeled as ESTIMATED 1RM — never a tested maximum.
   */
  function calculateEpley1RM(weightKg, reps) {
    const w = Number(weightKg);
    const r = Math.round(Number(reps) || 0);
    if (!Number.isFinite(w) || w <= 0 || r <= 0) return 0;
    if (r === 1) return Schema.roundDecimal(w, 1);
    return Schema.roundDecimal(w * (1 + r / 30), 1);
  }

  function makeExerciseKey(name) {
    return String(name || "").trim().toLowerCase().replace(/\s+/g, " ");
  }

  function formatWeight(kg) {
    const n = Number(kg);
    if (!Number.isFinite(n)) return "0";
    return Schema.roundDecimal(n, 2).toLocaleString(undefined, {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2
    });
  }

  function formatVolume(kg) {
    const n = Number(kg);
    if (!Number.isFinite(n)) return "0";
    return Schema.roundDecimal(n, 2).toLocaleString(undefined, {
      minimumFractionDigits: 0,
      maximumFractionDigits: 1
    });
  }

  function formatDuration(minutes) {
    const m = Math.max(0, Math.round(Number(minutes) || 0));
    if (m < 60) return `${m}m`;
    const hrs = Math.floor(m / 60);
    const rem = m % 60;
    return rem === 0 ? `${hrs}h` : `${hrs}h ${rem}m`;
  }

  function getElapsedSeconds(startedAtIso) {
    if (!startedAtIso) return 0;
    const ms = Date.now() - new Date(startedAtIso).getTime();
    return ms > 0 ? Math.floor(ms / 1000) : 0;
  }

  function formatTimer(totalSeconds) {
    const sec = Math.max(0, Math.floor(totalSeconds));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (h > 0) {
      return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    }
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function getMondayOfWeek(dateKey) {
    const valid = Schema.isValidDateKey(dateKey) ? dateKey : Schema.getDateKey();
    const [y, m, d] = valid.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    const day = dt.getDay(); // 0=Sun..6=Sat
    const diff = day === 0 ? -6 : 1 - day;
    dt.setDate(dt.getDate() + diff);
    return Schema.getDateKey(dt);
  }

  function shiftDateKey(dateKey, deltaDays) {
    const valid = Schema.isValidDateKey(dateKey) ? dateKey : Schema.getDateKey();
    const [y, m, d] = valid.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + deltaDays);
    return Schema.getDateKey(dt);
  }

  // --------------------------------------------------------------------------
  // Deterministic Personal Records Engine
  // --------------------------------------------------------------------------

  function computePersonalRecordsFromHistory() {
    const allWorkouts = DB.getAllRecords("workoutRecords");
    const completedWorkoutIds = new Set(
      allWorkouts
        .filter((w) => w.status === "completed")
        .map((w) => w.id)
    );

    const allSets = DB.getAllRecords("exerciseSets")
      .filter((s) => s.completed && s.workoutId && completedWorkoutIds.has(s.workoutId) && s.weightKg > 0 && s.reps > 0)
      .sort((a, b) => {
        if (a.date !== b.date) return a.date.localeCompare(b.date);
        if (a.workoutId !== b.workoutId) return String(a.createdAt).localeCompare(String(b.createdAt));
        if ((a.setNumber || 1) !== (b.setNumber || 1)) return (a.setNumber || 1) - (b.setNumber || 1);
        if (a.createdAt !== b.createdAt) return String(a.createdAt).localeCompare(String(b.createdAt));
        return String(a.id).localeCompare(String(b.id));
      });

    const prMap = new Map();

    allSets.forEach((set) => {
      const key = makeExerciseKey(set.exerciseName);
      if (!key) return;
      const e1rm = calculateEpley1RM(set.weightKg, set.reps);
      const setVol = calculateSetVolume(set.weightKg, set.reps);

      if (!prMap.has(key)) {
        prMap.set(key, {
          exerciseKey: key,
          exerciseName: set.exerciseName,
          highestWeightKg: set.weightKg,
          highestWeightReps: set.reps,
          highestWeightDate: set.date,
          highestWeightSetId: set.id,
          previousBestWeightKg: null,
          bestE1rmKg: e1rm,
          bestE1rmWeightKg: set.weightKg,
          bestE1rmReps: set.reps,
          bestE1rmDate: set.date,
          bestE1rmSetId: set.id,
          previousBestE1rmKg: null,
          bestSetWeightKg: set.weightKg,
          bestSetReps: set.reps,
          bestSetVolumeKg: setVol,
          bestSetDate: set.date,
          bestSetId: set.id
        });
        return;
      }

      const rec = prMap.get(key);
      if (set.weightKg > rec.highestWeightKg) {
        rec.previousBestWeightKg = rec.highestWeightKg;
        rec.highestWeightKg = set.weightKg;
        rec.highestWeightReps = set.reps;
        rec.highestWeightDate = set.date;
        rec.highestWeightSetId = set.id;
      }
      if (e1rm > rec.bestE1rmKg) {
        rec.previousBestE1rmKg = rec.bestE1rmKg;
        rec.bestE1rmKg = e1rm;
        rec.bestE1rmWeightKg = set.weightKg;
        rec.bestE1rmReps = set.reps;
        rec.bestE1rmDate = set.date;
        rec.bestE1rmSetId = set.id;
      }
      if (setVol > rec.bestSetVolumeKg) {
        rec.bestSetWeightKg = set.weightKg;
        rec.bestSetReps = set.reps;
        rec.bestSetVolumeKg = setVol;
        rec.bestSetDate = set.date;
        rec.bestSetId = set.id;
      }
    });

    return Array.from(prMap.values()).sort((a, b) => {
      const dateA = a.bestE1rmDate || a.highestWeightDate || "";
      const dateB = b.bestE1rmDate || b.highestWeightDate || "";
      if (dateA !== dateB) return dateB.localeCompare(dateA);
      return a.exerciseName.localeCompare(b.exerciseName);
    });
  }

  function recordsSignature(list) {
    return JSON.stringify(
      (list || []).map((r) => [
        r.exerciseKey,
        r.highestWeightKg,
        r.highestWeightSetId,
        r.previousBestWeightKg,
        r.bestE1rmKg,
        r.bestE1rmSetId,
        r.previousBestE1rmKg,
        r.bestSetVolumeKg,
        r.bestSetId
      ])
    );
  }

  function recalculatePersonalRecords() {
    const previous = DB.listPersonalRecords();
    const computed = computePersonalRecordsFromHistory();
    if (recordsSignature(previous) !== recordsSignature(computed)) {
      DB.replacePersonalRecords(computed);
    }
    return computed;
  }

  function getPersonalRecords() {
    return DB.listPersonalRecords();
  }

  // --------------------------------------------------------------------------
  // Exercise Library API
  // --------------------------------------------------------------------------

  function getExercises(filters) {
    const opts = filters || {};
    const q = typeof opts.query === "string" ? opts.query.trim().toLowerCase() : "";
    const cat = opts.muscleGroup && opts.muscleGroup !== "all"
      ? Schema.normalizeExerciseCategory(opts.muscleGroup)
      : "all";

    return DB.listExercises()
      .filter((ex) => {
        if (cat !== "all" && ex.muscleGroup !== cat) return false;
        if (!q) return true;
        return (
          ex.name.toLowerCase().includes(q) ||
          (ex.equipment && ex.equipment.toLowerCase().includes(q)) ||
          (ex.muscleGroup && ex.muscleGroup.toLowerCase().includes(q)) ||
          (ex.description && ex.description.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  function createExercise(input) {
    const name = String(input && input.name || "").trim();
    if (!name) {
      return { ok: false, data: null, error: "Exercise name is required.", errors: ["Exercise name is required."] };
    }
    const existingDup = DB.listExercises().find((e) => makeExerciseKey(e.name) === makeExerciseKey(name));
    if (existingDup) {
      const err = `An exercise named "${existingDup.name}" already exists in the library.`;
      return { ok: false, data: null, error: err, errors: [err] };
    }
    return DB.createExercise({
      name,
      muscleGroup: input.muscleGroup || "other",
      equipment: input.equipment || "Other",
      description: input.description || "",
      notes: input.notes || "",
      isStarter: false
    });
  }

  function updateExercise(id, patch) {
    const existing = DB.getRecordById("exerciseLibrary", id);
    if (!existing) {
      return { ok: false, data: null, error: "Exercise not found.", errors: ["Exercise not found."] };
    }
    if (patch && patch.name !== undefined) {
      const cleanName = String(patch.name).trim();
      const dup = DB.listExercises().find((e) => e.id !== id && makeExerciseKey(e.name) === makeExerciseKey(cleanName));
      if (dup) {
        const err = `Another exercise named "${dup.name}" already exists.`;
        return { ok: false, data: null, error: err, errors: [err] };
      }
    }
    return DB.updateExercise(id, { ...patch, isStarter: existing.isStarter });
  }

  function deleteExercise(id) {
    const existing = DB.getRecordById("exerciseLibrary", id);
    if (!existing) {
      return { ok: false, deleted: null, error: "Exercise not found." };
    }
    if (existing.isStarter) {
      return { ok: false, deleted: null, error: "Starter exercises cannot be deleted. Create a custom exercise to manage your own." };
    }
    return DB.deleteExercise(id);
  }

  // --------------------------------------------------------------------------
  // Workout Routines API
  // --------------------------------------------------------------------------

  function getRoutines() {
    return DB.listRoutines().sort((a, b) => a.name.localeCompare(b.name));
  }

  function createRoutine(input) {
    return DB.createRoutine({
      name: input.name,
      description: input.description || "",
      exercises: Array.isArray(input.exercises) ? input.exercises : []
    });
  }

  function updateRoutine(id, patch) {
    return DB.updateRoutine(id, patch);
  }

  function deleteRoutine(id) {
    return DB.deleteRoutine(id);
  }

  // --------------------------------------------------------------------------
  // Workout Sessions & Sets API
  // --------------------------------------------------------------------------

  function getWorkoutSets(workoutId) {
    return DB.getAllRecords("exerciseSets")
      .filter((s) => s.workoutId === workoutId)
      .sort((a, b) => {
        if (a.createdAt !== b.createdAt) return String(a.createdAt).localeCompare(String(b.createdAt));
        return (a.setNumber || 1) - (b.setNumber || 1);
      });
  }

  function getWorkoutSummary(workoutId) {
    const workout = DB.getRecordById("workoutRecords", workoutId);
    if (!workout) return null;

    const sets = getWorkoutSets(workoutId);
    const groupMap = new Map();

    sets.forEach((s) => {
      const key = makeExerciseKey(s.exerciseName);
      if (!groupMap.has(key)) {
        groupMap.set(key, {
          exerciseKey: key,
          exerciseId: s.exerciseId || null,
          exerciseName: s.exerciseName,
          muscleGroup: s.muscleGroup || "other",
          notes: (workout.exerciseNotes && workout.exerciseNotes[key]) || "",
          sets: []
        });
      }
      groupMap.get(key).sets.push(s);
    });

    const exercises = Array.from(groupMap.values()).map((ex) => {
      ex.sets.sort((a, b) => (a.setNumber || 1) - (b.setNumber || 1));
      const completedSets = ex.sets.filter((s) => s.completed);
      const volumeKg = calculateExerciseVolume(ex.sets);
      const completedReps = completedSets.reduce((acc, s) => acc + (Number(s.reps) || 0), 0);
      let bestE1rmKg = 0;
      completedSets.forEach((s) => {
        const est = calculateEpley1RM(s.weightKg, s.reps);
        if (est > bestE1rmKg) bestE1rmKg = est;
      });
      return {
        ...ex,
        completedSetCount: completedSets.length,
        totalSetCount: ex.sets.length,
        completedReps,
        volumeKg,
        bestE1rmKg
      };
    });

    const totalCompletedSets = exercises.reduce((acc, ex) => acc + ex.completedSetCount, 0);
    const totalSets = exercises.reduce((acc, ex) => acc + ex.totalSetCount, 0);
    const totalCompletedReps = exercises.reduce((acc, ex) => acc + ex.completedReps, 0);
    const totalVolumeKg = Schema.roundDecimal(
      exercises.reduce((acc, ex) => acc + toHundredths(ex.volumeKg), 0) / 100,
      2
    );

    return {
      ...workout,
      exercises,
      exerciseCount: exercises.length,
      totalSets,
      totalCompletedSets,
      totalCompletedReps,
      totalVolumeKg
    };
  }

  function startWorkout(options) {
    const opts = options || {};
    const date = opts.date && Schema.isValidDateKey(opts.date) ? opts.date : Schema.getDateKey();
    const routine = opts.routineId ? DB.getRecordById("workoutRoutines", opts.routineId) : null;
    const name = String(opts.name || (routine ? routine.name : "Freestyle Workout")).trim();

    if (!name) {
      return { ok: false, data: null, error: "Workout name is required." };
    }

    const created = DB.createWorkout(date, {
      name,
      splitType: opts.splitType || (routine ? "routine" : "freestyle"),
      routineId: routine ? routine.id : null,
      status: "in_progress",
      completed: false,
      durationMin: 0,
      startedAt: Schema.nowIso(),
      notes: opts.notes || ""
    });

    if (!created.ok) return created;

    // Pre-populate uncompleted target sets if starting from a routine
    if (routine && Array.isArray(routine.exercises)) {
      routine.exercises.forEach((ex) => {
        const count = Math.max(1, Math.min(20, ex.targetSets || 3));
        for (let i = 1; i <= count; i += 1) {
          DB.createExerciseSet(date, {
            workoutId: created.data.id,
            exerciseId: ex.exerciseId || null,
            exerciseName: ex.exerciseName,
            muscleGroup: ex.muscleGroup || "other",
            setNumber: i,
            reps: ex.targetReps || 10,
            weightKg: 0,
            completed: false
          });
        }
      });
    }

    return { ok: true, data: getWorkoutSummary(created.data.id), error: null };
  }

  function getActiveSession() {
    const inProgress = DB.getAllRecords("workoutRecords")
      .filter((w) => w.status === "in_progress")
      .sort((a, b) => String(b.startedAt || b.createdAt).localeCompare(String(a.startedAt || a.createdAt)));
    if (inProgress.length === 0) return null;
    return getWorkoutSummary(inProgress[0].id);
  }

  function addExerciseToWorkout(workoutId, exerciseInfo) {
    const workout = DB.getRecordById("workoutRecords", workoutId);
    if (!workout) {
      return { ok: false, error: "Workout session not found." };
    }
    const name = String(exerciseInfo && (exerciseInfo.exerciseName || exerciseInfo.name) || "").trim();
    if (!name) {
      return { ok: false, error: "Exercise name is required." };
    }
    const existingSets = getWorkoutSets(workoutId).filter(
      (s) => makeExerciseKey(s.exerciseName) === makeExerciseKey(name)
    );
    const nextSetNum = existingSets.length + 1;
    const defaultWeight = existingSets.length > 0 ? existingSets[existingSets.length - 1].weightKg : 0;
    const defaultReps = existingSets.length > 0 ? existingSets[existingSets.length - 1].reps : (Number(exerciseInfo.reps) || 10);

    return DB.createExerciseSet(workout.date, {
      workoutId: workout.id,
      exerciseId: exerciseInfo.exerciseId || exerciseInfo.id || null,
      exerciseName: name,
      muscleGroup: exerciseInfo.muscleGroup || "other",
      setNumber: nextSetNum,
      weightKg: exerciseInfo.weightKg !== undefined ? exerciseInfo.weightKg : defaultWeight,
      reps: defaultReps,
      completed: Boolean(exerciseInfo.completed)
    });
  }

  function addSet(workoutId, setInput) {
    const workout = DB.getRecordById("workoutRecords", workoutId);
    if (!workout) {
      return { ok: false, data: null, error: "Workout session not found." };
    }
    const exName = String(setInput && setInput.exerciseName || "").trim();
    if (!exName) {
      return { ok: false, data: null, error: "Exercise name is required." };
    }
    const existingForEx = getWorkoutSets(workoutId).filter(
      (s) => makeExerciseKey(s.exerciseName) === makeExerciseKey(exName)
    );
    const res = DB.createExerciseSet(workout.date, {
      workoutId,
      exerciseId: setInput.exerciseId || null,
      exerciseName: exName,
      muscleGroup: setInput.muscleGroup || "other",
      setNumber: setInput.setNumber || existingForEx.length + 1,
      weightKg: setInput.weightKg !== undefined ? setInput.weightKg : 0,
      reps: setInput.reps !== undefined ? setInput.reps : 0,
      rpe: setInput.rpe !== undefined ? setInput.rpe : null,
      completed: Boolean(setInput.completed),
      notes: setInput.notes || ""
    });
    if (res.ok && workout.status === "completed") {
      recalculatePersonalRecords();
    }
    return res;
  }

  function updateSet(setId, patch) {
    const existing = DB.getRecordById("exerciseSets", setId);
    if (!existing) {
      return { ok: false, data: null, error: "Set record not found." };
    }
    const res = DB.updateExerciseSet(setId, patch);
    if (res.ok) {
      const parent = existing.workoutId ? DB.getRecordById("workoutRecords", existing.workoutId) : null;
      if (parent && parent.status === "completed") {
        recalculatePersonalRecords();
      }
    }
    return res;
  }

  function deleteSet(setId) {
    const existing = DB.getRecordById("exerciseSets", setId);
    if (!existing) {
      return { ok: false, deleted: null, error: "Set record not found." };
    }
    const res = DB.deleteExerciseSet(setId);
    if (res.ok) {
      const parent = existing.workoutId ? DB.getRecordById("workoutRecords", existing.workoutId) : null;
      if (parent && parent.status === "completed") {
        recalculatePersonalRecords();
      }
    }
    return res;
  }

  function updateExerciseNote(workoutId, exerciseName, note) {
    const workout = DB.getRecordById("workoutRecords", workoutId);
    if (!workout) return { ok: false, error: "Workout session not found." };
    const key = makeExerciseKey(exerciseName);
    const nextNotes = { ...(workout.exerciseNotes || {}), [key]: String(note || "").trim() };
    return DB.updateWorkout(workoutId, { exerciseNotes: nextNotes });
  }

  function updateWorkoutDetails(workoutId, patch) {
    const existing = DB.getRecordById("workoutRecords", workoutId);
    if (!existing) {
      return { ok: false, data: null, error: "Workout session not found." };
    }
    const res = DB.updateWorkout(workoutId, patch);
    if (!res.ok) return res;

    // If workout date changed, move all linked sets to match the new historical date
    if (patch && patch.date && patch.date !== existing.date) {
      const sets = getWorkoutSets(workoutId);
      sets.forEach((s) => {
        if (s.date !== patch.date) {
          DB.updateExerciseSet(s.id, { date: patch.date });
        }
      });
    }

    recalculatePersonalRecords();
    return { ok: true, data: getWorkoutSummary(workoutId), error: null };
  }

  function finishWorkout(workoutId, options) {
    const opts = options || {};
    const workout = DB.getRecordById("workoutRecords", workoutId);
    if (!workout) {
      return { ok: false, data: null, error: "Workout session not found." };
    }
    if (workout.status === "completed") {
      return { ok: false, data: null, error: "This workout is already marked as completed." };
    }
    if (workout.status === "cancelled") {
      return { ok: false, data: null, error: "Cancelled workouts cannot be completed directly. Resume or start a new session." };
    }

    const prevPrs = new Map(DB.listPersonalRecords().map((p) => [p.exerciseKey, p]));
    const elapsedMin = Math.max(1, Math.round(getElapsedSeconds(workout.startedAt) / 60));
    const durationMin = opts.durationMin !== undefined && opts.durationMin !== ""
      ? Number(opts.durationMin)
      : Math.max(workout.durationMin || 0, elapsedMin);

    const updated = DB.updateWorkout(workoutId, {
      status: "completed",
      completed: true,
      durationMin,
      completedAt: Schema.nowIso(),
      notes: opts.notes !== undefined ? opts.notes : workout.notes
    });

    if (!updated.ok) return updated;

    const newPrList = recalculatePersonalRecords();
    const brokenPRs = [];
    const seenKeys = new Set();

    newPrList.forEach((pr) => {
      const prev = prevPrs.get(pr.exerciseKey);
      const brokeWeight = !prev || pr.highestWeightKg > prev.highestWeightKg;
      const brokeE1rm = !prev || pr.bestE1rmKg > prev.bestE1rmKg;
      if ((brokeWeight || brokeE1rm) && !seenKeys.has(pr.exerciseKey)) {
        seenKeys.add(pr.exerciseKey);
        brokenPRs.push({
          exerciseName: pr.exerciseName,
          highestWeightKg: brokeWeight ? pr.highestWeightKg : null,
          bestE1rmKg: brokeE1rm ? pr.bestE1rmKg : null
        });
      }
    });

    return { ok: true, data: getWorkoutSummary(workoutId), newPRs: brokenPRs, error: null };
  }

  function cancelWorkout(workoutId) {
    const workout = DB.getRecordById("workoutRecords", workoutId);
    if (!workout) {
      return { ok: false, data: null, error: "Workout session not found." };
    }
    const updated = DB.updateWorkout(workoutId, {
      status: "cancelled",
      completed: false,
      cancelledAt: Schema.nowIso()
    });
    if (!updated.ok) return updated;
    recalculatePersonalRecords();
    return { ok: true, data: getWorkoutSummary(workoutId), error: null };
  }

  function deleteWorkout(workoutId) {
    const existing = DB.getRecordById("workoutRecords", workoutId);
    if (!existing) {
      return { ok: false, deleted: null, error: "Workout session not found." };
    }
    const sets = getWorkoutSets(workoutId);
    sets.forEach((s) => DB.deleteExerciseSet(s.id));
    const res = DB.deleteWorkout(workoutId);
    recalculatePersonalRecords();
    return res;
  }

  // --------------------------------------------------------------------------
  // Analytics, History & Comparison API
  // --------------------------------------------------------------------------

  function getWorkoutHistory(filters) {
    const opts = filters || {};
    const statusFilter = opts.status || "all";
    return DB.getAllRecords("workoutRecords")
      .filter((w) => statusFilter === "all" || w.status === statusFilter)
      .sort((a, b) => {
        if (a.date !== b.date) return b.date.localeCompare(a.date);
        return String(b.createdAt).localeCompare(String(a.createdAt));
      })
      .map((w) => getWorkoutSummary(w.id));
  }

  function getTodayStats(dateInput) {
    const date = Schema.isValidDateKey(dateInput) ? dateInput : Schema.getDateKey();
    const todayWorkouts = DB.getWorkoutsByDate(date).map((w) => getWorkoutSummary(w.id));
    const completedToday = todayWorkouts.filter((w) => w.status === "completed");
    const primary = completedToday[0] || todayWorkouts.find((w) => w.status === "in_progress") || todayWorkouts[0] || null;

    return {
      date,
      workouts: todayWorkouts,
      primaryWorkout: primary,
      completedCount: completedToday.length,
      exerciseCount: completedToday.reduce((a, w) => a + w.exerciseCount, 0),
      completedSetCount: completedToday.reduce((a, w) => a + w.totalCompletedSets, 0),
      totalVolumeKg: Schema.roundDecimal(
        completedToday.reduce((a, w) => a + toHundredths(w.totalVolumeKg), 0) / 100,
        2
      )
    };
  }

  function getWeeklyStats(refDateInput) {
    const today = Schema.isValidDateKey(refDateInput) ? refDateInput : Schema.getDateKey();
    const monday = getMondayOfWeek(today);
    const dayLabels = ["M", "T", "W", "T", "F", "S", "S"];
    const days = [];

    let completedSessions = 0;
    let totalVolumeHundredths = 0;
    let totalSets = 0;

    for (let i = 0; i < 7; i += 1) {
      const dateKey = shiftDateKey(monday, i);
      const completedForDay = DB.getWorkoutsByDate(dateKey)
        .filter((w) => w.status === "completed")
        .map((w) => getWorkoutSummary(w.id));
      const isDone = completedForDay.length > 0;
      if (isDone) {
        completedSessions += completedForDay.length;
        completedForDay.forEach((w) => {
          totalVolumeHundredths += toHundredths(w.totalVolumeKg);
          totalSets += w.totalCompletedSets;
        });
      }
      days.push({
        label: dayLabels[i],
        date: dateKey,
        isToday: dateKey === today,
        isDone,
        sessionCount: completedForDay.length
      });
    }

    return {
      weekStart: monday,
      days,
      completedSessions,
      totalSets,
      totalVolumeKg: Schema.roundDecimal(totalVolumeHundredths / 100, 2)
    };
  }

  function getExerciseFrequency() {
    const counts = new Map();
    getWorkoutHistory({ status: "completed" }).forEach((w) => {
      w.exercises.forEach((ex) => {
        if (ex.completedSetCount > 0) {
          counts.set(ex.exerciseName, (counts.get(ex.exerciseName) || 0) + 1);
        }
      });
    });
    return Array.from(counts.entries())
      .map(([exerciseName, count]) => ({ exerciseName, count }))
      .sort((a, b) => b.count - a.count);
  }

  function compareWorkouts(idA, idB) {
    const a = getWorkoutSummary(idA);
    const b = getWorkoutSummary(idB);
    if (!a || !b) return null;

    const mapA = new Map(a.exercises.map((ex) => [ex.exerciseKey, ex]));
    const mapB = new Map(b.exercises.map((ex) => [ex.exerciseKey, ex]));
    const allKeys = Array.from(new Set([...mapA.keys(), ...mapB.keys()]));

    const sharedExercises = allKeys.map((key) => {
      const exA = mapA.get(key) || null;
      const exB = mapB.get(key) || null;
      const volA = exA ? exA.volumeKg : 0;
      const volB = exB ? exB.volumeKg : 0;
      return {
        name: (exA || exB).exerciseName,
        volumeA: volA,
        volumeB: volB,
        deltaVolume: Schema.roundDecimal(volB - volA, 2)
      };
    });

    return {
      sessionA: a,
      sessionB: b,
      deltaVolumeKg: Schema.roundDecimal(b.totalVolumeKg - a.totalVolumeKg, 2),
      deltaSets: b.totalCompletedSets - a.totalCompletedSets,
      deltaReps: b.totalCompletedReps - a.totalCompletedReps,
      deltaDurationMin: (b.durationMin || 0) - (a.durationMin || 0),
      sharedExercises
    };
  }

  // --------------------------------------------------------------------------
  // UI Controller for #view-workouts
  // --------------------------------------------------------------------------

  let uiInitialized = false;

  function initUI() {
    if (uiInitialized) return;
    const section = document.getElementById("view-workouts");
    if (!section) return;
    uiInitialized = true;

    let activeTab = "overview";
    let timerInterval = null;
    let toastTimer = null;
    let editingExerciseId = null;
    let editingRoutineId = null;
    let editingWorkoutId = null;
    let routineDraftExercises = [];
    let compareAId = "";
    let compareBId = "";

    const tabBtns = Array.from(section.querySelectorAll("[data-workout-tab]"));
    const tabPanels = Array.from(section.querySelectorAll("[data-workout-panel]"));
    const toastEl = document.getElementById("workoutToast");
    const activeBanner = document.getElementById("activeWorkoutBanner");
    const overviewGrid = document.getElementById("workoutOverviewGrid");
    const todayCard = document.getElementById("todayWorkoutCard");
    const weeklyCard = document.getElementById("weeklyFrequencyCard");
    const recentPrList = document.getElementById("recentPrList");
    const activeSessionContainer = document.getElementById("activeSessionContainer");
    const routinesList = document.getElementById("routinesList");
    const exerciseSearchInput = document.getElementById("exerciseSearchInput");
    const exerciseCategoryFilter = document.getElementById("exerciseCategoryFilter");
    const exerciseLibraryList = document.getElementById("exerciseLibraryList");
    const historyFilterSelect = document.getElementById("historyStatusFilter");
    const historyList = document.getElementById("workoutHistoryList");
    const compareSelectA = document.getElementById("compareSessionA");
    const compareSelectB = document.getElementById("compareSessionB");
    const compareOutput = document.getElementById("compareSessionsOutput");

    // Buttons
    const startBlankBtn = document.getElementById("startBlankWorkoutBtn");
    const openRoutineModalBtn = document.getElementById("openRoutineModalBtn");
    const openExerciseModalBtn = document.getElementById("openExerciseModalBtn");

    // Modals
    const exerciseModal = document.getElementById("exerciseModal");
    const exerciseForm = document.getElementById("exerciseForm");
    const exerciseModalTitle = document.getElementById("exerciseModalTitle");
    const exNameInput = document.getElementById("exNameInput");
    const exCategorySelect = document.getElementById("exCategorySelect");
    const exEquipmentSelect = document.getElementById("exEquipmentSelect");
    const exDescInput = document.getElementById("exDescInput");
    const exNotesInput = document.getElementById("exNotesInput");
    const exFormErrors = document.getElementById("exFormErrors");

    const routineModal = document.getElementById("routineModal");
    const routineForm = document.getElementById("routineForm");
    const routineModalTitle = document.getElementById("routineModalTitle");
    const rtnNameInput = document.getElementById("rtnNameInput");
    const rtnDescInput = document.getElementById("rtnDescInput");
    const rtnExercisePicker = document.getElementById("rtnExercisePicker");
    const rtnAddExBtn = document.getElementById("rtnAddExBtn");
    const rtnDraftList = document.getElementById("rtnDraftList");
    const rtnFormErrors = document.getElementById("rtnFormErrors");

    const editWorkoutModal = document.getElementById("editWorkoutModal");
    const editWorkoutForm = document.getElementById("editWorkoutForm");
    const ewNameInput = document.getElementById("ewNameInput");
    const ewDateInput = document.getElementById("ewDateInput");
    const ewDurationInput = document.getElementById("ewDurationInput");
    const ewStatusSelect = document.getElementById("ewStatusSelect");
    const ewNotesInput = document.getElementById("ewNotesInput");
    const ewFormErrors = document.getElementById("ewFormErrors");

    function showToast(msg, isError) {
      if (!toastEl) return;
      toastEl.textContent = msg;
      toastEl.classList.toggle("is-error", Boolean(isError));
      toastEl.hidden = false;
      if (toastTimer) window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(() => {
        toastEl.hidden = true;
      }, 3800);
    }

    function openModal(modal, focusEl) {
      if (!modal) return;
      modal.hidden = false;
      modal.classList.add("is-open");
      document.body.style.overflow = "hidden";
      if (focusEl) window.requestAnimationFrame(() => focusEl.focus());
    }

    function closeModal(modal) {
      if (!modal) return;
      modal.classList.remove("is-open");
      modal.hidden = true;
      document.body.style.overflow = "";
    }

    function switchTab(tabId) {
      activeTab = tabId;
      tabBtns.forEach((btn) => {
        const match = btn.dataset.workoutTab === tabId;
        btn.classList.toggle("is-active", match);
        btn.setAttribute("aria-selected", String(match));
      });
      tabPanels.forEach((panel) => {
        panel.hidden = panel.dataset.workoutPanel !== tabId;
      });
      render();
    }

    function createStatusBadge(status) {
      const span = document.createElement("span");
      if (status === "completed") {
        span.className = "demo-tag";
        span.textContent = "Completed";
      } else if (status === "cancelled") {
        span.className = "nut-badge is-over";
        span.textContent = "Cancelled";
      } else {
        span.className = "status-pill status-pill-phase badge-compact";
        span.textContent = "In Progress";
      }
      return span;
    }

    function renderOverview() {
      const todayStats = getTodayStats();
      const weekStats = getWeeklyStats();
      const prs = getPersonalRecords();
      const active = getActiveSession();

      // Active banner
      if (activeBanner) {
        activeBanner.innerHTML = "";
        if (active) {
          activeBanner.hidden = false;
          const info = document.createElement("div");
          const strong = document.createElement("strong");
          strong.textContent = `Active Session: ${active.name}`;
          const meta = document.createElement("span");
          meta.textContent = ` — ${active.totalCompletedSets}/${active.totalSets} sets done · ${formatVolume(active.totalVolumeKg)} kg`;
          info.appendChild(strong);
          info.appendChild(meta);

          const resumeBtn = document.createElement("button");
          resumeBtn.type = "button";
          resumeBtn.className = "btn btn-primary btn-sm";
          resumeBtn.textContent = "Open Session";
          resumeBtn.addEventListener("click", () => switchTab("session"));

          activeBanner.appendChild(info);
          activeBanner.appendChild(resumeBtn);
        } else {
          activeBanner.hidden = true;
        }
      }

      // KPI grid
      if (overviewGrid) {
        overviewGrid.innerHTML = "";
        const cards = [
          { label: "Today's Volume", val: formatVolume(todayStats.totalVolumeKg), unit: "kg", foot: `${todayStats.completedCount} completed session(s)` },
          { label: "Exercises Today", val: String(todayStats.exerciseCount), unit: "ex", foot: `${todayStats.completedSetCount} completed sets` },
          { label: "Weekly Sessions", val: String(weekStats.completedSessions), unit: "this week", foot: `${formatVolume(weekStats.totalVolumeKg)} kg weekly volume` },
          { label: "Tracked PRs", val: String(prs.length), unit: "exercises", foot: "Epley est. 1RM tracked" }
        ];
        cards.forEach((c, idx) => {
          const art = document.createElement("article");
          art.className = idx === 0 ? "stat-card stat-card-featured" : "stat-card";
          const head = document.createElement("div");
          head.className = "stat-card-head";
          const lbl = document.createElement("span");
          lbl.className = "stat-label";
          lbl.textContent = c.label;
          head.appendChild(lbl);
          const row = document.createElement("div");
          row.className = "stat-value-row";
          const val = document.createElement("span");
          val.className = "stat-value";
          val.textContent = c.val;
          const unit = document.createElement("span");
          unit.className = "stat-unit";
          unit.textContent = c.unit;
          row.appendChild(val);
          row.appendChild(unit);
          const foot = document.createElement("div");
          foot.className = "stat-foot";
          foot.textContent = c.foot;
          art.appendChild(head);
          art.appendChild(row);
          art.appendChild(foot);
          overviewGrid.appendChild(art);
        });
      }

      // Today's workout card
      if (todayCard) {
        todayCard.innerHTML = "";
        const head = document.createElement("div");
        head.className = "panel-head";
        const wrap = document.createElement("div");
        const t = document.createElement("h3");
        t.className = "panel-title";
        t.textContent = "Today's Workout";
        const s = document.createElement("p");
        s.className = "panel-sub";
        s.textContent = todayStats.date;
        wrap.appendChild(t);
        wrap.appendChild(s);
        head.appendChild(wrap);
        if (todayStats.primaryWorkout) {
          head.appendChild(createStatusBadge(todayStats.primaryWorkout.status));
        }
        todayCard.appendChild(head);

        if (!todayStats.primaryWorkout) {
          const empty = document.createElement("p");
          empty.className = "food-empty";
          empty.textContent = "No workout logged today yet. Start a freestyle session or launch a saved routine.";
          todayCard.appendChild(empty);
        } else {
          const w = todayStats.primaryWorkout;
          const p = document.createElement("p");
          p.className = "today-workout-name";
          p.textContent = w.name;
          const meta = document.createElement("p");
          meta.className = "panel-sub";
          meta.textContent = `${w.exerciseCount} exercises · ${w.totalCompletedSets}/${w.totalSets} sets · ${formatVolume(w.totalVolumeKg)} kg · ${formatDuration(w.durationMin)}`;
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "btn btn-ghost btn-sm";
          btn.style.marginTop = "12px";
          btn.textContent = w.status === "in_progress" ? "Resume Active Session" : "View in History";
          btn.addEventListener("click", () => switchTab(w.status === "in_progress" ? "session" : "history"));
          todayCard.appendChild(p);
          todayCard.appendChild(meta);
          todayCard.appendChild(btn);
        }
      }

      // Weekly frequency card
      if (weeklyCard) {
        weeklyCard.innerHTML = "";
        const head = document.createElement("div");
        head.className = "panel-head";
        const wrap = document.createElement("div");
        const t = document.createElement("h3");
        t.className = "panel-title";
        t.textContent = "Weekly Frequency";
        const s = document.createElement("p");
        s.className = "panel-sub";
        s.textContent = `${weekStats.completedSessions} completed session(s) · ${weekStats.totalSets} sets`;
        wrap.appendChild(t);
        wrap.appendChild(s);
        head.appendChild(wrap);
        weeklyCard.appendChild(head);

        const tracker = document.createElement("div");
        tracker.className = "week-tracker";
        weekStats.days.forEach((d) => {
          const pill = document.createElement("span");
          pill.className = "day-pill" + (d.isDone ? " is-done" : d.isToday ? " is-next" : "");
          pill.textContent = d.label;
          pill.title = `${d.date}${d.isDone ? ` — ${d.sessionCount} completed` : ""}`;
          tracker.appendChild(pill);
        });
        weeklyCard.appendChild(tracker);
      }

      // Recent Personal Records
      if (recentPrList) {
        recentPrList.innerHTML = "";
        if (prs.length === 0) {
          const empty = document.createElement("li");
          empty.className = "food-empty";
          empty.textContent = "Complete a workout with logged weights and reps to unlock personal records.";
          recentPrList.appendChild(empty);
        } else {
          prs.slice(0, 8).forEach((pr) => {
            const li = document.createElement("li");
            li.className = "pr-row";
            const left = document.createElement("div");
            left.className = "food-row-main";
            const name = document.createElement("span");
            name.className = "food-name";
            name.textContent = pr.exerciseName;
            const detail = document.createElement("div");
            detail.className = "food-macros";
            const prevTxt = pr.previousBestWeightKg !== null ? ` (prev ${formatWeight(pr.previousBestWeightKg)} kg)` : "";
            detail.textContent = `Heaviest: ${formatWeight(pr.highestWeightKg)} kg × ${pr.highestWeightReps}${prevTxt} · Best Set Vol: ${formatVolume(pr.bestSetVolumeKg)} kg`;
            left.appendChild(name);
            left.appendChild(detail);

            const right = document.createElement("div");
            right.className = "pr-right";
            const e1 = document.createElement("span");
            e1.className = "food-kcal";
            e1.textContent = `Est. 1RM: ${formatWeight(pr.bestE1rmKg)} kg`;
            const dt = document.createElement("span");
            dt.className = "food-macros";
            dt.textContent = `${pr.bestE1rmDate || pr.highestWeightDate || ""}`;
            right.appendChild(e1);
            right.appendChild(dt);

            li.appendChild(left);
            li.appendChild(right);
            recentPrList.appendChild(li);
          });
        }
      }
    }

    function stopTimer() {
      if (timerInterval) {
        window.clearInterval(timerInterval);
        timerInterval = null;
      }
    }

    function renderActiveSession() {
      stopTimer();
      if (!activeSessionContainer) return;
      activeSessionContainer.innerHTML = "";
      const session = getActiveSession();

      if (!session) {
        const card = document.createElement("article");
        card.className = "panel-card session-empty-card";
        const h = document.createElement("h3");
        h.className = "panel-title";
        h.textContent = "No Active Workout Session";
        const p = document.createElement("p");
        p.className = "panel-sub";
        p.style.margin = "8px 0 18px";
        p.textContent = "Start a freestyle session or pick any saved routine to log sets, weights, reps, and notes.";
        const actions = document.createElement("div");
        actions.className = "hero-actions";
        actions.style.justifyContent = "center";

        const startBtn = document.createElement("button");
        startBtn.type = "button";
        startBtn.className = "btn btn-primary";
        startBtn.textContent = "Start Freestyle Workout";
        startBtn.addEventListener("click", () => {
          const res = startWorkout({ name: "Freestyle Workout" });
          if (res.ok) {
            showToast("Workout session started.");
            render();
          } else {
            showToast(res.error, true);
          }
        });

        const routineBtn = document.createElement("button");
        routineBtn.type = "button";
        routineBtn.className = "btn btn-ghost";
        routineBtn.textContent = "Browse Routines";
        routineBtn.addEventListener("click", () => switchTab("routines"));

        actions.appendChild(startBtn);
        actions.appendChild(routineBtn);
        card.appendChild(h);
        card.appendChild(p);
        card.appendChild(actions);
        activeSessionContainer.appendChild(card);
        return;
      }

      // Session Header Panel
      const header = document.createElement("article");
      header.className = "panel-card session-header-card";

      const topRow = document.createElement("div");
      topRow.className = "session-top-row";

      const titleWrap = document.createElement("div");
      const nameInput = document.createElement("input");
      nameInput.type = "text";
      nameInput.className = "session-title-input";
      nameInput.value = session.name;
      nameInput.setAttribute("aria-label", "Workout session name");
      nameInput.addEventListener("change", () => {
        const res = updateWorkoutDetails(session.id, { name: nameInput.value });
        if (!res.ok) showToast(res.error, true);
      });

      const meta = document.createElement("p");
      meta.className = "panel-sub";
      meta.textContent = `${session.date} · ${session.exerciseCount} exercises · ${session.totalCompletedSets}/${session.totalSets} completed sets · ${formatVolume(session.totalVolumeKg)} kg volume`;
      titleWrap.appendChild(nameInput);
      titleWrap.appendChild(meta);

      const timerWrap = document.createElement("div");
      timerWrap.className = "session-timer-box";
      const timerLbl = document.createElement("span");
      timerLbl.className = "field-label";
      timerLbl.textContent = "Elapsed";
      const timerVal = document.createElement("strong");
      timerVal.className = "session-timer-val";
      timerVal.textContent = formatTimer(getElapsedSeconds(session.startedAt));
      timerWrap.appendChild(timerLbl);
      timerWrap.appendChild(timerVal);

      timerInterval = window.setInterval(() => {
        timerVal.textContent = formatTimer(getElapsedSeconds(session.startedAt));
      }, 1000);

      topRow.appendChild(titleWrap);
      topRow.appendChild(timerWrap);

      // Add Exercise bar
      const addExBar = document.createElement("div");
      addExBar.className = "session-add-bar";
      const exSelect = document.createElement("select");
      exSelect.className = "text-input";
      exSelect.setAttribute("aria-label", "Choose exercise to add");
      getExercises().forEach((ex) => {
        const opt = document.createElement("option");
        opt.value = ex.id;
        opt.textContent = `${ex.name} (${ex.muscleGroup})`;
        exSelect.appendChild(opt);
      });
      const addExBtn = document.createElement("button");
      addExBtn.type = "button";
      addExBtn.className = "btn btn-ghost btn-sm";
      addExBtn.textContent = "+ Add Exercise";
      addExBtn.addEventListener("click", () => {
        const chosen = DB.getRecordById("exerciseLibrary", exSelect.value);
        if (!chosen) return;
        const res = addExerciseToWorkout(session.id, {
          exerciseId: chosen.id,
          exerciseName: chosen.name,
          muscleGroup: chosen.muscleGroup,
          reps: 10,
          weightKg: 0,
          completed: false
        });
        if (res.ok) {
          showToast(`Added "${chosen.name}".`);
          renderActiveSession();
        } else {
          showToast(res.error, true);
        }
      });

      const finishBtn = document.createElement("button");
      finishBtn.type = "button";
      finishBtn.className = "btn btn-primary btn-sm";
      finishBtn.textContent = "Finish Workout";
      finishBtn.addEventListener("click", () => {
        if (session.totalCompletedSets === 0) {
          const proceed = window.confirm("No sets are marked completed yet. Finish this workout anyway?");
          if (!proceed) return;
        }
        const res = finishWorkout(session.id);
        if (!res.ok) {
          showToast(res.error, true);
          return;
        }
        const prMsg = res.newPRs && res.newPRs.length > 0
          ? ` New PR(s): ${res.newPRs.map((p) => p.exerciseName).join(", ")}!`
          : "";
        showToast(`Workout completed! Volume: ${formatVolume(res.data.totalVolumeKg)} kg.${prMsg}`);
        switchTab("overview");
      });

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn btn-danger-ghost btn-sm";
      cancelBtn.textContent = "Cancel Session";
      cancelBtn.addEventListener("click", () => {
        const ok = window.confirm("Cancel this workout session? Cancelled sessions do not count toward completed workouts or PRs.");
        if (!ok) return;
        const res = cancelWorkout(session.id);
        if (res.ok) {
          showToast("Workout session cancelled.");
          switchTab("overview");
        } else {
          showToast(res.error, true);
        }
      });

      addExBar.appendChild(exSelect);
      addExBar.appendChild(addExBtn);
      addExBar.appendChild(finishBtn);
      addExBar.appendChild(cancelBtn);

      header.appendChild(topRow);
      header.appendChild(addExBar);
      activeSessionContainer.appendChild(header);

      // Exercise logging cards
      if (session.exercises.length === 0) {
        const hint = document.createElement("p");
        hint.className = "food-empty";
        hint.textContent = "Pick an exercise above and click \"+ Add Exercise\" to start logging sets.";
        activeSessionContainer.appendChild(hint);
        return;
      }

      session.exercises.forEach((ex) => {
        const card = document.createElement("article");
        card.className = "panel-card workout-ex-card";

        const head = document.createElement("div");
        head.className = "meal-card-head";
        const tw = document.createElement("div");
        const title = document.createElement("h3");
        title.className = "panel-title";
        title.textContent = ex.exerciseName;
        const sub = document.createElement("p");
        sub.className = "panel-sub";
        sub.textContent = `${ex.muscleGroup.toUpperCase()} · Volume: ${formatVolume(ex.volumeKg)} kg · Est. 1RM: ${formatWeight(ex.bestE1rmKg)} kg`;
        tw.appendChild(title);
        tw.appendChild(sub);

        const addSetBtn = document.createElement("button");
        addSetBtn.type = "button";
        addSetBtn.className = "btn btn-ghost btn-sm";
        addSetBtn.textContent = "+ Add Set";
        addSetBtn.addEventListener("click", () => {
          const last = ex.sets[ex.sets.length - 1];
          const res = addSet(session.id, {
            exerciseId: ex.exerciseId,
            exerciseName: ex.exerciseName,
            muscleGroup: ex.muscleGroup,
            weightKg: last ? last.weightKg : 0,
            reps: last ? last.reps : 10,
            completed: false
          });
          if (!res.ok) showToast(res.error, true);
          renderActiveSession();
        });

        head.appendChild(tw);
        head.appendChild(addSetBtn);
        card.appendChild(head);

        // Sets Table
        const tableWrap = document.createElement("div");
        tableWrap.className = "sets-table-wrap";
        const table = document.createElement("table");
        table.className = "sets-table";
        table.innerHTML = "<thead><tr><th>Set</th><th>Weight (kg)</th><th>Reps</th><th>Vol</th><th>Done</th><th></th></tr></thead>";
        const tbody = document.createElement("tbody");

        ex.sets.forEach((set, idx) => {
          const tr = document.createElement("tr");
          if (set.completed) tr.className = "is-set-done";

          const tdNum = document.createElement("td");
          tdNum.textContent = String(idx + 1);

          const tdW = document.createElement("td");
          const wInput = document.createElement("input");
          wInput.type = "number";
          wInput.min = "0";
          wInput.max = "1500";
          wInput.step = "0.5";
          wInput.className = "set-num-input";
          wInput.value = set.weightKg;
          wInput.setAttribute("aria-label", `${ex.exerciseName} set ${idx + 1} weight in kg`);
          wInput.addEventListener("change", () => {
            const res = updateSet(set.id, { weightKg: wInput.value });
            if (!res.ok) {
              showToast(res.error, true);
              wInput.value = set.weightKg;
            }
            renderActiveSession();
          });
          tdW.appendChild(wInput);

          const tdR = document.createElement("td");
          const rInput = document.createElement("input");
          rInput.type = "number";
          rInput.min = "0";
          rInput.max = "500";
          rInput.step = "1";
          rInput.className = "set-num-input";
          rInput.value = set.reps;
          rInput.setAttribute("aria-label", `${ex.exerciseName} set ${idx + 1} reps`);
          rInput.addEventListener("change", () => {
            const res = updateSet(set.id, { reps: rInput.value });
            if (!res.ok) {
              showToast(res.error, true);
              rInput.value = set.reps;
            }
            renderActiveSession();
          });
          tdR.appendChild(rInput);

          const tdVol = document.createElement("td");
          tdVol.className = "set-vol-cell";
          tdVol.textContent = set.completed ? `${formatVolume(calculateSetVolume(set.weightKg, set.reps))} kg` : "—";

          const tdDone = document.createElement("td");
          const chk = document.createElement("input");
          chk.type = "checkbox";
          chk.className = "set-done-check";
          chk.checked = Boolean(set.completed);
          chk.setAttribute("aria-label", `Mark ${ex.exerciseName} set ${idx + 1} completed`);
          chk.addEventListener("change", () => {
            updateSet(set.id, { completed: chk.checked });
            renderActiveSession();
          });
          tdDone.appendChild(chk);

          const tdDel = document.createElement("td");
          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "btn btn-danger-ghost btn-xs";
          delBtn.textContent = "×";
          delBtn.setAttribute("aria-label", `Delete set ${idx + 1}`);
          delBtn.addEventListener("click", () => {
            if (!window.confirm(`Delete set ${idx + 1} of ${ex.exerciseName}?`)) return;
            deleteSet(set.id);
            renderActiveSession();
          });
          tdDel.appendChild(delBtn);

          tr.appendChild(tdNum);
          tr.appendChild(tdW);
          tr.appendChild(tdR);
          tr.appendChild(tdVol);
          tr.appendChild(tdDone);
          tr.appendChild(tdDel);
          tbody.appendChild(tr);
        });

        table.appendChild(tbody);
        tableWrap.appendChild(table);
        card.appendChild(tableWrap);

        // Per-exercise note
        const noteInput = document.createElement("input");
        noteInput.type = "text";
        noteInput.className = "text-input ex-note-input";
        noteInput.placeholder = "Exercise notes (form cue, tempo, pain, etc.)...";
        noteInput.value = ex.notes || "";
        noteInput.addEventListener("change", () => {
          updateExerciseNote(session.id, ex.exerciseName, noteInput.value);
          showToast("Exercise note saved.");
        });
        card.appendChild(noteInput);

        activeSessionContainer.appendChild(card);
      });
    }

    function renderRoutineDraft() {
      if (!rtnDraftList) return;
      rtnDraftList.innerHTML = "";
      if (routineDraftExercises.length === 0) {
        const empty = document.createElement("li");
        empty.className = "food-empty";
        empty.textContent = "Add exercises above to build this routine.";
        rtnDraftList.appendChild(empty);
        return;
      }

      routineDraftExercises.forEach((ex, idx) => {
        const li = document.createElement("li");
        li.className = "routine-draft-row";

        const name = document.createElement("span");
        name.className = "food-name";
        name.textContent = `${idx + 1}. ${ex.exerciseName}`;

        const controls = document.createElement("div");
        controls.className = "routine-draft-controls";

        const setsIn = document.createElement("input");
        setsIn.type = "number";
        setsIn.min = "1";
        setsIn.max = "30";
        setsIn.value = ex.targetSets;
        setsIn.className = "set-num-input";
        setsIn.title = "Target sets";
        setsIn.addEventListener("change", () => { ex.targetSets = Number(setsIn.value) || 3; });

        const xLbl = document.createElement("span");
        xLbl.className = "food-macros";
        xLbl.textContent = "×";

        const repsIn = document.createElement("input");
        repsIn.type = "number";
        repsIn.min = "1";
        repsIn.max = "200";
        repsIn.value = ex.targetReps;
        repsIn.className = "set-num-input";
        repsIn.title = "Target reps";
        repsIn.addEventListener("change", () => { ex.targetReps = Number(repsIn.value) || 10; });

        const upBtn = document.createElement("button");
        upBtn.type = "button";
        upBtn.className = "btn btn-ghost btn-xs";
        upBtn.textContent = "↑";
        upBtn.disabled = idx === 0;
        upBtn.addEventListener("click", () => {
          [routineDraftExercises[idx - 1], routineDraftExercises[idx]] = [routineDraftExercises[idx], routineDraftExercises[idx - 1]];
          renderRoutineDraft();
        });

        const dnBtn = document.createElement("button");
        dnBtn.type = "button";
        dnBtn.className = "btn btn-ghost btn-xs";
        dnBtn.textContent = "↓";
        dnBtn.disabled = idx === routineDraftExercises.length - 1;
        dnBtn.addEventListener("click", () => {
          [routineDraftExercises[idx + 1], routineDraftExercises[idx]] = [routineDraftExercises[idx], routineDraftExercises[idx + 1]];
          renderRoutineDraft();
        });

        const rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.className = "btn btn-danger-ghost btn-xs";
        rmBtn.textContent = "×";
        rmBtn.addEventListener("click", () => {
          routineDraftExercises.splice(idx, 1);
          renderRoutineDraft();
        });

        controls.appendChild(setsIn);
        controls.appendChild(xLbl);
        controls.appendChild(repsIn);
        controls.appendChild(upBtn);
        controls.appendChild(dnBtn);
        controls.appendChild(rmBtn);

        li.appendChild(name);
        li.appendChild(controls);
        rtnDraftList.appendChild(li);
      });
    }

    function openRoutineModal(routine) {
      editingRoutineId = routine ? routine.id : null;
      if (rtnFormErrors) { rtnFormErrors.textContent = ""; rtnFormErrors.hidden = true; }
      if (routineModalTitle) routineModalTitle.textContent = routine ? "Edit Workout Routine" : "Create Workout Routine";
      if (rtnNameInput) rtnNameInput.value = routine ? routine.name : "";
      if (rtnDescInput) rtnDescInput.value = routine ? (routine.description || "") : "";
      routineDraftExercises = routine && Array.isArray(routine.exercises)
        ? routine.exercises.map((e) => ({ ...e }))
        : [];

      if (rtnExercisePicker) {
        rtnExercisePicker.innerHTML = "";
        getExercises().forEach((ex) => {
          const opt = document.createElement("option");
          opt.value = ex.id;
          opt.textContent = `${ex.name} (${ex.muscleGroup})`;
          rtnExercisePicker.appendChild(opt);
        });
      }

      renderRoutineDraft();
      openModal(routineModal, rtnNameInput);
    }

    function renderRoutines() {
      if (!routinesList) return;
      const routines = getRoutines();
      routinesList.innerHTML = "";

      if (routines.length === 0) {
        const empty = document.createElement("p");
        empty.className = "food-empty";
        empty.textContent = "No workout routines saved yet. Create a split (e.g., Push Day A) to launch sessions faster.";
        routinesList.appendChild(empty);
        return;
      }

      routines.forEach((rtn) => {
        const card = document.createElement("article");
        card.className = "panel-card routine-card";

        const head = document.createElement("div");
        head.className = "meal-card-head";
        const tw = document.createElement("div");
        const title = document.createElement("h3");
        title.className = "panel-title";
        title.textContent = rtn.name;
        const sub = document.createElement("p");
        sub.className = "panel-sub";
        sub.textContent = rtn.description || `${rtn.exercises.length} exercise(s)`;
        tw.appendChild(title);
        tw.appendChild(sub);

        const actions = document.createElement("div");
        actions.className = "food-actions";
        const startBtn = document.createElement("button");
        startBtn.type = "button";
        startBtn.className = "btn btn-primary btn-xs";
        startBtn.textContent = "Start";
        startBtn.addEventListener("click", () => {
          const res = startWorkout({ routineId: rtn.id, name: rtn.name });
          if (res.ok) {
            showToast(`Started "${rtn.name}".`);
            switchTab("session");
          } else {
            showToast(res.error, true);
          }
        });
        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "btn btn-ghost btn-xs";
        editBtn.textContent = "Edit";
        editBtn.addEventListener("click", () => openRoutineModal(rtn));
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn btn-danger-ghost btn-xs";
        delBtn.textContent = "Delete";
        delBtn.addEventListener("click", () => {
          if (!window.confirm(`Delete routine "${rtn.name}"? Past workouts remain unchanged.`)) return;
          deleteRoutine(rtn.id);
          showToast(`Deleted routine "${rtn.name}".`);
          renderRoutines();
        });
        actions.appendChild(startBtn);
        actions.appendChild(editBtn);
        actions.appendChild(delBtn);

        head.appendChild(tw);
        head.appendChild(actions);
        card.appendChild(head);

        if (rtn.exercises.length > 0) {
          const ul = document.createElement("ul");
          ul.className = "routine-ex-list";
          rtn.exercises.forEach((ex) => {
            const li = document.createElement("li");
            li.textContent = `${ex.exerciseName} — ${ex.targetSets} × ${ex.targetReps}`;
            ul.appendChild(li);
          });
          card.appendChild(ul);
        }

        routinesList.appendChild(card);
      });
    }

    function openExerciseModal(ex) {
      editingExerciseId = ex ? ex.id : null;
      if (exFormErrors) { exFormErrors.textContent = ""; exFormErrors.hidden = true; }
      if (exerciseModalTitle) exerciseModalTitle.textContent = ex ? "Edit Exercise" : "Add Custom Exercise";
      if (exNameInput) exNameInput.value = ex ? ex.name : "";
      if (exCategorySelect) exCategorySelect.value = ex ? ex.muscleGroup : "chest";
      if (exEquipmentSelect) exEquipmentSelect.value = ex ? ex.equipment : "Barbell";
      if (exDescInput) exDescInput.value = ex ? (ex.description || "") : "";
      if (exNotesInput) exNotesInput.value = ex ? (ex.notes || "") : "";
      openModal(exerciseModal, exNameInput);
    }

    function renderExerciseLibrary() {
      if (!exerciseLibraryList) return;
      const list = getExercises({
        query: exerciseSearchInput ? exerciseSearchInput.value : "",
        muscleGroup: exerciseCategoryFilter ? exerciseCategoryFilter.value : "all"
      });
      exerciseLibraryList.innerHTML = "";

      if (list.length === 0) {
        const empty = document.createElement("li");
        empty.className = "food-empty";
        empty.textContent = "No exercises match your search or category filter.";
        exerciseLibraryList.appendChild(empty);
        return;
      }

      list.forEach((ex) => {
        const li = document.createElement("li");
        li.className = "food-row";

        const info = document.createElement("div");
        info.className = "food-row-main";
        const line = document.createElement("div");
        line.className = "food-name-line";
        const name = document.createElement("span");
        name.className = "food-name";
        name.textContent = ex.name;
        const catTag = document.createElement("span");
        catTag.className = "qty-pill";
        catTag.textContent = ex.muscleGroup;
        const typeTag = document.createElement("span");
        typeTag.className = ex.isStarter ? "qty-pill" : "demo-tag";
        typeTag.textContent = ex.isStarter ? "Starter" : "Custom";
        line.appendChild(name);
        line.appendChild(catTag);
        line.appendChild(typeTag);

        const desc = document.createElement("div");
        desc.className = "food-macros";
        desc.textContent = `${ex.equipment}${ex.description ? ` · ${ex.description}` : ""}`;
        info.appendChild(line);
        info.appendChild(desc);

        const actions = document.createElement("div");
        actions.className = "food-actions";
        if (!ex.isStarter) {
          const editBtn = document.createElement("button");
          editBtn.type = "button";
          editBtn.className = "btn btn-ghost btn-xs";
          editBtn.textContent = "Edit";
          editBtn.addEventListener("click", () => openExerciseModal(ex));

          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "btn btn-danger-ghost btn-xs";
          delBtn.textContent = "Delete";
          delBtn.addEventListener("click", () => {
            if (!window.confirm(`Delete custom exercise "${ex.name}"?`)) return;
            const res = deleteExercise(ex.id);
            if (res.ok) {
              showToast(`Deleted "${ex.name}".`);
              renderExerciseLibrary();
            } else {
              showToast(res.error, true);
            }
          });
          actions.appendChild(editBtn);
          actions.appendChild(delBtn);
        }

        li.appendChild(info);
        li.appendChild(actions);
        exerciseLibraryList.appendChild(li);
      });
    }

    function openEditWorkoutModal(workout) {
      editingWorkoutId = workout.id;
      if (ewFormErrors) { ewFormErrors.textContent = ""; ewFormErrors.hidden = true; }
      if (ewNameInput) ewNameInput.value = workout.name;
      if (ewDateInput) ewDateInput.value = workout.date;
      if (ewDurationInput) ewDurationInput.value = workout.durationMin || 0;
      if (ewStatusSelect) ewStatusSelect.value = workout.status;
      if (ewNotesInput) ewNotesInput.value = workout.notes || "";
      openModal(editWorkoutModal, ewNameInput);
    }

    function renderComparison() {
      if (!compareSelectA || !compareSelectB || !compareOutput) return;
      const completed = getWorkoutHistory({ status: "completed" });

      [compareSelectA, compareSelectB].forEach((sel, idx) => {
        const currentVal = idx === 0 ? compareAId : compareBId;
        sel.innerHTML = "";
        const ph = document.createElement("option");
        ph.value = "";
        ph.textContent = idx === 0 ? "Select Session A" : "Select Session B";
        sel.appendChild(ph);
        completed.forEach((w) => {
          const opt = document.createElement("option");
          opt.value = w.id;
          opt.textContent = `${w.date} — ${w.name} (${formatVolume(w.totalVolumeKg)} kg)`;
          if (w.id === currentVal) opt.selected = true;
          sel.appendChild(opt);
        });
      });

      compareOutput.innerHTML = "";
      if (!compareAId || !compareBId || compareAId === compareBId) {
        const empty = document.createElement("p");
        empty.className = "food-empty";
        empty.textContent = completed.length < 2
          ? "Complete at least 2 workouts to compare sessions side-by-side."
          : "Choose two different completed sessions above to compare.";
        compareOutput.appendChild(empty);
        return;
      }

      const cmp = compareWorkouts(compareAId, compareBId);
      if (!cmp) return;

      const summary = document.createElement("div");
      summary.className = "compare-grid";
      const stats = [
        { k: "Volume Delta", v: `${cmp.deltaVolumeKg >= 0 ? "+" : ""}${formatVolume(cmp.deltaVolumeKg)} kg` },
        { k: "Sets Delta", v: `${cmp.deltaSets >= 0 ? "+" : ""}${cmp.deltaSets}` },
        { k: "Reps Delta", v: `${cmp.deltaReps >= 0 ? "+" : ""}${cmp.deltaReps}` },
        { k: "Duration Delta", v: `${cmp.deltaDurationMin >= 0 ? "+" : ""}${cmp.deltaDurationMin} min` }
      ];
      stats.forEach((s) => {
        const box = document.createElement("div");
        box.className = "mini-spec";
        const kl = document.createElement("span");
        kl.className = "mini-spec-label";
        kl.textContent = s.k;
        const vl = document.createElement("span");
        vl.className = "mini-spec-value";
        vl.textContent = s.v;
        box.appendChild(kl);
        box.appendChild(vl);
        summary.appendChild(box);
      });
      compareOutput.appendChild(summary);
    }

    function renderHistory() {
      if (!historyList) return;
      const statusFilter = historyFilterSelect ? historyFilterSelect.value : "all";
      const history = getWorkoutHistory({ status: statusFilter });
      historyList.innerHTML = "";

      if (history.length === 0) {
        const empty = document.createElement("p");
        empty.className = "food-empty";
        empty.textContent = "No workouts recorded yet for this filter.";
        historyList.appendChild(empty);
      } else {
        history.forEach((w) => {
          const card = document.createElement("article");
          card.className = "panel-card history-card";

          const head = document.createElement("div");
          head.className = "meal-card-head";
          const tw = document.createElement("div");
          const titleLine = document.createElement("div");
          titleLine.className = "food-name-line";
          const t = document.createElement("h3");
          t.className = "panel-title";
          t.textContent = w.name;
          titleLine.appendChild(t);
          titleLine.appendChild(createStatusBadge(w.status));

          const sub = document.createElement("p");
          sub.className = "panel-sub";
          sub.textContent = `${w.date} · ${formatDuration(w.durationMin)} · ${w.totalCompletedSets}/${w.totalSets} sets · ${formatVolume(w.totalVolumeKg)} kg volume`;
          tw.appendChild(titleLine);
          tw.appendChild(sub);

          const actions = document.createElement("div");
          actions.className = "food-actions";
          if (w.status === "in_progress") {
            const resBtn = document.createElement("button");
            resBtn.type = "button";
            resBtn.className = "btn btn-primary btn-xs";
            resBtn.textContent = "Resume";
            resBtn.addEventListener("click", () => switchTab("session"));
            actions.appendChild(resBtn);
          }
          const editBtn = document.createElement("button");
          editBtn.type = "button";
          editBtn.className = "btn btn-ghost btn-xs";
          editBtn.textContent = "Edit";
          editBtn.addEventListener("click", () => openEditWorkoutModal(w));

          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "btn btn-danger-ghost btn-xs";
          delBtn.textContent = "Delete";
          delBtn.addEventListener("click", () => {
            if (!window.confirm(`Delete workout "${w.name}" (${w.date}) and all its logged sets? Personal records will recalculate.`)) return;
            deleteWorkout(w.id);
            showToast(`Deleted "${w.name}".`);
            render();
          });

          actions.appendChild(editBtn);
          actions.appendChild(delBtn);
          head.appendChild(tw);
          head.appendChild(actions);
          card.appendChild(head);

          if (w.exercises.length > 0) {
            const ul = document.createElement("ul");
            ul.className = "history-ex-list";
            w.exercises.forEach((ex) => {
              const li = document.createElement("li");
              const setsText = ex.sets
                .map((s) => `${formatWeight(s.weightKg)}kg×${s.reps}${s.completed ? "✓" : ""}`)
                .join(", ");
              li.textContent = `${ex.exerciseName}: ${setsText} — ${formatVolume(ex.volumeKg)} kg`;
              ul.appendChild(li);
            });
            card.appendChild(ul);
          }

          historyList.appendChild(card);
        });
      }

      renderComparison();
    }

    function render() {
      renderOverview();
      if (activeTab === "session") renderActiveSession();
      else stopTimer();
      renderRoutines();
      renderExerciseLibrary();
      renderHistory();
    }

    // Bind events
    tabBtns.forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.workoutTab));
    });

    if (startBlankBtn) {
      startBlankBtn.addEventListener("click", () => {
        const active = getActiveSession();
        if (active) {
          switchTab("session");
          return;
        }
        const res = startWorkout({ name: "Freestyle Workout" });
        if (res.ok) {
          showToast("Started new workout session.");
          switchTab("session");
        } else {
          showToast(res.error, true);
        }
      });
    }

    if (openRoutineModalBtn) {
      openRoutineModalBtn.addEventListener("click", () => openRoutineModal(null));
    }
    if (openExerciseModalBtn) {
      openExerciseModalBtn.addEventListener("click", () => openExerciseModal(null));
    }
    if (exerciseSearchInput) {
      exerciseSearchInput.addEventListener("input", renderExerciseLibrary);
    }
    if (exerciseCategoryFilter) {
      exerciseCategoryFilter.addEventListener("change", renderExerciseLibrary);
    }
    if (historyFilterSelect) {
      historyFilterSelect.addEventListener("change", renderHistory);
    }
    if (compareSelectA) {
      compareSelectA.addEventListener("change", () => { compareAId = compareSelectA.value; renderComparison(); });
    }
    if (compareSelectB) {
      compareSelectB.addEventListener("change", () => { compareBId = compareSelectB.value; renderComparison(); });
    }

    if (rtnAddExBtn) {
      rtnAddExBtn.addEventListener("click", () => {
        if (!rtnExercisePicker) return;
        const ex = DB.getRecordById("exerciseLibrary", rtnExercisePicker.value);
        if (!ex) return;
        routineDraftExercises.push({
          exerciseId: ex.id,
          exerciseName: ex.name,
          muscleGroup: ex.muscleGroup,
          targetSets: 3,
          targetReps: 10
        });
        renderRoutineDraft();
      });
    }

    // Modal closes
    section.querySelectorAll("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(document.getElementById(btn.dataset.closeModal)));
    });
    document.querySelectorAll("[data-close-workout-modal]").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(document.getElementById(btn.dataset.closeWorkoutModal)));
    });
    [exerciseModal, routineModal, editWorkoutModal].forEach((m) => {
      if (!m) return;
      m.addEventListener("click", (e) => {
        if (e.target === m) closeModal(m);
      });
    });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      [exerciseModal, routineModal, editWorkoutModal].forEach((m) => {
        if (m && !m.hidden) closeModal(m);
      });
    });

    // Submit Exercise Form
    if (exerciseForm) {
      exerciseForm.addEventListener("submit", (e) => {
        e.preventDefault();
        const payload = {
          name: exNameInput ? exNameInput.value : "",
          muscleGroup: exCategorySelect ? exCategorySelect.value : "other",
          equipment: exEquipmentSelect ? exEquipmentSelect.value : "Other",
          description: exDescInput ? exDescInput.value : "",
          notes: exNotesInput ? exNotesInput.value : ""
        };
        const res = editingExerciseId ? updateExercise(editingExerciseId, payload) : createExercise(payload);
        if (!res.ok) {
          if (exFormErrors) { exFormErrors.textContent = (res.errors || [res.error]).join(" "); exFormErrors.hidden = false; }
          return;
        }
        closeModal(exerciseModal);
        showToast(editingExerciseId ? `Updated "${res.data.name}".` : `Added custom exercise "${res.data.name}".`);
        renderExerciseLibrary();
      });
    }

    // Submit Routine Form
    if (routineForm) {
      routineForm.addEventListener("submit", (e) => {
        e.preventDefault();
        const payload = {
          name: rtnNameInput ? rtnNameInput.value : "",
          description: rtnDescInput ? rtnDescInput.value : "",
          exercises: routineDraftExercises
        };
        const res = editingRoutineId ? updateRoutine(editingRoutineId, payload) : createRoutine(payload);
        if (!res.ok) {
          if (rtnFormErrors) { rtnFormErrors.textContent = (res.errors || [res.error]).join(" "); rtnFormErrors.hidden = false; }
          return;
        }
        closeModal(routineModal);
        showToast(editingRoutineId ? `Updated routine "${res.data.name}".` : `Saved routine "${res.data.name}".`);
        renderRoutines();
      });
    }

    // Submit Edit Workout Form
    if (editWorkoutForm) {
      editWorkoutForm.addEventListener("submit", (e) => {
        e.preventDefault();
        if (!editingWorkoutId) return;
        const res = updateWorkoutDetails(editingWorkoutId, {
          name: ewNameInput ? ewNameInput.value : "",
          date: ewDateInput ? ewDateInput.value : undefined,
          durationMin: ewDurationInput ? ewDurationInput.value : 0,
          status: ewStatusSelect ? ewStatusSelect.value : "in_progress",
          notes: ewNotesInput ? ewNotesInput.value : ""
        });
        if (!res.ok) {
          if (ewFormErrors) { ewFormErrors.textContent = (res.errors || [res.error]).join(" "); ewFormErrors.hidden = false; }
          return;
        }
        closeModal(editWorkoutModal);
        showToast(`Updated "${res.data.name}".`);
        render();
      });
    }

    // React to external DB mutations
    DB.subscribe((ev) => {
      if (
        ev.type === "data:imported" ||
        ev.type === "backup:restored" ||
        ev.type === "data:reset"
      ) {
        recalculatePersonalRecords();
        render();
      }
    });

    // Ensure starter exercises exist & PRs are in sync
    recalculatePersonalRecords();
    render();
  }

  window.BeastWorkouts = {
    CATEGORY_META,
    EQUIPMENT_OPTIONS,
    calculateSetVolume,
    calculateExerciseVolume,
    calculateEpley1RM,
    recalculatePersonalRecords,
    getPersonalRecords,
    getExercises,
    createExercise,
    updateExercise,
    deleteExercise,
    getRoutines,
    createRoutine,
    updateRoutine,
    deleteRoutine,
    getWorkoutSets,
    getWorkoutSummary,
    startWorkout,
    getActiveSession,
    addExerciseToWorkout,
    addSet,
    updateSet,
    deleteSet,
    updateExerciseNote,
    updateWorkoutDetails,
    finishWorkout,
    cancelWorkout,
    deleteWorkout,
    getWorkoutHistory,
    getTodayStats,
    getWeeklyStats,
    getExerciseFrequency,
    compareWorkouts,
    formatWeight,
    formatVolume,
    formatDuration,
    formatTimer,
    initUI
  };
})(window);
