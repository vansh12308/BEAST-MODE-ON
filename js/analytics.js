/**
 * BEAST MODE — Phase 8 Complete Analytics Engine
 *
 * Pure read-only analytics reusing existing domain engines:
 *   BeastNutrition · BeastWorkouts · BeastSupplements · BeastSteps · BeastRPG · BeastChallenges
 * Zero duplicated formulas, zero stale caches, zero external chart libraries.
 * All charts render via responsive inline Vanilla SVG.
 */

(function (window) {
  "use strict";

  const DB = window.BeastDB;
  const Schema = window.BeastSchema;

  if (!DB || !Schema) {
    throw new Error("BeastAnalytics requires js/schema.js and js/data-store.js to load first.");
  }

  const SVG_NS = "http://www.w3.org/2000/svg";

  function shiftDate(dateKey, delta) {
    return Schema.addDaysToDateKey(dateKey, delta);
  }

  function toTenths(val) {
    const n = Number(val);
    return Number.isFinite(n) ? Math.round(n * 10) : 0;
  }

  function round1(val) {
    return Schema.roundDecimal(Number(val) || 0, 1);
  }

  function buildDateList(startDate, endDate) {
    const list = [];
    let cursor = startDate;
    let guard = 0;
    while (cursor <= endDate && guard < 1500) {
      list.push(cursor);
      cursor = shiftDate(cursor, 1);
      guard += 1;
    }
    return list;
  }

  function getEarliestRecordedDate() {
    const allDates = [
      ...DB.getDatesWithRecords("foodEntries"),
      ...DB.getDatesWithRecords("workoutRecords"),
      ...DB.getDatesWithRecords("supplementRecords"),
      ...DB.getDatesWithRecords("stepRecords"),
      ...DB.getDatesWithRecords("xpTransactions")
    ].filter((d) => Schema.isValidDateKey(d)).sort();
    return allDates.length > 0 ? allDates[0] : null;
  }

  function resolveDateRange(rangeKey, customStart, customEnd) {
    const today = Schema.getDateKey();
    const key = rangeKey || "14d";
    let startDate;
    let endDate = today;

    if (key === "custom" && Schema.isValidDateKey(customStart) && Schema.isValidDateKey(customEnd)) {
      if (customStart <= customEnd) {
        startDate = customStart;
        endDate = customEnd;
      } else {
        startDate = customEnd;
        endDate = customStart;
      }
    } else if (key === "7d") {
      startDate = shiftDate(today, -6);
    } else if (key === "14d") {
      startDate = shiftDate(today, -13);
    } else if (key === "28d") {
      startDate = shiftDate(today, -27);
    } else if (key === "90d") {
      startDate = shiftDate(today, -89);
    } else if (key === "all") {
      const earliest = getEarliestRecordedDate();
      startDate = earliest && earliest <= today ? earliest : shiftDate(today, -6);
    } else {
      startDate = shiftDate(today, -13);
    }

    const dates = buildDateList(startDate, endDate);
    return {
      key,
      startDate,
      endDate,
      dates,
      dayCount: dates.length
    };
  }

  // --------------------------------------------------------------------------
  // 1. Nutrition Analytics
  // --------------------------------------------------------------------------

  function getNutritionAnalytics(range) {
    const targets = DB.getTargets();
    const daily = [];
    let loggedDays = 0;
    let calHitDays = 0;
    let proHitDays = 0;
    let sumCalT = 0;
    let sumProT = 0;
    let sumCarbT = 0;
    let sumFatT = 0;

    range.dates.forEach((d) => {
      const nut = window.BeastNutrition
        ? window.BeastNutrition.getDailySummary(d)
        : { totals: { calories: 0, protein: 0, carbs: 0, fats: 0 }, entryCount: 0 };
      const hasLog = nut.entryCount > 0;
      if (hasLog) {
        loggedDays += 1;
        sumCalT += toTenths(nut.totals.calories);
        sumProT += toTenths(nut.totals.protein);
        sumCarbT += toTenths(nut.totals.carbs);
        sumFatT += toTenths(nut.totals.fats);
        if (targets.calories > 0 && nut.totals.calories >= targets.calories) calHitDays += 1;
        if (targets.protein > 0 && nut.totals.protein >= targets.protein) proHitDays += 1;
      }
      daily.push({
        date: d,
        hasLog,
        calories: nut.totals.calories,
        protein: nut.totals.protein,
        carbs: nut.totals.carbs,
        fats: nut.totals.fats
      });
    });

    const avgCalories = loggedDays > 0 ? round1((sumCalT / 10) / loggedDays) : 0;
    const avgProtein = loggedDays > 0 ? round1((sumProT / 10) / loggedDays) : 0;
    const avgCarbs = loggedDays > 0 ? round1((sumCarbT / 10) / loggedDays) : 0;
    const avgFats = loggedDays > 0 ? round1((sumFatT / 10) / loggedDays) : 0;
    const consistencyPct = range.dayCount > 0 ? round1((loggedDays / range.dayCount) * 100) : 0;
    const calorieTargetPct = loggedDays > 0 ? round1((calHitDays / loggedDays) * 100) : 0;
    const proteinTargetPct = loggedDays > 0 ? round1((proHitDays / loggedDays) * 100) : 0;

    return {
      daily,
      targets,
      loggedDays,
      calHitDays,
      proHitDays,
      avgCalories,
      avgProtein,
      avgCarbs,
      avgFats,
      consistencyPct,
      calorieTargetPct,
      proteinTargetPct
    };
  }

  // --------------------------------------------------------------------------
  // 2. Workout Analytics (Completed Workouts ONLY)
  // --------------------------------------------------------------------------

  function getWorkoutAnalytics(range, selectedExercise) {
    const inRange = (d) => d >= range.startDate && d <= range.endDate;
    const allCompleted = window.BeastWorkouts
      ? window.BeastWorkouts.getWorkoutHistory({ status: "completed" }).filter((w) => inRange(w.date))
      : [];

    let totalVolumeHundredths = 0;
    let totalCompletedSets = 0;
    let totalCompletedReps = 0;
    const muscleMap = new Map();
    const exerciseNames = new Set();
    const exerciseSeriesMap = new Map();
    const activeWorkoutDates = new Set();

    allCompleted.forEach((w) => {
      activeWorkoutDates.add(w.date);
      totalVolumeHundredths += Math.round((Number(w.totalVolumeKg) || 0) * 100);
      totalCompletedSets += w.totalCompletedSets || 0;
      totalCompletedReps += w.totalCompletedReps || 0;

      w.exercises.forEach((ex) => {
        if (ex.completedSetCount <= 0) return;
        exerciseNames.add(ex.exerciseName);
        const mg = ex.muscleGroup || "other";
        muscleMap.set(mg, (muscleMap.get(mg) || 0) + ex.completedSetCount);

        let maxW = 0;
        let bestE1 = 0;
        ex.sets.forEach((s) => {
          if (!s.completed) return;
          if (s.weightKg > maxW) maxW = s.weightKg;
          const e1 = window.BeastWorkouts ? window.BeastWorkouts.calculateEpley1RM(s.weightKg, s.reps) : 0;
          if (e1 > bestE1) bestE1 = e1;
        });

        if (!exerciseSeriesMap.has(ex.exerciseName)) exerciseSeriesMap.set(ex.exerciseName, []);
        exerciseSeriesMap.get(ex.exerciseName).push({
          date: w.date,
          workoutName: w.name,
          volumeKg: ex.volumeKg,
          maxWeightKg: maxW,
          est1RmKg: bestE1
        });
      });
    });

    const weeksInRange = Math.max(1, range.dayCount / 7);
    const weeklyFrequency = round1(allCompleted.length / weeksInRange);
    const muscleDistribution = Array.from(muscleMap.entries())
      .map(([muscle, sets]) => ({ label: muscle.charAt(0).toUpperCase() + muscle.slice(1), value: sets }))
      .sort((a, b) => b.value - a.value);

    const exercisesList = Array.from(exerciseNames).sort();
    const chosenEx = selectedExercise && exerciseSeriesMap.has(selectedExercise)
      ? selectedExercise
      : (exercisesList[0] || "");
    const exerciseProgression = chosenEx
      ? exerciseSeriesMap.get(chosenEx).slice().sort((a, b) => a.date.localeCompare(b.date))
      : [];

    const prs = window.BeastWorkouts ? window.BeastWorkouts.getPersonalRecords() : [];
    const workoutConsistencyPct = range.dayCount > 0
      ? round1((activeWorkoutDates.size / range.dayCount) * 100)
      : 0;

    return {
      totalWorkouts: allCompleted.length,
      weeklyFrequency,
      totalVolumeKg: Schema.roundDecimal(totalVolumeHundredths / 100, 2),
      totalCompletedSets,
      totalCompletedReps,
      muscleDistribution,
      exercisesList,
      selectedExercise: chosenEx,
      exerciseProgression,
      prs,
      activeDays: activeWorkoutDates.size,
      consistencyPct: workoutConsistencyPct
    };
  }

  // --------------------------------------------------------------------------
  // 3. Daily Steps Analytics (Manual Records, Distance Clearly Estimated)
  // --------------------------------------------------------------------------

  function getStepsAnalytics(range) {
    const targets = DB.getTargets();
    const target = Number(targets.steps) || 10000;
    const daily = [];
    const weeklyBuckets = new Map();
    const monthlyBuckets = new Map();

    let totalSteps = 0;
    let loggedDays = 0;
    let goalHitDays = 0;

    range.dates.forEach((d) => {
      const st = window.BeastSteps
        ? window.BeastSteps.getDailyStats(d)
        : { steps: 0, distanceKm: 0, goalReached: false, hasEntry: false };

      totalSteps += st.steps;
      if (st.hasEntry) loggedDays += 1;
      if (st.goalReached) goalHitDays += 1;

      daily.push({
        date: d,
        steps: st.steps,
        distanceKm: st.distanceKm,
        goalReached: st.goalReached,
        hasEntry: st.hasEntry
      });

      const weekKey = Schema.addDaysToDateKey(d, -(new Date(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))).getDay() + 6) % 7);
      weeklyBuckets.set(weekKey, (weeklyBuckets.get(weekKey) || 0) + st.steps);

      const monthKey = d.slice(0, 7);
      monthlyBuckets.set(monthKey, (monthlyBuckets.get(monthKey) || 0) + st.steps);
    });

    const avgDailySteps = loggedDays > 0 ? Math.round(totalSteps / loggedDays) : 0;
    const totalDistanceKm = window.BeastSteps
      ? window.BeastSteps.estimateDistanceKm(totalSteps)
      : Schema.roundDecimal(totalSteps * 0.000762, 2);
    const goalCompletionRatePct = loggedDays > 0 ? round1((goalHitDays / loggedDays) * 100) : 0;
    const consistencyPct = range.dayCount > 0 ? round1((loggedDays / range.dayCount) * 100) : 0;

    return {
      daily,
      target,
      totalSteps,
      loggedDays,
      goalHitDays,
      avgDailySteps,
      totalDistanceKm,
      goalCompletionRatePct,
      consistencyPct,
      weeklyTrends: Array.from(weeklyBuckets.entries()).map(([label, value]) => ({ label, value })),
      monthlyTrends: Array.from(monthlyBuckets.entries()).map(([label, value]) => ({ label, value }))
    };
  }

  // --------------------------------------------------------------------------
  // 4. Supplement Analytics (Respects Schedules & Active Status)
  // --------------------------------------------------------------------------

  function getSupplementAnalytics(range) {
    const today = Schema.getDateKey();
    const activeDefs = window.BeastSupplements
      ? window.BeastSupplements.listSupplements({ activeOnly: true })
      : [];

    let scheduledTotal = 0;
    let completedTotal = 0;
    let missedTotal = 0;
    const perSupp = new Map();

    activeDefs.forEach((s) => {
      perSupp.set(s.id, { id: s.id, name: s.name, scheduled: 0, completed: 0, missed: 0, pct: 0 });
    });

    range.dates.forEach((d) => {
      if (d > today) return;
      const logs = DB.getSupplementsByDate(d);
      activeDefs.forEach((s) => {
        if (s.createdDate && d < s.createdDate) return;
        const isSched = window.BeastSupplements ? window.BeastSupplements.isScheduledOnDate(s, d) : false;
        if (!isSched) return;
        scheduledTotal += 1;
        const entry = perSupp.get(s.id);
        entry.scheduled += 1;
        const done = logs.some((l) => l.supplementId === s.id && l.taken);
        if (done) {
          completedTotal += 1;
          entry.completed += 1;
        } else if (d < today) {
          missedTotal += 1;
          entry.missed += 1;
        }
      });
    });

    const perSupplement = Array.from(perSupp.values())
      .map((item) => ({
        ...item,
        pct: item.scheduled > 0 ? round1((item.completed / item.scheduled) * 100) : 0
      }))
      .sort((a, b) => b.pct - a.pct);

    const completionPct = scheduledTotal > 0 ? round1((completedTotal / scheduledTotal) * 100) : 0;

    return {
      scheduledTotal,
      completedTotal,
      missedTotal,
      completionPct,
      perSupplement
    };
  }

  // --------------------------------------------------------------------------
  // 5. RPG & XP Analytics (Auditable Ledger Incl. Reversals & Corrections)
  // --------------------------------------------------------------------------

  function getRpgAnalytics(range) {
    const allTxs = window.BeastRPG ? window.BeastRPG.getXpTransactions() : [];
    const inRangeTxs = allTxs.filter((tx) => tx.date >= range.startDate && tx.date <= range.endDate);

    const dailyNetMap = new Map();
    const byActivityMap = new Map();
    let totalRangeXp = 0;

    inRangeTxs.forEach((tx) => {
      const amt = Number(tx.amount) || 0;
      totalRangeXp += amt;
      dailyNetMap.set(tx.date, (dailyNetMap.get(tx.date) || 0) + amt);
      const src = tx.sourceType || "other";
      byActivityMap.set(src, (byActivityMap.get(src) || 0) + amt);
    });

    const daily = range.dates.map((d) => ({
      date: d,
      xp: dailyNetMap.get(d) || 0
    }));

    const xpByActivity = Array.from(byActivityMap.entries())
      .map(([label, value]) => ({ label: label.replace(/_/g, " "), value }))
      .filter((item) => item.value !== 0)
      .sort((a, b) => b.value - a.value);

    // Weekly XP comparison: current 7 days vs prior 7 days
    const today = Schema.getDateKey();
    const curStart = shiftDate(today, -6);
    const prevStart = shiftDate(today, -13);
    const prevEnd = shiftDate(today, -7);
    let currentWeekXp = 0;
    let previousWeekXp = 0;

    allTxs.forEach((tx) => {
      const amt = Number(tx.amount) || 0;
      if (tx.date >= curStart && tx.date <= today) currentWeekXp += amt;
      else if (tx.date >= prevStart && tx.date <= prevEnd) previousWeekXp += amt;
    });

    const levelInfo = window.BeastRPG ? window.BeastRPG.getLevelInfo() : { level: 1, rank: "Rookie", totalXp: 0, progressPct: 0 };
    const streak = window.BeastRPG ? window.BeastRPG.getStreakStats() : { currentStreak: 0, longestStreak: 0, previousStreak: 0, history: [] };
    const achievements = window.BeastRPG ? window.BeastRPG.getAchievements().filter((a) => a.unlocked) : [];

    return {
      daily,
      totalRangeXp,
      totalLifetimeXp: levelInfo.totalXp,
      levelInfo,
      xpByActivity,
      currentWeekXp,
      previousWeekXp,
      weeklyDeltaXp: currentWeekXp - previousWeekXp,
      streak,
      unlockedAchievements: achievements,
      transactionCount: inRangeTxs.length,
      reversalCount: inRangeTxs.filter((tx) => tx.amount < 0).length
    };
  }

  // --------------------------------------------------------------------------
  // 6. Challenge Analytics (Immutable Snapshots)
  // --------------------------------------------------------------------------

  function getChallengeAnalytics() {
    const all = window.BeastChallenges ? window.BeastChallenges.listChallenges() : [];
    const evals = all.map((c) => window.BeastChallenges.evaluateChallenge(c)).filter(Boolean);

    const started = all.filter((c) => c.status !== "not_started").length;
    const completed = all.filter((c) => c.status === "completed").length;
    const abandoned = all.filter((c) => c.status === "abandoned").length;
    const completionRatePct = started > 0 ? round1((completed / started) * 100) : 0;
    const avgChallengeCompletionPct = evals.length > 0
      ? round1(evals.reduce((sum, e) => sum + e.completionPct, 0) / evals.length)
      : 0;

    const bucketByDays = (targetDays) => {
      const list = evals.filter((e) => e.durationDays === targetDays);
      return {
        count: list.length,
        completed: list.filter((e) => e.challenge.status === "completed").length,
        avgPct: list.length > 0 ? round1(list.reduce((s, e) => s + e.completionPct, 0) / list.length) : 0
      };
    };

    const totalObjectives = evals.reduce((s, e) => s + e.totalObjectives, 0);
    const completedObjectives = evals.reduce((s, e) => s + e.completedObjectives, 0);

    return {
      totalStarted: started,
      completed,
      abandoned,
      completionRatePct,
      avgChallengeCompletionPct,
      totalObjectives,
      completedObjectives,
      byDuration: {
        d7: bucketByDays(7),
        d14: bucketByDays(14),
        d28: bucketByDays(28)
      },
      history: evals
    };
  }

  // --------------------------------------------------------------------------
  // 7. Personal Progress Report (Honest Measurements & Estimates Only)
  // --------------------------------------------------------------------------

  function getProgressReport(rangeKey, customStart, customEnd) {
    const range = resolveDateRange(rangeKey, customStart, customEnd);
    const nutrition = getNutritionAnalytics(range);
    const workouts = getWorkoutAnalytics(range);
    const steps = getStepsAnalytics(range);
    const supplements = getSupplementAnalytics(range);
    const rpg = getRpgAnalytics(range);
    const challenges = getChallengeAnalytics();

    const areas = [
      { key: "Nutrition Logging", pct: nutrition.consistencyPct, detail: `${nutrition.loggedDays}/${range.dayCount} days logged` },
      { key: "Protein Adherence", pct: nutrition.proteinTargetPct, detail: `${nutrition.proHitDays}/${nutrition.loggedDays || 0} logged days hit target` },
      { key: "Step Goal Rate", pct: steps.goalCompletionRatePct, detail: `${steps.goalHitDays}/${steps.loggedDays || 0} logged days hit goal` },
      { key: "Supplement Adherence", pct: supplements.completionPct, detail: `${supplements.completedTotal}/${supplements.scheduledTotal} scheduled` },
      { key: "Training Frequency", pct: Math.min(100, round1((workouts.weeklyFrequency / 4) * 100)), detail: `${workouts.weeklyFrequency} sessions/week · completed` }
    ];

    const highlights = [];
    const focusAreas = [];

    if (rpg.weeklyDeltaXp > 0) highlights.push(`XP gained this week (+${rpg.currentWeekXp.toLocaleString()} XP) is up +${rpg.weeklyDeltaXp.toLocaleString()} XP vs last week.`);
    if (workouts.totalWorkouts > 0) highlights.push(`Completed ${workouts.totalWorkouts} workout(s) totaling ${workouts.totalVolumeKg.toLocaleString()} kg volume.`);
    if (steps.goalCompletionRatePct >= 70) highlights.push(`Strong step consistency: ${steps.goalCompletionRatePct}% of logged days hit your target.`);
    if (nutrition.proteinTargetPct >= 70) highlights.push(`Protein target hit on ${nutrition.proteinTargetPct}% of logged nutrition days.`);

    if (nutrition.loggedDays === 0) focusAreas.push("No nutrition entries logged in this range — start logging meals to measure macro trends.");
    else if (nutrition.proteinTargetPct < 60) focusAreas.push(`Protein target reached on only ${nutrition.proteinTargetPct}% of logged days.`);
    if (workouts.totalWorkouts === 0) focusAreas.push("No completed workouts recorded in this range.");
    if (supplements.missedTotal > 0) focusAreas.push(`${supplements.missedTotal} missed scheduled supplement intake(s) in this range.`);
    if (steps.loggedDays > 0 && steps.goalCompletionRatePct < 50) focusAreas.push(`Daily step target reached on ${steps.goalCompletionRatePct}% of logged days.`);

    // Heatmap intensity (0..4)
    const heatmap = range.dates.map((d) => {
      let score = 0;
      if (DB.getFoodEntriesByDate(d).length > 0) score += 1;
      if (DB.getWorkoutsByDate(d).some((w) => w.status === "completed")) score += 1;
      if (DB.getStepRecordsByDate(d).some((r) => r.steps > 0)) score += 1;
      if (DB.getSupplementsByDate(d).some((r) => r.taken)) score += 1;
      return { date: d, score };
    });

    return {
      range,
      nutrition,
      workouts,
      steps,
      supplements,
      rpg,
      challenges,
      areas,
      highlights,
      focusAreas,
      heatmap
    };
  }

  // --------------------------------------------------------------------------
  // Pure Vanilla SVG Chart Renderers (Zero External Libraries)
  // --------------------------------------------------------------------------

  function svgEl(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach((k) => el.setAttribute(k, String(attrs[k])));
    }
    return el;
  }

  function renderEmptyState(container, msg) {
    container.innerHTML = "";
    const p = document.createElement("p");
    p.className = "food-empty";
    p.textContent = msg || "No data recorded for this time range yet.";
    container.appendChild(p);
  }

  function renderLineChart(container, points, options) {
    if (!container) return;
    const opts = options || {};
    const valid = (points || []).filter((p) => Number.isFinite(Number(p.value)));
    if (valid.length === 0 || valid.every((p) => Number(p.value) === 0)) {
      renderEmptyState(container, opts.emptyText || "No data logged in this range yet.");
      return;
    }

    container.innerHTML = "";
    const width = 640;
    const height = 210;
    const pad = { top: 20, right: 16, bottom: 28, left: 48 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const maxVal = Math.max(opts.target || 0, ...valid.map((p) => Number(p.value)), 1);
    const minVal = 0;

    const xOf = (i) => pad.left + (valid.length === 1 ? plotW / 2 : (i / (valid.length - 1)) * plotW);
    const yOf = (v) => pad.top + plotH - ((v - minVal) / (maxVal - minVal)) * plotH;

    const svg = svgEl("svg", { viewBox: `0 0 ${width} ${height}`, class: "svg-chart", role: "img", "aria-label": opts.ariaLabel || "Trend line chart" });

    // Subtle horizontal gridlines
    for (let g = 0; g <= 3; g += 1) {
      const val = (maxVal / 3) * g;
      const y = yOf(val);
      svg.appendChild(svgEl("line", { x1: pad.left, y1: y, x2: width - pad.right, y2: y, stroke: "#1f252d", "stroke-width": 1 }));
      const txt = svgEl("text", { x: pad.left - 8, y: y + 4, fill: "#67717d", "font-size": 10, "text-anchor": "end" });
      txt.textContent = Math.round(val).toLocaleString();
      svg.appendChild(txt);
    }

    // Optional target line
    if (opts.target && opts.target > 0) {
      const ty = yOf(opts.target);
      svg.appendChild(svgEl("line", { x1: pad.left, y1: ty, x2: width - pad.right, y2: ty, stroke: "#4ade80", "stroke-opacity": "0.5", "stroke-dasharray": "4 4", "stroke-width": 1.2 }));
    }

    // Line & area path
    const coords = valid.map((p, i) => `${xOf(i).toFixed(1)},${yOf(Number(p.value)).toFixed(1)}`);
    const linePath = `M ${coords.join(" L ")}`;
    const areaPath = `${linePath} L ${xOf(valid.length - 1).toFixed(1)},${(pad.top + plotH).toFixed(1)} L ${xOf(0).toFixed(1)},${(pad.top + plotH).toFixed(1)} Z`;

    svg.appendChild(svgEl("path", { d: areaPath, fill: opts.color || "#4ade80", "fill-opacity": "0.09" }));
    svg.appendChild(svgEl("path", { d: linePath, fill: "none", stroke: opts.color || "#4ade80", "stroke-width": 2.4, "stroke-linejoin": "round", "stroke-linecap": "round" }));

    // Dots with native tooltips
    const labelStep = Math.max(1, Math.ceil(valid.length / 7));
    valid.forEach((p, i) => {
      const cx = xOf(i);
      const cy = yOf(Number(p.value));
      const dot = svgEl("circle", { cx, cy, r: valid.length > 30 ? 2.5 : 3.8, fill: opts.color || "#4ade80", stroke: "#0b0d10", "stroke-width": 1.5 });
      const title = svgEl("title");
      title.textContent = `${p.label}: ${Number(p.value).toLocaleString()} ${opts.unit || ""}`;
      dot.appendChild(title);
      svg.appendChild(dot);

      if (i % labelStep === 0 || i === valid.length - 1) {
        const lbl = svgEl("text", { x: cx, y: height - 8, fill: "#67717d", "font-size": 10, "text-anchor": "middle" });
        lbl.textContent = String(p.label).slice(5) || p.label;
        svg.appendChild(lbl);
      }
    });

    container.appendChild(svg);
  }

  function renderBarChart(container, items, options) {
    if (!container) return;
    const opts = options || {};
    if (!items || items.length === 0 || items.every((p) => Number(p.value) === 0)) {
      renderEmptyState(container, opts.emptyText || "No data logged in this range yet.");
      return;
    }

    container.innerHTML = "";
    const width = 640;
    const height = 200;
    const pad = { top: 20, right: 16, bottom: 28, left: 48 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const maxVal = Math.max(opts.target || 0, ...items.map((p) => Math.max(0, Number(p.value))), 1);
    const svg = svgEl("svg", { viewBox: `0 0 ${width} ${height}`, class: "svg-chart", role: "img", "aria-label": opts.ariaLabel || "Bar chart" });

    for (let g = 0; g <= 2; g += 1) {
      const val = (maxVal / 2) * g;
      const y = pad.top + plotH - (val / maxVal) * plotH;
      svg.appendChild(svgEl("line", { x1: pad.left, y1: y, x2: width - pad.right, y2: y, stroke: "#1f252d", "stroke-width": 1 }));
      const txt = svgEl("text", { x: pad.left - 8, y: y + 4, fill: "#67717d", "font-size": 10, "text-anchor": "end" });
      txt.textContent = Math.round(val).toLocaleString();
      svg.appendChild(txt);
    }

    const slotW = plotW / items.length;
    const barW = Math.max(6, Math.min(42, slotW * 0.62));
    const step = Math.max(1, Math.ceil(items.length / 8));

    items.forEach((p, i) => {
      const v = Math.max(0, Number(p.value) || 0);
      const bh = (v / maxVal) * plotH;
      const bx = pad.left + i * slotW + (slotW - barW) / 2;
      const by = pad.top + plotH - bh;
      const rect = svgEl("rect", {
        x: bx,
        y: by,
        width: barW,
        height: Math.max(0, bh),
        rx: 4,
        fill: opts.target && v >= opts.target ? "#4ade80" : (opts.color || "#34a862")
      });
      const title = svgEl("title");
      title.textContent = `${p.label}: ${Number(p.value).toLocaleString()} ${opts.unit || ""}`;
      rect.appendChild(title);
      svg.appendChild(rect);

      if (i % step === 0 || i === items.length - 1) {
        const lbl = svgEl("text", { x: bx + barW / 2, y: height - 8, fill: "#67717d", "font-size": 10, "text-anchor": "middle" });
        lbl.textContent = String(p.label).length > 7 ? String(p.label).slice(5) : String(p.label);
        svg.appendChild(lbl);
      }
    });

    if (opts.target && opts.target > 0) {
      const ty = pad.top + plotH - (opts.target / maxVal) * plotH;
      svg.appendChild(svgEl("line", { x1: pad.left, y1: ty, x2: width - pad.right, y2: ty, stroke: "#4ade80", "stroke-dasharray": "4 4", "stroke-width": 1.2, "stroke-opacity": "0.65" }));
    }

    container.appendChild(svg);
  }

  function renderHorizontalBars(container, items, unit) {
    if (!container) return;
    if (!items || items.length === 0) {
      renderEmptyState(container, "No records yet for this breakdown.");
      return;
    }
    container.innerHTML = "";
    const maxVal = Math.max(...items.map((i) => Math.max(0, Number(i.value) || 0)), 1);

    const list = document.createElement("div");
    list.className = "hbar-list";

    items.forEach((item) => {
      const row = document.createElement("div");
      row.className = "hbar-row";

      const meta = document.createElement("div");
      meta.className = "hbar-meta";
      const lbl = document.createElement("span");
      lbl.className = "hbar-label";
      lbl.textContent = item.label;
      const val = document.createElement("span");
      val.className = "hbar-val";
      val.textContent = `${Number(item.value).toLocaleString()}${unit ? ` ${unit}` : ""}`;
      meta.appendChild(lbl);
      meta.appendChild(val);

      const track = document.createElement("div");
      track.className = "progress-track";
      const fill = document.createElement("div");
      fill.className = "progress-fill";
      fill.style.width = `${Math.min(100, Math.max(0, (Math.max(0, Number(item.value)) / maxVal) * 100))}%`;
      track.appendChild(fill);

      row.appendChild(meta);
      row.appendChild(track);
      list.appendChild(row);
    });

    container.appendChild(list);
  }

  function renderHeatmap(container, entries) {
    if (!container) return;
    container.innerHTML = "";
    if (!entries || entries.length === 0) {
      renderEmptyState(container, "No activity history yet.");
      return;
    }

    const grid = document.createElement("div");
    grid.className = "analytics-heatmap";

    entries.forEach((e) => {
      const cell = document.createElement("div");
      cell.className = `hm-cell hm-lvl-${Math.min(4, Math.max(0, e.score))}`;
      cell.title = `${e.date}: ${e.score}/4 activity categories logged`;
      cell.setAttribute("aria-label", cell.title);
      grid.appendChild(cell);
    });

    container.appendChild(grid);
  }

  // --------------------------------------------------------------------------
  // UI Controller for #view-analytics (Dirty-Flag Reactive Rendering)
  // --------------------------------------------------------------------------

  let uiInitialized = false;

  function initUI() {
    if (uiInitialized) return;
    const section = document.getElementById("view-analytics");
    if (!section) return;
    uiInitialized = true;

    let activeTab = "overview";
    let rangeKey = "14d";
    let customStart = shiftDate(Schema.getDateKey(), -13);
    let customEnd = Schema.getDateKey();
    let selectedExercise = "";
    let isDirty = false;

    const rangeSelect = document.getElementById("analyticsRangeSelect");
    const customWrap = document.getElementById("analyticsCustomDates");
    const startInput = document.getElementById("analyticsStartDate");
    const endInput = document.getElementById("analyticsEndDate");
    const rangeLabel = document.getElementById("analyticsRangeLabel");
    const tabBtns = Array.from(section.querySelectorAll("[data-an-tab]"));
    const tabPanels = Array.from(section.querySelectorAll("[data-an-panel]"));
    const exSelect = document.getElementById("analyticsExerciseSelect");

    function render() {
      isDirty = false;
      const report = getProgressReport(rangeKey, customStart, customEnd);
      if (rangeLabel) rangeLabel.textContent = `${report.range.startDate} → ${report.range.endDate} (${report.range.dayCount} days)`;

      // Overview KPIs & Report
      const ovGrid = document.getElementById("anOverviewGrid");
      if (ovGrid) {
        ovGrid.innerHTML = "";
        [
          { l: "Avg Calories", v: report.nutrition.avgCalories.toLocaleString(), u: "kcal/day", f: `${report.nutrition.consistencyPct}% days logged` },
          { l: "Completed Workouts", v: String(report.workouts.totalWorkouts), u: `${report.workouts.weeklyFrequency}/wk`, f: `${report.workouts.totalVolumeKg.toLocaleString()} kg volume` },
          { l: "Avg Daily Steps", v: report.steps.avgDailySteps.toLocaleString(), u: "steps", f: `${report.steps.totalDistanceKm} km est. total` },
          { l: "Range Net XP", v: `${report.rpg.totalRangeXp >= 0 ? "+" : ""}${report.rpg.totalRangeXp.toLocaleString()}`, u: "XP", f: `LVL ${report.rpg.levelInfo.level} · ${report.rpg.levelInfo.rank}` }
        ].forEach((c, idx) => {
          const art = document.createElement("article");
          art.className = idx === 0 ? "stat-card stat-card-featured" : "stat-card";
          const h = document.createElement("div");
          h.className = "stat-card-head";
          const lbl = document.createElement("span");
          lbl.className = "stat-label";
          lbl.textContent = c.l;
          h.appendChild(lbl);
          const vr = document.createElement("div");
          vr.className = "stat-value-row";
          const v = document.createElement("span");
          v.className = "stat-value";
          v.textContent = c.v;
          const u = document.createElement("span");
          u.className = "stat-unit";
          u.textContent = c.u;
          vr.appendChild(v);
          vr.appendChild(u);
          const f = document.createElement("div");
          f.className = "stat-foot";
          f.textContent = c.f;
          art.appendChild(h);
          art.appendChild(vr);
          art.appendChild(f);
          ovGrid.appendChild(art);
        });
      }

      renderHeatmap(document.getElementById("anHeatmap"), report.heatmap);

      const consistencyEl = document.getElementById("anConsistencyBars");
      if (consistencyEl) {
        renderHorizontalBars(consistencyEl, report.areas.map((a) => ({ label: `${a.key} (${a.detail})`, value: a.pct })), "%");
      }

      const hiEl = document.getElementById("anHighlightsList");
      if (hiEl) {
        hiEl.innerHTML = "";
        const msgs = [...report.highlights.map((t) => ({ t, good: true })), ...report.focusAreas.map((t) => ({ t, good: false }))];
        if (msgs.length === 0) {
          const li = document.createElement("li");
          li.className = "food-empty";
          li.textContent = "Log activities to generate your personal progress report.";
          hiEl.appendChild(li);
        } else {
          msgs.forEach((m) => {
            const li = document.createElement("li");
            const dot = document.createElement("span");
            dot.className = m.good ? "dot-active" : "dot-muted";
            const txt = document.createElement("span");
            txt.textContent = m.t;
            li.appendChild(dot);
            li.appendChild(txt);
            hiEl.appendChild(li);
          });
        }
      }

      // Nutrition tab
      renderLineChart(
        document.getElementById("anCalorieChart"),
        report.nutrition.daily.map((d) => ({ label: d.date, value: d.calories })),
        { target: report.nutrition.targets.calories, unit: "kcal", ariaLabel: "Daily calorie intake line chart" }
      );
      renderLineChart(
        document.getElementById("anProteinChart"),
        report.nutrition.daily.map((d) => ({ label: d.date, value: d.protein })),
        { target: report.nutrition.targets.protein, unit: "g", color: "#38bdf8", ariaLabel: "Daily protein line chart" }
      );
      const nutStats = document.getElementById("anNutSummary");
      if (nutStats) {
        renderHorizontalBars(nutStats, [
          { label: "Avg Daily Calories", value: report.nutrition.avgCalories },
          { label: "Avg Daily Protein (g)", value: report.nutrition.avgProtein },
          { label: "Avg Daily Carbs (g)", value: report.nutrition.avgCarbs },
          { label: "Avg Daily Fats (g)", value: report.nutrition.avgFats }
        ], "");
      }

      // Workouts tab
      const wAnalytics = getWorkoutAnalytics(report.range, selectedExercise);
      if (exSelect) {
        const prev = selectedExercise || wAnalytics.selectedExercise;
        exSelect.innerHTML = "";
        if (wAnalytics.exercisesList.length === 0) {
          const opt = document.createElement("option");
          opt.value = "";
          opt.textContent = "No completed exercises yet";
          exSelect.appendChild(opt);
        } else {
          wAnalytics.exercisesList.forEach((name) => {
            const opt = document.createElement("option");
            opt.value = name;
            opt.textContent = name;
            if (name === prev) opt.selected = true;
            exSelect.appendChild(opt);
          });
        }
      }
      renderLineChart(
        document.getElementById("anStrengthChart"),
        wAnalytics.exerciseProgression.map((p) => ({ label: p.date, value: p.est1RmKg })),
        { unit: "kg est. 1RM", ariaLabel: "Exercise estimated 1RM progression chart" }
      );
      renderHorizontalBars(document.getElementById("anMuscleChart"), wAnalytics.muscleDistribution, "sets");

      const prHistEl = document.getElementById("anPrHistory");
      if (prHistEl) {
        prHistEl.innerHTML = "";
        if (wAnalytics.prs.length === 0) {
          const li = document.createElement("li");
          li.className = "food-empty";
          li.textContent = "No personal records yet.";
          prHistEl.appendChild(li);
        } else {
          wAnalytics.prs.forEach((p) => {
            const li = document.createElement("li");
            li.className = "food-row";
            const main = document.createElement("div");
            main.className = "food-row-main";
            const n = document.createElement("span");
            n.className = "food-name";
            n.textContent = p.exerciseName;
            const s = document.createElement("div");
            s.className = "food-macros";
            s.textContent = `Heaviest: ${p.highestWeightKg} kg × ${p.highestWeightReps} (${p.highestWeightDate || ""})`;
            main.appendChild(n);
            main.appendChild(s);
            const r = document.createElement("span");
            r.className = "food-kcal";
            r.textContent = `Est. 1RM: ${p.bestE1rmKg} kg`;
            li.appendChild(main);
            li.appendChild(r);
            prHistEl.appendChild(li);
          });
        }
      }

      // Steps & Supplements tab
      renderBarChart(
        document.getElementById("anStepsChart"),
        report.steps.daily.map((d) => ({ label: d.date, value: d.steps })),
        { target: report.steps.target, unit: "steps", ariaLabel: "Daily steps bar chart" }
      );
      renderHorizontalBars(
        document.getElementById("anSuppChart"),
        report.supplements.perSupplement.map((s) => ({ label: `${s.name} (${s.completed}/${s.scheduled})`, value: s.pct })),
        "%"
      );

      // RPG & Challenges tab
      renderBarChart(
        document.getElementById("anXpChart"),
        report.rpg.daily.map((d) => ({ label: d.date, value: d.xp })),
        { unit: "XP", ariaLabel: "Daily XP earned bar chart" }
      );
      renderHorizontalBars(document.getElementById("anXpByActivity"), report.rpg.xpByActivity, "XP");

      const chgStatsEl = document.getElementById("anChallengeStats");
      if (chgStatsEl) {
        const c = report.challenges;
        chgStatsEl.innerHTML = "";
        [
          { k: "Started / Done", v: `${c.totalStarted} / ${c.completed}` },
          { k: "Abandoned", v: String(c.abandoned) },
          { k: "Completion Rate", v: `${c.completionRatePct}%` },
          { k: "7d / 14d / 28d", v: `${c.byDuration.d7.completed} / ${c.byDuration.d14.completed} / ${c.byDuration.d28.completed}` }
        ].forEach((m) => {
          const box = document.createElement("div");
          box.className = "mini-spec";
          const kl = document.createElement("span");
          kl.className = "mini-spec-label";
          kl.textContent = m.k;
          const vl = document.createElement("span");
          vl.className = "mini-spec-value";
          vl.textContent = m.v;
          box.appendChild(kl);
          box.appendChild(vl);
          chgStatsEl.appendChild(box);
        });
      }
    }

    // Bind controls
    tabBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        activeTab = btn.dataset.anTab;
        tabBtns.forEach((b) => {
          const match = b.dataset.anTab === activeTab;
          b.classList.toggle("is-active", match);
          b.setAttribute("aria-selected", String(match));
        });
        tabPanels.forEach((p) => { p.hidden = p.dataset.anPanel !== activeTab; });
        if (isDirty) render();
      });
    });

    if (rangeSelect) {
      rangeSelect.addEventListener("change", () => {
        rangeKey = rangeSelect.value;
        if (customWrap) customWrap.hidden = rangeKey !== "custom";
        render();
      });
    }
    if (startInput) {
      startInput.value = customStart;
      startInput.addEventListener("change", () => { customStart = startInput.value; if (rangeKey === "custom") render(); });
    }
    if (endInput) {
      endInput.value = customEnd;
      endInput.addEventListener("change", () => { customEnd = endInput.value; if (rangeKey === "custom") render(); });
    }
    if (exSelect) {
      exSelect.addEventListener("change", () => { selectedExercise = exSelect.value; render(); });
    }

    // Dirty-flag reactive update: avoids wasted DOM redraws when hidden
    DB.subscribe(() => {
      if (!section.hidden) {
        render();
      } else {
        isDirty = true;
      }
    });

    // Public refresh hook when app navigates into #analytics
    window.BeastAnalytics.refreshIfNeeded = () => {
      if (isDirty) render();
    };

    render();
  }

  window.BeastAnalytics = {
    resolveDateRange,
    getNutritionAnalytics,
    getWorkoutAnalytics,
    getStepsAnalytics,
    getSupplementAnalytics,
    getRpgAnalytics,
    getChallengeAnalytics,
    getProgressReport,
    renderLineChart,
    renderBarChart,
    renderHorizontalBars,
    renderHeatmap,
    refreshIfNeeded: () => {},
    initUI
  };
})(window);
