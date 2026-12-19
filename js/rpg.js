/**
 * BEAST MODE — Phase 6 Complete RPG & XP Engine
 *
 * Exposes window.BeastRPG:
 *  - Configurable XP reward engine with auditable append-only ledger
 *  - Idempotent deterministic eventKey reconciliation (zero duplicate rewards!)
 *  - Automatic reversals & delta corrections on edits/deletions/cancellations
 *  - Highest-only daily step milestone awards (5k=10, 7.5k=15, 10k=25)
 *  - Deterministic Level & Rank system (Rookie, Fighter, Warrior, Beast, Legend)
 *  - Daily & Weekly Missions computed strictly from real stored data
 *  - 6 Starter Achievements (locked/unlocked, progress, unlock date, no duplicates)
 *  - Local-timezone Streak Engine (configurable activities, no future dates)
 *  - Level-up notification & animation
 *  - Reactive UI controller for #view-achievements via BeastDB.subscribe()
 */

(function (window) {
  "use strict";

  const DB = window.BeastDB;
  const Schema = window.BeastSchema;

  if (!DB || !Schema) {
    throw new Error("BeastRPG requires js/schema.js and js/data-store.js to load first.");
  }

  const RANKS = Object.freeze([
    { name: "Rookie", minLevel: 1, maxLevel: 4 },
    { name: "Fighter", minLevel: 5, maxLevel: 9 },
    { name: "Warrior", minLevel: 10, maxLevel: 19 },
    { name: "Beast", minLevel: 20, maxLevel: 34 },
    { name: "Legend", minLevel: 35, maxLevel: Infinity }
  ]);

  const ACHIEVEMENT_DEFS = Object.freeze([
    { code: "FIRST_BLOOD", title: "FIRST BLOOD", description: "Complete your first workout session.", category: "workouts", target: 1 },
    { code: "IRON_WILL", title: "IRON WILL", description: "Complete 10 workout sessions.", category: "workouts", target: 10 },
    { code: "CONSISTENCY", title: "CONSISTENCY", description: "Log daily activity for 7 consecutive days.", category: "streak", target: 7 },
    { code: "STEP_MASTER", title: "STEP MASTER", description: "Reach 10,000 steps in a single day.", category: "steps", target: 10000 },
    { code: "NUTRITION_DISCIPLINE", title: "NUTRITION DISCIPLINE", description: "Reach your daily protein target for 7 days.", category: "nutrition", target: 7 },
    { code: "BEAST_MODE", title: "BEAST MODE", description: "Complete a 28-day challenge or 28-day streak.", category: "challenge", target: 28 },
    { code: "7_DAY_SURVIVOR", title: "7 DAY SURVIVOR", description: "Complete a 7-day challenge.", category: "challenge", target: 1 },
    { code: "DISCIPLINE_UNLOCKED", title: "DISCIPLINE UNLOCKED", description: "Complete a 14-day challenge.", category: "challenge", target: 1 },
    { code: "28_DAY_BEAST", title: "28 DAY BEAST", description: "Complete a 28-day BEAST MODE challenge.", category: "challenge", target: 1 },
    { code: "PERFECT_WEEK", title: "PERFECT WEEK", description: "Complete 7 consecutive challenge days.", category: "challenge", target: 7 },
    { code: "PERFECT_CHALLENGE", title: "PERFECT CHALLENGE", description: "Complete any challenge with 100% active days hit.", category: "challenge", target: 1 }
  ]);

  let isReconciling = false;
  let lastKnownLevel = null;
  let levelUpListeners = new Set();

  // --------------------------------------------------------------------------
  // Pure Local Calendar Date Helpers (Zero UTC Timezone Drift)
  // --------------------------------------------------------------------------

  function shiftDateKey(dateKey, deltaDays) {
    const valid = Schema.isValidDateKey(dateKey) ? dateKey : Schema.getDateKey();
    const [y, m, d] = valid.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + deltaDays);
    return Schema.getDateKey(dt);
  }

  function getMondayOfWeek(dateKey) {
    const valid = Schema.isValidDateKey(dateKey) ? dateKey : Schema.getDateKey();
    const [y, m, d] = valid.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    const day = dt.getDay();
    const diff = day === 0 ? -6 : 1 - day;
    dt.setDate(dt.getDate() + diff);
    return Schema.getDateKey(dt);
  }

  function getRankForLevel(level) {
    const lv = Math.max(1, Math.floor(Number(level) || 1));
    const found = RANKS.find((r) => lv >= r.minLevel && lv <= r.maxLevel);
    return found ? found.name : "Legend";
  }

  function getConfig() {
    return DB.getRpgConfig();
  }

  function updateConfig(patch) {
    const res = DB.updateRpgConfig(patch);
    if (res.ok) {
      reconcileAll({ silentLevelUp: true });
    }
    return res;
  }

  // --------------------------------------------------------------------------
  // Level & Ledger Totals (Strictly Derived From Auditable xpTransactions)
  // --------------------------------------------------------------------------

  function getXpTransactions() {
    return DB.getAllRecords("xpTransactions").sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      return String(b.createdAt).localeCompare(String(a.createdAt));
    });
  }

  function getTotalXp() {
    const txs = DB.getAllRecords("xpTransactions");
    const raw = txs.reduce((sum, tx) => sum + (Number(tx.amount) || 0), 0);
    return Math.max(0, raw);
  }

  function getTodayXp(dateInput) {
    const dateKey = Schema.isValidDateKey(dateInput) ? dateInput : Schema.getDateKey();
    return DB.getXpTransactionsByDate(dateKey).reduce((sum, tx) => sum + (Number(tx.amount) || 0), 0);
  }

  function getLevelInfo(totalXpInput) {
    const cfg = getConfig();
    const xpPerLevel = Math.max(100, Number(cfg.xpPerLevel) || 500);
    const totalXp = Math.max(0, Math.floor(totalXpInput !== undefined ? Number(totalXpInput) : getTotalXp()));
    const level = Math.floor(totalXp / xpPerLevel) + 1;
    const xpInLevel = totalXp % xpPerLevel;
    const xpToNextLevel = xpPerLevel - xpInLevel;
    const progressPct = Schema.roundDecimal((xpInLevel / xpPerLevel) * 100, 1);
    const rank = getRankForLevel(level);

    return {
      totalXp,
      xpPerLevel,
      level,
      rank,
      xpInLevel,
      xpToNextLevel,
      progressPct
    };
  }

  // --------------------------------------------------------------------------
  // Activity Evaluators (Strictly Real Stored Data, Local Calendar Dates)
  // --------------------------------------------------------------------------

  function getDailyMealCategories(dateKey) {
    const entries = DB.getFoodEntriesByDate(dateKey);
    const meals = new Set();
    entries.forEach((e) => {
      meals.add(Schema.normalizeMealType(e.mealType));
    });
    return meals;
  }

  function getNutritionTotals(dateKey) {
    if (window.BeastNutrition && typeof window.BeastNutrition.getDailySummary === "function") {
      return window.BeastNutrition.getDailySummary(dateKey).totals;
    }
    const entries = DB.getFoodEntriesByDate(dateKey);
    return entries.reduce(
      (acc, e) => ({
        calories: acc.calories + (Number(e.calories) || 0),
        protein: acc.protein + (Number(e.protein) || 0),
        carbs: acc.carbs + (Number(e.carbs) || 0),
        fats: acc.fats + (Number(e.fats) || 0)
      }),
      { calories: 0, protein: 0, carbs: 0, fats: 0 }
    );
  }

  function getStepTotal(dateKey) {
    return DB.getStepRecordsByDate(dateKey).reduce((sum, r) => sum + (Number(r.steps) || 0), 0);
  }

  function getStepMilestoneReward(steps, rewards) {
    if (steps >= 10000) return { amount: rewards.steps10000, label: "10,000 steps milestone" };
    if (steps >= 7500) return { amount: rewards.steps7500, label: "7,500 steps milestone" };
    if (steps >= 5000) return { amount: rewards.steps5000, label: "5,000 steps milestone" };
    return { amount: 0, label: null };
  }

  function getSuppChecklistState(dateKey) {
    if (window.BeastSupplements && typeof window.BeastSupplements.getDailyChecklist === "function") {
      return window.BeastSupplements.getDailyChecklist(dateKey);
    }
    const logs = DB.getSupplementsByDate(dateKey);
    const done = logs.filter((l) => l.taken).length;
    return { scheduledCount: logs.length, completedScheduledCount: done };
  }

  function getCompletedWorkoutsForDate(dateKey) {
    return DB.getWorkoutsByDate(dateKey).filter((w) => w.status === "completed");
  }

  function getWorkoutCompletedSetCount(workoutId) {
    return DB.getAllRecords("exerciseSets").filter((s) => s.workoutId === workoutId && s.completed).length;
  }

  function collectAllActiveDates() {
    const today = Schema.getDateKey();
    const dates = new Set();
    [
      ...DB.getDatesWithRecords("foodEntries"),
      ...DB.getDatesWithRecords("workoutRecords"),
      ...DB.getDatesWithRecords("supplementRecords"),
      ...DB.getDatesWithRecords("stepRecords")
    ].forEach((d) => {
      if (Schema.isValidDateKey(d) && d <= today) {
        dates.add(d);
      }
    });
    return Array.from(dates).sort();
  }

  function getDailyActivityFlags(dateKey) {
    const targets = DB.getTargets();
    const hasNutrition = DB.getFoodEntriesByDate(dateKey).length > 0;
    const hasWorkout = getCompletedWorkoutsForDate(dateKey).length > 0;
    const suppState = getSuppChecklistState(dateKey);
    const hasSupplements = suppState.scheduledCount > 0 && suppState.completedScheduledCount === suppState.scheduledCount;
    const hasSteps = getStepTotal(dateKey) >= targets.steps;
    const anySteps = getStepTotal(dateKey) > 0;
    const anySuppTaken = DB.getSupplementsByDate(dateKey).some((r) => r.taken);

    return {
      nutrition: hasNutrition,
      workouts: hasWorkout,
      supplements: hasSupplements || anySuppTaken,
      steps: hasSteps || anySteps,
      suppChecklistDone: hasSupplements,
      stepGoalDone: hasSteps
    };
  }

  // --------------------------------------------------------------------------
  // Desired XP Events Calculation (Deterministic & Idempotent)
  // --------------------------------------------------------------------------

  function computeDesiredEvents() {
    const cfg = getConfig();
    const r = cfg.rewards;
    const targets = DB.getTargets();
    const today = Schema.getDateKey();
    const desired = new Map(); // eventKey -> { amount, date, sourceType, sourceId, reason }

    function setEvent(eventKey, amount, date, sourceType, sourceId, reason) {
      if (amount > 0) {
        desired.set(eventKey, { eventKey, amount, date, sourceType, sourceId: sourceId || null, reason });
      }
    }

    const activeDates = collectAllActiveDates();
    const weekStarts = new Set();

    activeDates.forEach((dateKey) => {
      if (dateKey > today) return;
      weekStarts.add(getMondayOfWeek(dateKey));

      // 1. Food meal logged: 10 XP per distinct meal category per day (no farming via edits/duplicates!)
      const mealCats = getDailyMealCategories(dateKey);
      mealCats.forEach((meal) => {
        setEvent(
          `meal_logged:${dateKey}:${meal}`,
          r.foodMealLogged,
          dateKey,
          "nutrition_meal",
          meal,
          `Logged ${meal} meal`
        );
      });

      // 2. Protein & Calorie targets reached
      const nutTotals = getNutritionTotals(dateKey);
      const proteinHit = targets.protein > 0 && nutTotals.protein >= targets.protein;
      const calorieHit = targets.calories > 0 && nutTotals.calories >= targets.calories;

      if (proteinHit) {
        setEvent(
          `protein_target:${dateKey}`,
          r.proteinTarget,
          dateKey,
          "nutrition_protein",
          dateKey,
          `Reached protein target (${targets.protein}g)`
        );
      }
      if (calorieHit) {
        setEvent(
          `calorie_target:${dateKey}`,
          r.calorieTarget,
          dateKey,
          "nutrition_calories",
          dateKey,
          `Reached calorie target (${targets.calories} kcal)`
        );
      }

      // 3. Workouts completed (+sets completion bonus for >= 3 completed sets)
      const completedWorkouts = getCompletedWorkoutsForDate(dateKey);
      completedWorkouts.forEach((w) => {
        setEvent(
          `workout_done:${w.id}`,
          r.workoutCompleted,
          dateKey,
          "workout",
          w.id,
          `Completed workout: ${w.name}`
        );
        const setCount = getWorkoutCompletedSetCount(w.id);
        if (setCount >= 3) {
          setEvent(
            `workout_sets_bonus:${w.id}`,
            r.workoutSetsBonus,
            dateKey,
            "workout_bonus",
            w.id,
            `Workout sets bonus (${setCount} completed sets)`
          );
        }
      });

      // 4. Supplement checklist completed
      const suppState = getSuppChecklistState(dateKey);
      const suppDone = suppState.scheduledCount > 0 && suppState.completedScheduledCount === suppState.scheduledCount;
      if (suppDone) {
        setEvent(
          `supp_checklist:${dateKey}`,
          r.supplementChecklist,
          dateKey,
          "supplements",
          dateKey,
          `Completed supplement checklist (${suppState.scheduledCount}/${suppState.scheduledCount})`
        );
      }

      // 5. Daily Step Milestone (HIGHEST achieved milestone ONLY per day!)
      const steps = getStepTotal(dateKey);
      const milestone = getStepMilestoneReward(steps, r);
      if (milestone.amount > 0) {
        setEvent(
          `steps_milestone:${dateKey}`,
          milestone.amount,
          dateKey,
          "steps",
          dateKey,
          `Achieved ${milestone.label}`
        );
      }

      // 6. Daily goals completed bonus (protein + workout + step goal reached)
      const stepGoalHit = targets.steps > 0 && steps >= targets.steps;
      if (proteinHit && completedWorkouts.length > 0 && stepGoalHit) {
        setEvent(
          `daily_goals:${dateKey}`,
          r.dailyGoalsCompleted,
          dateKey,
          "daily_goals",
          dateKey,
          `Completed all core daily goals`
        );
      }

      // 7. Daily Mission bonus: Log 3 meals
      if (mealCats.size >= 3) {
        setEvent(
          `mission_daily:${dateKey}:log_3_meals`,
          r.missionLog3Meals,
          dateKey,
          "mission_daily",
          "log_3_meals",
          `Daily Mission: Log 3 meals`
        );
      }
    });

    // 8. Weekly Missions across calendar weeks (Monday–Sunday)
    weekStarts.forEach((weekStart) => {
      const wm = getWeeklyMissions(weekStart);
      wm.forEach((m) => {
        if (m.completed && m.xpReward > 0) {
          setEvent(
            m.eventKey,
            m.xpReward,
            weekStart <= today ? weekStart : today,
            "mission_weekly",
            m.id,
            `Weekly Mission: ${m.title}`
          );
        }
      });
    });

    // 9. Challenge daily, milestone & completion XP events (single source of truth!)
    if (window.BeastChallenges && typeof window.BeastChallenges.getChallengeXpEvents === "function") {
      window.BeastChallenges.getChallengeXpEvents().forEach((ev) => {
        setEvent(ev.eventKey, ev.amount, ev.date, ev.sourceType, ev.sourceId, ev.reason);
      });
    }

    return desired;
  }

  // --------------------------------------------------------------------------
  // Idempotent Ledger Reconciliation (Awards, Reversals & Corrections)
  // --------------------------------------------------------------------------

  function reconcileXpLedger() {
    const existingTxs = DB.getAllRecords("xpTransactions").filter((tx) => Boolean(tx.eventKey));
    const desired = computeDesiredEvents();

    // Group existing managed ledger totals by eventKey
    const ledgerMap = new Map();
    existingTxs.forEach((tx) => {
      if (!ledgerMap.has(tx.eventKey)) {
        ledgerMap.set(tx.eventKey, { net: 0, lastPositiveId: null, lastDate: tx.date, lastSourceType: tx.sourceType, lastSourceId: tx.sourceId, lastReason: tx.reason });
      }
      const entry = ledgerMap.get(tx.eventKey);
      entry.net += Number(tx.amount) || 0;
      if (tx.amount > 0) entry.lastPositiveId = tx.id;
      entry.lastDate = tx.date;
    });

    const newTransactions = [];
    const allKeys = new Set([...desired.keys(), ...ledgerMap.keys()]);

    allKeys.forEach((eventKey) => {
      const target = desired.get(eventKey) || null;
      const desiredAmount = target ? target.amount : 0;
      const current = ledgerMap.get(eventKey) || { net: 0, lastPositiveId: null, lastDate: Schema.getDateKey(), lastSourceType: "system", lastSourceId: null, lastReason: eventKey };
      const delta = desiredAmount - current.net;

      if (delta === 0) return;

      if (delta > 0) {
        newTransactions.push({
          date: target.date,
          amount: delta,
          sourceType: target.sourceType,
          sourceId: target.sourceId,
          eventKey,
          status: current.net > 0 ? "correction" : "awarded",
          reversesTransactionId: null,
          reason: current.net > 0 ? `Upgraded: ${target.reason}` : target.reason
        });
      } else {
        newTransactions.push({
          date: target ? target.date : current.lastDate,
          amount: delta,
          sourceType: target ? target.sourceType : current.lastSourceType,
          sourceId: target ? target.sourceId : current.lastSourceId,
          eventKey,
          status: desiredAmount === 0 ? "reversed" : "correction",
          reversesTransactionId: current.lastPositiveId,
          reason: desiredAmount === 0
            ? `Reversed: ${current.lastReason}`
            : `Adjusted: ${target.reason}`
        });
      }
    });

    if (newTransactions.length > 0) {
      DB.appendXpTransactionsBatch(newTransactions);
    }

    return newTransactions;
  }

  // --------------------------------------------------------------------------
  // Daily & Weekly Missions
  // --------------------------------------------------------------------------

  function getDailyMissions(dateInput) {
    const dateKey = Schema.isValidDateKey(dateInput) ? dateInput : Schema.getDateKey();
    const targets = DB.getTargets();
    const r = getConfig().rewards;

    const mealCount = getDailyMealCategories(dateKey).size;
    const nut = getNutritionTotals(dateKey);
    const workoutsDone = getCompletedWorkoutsForDate(dateKey).length;
    const steps = getStepTotal(dateKey);
    const supp = getSuppChecklistState(dateKey);

    return [
      {
        id: "log_3_meals",
        title: "Log 3 meals",
        progressText: `${Math.min(3, mealCount)} / 3 meals`,
        current: mealCount,
        target: 3,
        completed: mealCount >= 3,
        xpReward: r.missionLog3Meals,
        xpLabel: `+${r.missionLog3Meals} XP bonus`
      },
      {
        id: "reach_protein",
        title: "Reach protein target",
        progressText: `${Math.round(nut.protein)} / ${targets.protein} g`,
        current: nut.protein,
        target: targets.protein,
        completed: targets.protein > 0 && nut.protein >= targets.protein,
        xpReward: r.proteinTarget,
        xpLabel: `${r.proteinTarget} XP (target reward)`
      },
      {
        id: "complete_workout",
        title: "Complete today's workout",
        progressText: `${workoutsDone} / 1 session`,
        current: workoutsDone,
        target: 1,
        completed: workoutsDone >= 1,
        xpReward: r.workoutCompleted,
        xpLabel: `${r.workoutCompleted} XP (workout reward)`
      },
      {
        id: "reach_steps",
        title: "Reach step target",
        progressText: `${steps.toLocaleString()} / ${targets.steps.toLocaleString()}`,
        current: steps,
        target: targets.steps,
        completed: targets.steps > 0 && steps >= targets.steps,
        xpReward: r.steps10000,
        xpLabel: `Up to ${r.steps10000} XP milestone`
      },
      {
        id: "complete_supplements",
        title: "Complete scheduled supplements",
        progressText: supp.scheduledCount > 0 ? `${supp.completedScheduledCount} / ${supp.scheduledCount}` : "None scheduled",
        current: supp.completedScheduledCount,
        target: Math.max(1, supp.scheduledCount),
        completed: supp.scheduledCount > 0 && supp.completedScheduledCount === supp.scheduledCount,
        xpReward: r.supplementChecklist,
        xpLabel: `${r.supplementChecklist} XP (checklist reward)`
      }
    ];
  }

  function getWeeklyMissions(refDateInput) {
    const today = Schema.getDateKey();
    const refDate = Schema.isValidDateKey(refDateInput) ? refDateInput : today;
    const weekStart = getMondayOfWeek(refDate);
    const targets = DB.getTargets();
    const r = getConfig().rewards;

    let workoutCount = 0;
    let stepGoalDays = 0;
    let nutritionDays = 0;
    let suppCompleteDays = 0;

    for (let i = 0; i < 7; i += 1) {
      const d = shiftDateKey(weekStart, i);
      if (d > today) continue;
      workoutCount += getCompletedWorkoutsForDate(d).length;
      if (targets.steps > 0 && getStepTotal(d) >= targets.steps) stepGoalDays += 1;
      if (DB.getFoodEntriesByDate(d).length > 0) nutritionDays += 1;
      const sc = getSuppChecklistState(d);
      if (sc.scheduledCount > 0 && sc.completedScheduledCount === sc.scheduledCount) suppCompleteDays += 1;
    }

    return [
      {
        id: "workouts_3",
        eventKey: `mission_weekly:${weekStart}:workouts_3`,
        title: "Complete 3 workouts",
        current: workoutCount,
        target: 3,
        progressText: `${Math.min(3, workoutCount)} / 3 workouts`,
        completed: workoutCount >= 3,
        xpReward: r.missionWeeklyWorkouts
      },
      {
        id: "steps_5",
        eventKey: `mission_weekly:${weekStart}:steps_5`,
        title: "Reach step target on 5 days",
        current: stepGoalDays,
        target: 5,
        progressText: `${Math.min(5, stepGoalDays)} / 5 days`,
        completed: stepGoalDays >= 5,
        xpReward: r.missionWeeklySteps
      },
      {
        id: "nutrition_6",
        eventKey: `mission_weekly:${weekStart}:nutrition_6`,
        title: "Log nutrition on 6 days",
        current: nutritionDays,
        target: 6,
        progressText: `${Math.min(6, nutritionDays)} / 6 days`,
        completed: nutritionDays >= 6,
        xpReward: r.missionWeeklyNutrition
      },
      {
        id: "supps_5",
        eventKey: `mission_weekly:${weekStart}:supps_5`,
        title: "Complete supplements on 5 days",
        current: suppCompleteDays,
        target: 5,
        progressText: `${Math.min(5, suppCompleteDays)} / 5 days`,
        completed: suppCompleteDays >= 5,
        xpReward: r.missionWeeklySupps
      }
    ];
  }

  // --------------------------------------------------------------------------
  // Streak Engine (Local Calendar Dates Only, Never Counts Future Dates)
  // --------------------------------------------------------------------------

  function isDayQualifyingForStreak(dateKey, cfg) {
    const today = Schema.getDateKey();
    if (!Schema.isValidDateKey(dateKey) || dateKey > today) return false;
    const enabled = cfg.streakActivities || { nutrition: true, workouts: true, supplements: true, steps: true };
    const enabledKeys = Object.keys(enabled).filter((k) => enabled[k]);
    if (enabledKeys.length === 0) return false;

    const flags = getDailyActivityFlags(dateKey);
    if (cfg.streakRequireAll) {
      return enabledKeys.every((k) => Boolean(flags[k]));
    }
    return enabledKeys.some((k) => Boolean(flags[k]));
  }

  function getStreakStats() {
    const cfg = getConfig();
    const today = Schema.getDateKey();
    const activeDates = collectAllActiveDates()
      .filter((d) => isDayQualifyingForStreak(d, cfg))
      .sort();

    // Calculate contiguous runs for longestStreak & previousStreak
    const runs = [];
    let currentRun = 0;
    let prevDate = null;

    activeDates.forEach((d) => {
      if (prevDate && shiftDateKey(prevDate, 1) === d) {
        currentRun += 1;
      } else {
        if (currentRun > 0) runs.push({ length: currentRun, endDate: prevDate });
        currentRun = 1;
      }
      prevDate = d;
    });
    if (currentRun > 0) {
      runs.push({ length: currentRun, endDate: prevDate });
    }

    const longestStreak = runs.reduce((max, r) => Math.max(max, r.length), 0);

    // Current streak: counts if latest run ends on today OR yesterday (active streak before logging today)
    const yesterday = shiftDateKey(today, -1);
    const activeSet = new Set(activeDates);
    let currentStreak = 0;
    let cursor = activeSet.has(today) ? today : (activeSet.has(yesterday) ? yesterday : null);

    while (cursor && activeSet.has(cursor)) {
      currentStreak += 1;
      cursor = shiftDateKey(cursor, -1);
    }

    let previousStreak = 0;
    if (runs.length >= 2) {
      const lastRun = runs[runs.length - 1];
      if (currentStreak > 0 && (lastRun.endDate === today || lastRun.endDate === yesterday)) {
        previousStreak = runs[runs.length - 2].length;
      } else {
        previousStreak = lastRun.length;
      }
    } else if (runs.length === 1 && currentStreak === 0) {
      previousStreak = runs[0].length;
    }

    const history = [];
    for (let i = 13; i >= 0; i -= 1) {
      const d = shiftDateKey(today, -i);
      history.push({ date: d, completed: activeSet.has(d), isToday: d === today });
    }

    return {
      currentStreak,
      longestStreak,
      previousStreak,
      totalActiveDays: activeDates.length,
      history
    };
  }

  // --------------------------------------------------------------------------
  // Achievements Engine (Auto-Unlock, Deduplicated Persistence)
  // --------------------------------------------------------------------------

  function computeAchievementProgress() {
    const today = Schema.getDateKey();
    const targets = DB.getTargets();
    const streak = getStreakStats();

    const completedWorkouts = DB.getAllRecords("workoutRecords").filter((w) => w.status === "completed").length;

    let maxDailySteps = 0;
    DB.getDatesWithRecords("stepRecords").forEach((d) => {
      if (d <= today) {
        const s = getStepTotal(d);
        if (s > maxDailySteps) maxDailySteps = s;
      }
    });

    let proteinTargetDays = 0;
    DB.getDatesWithRecords("foodEntries").forEach((d) => {
      if (d <= today && targets.protein > 0 && getNutritionTotals(d).protein >= targets.protein) {
        proteinTargetDays += 1;
      }
    });

    const chgMetrics = window.BeastChallenges && typeof window.BeastChallenges.getChallengeAchievementMetrics === "function"
      ? window.BeastChallenges.getChallengeAchievementMetrics()
      : { completed7Day: false, completed14Day: false, completed28Day: false, maxChallengeStreak: 0, hasPerfectChallenge: false };

    const completed28DayChallenge = chgMetrics.completed28Day || DB.listChallenges().some(
      (c) => c.status === "completed" && Number(c.targetValue) >= 28
    );

    const progressMap = {
      FIRST_BLOOD: Math.min(1, completedWorkouts),
      IRON_WILL: Math.min(10, completedWorkouts),
      CONSISTENCY: Math.min(7, streak.longestStreak),
      STEP_MASTER: Math.min(10000, maxDailySteps),
      NUTRITION_DISCIPLINE: Math.min(7, proteinTargetDays),
      BEAST_MODE: completed28DayChallenge ? 28 : Math.min(28, streak.longestStreak),
      "7_DAY_SURVIVOR": chgMetrics.completed7Day ? 1 : 0,
      DISCIPLINE_UNLOCKED: chgMetrics.completed14Day ? 1 : 0,
      "28_DAY_BEAST": chgMetrics.completed28Day ? 1 : 0,
      PERFECT_WEEK: Math.min(7, chgMetrics.maxChallengeStreak),
      PERFECT_CHALLENGE: chgMetrics.hasPerfectChallenge ? 1 : 0
    };

    return ACHIEVEMENT_DEFS.map((def) => {
      const current = progressMap[def.code] || 0;
      return {
        ...def,
        current,
        unlockedByCondition: current >= def.target,
        progressPct: Schema.roundDecimal(Math.min(100, (current / def.target) * 100), 1)
      };
    });
  }

  function syncAchievements() {
    const evaluated = computeAchievementProgress();
    const existing = DB.listAchievements();
    const byCode = new Map(existing.map((a) => [a.code, a]));

    evaluated.forEach((ev) => {
      const stored = byCode.get(ev.code);
      if (!stored && ev.unlockedByCondition) {
        DB.createAchievement({
          code: ev.code,
          title: ev.title,
          description: ev.description,
          category: ev.category,
          unlocked: true,
          unlockedDate: Schema.getDateKey()
        });
      } else if (stored && !stored.unlocked && ev.unlockedByCondition) {
        DB.updateAchievement(stored.id, {
          unlocked: true,
          unlockedDate: Schema.getDateKey()
        });
      }
    });
  }

  function getAchievements() {
    const evaluated = computeAchievementProgress();
    const byCode = new Map(DB.listAchievements().map((a) => [a.code, a]));

    return evaluated.map((ev) => {
      const stored = byCode.get(ev.code);
      const unlocked = Boolean((stored && stored.unlocked) || ev.unlockedByCondition);
      return {
        ...ev,
        unlocked,
        unlockedDate: unlocked && stored ? (stored.unlockedDate || null) : null,
        unlockedAt: unlocked && stored ? (stored.unlockedAt || null) : null
      };
    });
  }

  // --------------------------------------------------------------------------
  // Central Reconcile Entrypoint & Level-Up Notification
  // --------------------------------------------------------------------------

  function onLevelUp(listener) {
    if (typeof listener !== "function") return () => {};
    levelUpListeners.add(listener);
    return () => levelUpListeners.delete(listener);
  }

  function showLevelUpBanner(fromLevel, toLevel, rank) {
    let banner = document.getElementById("levelUpToast");
    if (!banner) return;
    banner.textContent = `LEVEL UP! Level ${fromLevel} → Level ${toLevel} · Rank: ${rank}`;
    banner.hidden = false;
    banner.classList.remove("is-pulsing");
    void banner.offsetWidth; // restart animation cleanly
    banner.classList.add("is-pulsing");
    window.setTimeout(() => {
      banner.hidden = true;
      banner.classList.remove("is-pulsing");
    }, 5200);
  }

  function reconcileAll(options) {
    if (isReconciling) return { ok: false, skipped: true };
    const opts = options || {};
    isReconciling = true;
    try {
      const prevLevel = lastKnownLevel !== null ? lastKnownLevel : getLevelInfo().level;
      const txsAdded = reconcileXpLedger();
      syncAchievements();
      const nextInfo = getLevelInfo();
      lastKnownLevel = nextInfo.level;

      if (!opts.silentLevelUp && nextInfo.level > prevLevel) {
        showLevelUpBanner(prevLevel, nextInfo.level, nextInfo.rank);
        levelUpListeners.forEach((fn) => {
          try { fn({ fromLevel: prevLevel, toLevel: nextInfo.level, rank: nextInfo.rank }); } catch (e) {}
        });
      }

      return { ok: true, transactionsAdded: txsAdded.length, levelInfo: nextInfo };
    } finally {
      isReconciling = false;
    }
  }

  // --------------------------------------------------------------------------
  // UI Controller for #view-achievements
  // --------------------------------------------------------------------------

  let uiInitialized = false;

  function initUI() {
    if (uiInitialized) return;
    const section = document.getElementById("view-achievements");
    if (!section) return;
    uiInitialized = true;

    let activeTab = "badges";
    const tabBtns = Array.from(section.querySelectorAll("[data-rpg-tab]"));
    const tabPanels = Array.from(section.querySelectorAll("[data-rpg-panel]"));

    const statsGrid = document.getElementById("rpgStatsGrid");
    const badgeGrid = document.getElementById("achievementsBadgeGrid");
    const dailyMissionsEl = document.getElementById("rpgDailyMissionsList");
    const weeklyMissionsEl = document.getElementById("rpgWeeklyMissionsList");
    const streakHistoryEl = document.getElementById("rpgStreakHistory");
    const streakSummaryEl = document.getElementById("rpgStreakSummary");
    const streakConfigForm = document.getElementById("rpgStreakConfigForm");
    const ledgerListEl = document.getElementById("xpLedgerList");
    const ledgerFilterEl = document.getElementById("xpLedgerFilter");

    function switchTab(tabId) {
      activeTab = tabId;
      tabBtns.forEach((btn) => {
        const match = btn.dataset.rpgTab === tabId;
        btn.classList.toggle("is-active", match);
        btn.setAttribute("aria-selected", String(match));
      });
      tabPanels.forEach((p) => { p.hidden = p.dataset.rpgPanel !== tabId; });
      render();
    }

    function render() {
      const info = getLevelInfo();
      const todayXp = getTodayXp();
      const streak = getStreakStats();
      const achievements = getAchievements();
      const unlockedCount = achievements.filter((a) => a.unlocked).length;

      if (statsGrid) {
        statsGrid.innerHTML = "";
        [
          { label: "Total XP", val: info.totalXp.toLocaleString(), unit: "XP", foot: `${todayXp >= 0 ? "+" : ""}${todayXp} XP today` },
          { label: "Level & Rank", val: `LVL ${info.level}`, unit: info.rank, foot: `${info.xpToNextLevel} XP to Level ${info.level + 1}` },
          { label: "Current Streak", val: `${streak.currentStreak}`, unit: "days", foot: `Longest: ${streak.longestStreak} · Prev: ${streak.previousStreak}` },
          { label: "Badges Unlocked", val: `${unlockedCount} / ${achievements.length}`, unit: "unlocked", foot: `${Math.round((unlockedCount / Math.max(1, achievements.length)) * 100)}% complete` }
        ].forEach((c, idx) => {
          const art = document.createElement("article");
          art.className = idx === 0 ? "stat-card stat-card-featured" : "stat-card";
          const h = document.createElement("div");
          h.className = "stat-card-head";
          const lbl = document.createElement("span");
          lbl.className = "stat-label";
          lbl.textContent = c.label;
          h.appendChild(lbl);
          const vr = document.createElement("div");
          vr.className = "stat-value-row";
          const v = document.createElement("span");
          v.className = "stat-value";
          v.textContent = c.val;
          const u = document.createElement("span");
          u.className = "stat-unit";
          u.textContent = c.unit;
          vr.appendChild(v);
          vr.appendChild(u);
          const f = document.createElement("div");
          f.className = "stat-foot";
          f.textContent = c.foot;
          art.appendChild(h);
          art.appendChild(vr);
          art.appendChild(f);
          statsGrid.appendChild(art);
        });
      }

      // Badges
      if (badgeGrid) {
        badgeGrid.innerHTML = "";
        achievements.forEach((a) => {
          const card = document.createElement("article");
          card.className = a.unlocked ? "badge-card is-unlocked" : "badge-card is-locked";

          const head = document.createElement("div");
          head.className = "stat-card-head";
          const cat = document.createElement("span");
          cat.className = "stat-label";
          cat.textContent = a.category;
          const status = document.createElement("span");
          status.className = a.unlocked ? "demo-tag" : "qty-pill";
          status.textContent = a.unlocked ? "Unlocked" : "Locked";
          head.appendChild(cat);
          head.appendChild(status);

          const title = document.createElement("h3");
          title.className = "badge-title";
          title.textContent = a.title;

          const desc = document.createElement("p");
          desc.className = "panel-sub";
          desc.textContent = a.description;

          const track = document.createElement("div");
          track.className = "progress-track";
          const fill = document.createElement("div");
          fill.className = "progress-fill";
          fill.style.width = `${a.progressPct}%`;
          track.appendChild(fill);

          const foot = document.createElement("div");
          foot.className = "stat-foot";
          const left = document.createElement("span");
          left.textContent = `${a.current.toLocaleString()} / ${a.target.toLocaleString()}`;
          const right = document.createElement("span");
          right.className = a.unlocked ? "accent-text" : "";
          right.textContent = a.unlocked && a.unlockedDate ? `Unlocked ${a.unlockedDate}` : `${Math.round(a.progressPct)}%`;
          foot.appendChild(left);
          foot.appendChild(right);

          card.appendChild(head);
          card.appendChild(title);
          card.appendChild(desc);
          card.appendChild(track);
          card.appendChild(foot);
          badgeGrid.appendChild(card);
        });
      }

      // Daily & Weekly Missions
      function renderMissionList(el, list) {
        if (!el) return;
        el.innerHTML = "";
        list.forEach((m) => {
          const li = document.createElement("li");
          li.className = "quest-item";
          const chk = document.createElement("span");
          chk.className = m.completed ? "quest-check is-done" : "quest-check";
          const inf = document.createElement("div");
          inf.className = "quest-info";
          const nm = document.createElement("span");
          nm.className = "quest-name";
          nm.textContent = m.title;
          const dt = document.createElement("span");
          dt.className = "quest-detail";
          dt.textContent = m.progressText;
          inf.appendChild(nm);
          inf.appendChild(dt);
          const xp = document.createElement("span");
          xp.className = "quest-xp";
          xp.textContent = m.xpLabel || `+${m.xpReward} XP`;
          li.appendChild(chk);
          li.appendChild(inf);
          li.appendChild(xp);
          el.appendChild(li);
        });
      }

      renderMissionList(dailyMissionsEl, getDailyMissions());
      renderMissionList(weeklyMissionsEl, getWeeklyMissions());

      if (streakSummaryEl) {
        streakSummaryEl.textContent = `Current: ${streak.currentStreak}d · Longest: ${streak.longestStreak}d · Previous: ${streak.previousStreak}d`;
      }
      if (streakHistoryEl) {
        streakHistoryEl.innerHTML = "";
        streak.history.forEach((d) => {
          const pill = document.createElement("span");
          pill.className = "day-pill" + (d.completed ? " is-done" : d.isToday ? " is-next" : "");
          pill.textContent = d.date.slice(8);
          pill.title = `${d.date}${d.completed ? " — Active" : ""}`;
          streakHistoryEl.appendChild(pill);
        });
      }

      if (streakConfigForm) {
        const cfg = getConfig();
        ["nutrition", "workouts", "supplements", "steps"].forEach((k) => {
          const inp = streakConfigForm.querySelector(`[data-streak-key="${k}"]`);
          if (inp) inp.checked = Boolean(cfg.streakActivities[k]);
        });
        const reqAll = streakConfigForm.querySelector("[data-streak-require-all]");
        if (reqAll) reqAll.checked = Boolean(cfg.streakRequireAll);
      }

      // XP Ledger
      if (ledgerListEl) {
        const filter = ledgerFilterEl ? ledgerFilterEl.value : "all";
        const txs = getXpTransactions().filter((tx) => filter === "all" || tx.status === filter);
        ledgerListEl.innerHTML = "";

        if (txs.length === 0) {
          const empty = document.createElement("li");
          empty.className = "food-empty";
          empty.textContent = "No XP transactions recorded yet for this filter. Complete real activities to earn XP.";
          ledgerListEl.appendChild(empty);
        } else {
          txs.slice(0, 60).forEach((tx) => {
            const li = document.createElement("li");
            li.className = "food-row";
            const info = document.createElement("div");
            info.className = "food-row-main";
            const line = document.createElement("div");
            line.className = "food-name-line";
            const nm = document.createElement("span");
            nm.className = "food-name";
            nm.textContent = tx.reason;
            const st = document.createElement("span");
            st.className = tx.amount < 0 ? "nut-badge is-over" : (tx.status === "correction" ? "qty-pill" : "demo-tag");
            st.textContent = tx.status;
            line.appendChild(nm);
            line.appendChild(st);
            const sub = document.createElement("div");
            sub.className = "food-macros";
            sub.textContent = `${tx.date} · Source: ${tx.sourceType}${tx.sourceId ? ` (${tx.sourceId})` : ""}`;
            info.appendChild(line);
            info.appendChild(sub);

            const amt = document.createElement("span");
            amt.className = tx.amount < 0 ? "over-text" : "food-kcal";
            amt.textContent = `${tx.amount > 0 ? "+" : ""}${tx.amount} XP`;

            li.appendChild(info);
            li.appendChild(amt);
            ledgerListEl.appendChild(li);
          });
        }
      }
    }

    tabBtns.forEach((btn) => btn.addEventListener("click", () => switchTab(btn.dataset.rpgTab)));
    if (ledgerFilterEl) ledgerFilterEl.addEventListener("change", render);

    if (streakConfigForm) {
      streakConfigForm.addEventListener("change", () => {
        const nextActs = {};
        ["nutrition", "workouts", "supplements", "steps"].forEach((k) => {
          const inp = streakConfigForm.querySelector(`[data-streak-key="${k}"]`);
          nextActs[k] = Boolean(inp && inp.checked);
        });
        const reqAll = streakConfigForm.querySelector("[data-streak-require-all]");
        updateConfig({
          streakActivities: nextActs,
          streakRequireAll: Boolean(reqAll && reqAll.checked)
        });
        render();
      });
    }

    // Reconcile automatically on EVERY domain data mutation (idempotent & guarded!)
    DB.subscribe((ev) => {
      if (isReconciling) return;
      if (
        ev.type === "xpTransactions:batch" ||
        ev.type === "personalRecords:updated"
      ) {
        render();
        return;
      }
      if (
        ev.type.startsWith("foodEntries:") ||
        ev.type.startsWith("workoutRecords:") ||
        ev.type.startsWith("exerciseSets:") ||
        ev.type.startsWith("supplementRecords:") ||
        ev.type.startsWith("supplements:") ||
        ev.type.startsWith("stepRecords:") ||
        ev.type.startsWith("challenges:") ||
        ev.type === "targets:updated" ||
        ev.type === "data:imported" ||
        ev.type === "backup:restored" ||
        ev.type === "data:reset"
      ) {
        reconcileAll();
        render();
      }
    });

    // Initial quiet reconciliation (no spurious level-up toast on initial page load)
    reconcileAll({ silentLevelUp: true });
    render();
  }

  window.BeastRPG = {
    RANKS,
    ACHIEVEMENT_DEFS,
    getConfig,
    updateConfig,
    getRankForLevel,
    getTotalXp,
    getTodayXp,
    getLevelInfo,
    getXpTransactions,
    getDailyMissions,
    getWeeklyMissions,
    getStreakStats,
    getAchievements,
    reconcileAll,
    onLevelUp,
    initUI
  };
})(window);
