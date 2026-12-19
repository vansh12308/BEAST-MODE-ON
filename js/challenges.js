/**
 * BEAST MODE — Phase 7 Complete Challenge Engine
 *
 * Exposes window.BeastChallenges:
 *  - 7-Day Starter, 14-Day Discipline, 28-Day BEAST MODE & Custom Challenges
 *  - Immutable rule snapshots (editing global targets never alters past challenges)
 *  - Reuses BeastNutrition, BeastWorkouts, BeastSupplements & BeastSteps (zero duplication)
 *  - Lifecycle state machine: not_started, active, paused, abandoned, completed
 *  - Pause-aware endDate policy: paused dates extend endDate 1:1 & never count as missed
 *  - Interactive Challenge Calendar with day-by-day objective drilldown
 *  - Deterministic XP event generation consumed directly by BeastRPG.reconcileAll()
 *  - Reactive UI controller for #view-challenges via BeastDB.subscribe()
 */

(function (window) {
  "use strict";

  const DB = window.BeastDB;
  const Schema = window.BeastSchema;

  if (!DB || !Schema) {
    throw new Error("BeastChallenges requires js/schema.js and js/data-store.js to load first.");
  }

  const PRESETS = Object.freeze({
    starter_7: {
      challengeType: "starter_7",
      title: "7-Day Starter Challenge",
      durationDays: 7,
      description: "Build momentum with 7 consistent days of core fitness habits.",
      dailyObjectiveXp: 10,
      milestoneXp: 40,
      xpReward: 150,
      workoutsPerWeek: 3
    },
    discipline_14: {
      challengeType: "discipline_14",
      title: "14-Day Discipline Challenge",
      durationDays: 14,
      description: "Two full weeks of disciplined nutrition, training, and movement.",
      dailyObjectiveXp: 10,
      milestoneXp: 60,
      xpReward: 350,
      workoutsPerWeek: 4
    },
    beast_28: {
      challengeType: "beast_28",
      title: "28-Day BEAST MODE Challenge",
      durationDays: 28,
      description: "Four relentless weeks to forge discipline and unlock the Beast Mode badge.",
      dailyObjectiveXp: 15,
      milestoneXp: 75,
      xpReward: 750,
      workoutsPerWeek: 4
    }
  });

  function shiftDate(dateKey, delta) {
    return Schema.addDaysToDateKey(dateKey, delta);
  }

  function computeEndDate(startDate, durationDays, pausedDates) {
    const dur = Math.max(1, Math.round(Number(durationDays) || 7));
    const pausedCount = Array.isArray(pausedDates) ? pausedDates.length : 0;
    return shiftDate(startDate, (dur - 1) + pausedCount);
  }

  // --------------------------------------------------------------------------
  // Read Objectives From Existing Engines (Zero Duplicated Calculation Logic)
  // --------------------------------------------------------------------------

  function evaluateDayObjectives(challenge, dateKey) {
    const rules = Schema.normalizeChallengeRulesSnapshot(challenge.rulesSnapshot);
    const enabled = rules.enabledObjectives;
    const objectives = [];

    if (enabled.calories || enabled.protein) {
      const nut = window.BeastNutrition
        ? window.BeastNutrition.getDailySummary(dateKey).totals
        : { calories: 0, protein: 0 };

      if (enabled.calories) {
        objectives.push({
          key: "calories",
          label: "Daily Calorie Target",
          current: Math.round(nut.calories * 10) / 10,
          target: rules.calories,
          unit: "kcal",
          completed: rules.calories > 0 && nut.calories >= rules.calories,
          sourceView: "nutrition"
        });
      }
      if (enabled.protein) {
        objectives.push({
          key: "protein",
          label: "Daily Protein Target",
          current: Math.round(nut.protein * 10) / 10,
          target: rules.protein,
          unit: "g",
          completed: rules.protein > 0 && nut.protein >= rules.protein,
          sourceView: "nutrition"
        });
      }
    }

    if (enabled.workout) {
      const wStats = window.BeastWorkouts
        ? window.BeastWorkouts.getTodayStats(dateKey)
        : { completedCount: DB.getWorkoutsByDate(dateKey).filter((w) => w.status === "completed").length };
      objectives.push({
        key: "workout",
        label: "Complete Workout",
        current: wStats.completedCount,
        target: 1,
        unit: "session",
        completed: wStats.completedCount >= 1,
        sourceView: "workouts"
      });
    }

    if (enabled.steps) {
      const steps = window.BeastSteps
        ? window.BeastSteps.getDailyStats(dateKey).steps
        : DB.getStepRecordsByDate(dateKey).reduce((sum, r) => sum + (Number(r.steps) || 0), 0);
      objectives.push({
        key: "steps",
        label: "Daily Step Target",
        current: steps,
        target: rules.steps,
        unit: "steps",
        completed: rules.steps > 0 && steps >= rules.steps,
        sourceView: "steps"
      });
    }

    if (enabled.supplements) {
      const supp = window.BeastSupplements
        ? window.BeastSupplements.getDailyChecklist(dateKey)
        : { scheduledCount: 0, completedScheduledCount: 0 };
      const pct = supp.scheduledCount > 0 ? Math.round((supp.completedScheduledCount / supp.scheduledCount) * 100) : 100;
      const done = supp.scheduledCount > 0 ? pct >= rules.supplementGoalPct : false;
      objectives.push({
        key: "supplements",
        label: "Scheduled Supplements",
        current: supp.scheduledCount > 0 ? supp.completedScheduledCount : 0,
        target: supp.scheduledCount > 0 ? supp.scheduledCount : 0,
        unit: supp.scheduledCount > 0 ? "done" : "none scheduled",
        completed: supp.scheduledCount > 0 ? done : false,
        notScheduled: supp.scheduledCount === 0,
        sourceView: "supplements"
      });
    }

    return objectives;
  }

  function evaluateChallenge(challengeOrId) {
    const ch = typeof challengeOrId === "string"
      ? DB.getRecordById("challenges", challengeOrId)
      : challengeOrId;
    if (!ch) return null;

    const today = Schema.getDateKey();
    const pausedSet = new Set(Array.isArray(ch.pausedDates) ? ch.pausedDates : []);
    const durationDays = Math.max(1, Math.round(Number(ch.durationDays) || Number(ch.targetValue) || 7));
    const totalCalendarSpan = durationDays + pausedSet.size;

    const days = [];
    let completedDays = 0;
    let partialDays = 0;
    let missedDays = 0;
    let futureDays = 0;
    let activeDayNumber = 0;
    let completedObjectives = 0;
    let totalObjectives = 0;

    let currentRun = 0;
    let longestChallengeStreak = 0;
    let activeDaysRuns = [];

    for (let i = 0; i < totalCalendarSpan; i += 1) {
      const dateKey = shiftDate(ch.startDate, i);
      const isPaused = pausedSet.has(dateKey);
      const isToday = dateKey === today;
      const isFuture = dateKey > today;

      if (isPaused) {
        days.push({
          date: dateKey,
          dayNumber: null,
          status: "paused",
          isToday,
          isFuture,
          objectives: [],
          completedCount: 0,
          totalCount: 0
        });
        continue;
      }

      activeDayNumber += 1;
      const objectives = evaluateDayObjectives(ch, dateKey);
      const countedObjs = objectives.filter((o) => !o.notScheduled);
      const doneObjs = countedObjs.filter((o) => o.completed);
      const objTotal = countedObjs.length;
      const objDone = doneObjs.length;

      let dayStatus;
      if (isFuture) {
        dayStatus = "future";
        futureDays += 1;
      } else if (objTotal > 0 && objDone === objTotal) {
        dayStatus = "completed";
        completedDays += 1;
        completedObjectives += objDone;
        totalObjectives += objTotal;
        currentRun += 1;
        if (currentRun > longestChallengeStreak) longestChallengeStreak = currentRun;
      } else if (objDone > 0) {
        dayStatus = "partial";
        partialDays += 1;
        completedObjectives += objDone;
        totalObjectives += objTotal;
        if (currentRun > 0) activeDaysRuns.push(currentRun);
        currentRun = 0;
      } else if (isToday) {
        dayStatus = "pending";
        totalObjectives += objTotal;
      } else {
        dayStatus = "missed";
        missedDays += 1;
        totalObjectives += objTotal;
        if (currentRun > 0) activeDaysRuns.push(currentRun);
        currentRun = 0;
      }

      days.push({
        date: dateKey,
        dayNumber: activeDayNumber,
        status: dayStatus,
        isToday,
        isFuture,
        objectives,
        completedCount: objDone,
        totalCount: objTotal
      });
    }

    // Current challenge streak (ending on latest elapsed non-paused day)
    const elapsedActive = days.filter((d) => !d.isFuture && d.status !== "paused");
    let currentStreak = 0;
    for (let i = elapsedActive.length - 1; i >= 0; i -= 1) {
      if (elapsedActive[i].status === "completed") {
        currentStreak += 1;
      } else if (elapsedActive[i].isToday && elapsedActive[i].status === "pending") {
        continue;
      } else {
        break;
      }
    }

    const remainingDays = Math.max(0, durationDays - (completedDays + partialDays + missedDays));
    const overallPct = durationDays > 0 ? Schema.roundDecimal((completedDays / durationDays) * 100, 1) : 0;
    const objectivePct = totalObjectives > 0 ? Schema.roundDecimal((completedObjectives / totalObjectives) * 100, 1) : 0;
    const milestonesHit = Math.floor(completedDays / 7);
    const perfectChallenge = ch.status === "completed" && completedDays === durationDays && missedDays === 0;

    // XP earned strictly from BeastDB xpTransactions belonging to this challenge
    const xpEarned = DB.getAllRecords("xpTransactions")
      .filter((tx) => tx.eventKey && tx.eventKey.includes(`:${ch.id}`))
      .reduce((sum, tx) => sum + (Number(tx.amount) || 0), 0);

    const todaySummary = days.find((d) => d.isToday) || null;
    const computedEndDate = computeEndDate(ch.startDate, durationDays, ch.pausedDates);

    return {
      challenge: { ...ch, endDate: computedEndDate, durationDays },
      days,
      durationDays,
      completedDays,
      partialDays,
      missedDays,
      pausedDaysCount: pausedSet.size,
      futureDays,
      remainingDays,
      completedObjectives,
      totalObjectives,
      completionPct: overallPct,
      objectivePct,
      currentStreak,
      longestStreak: longestChallengeStreak,
      milestonesHit,
      perfectChallenge,
      xpEarned: Math.max(0, xpEarned),
      todaySummary,
      eligibleToComplete: ch.status === "active" && (completedDays >= durationDays || today >= computedEndDate)
    };
  }

  // --------------------------------------------------------------------------
  // Challenge Lifecycle Actions (Snapshot-Safe & Double-Start Protected)
  // --------------------------------------------------------------------------

  function listChallenges() {
    return DB.listChallenges().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  function getActiveChallenge() {
    return listChallenges().find((c) => c.status === "active" || c.status === "paused") || null;
  }

  function createChallenge(input) {
    const opts = input || {};
    const preset = opts.challengeType && PRESETS[opts.challengeType] ? PRESETS[opts.challengeType] : null;
    const globalTargets = DB.getTargets();

    const durationDays = opts.durationDays !== undefined
      ? Number(opts.durationDays)
      : (preset ? preset.durationDays : 7);
    const startDate = opts.startDate && Schema.isValidDateKey(opts.startDate)
      ? opts.startDate
      : Schema.getDateKey();

    const rulesSnapshot = Schema.normalizeChallengeRulesSnapshot({
      calories: opts.calories !== undefined ? opts.calories : globalTargets.calories,
      protein: opts.protein !== undefined ? opts.protein : globalTargets.protein,
      steps: opts.steps !== undefined ? opts.steps : globalTargets.steps,
      workoutsPerWeek: opts.workoutsPerWeek !== undefined ? opts.workoutsPerWeek : (preset ? preset.workoutsPerWeek : 4),
      supplementGoalPct: opts.supplementGoalPct !== undefined ? opts.supplementGoalPct : 100,
      enabledObjectives: opts.enabledObjectives || {
        calories: true,
        protein: true,
        steps: true,
        workout: true,
        supplements: true
      }
    });

    const anyEnabled = Object.values(rulesSnapshot.enabledObjectives).some(Boolean);
    if (!anyEnabled) {
      return { ok: false, data: null, error: "Select at least one objective to track." };
    }

    const startImmediately = Boolean(opts.startImmediately);
    if (startImmediately) {
      const existingActive = getActiveChallenge();
      if (existingActive) {
        return { ok: false, data: null, error: `Challenge "${existingActive.title}" is already ${existingActive.status}. Complete or abandon it first.` };
      }
    }

    const created = DB.createChallenge({
      title: opts.title || (preset ? preset.title : `${durationDays}-Day Custom Challenge`),
      challengeType: preset ? preset.challengeType : "custom",
      category: "challenge",
      description: opts.description || (preset ? preset.description : "Custom BEAST MODE challenge."),
      durationDays,
      targetValue: durationDays,
      currentValue: 0,
      dailyObjectiveXp: opts.dailyObjectiveXp !== undefined ? Number(opts.dailyObjectiveXp) : (preset ? preset.dailyObjectiveXp : 10),
      milestoneXp: opts.milestoneXp !== undefined ? Number(opts.milestoneXp) : (preset ? preset.milestoneXp : 50),
      xpReward: opts.xpReward !== undefined ? Number(opts.xpReward) : (preset ? preset.xpReward : Math.round(durationDays * 20)),
      startDate,
      endDate: computeEndDate(startDate, durationDays, []),
      pausedDates: [],
      rulesSnapshot,
      status: startImmediately ? "active" : "not_started",
      startedAt: startImmediately ? Schema.nowIso() : null
    });

    if (created.ok && window.BeastRPG) {
      window.BeastRPG.reconcileAll();
    }
    return created;
  }

  function startChallenge(id) {
    const ch = DB.getRecordById("challenges", id);
    if (!ch) return { ok: false, error: "Challenge not found." };
    if (ch.status === "active") return { ok: false, error: "Challenge is already active." };
    if (ch.status === "completed") return { ok: false, error: "Completed challenges cannot be restarted." };
    if (ch.status === "abandoned") return { ok: false, error: "Abandoned challenges retain history and cannot be restarted." };

    const otherActive = listChallenges().find((c) => c.id !== id && (c.status === "active" || c.status === "paused"));
    if (otherActive) {
      return { ok: false, error: `Finish or abandon "${otherActive.title}" before starting another challenge.` };
    }

    const updated = DB.updateChallenge(id, {
      status: "active",
      startedAt: ch.startedAt || Schema.nowIso()
    });
    if (updated.ok && window.BeastRPG) window.BeastRPG.reconcileAll();
    return updated;
  }

  function pauseChallenge(id, dateKeyInput) {
    const ch = DB.getRecordById("challenges", id);
    if (!ch) return { ok: false, error: "Challenge not found." };
    if (ch.status !== "active") return { ok: false, error: "Only active challenges can be paused." };

    const pauseDate = dateKeyInput && Schema.isValidDateKey(dateKeyInput) ? dateKeyInput : Schema.getDateKey();
    const pausedDates = Array.from(new Set([...(ch.pausedDates || []), pauseDate])).sort();
    const endDate = computeEndDate(ch.startDate, ch.durationDays, pausedDates);

    const updated = DB.updateChallenge(id, {
      status: "paused",
      pausedDates,
      endDate,
      pausedAt: Schema.nowIso()
    });
    if (updated.ok && window.BeastRPG) window.BeastRPG.reconcileAll();
    return updated;
  }

  function resumeChallenge(id) {
    const ch = DB.getRecordById("challenges", id);
    if (!ch) return { ok: false, error: "Challenge not found." };
    if (ch.status !== "paused") return { ok: false, error: "Only paused challenges can be resumed." };

    const updated = DB.updateChallenge(id, {
      status: "active",
      pausedAt: null
    });
    if (updated.ok && window.BeastRPG) window.BeastRPG.reconcileAll();
    return updated;
  }

  function abandonChallenge(id) {
    const ch = DB.getRecordById("challenges", id);
    if (!ch) return { ok: false, error: "Challenge not found." };
    if (ch.status === "completed") return { ok: false, error: "Completed challenges cannot be abandoned." };
    if (ch.status === "abandoned") return { ok: false, error: "Challenge is already abandoned." };

    const updated = DB.updateChallenge(id, {
      status: "abandoned",
      abandonedAt: Schema.nowIso()
    });
    if (updated.ok && window.BeastRPG) window.BeastRPG.reconcileAll();
    return updated;
  }

  function completeChallenge(id) {
    const ch = DB.getRecordById("challenges", id);
    if (!ch) return { ok: false, error: "Challenge not found." };
    if (ch.status === "completed") return { ok: false, error: "Challenge is already completed (duplicate completion blocked)." };
    if (ch.status === "abandoned") return { ok: false, error: "Abandoned challenges cannot be completed." };
    if (ch.status === "not_started") return { ok: false, error: "Start the challenge before completing it." };

    const evalRes = evaluateChallenge(ch);
    const updated = DB.updateChallenge(id, {
      status: "completed",
      currentValue: evalRes.completedDays,
      completedAt: Schema.nowIso()
    });
    if (updated.ok && window.BeastRPG) {
      window.BeastRPG.reconcileAll();
    }
    return { ...updated, evaluation: evaluateChallenge(id) };
  }

  // Deterministic XP Events consumed directly by BeastRPG.computeDesiredEvents()
  function getChallengeXpEvents() {
    const today = Schema.getDateKey();
    const events = [];

    listChallenges().forEach((ch) => {
      if (ch.status === "not_started") return;
      const evalRes = evaluateChallenge(ch);
      if (!evalRes) return;

      // Daily objective XP for completed active days (reversible if source records edited!)
      if (ch.dailyObjectiveXp > 0) {
        evalRes.days.forEach((d) => {
          if (d.status === "completed" && !d.isFuture) {
            events.push({
              eventKey: `challenge_day:${ch.id}:${d.date}`,
              amount: ch.dailyObjectiveXp,
              date: d.date,
              sourceType: "challenge_daily",
              sourceId: ch.id,
              reason: `${ch.title}: Day ${d.dayNumber} completed`
            });
          }
        });
      }

      // 7-day Milestone rewards
      if (ch.milestoneXp > 0 && evalRes.milestonesHit > 0) {
        for (let m = 1; m <= evalRes.milestonesHit; m += 1) {
          const milestoneDay = m * 7;
          events.push({
            eventKey: `challenge_milestone:${ch.id}:${milestoneDay}`,
            amount: ch.milestoneXp,
            date: ch.startDate <= today ? ch.startDate : today,
            sourceType: "challenge_milestone",
            sourceId: ch.id,
            reason: `${ch.title}: ${milestoneDay}-day milestone`
          });
        }
      }

      // Completion reward (ONLY when completed — strictly deduplicated by eventKey!)
      if (ch.status === "completed" && ch.xpReward > 0) {
        events.push({
          eventKey: `challenge_complete:${ch.id}`,
          amount: ch.xpReward,
          date: (ch.completedAt ? ch.completedAt.slice(0, 10) : today) <= today
            ? (ch.completedAt ? ch.completedAt.slice(0, 10) : today)
            : today,
          sourceType: "challenge_complete",
          sourceId: ch.id,
          reason: `Completed challenge: ${ch.title}`
        });
      }
    });

    return events;
  }

  function getChallengeAchievementMetrics() {
    const evals = listChallenges().map((c) => evaluateChallenge(c)).filter(Boolean);
    const completed = evals.filter((e) => e.challenge.status === "completed");

    return {
      completed7Day: completed.some((e) => e.durationDays >= 7),
      completed14Day: completed.some((e) => e.durationDays >= 14),
      completed28Day: completed.some((e) => e.durationDays >= 28),
      maxChallengeStreak: evals.reduce((max, e) => Math.max(max, e.longestStreak), 0),
      hasPerfectChallenge: completed.some((e) => e.perfectChallenge)
    };
  }

  // --------------------------------------------------------------------------
  // UI Controller for #view-challenges
  // --------------------------------------------------------------------------

  let uiInitialized = false;

  function initUI(navigateFn) {
    if (uiInitialized) return;
    const section = document.getElementById("view-challenges");
    if (!section) return;
    uiInitialized = true;

    let selectedCalendarDate = null;
    let draftConfirmData = null;
    let toastTimer = null;

    const toastEl = document.getElementById("challengeToast");
    const activeContainer = document.getElementById("activeChallengeContainer");
    const calendarContainer = document.getElementById("challengeCalendarContainer");
    const dayDetailEl = document.getElementById("challengeDayDetail");
    const historyListEl = document.getElementById("challengeHistoryList");

    // Modal
    const modal = document.getElementById("challengeModal");
    const form = document.getElementById("challengeForm");
    const confirmStep = document.getElementById("challengeConfirmStep");
    const confirmSummary = document.getElementById("challengeConfirmSummary");
    const typeSelect = document.getElementById("chgTypeSelect");
    const titleInput = document.getElementById("chgTitleInput");
    const durationInput = document.getElementById("chgDurationInput");
    const startInput = document.getElementById("chgStartDateInput");
    const calInput = document.getElementById("chgCaloriesInput");
    const proInput = document.getElementById("chgProteinInput");
    const stepsInput = document.getElementById("chgStepsInput");
    const suppPctInput = document.getElementById("chgSuppPctInput");
    const wpwInput = document.getElementById("chgWpwInput");
    const xpInput = document.getElementById("chgXpRewardInput");
    const objChecks = Array.from(document.querySelectorAll("[data-chg-obj]"));
    const formErrors = document.getElementById("chgFormErrors");
    const reviewBtn = document.getElementById("chgReviewBtn");
    const backBtn = document.getElementById("chgBackEditBtn");
    const confirmStartBtn = document.getElementById("chgConfirmStartBtn");

    function showToast(msg, isError) {
      if (!toastEl) return;
      toastEl.textContent = msg;
      toastEl.classList.toggle("is-error", Boolean(isError));
      toastEl.hidden = false;
      if (toastTimer) window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(() => { toastEl.hidden = true; }, 4000);
    }

    function openModalWithPreset(presetKey) {
      const targets = DB.getTargets();
      const preset = PRESETS[presetKey] || null;
      draftConfirmData = null;
      if (formErrors) { formErrors.textContent = ""; formErrors.hidden = true; }
      if (form) form.hidden = false;
      if (confirmStep) confirmStep.hidden = true;

      if (typeSelect) typeSelect.value = preset ? preset.challengeType : "custom";
      if (titleInput) titleInput.value = preset ? preset.title : "Custom Challenge";
      if (durationInput) durationInput.value = preset ? preset.durationDays : 10;
      if (startInput) startInput.value = Schema.getDateKey();
      if (calInput) calInput.value = targets.calories;
      if (proInput) proInput.value = targets.protein;
      if (stepsInput) stepsInput.value = targets.steps;
      if (suppPctInput) suppPctInput.value = 100;
      if (wpwInput) wpwInput.value = preset ? preset.workoutsPerWeek : 4;
      if (xpInput) xpInput.value = preset ? preset.xpReward : 200;
      objChecks.forEach((c) => { c.checked = true; });

      if (modal) {
        modal.hidden = false;
        modal.classList.add("is-open");
        document.body.style.overflow = "hidden";
      }
    }

    function closeModal() {
      if (!modal) return;
      modal.classList.remove("is-open");
      modal.hidden = true;
      document.body.style.overflow = "";
    }

    function renderDayDetail(ev) {
      if (!dayDetailEl) return;
      dayDetailEl.innerHTML = "";
      if (!ev) return;

      const targetDate = selectedCalendarDate || Schema.getDateKey();
      const day = ev.days.find((d) => d.date === targetDate) || ev.days.find((d) => d.isToday) || ev.days[0];
      if (!day) return;

      const head = document.createElement("div");
      head.className = "panel-head";
      const tw = document.createElement("div");
      const title = document.createElement("h3");
      title.className = "panel-title";
      title.textContent = day.status === "paused"
        ? `${day.date} — Paused Day`
        : `Day ${day.dayNumber} · ${day.date}`;
      const sub = document.createElement("p");
      sub.className = "panel-sub";
      sub.textContent = day.status === "paused"
        ? "This date was paused — excluded from missed days and extended your end date."
        : `${day.completedCount} / ${day.totalCount} objectives met · Status: ${day.status.toUpperCase()}`;
      tw.appendChild(title);
      tw.appendChild(sub);
      head.appendChild(tw);
      dayDetailEl.appendChild(head);

      if (day.objectives.length > 0) {
        const ul = document.createElement("ul");
        ul.className = "quest-list";
        day.objectives.forEach((o) => {
          const li = document.createElement("li");
          li.className = "quest-item";
          const chk = document.createElement("span");
          chk.className = o.completed ? "quest-check is-done" : "quest-check";
          const inf = document.createElement("div");
          inf.className = "quest-info";
          const nm = document.createElement("span");
          nm.className = "quest-name";
          nm.textContent = o.label;
          const dt = document.createElement("span");
          dt.className = "quest-detail";
          dt.textContent = o.notScheduled ? "No scheduled items" : `${o.current.toLocaleString()} / ${o.target.toLocaleString()} ${o.unit}`;
          inf.appendChild(nm);
          inf.appendChild(dt);

          const jump = document.createElement("button");
          jump.type = "button";
          jump.className = "btn btn-ghost btn-xs";
          jump.textContent = "Edit in Module";
          jump.addEventListener("click", () => {
            if (typeof navigateFn === "function") navigateFn(o.sourceView);
          });

          li.appendChild(chk);
          li.appendChild(inf);
          li.appendChild(jump);
          ul.appendChild(li);
        });
        dayDetailEl.appendChild(ul);
      }
    }

    function render() {
      const active = getActiveChallenge();
      const ev = active ? evaluateChallenge(active) : null;
      const all = listChallenges();

      if (activeContainer) {
        activeContainer.innerHTML = "";
        if (!ev) {
          const card = document.createElement("article");
          card.className = "panel-card session-empty-card";
          const h = document.createElement("h2");
          h.className = "panel-title";
          h.textContent = "No Active Challenge";
          const p = document.createElement("p");
          p.className = "panel-sub";
          p.style.margin = "8px 0 18px";
          p.textContent = "Pick a 7-Day Starter, 14-Day Discipline, 28-Day BEAST MODE, or Custom Challenge below.";
          card.appendChild(h);
          card.appendChild(p);
          activeContainer.appendChild(card);
        } else {
          const c = ev.challenge;
          const card = document.createElement("article");
          card.className = "panel-card stat-card-featured";

          const head = document.createElement("div");
          head.className = "meal-card-head";
          const tw = document.createElement("div");
          const tLine = document.createElement("div");
          tLine.className = "food-name-line";
          const h = document.createElement("h2");
          h.className = "panel-title";
          h.style.fontSize = "1.3rem";
          h.textContent = c.title;
          const st = document.createElement("span");
          st.className = c.status === "active" ? "demo-tag" : "qty-pill";
          st.textContent = c.status.replace("_", " ").toUpperCase();
          tLine.appendChild(h);
          tLine.appendChild(st);
          const sub = document.createElement("p");
          sub.className = "panel-sub";
          sub.textContent = `${c.startDate} → ${c.endDate} · ${ev.durationDays} active days (${ev.pausedDaysCount} paused) · ${ev.remainingDays} days remaining`;
          tw.appendChild(tLine);
          tw.appendChild(sub);

          const actions = document.createElement("div");
          actions.className = "food-actions";
          if (c.status === "active") {
            const pBtn = document.createElement("button");
            pBtn.type = "button";
            pBtn.className = "btn btn-ghost btn-sm";
            pBtn.textContent = "Pause Today";
            pBtn.addEventListener("click", () => {
              const res = pauseChallenge(c.id);
              showToast(res.ok ? "Challenge paused. Today excluded & end date extended." : res.error, !res.ok);
              render();
            });
            actions.appendChild(pBtn);
          } else if (c.status === "paused") {
            const rBtn = document.createElement("button");
            rBtn.type = "button";
            rBtn.className = "btn btn-primary btn-sm";
            rBtn.textContent = "Resume";
            rBtn.addEventListener("click", () => {
              const res = resumeChallenge(c.id);
              showToast(res.ok ? "Challenge resumed!" : res.error, !res.ok);
              render();
            });
            actions.appendChild(rBtn);
          }

          if (ev.eligibleToComplete) {
            const cBtn = document.createElement("button");
            cBtn.type = "button";
            cBtn.className = "btn btn-primary btn-sm";
            cBtn.textContent = "Complete Challenge";
            cBtn.addEventListener("click", () => {
              if (!window.confirm(`Mark "${c.title}" completed?`)) return;
              const res = completeChallenge(c.id);
              showToast(res.ok ? `Challenge completed! Completion XP reconciled.` : res.error, !res.ok);
              render();
            });
            actions.appendChild(cBtn);
          }

          const aBtn = document.createElement("button");
          aBtn.type = "button";
          aBtn.className = "btn btn-danger-ghost btn-sm";
          aBtn.textContent = "Abandon";
          aBtn.addEventListener("click", () => {
            if (!window.confirm(`Abandon "${c.title}"? Historical records remain preserved.`)) return;
            const res = abandonChallenge(c.id);
            showToast(res.ok ? "Challenge abandoned. History preserved." : res.error, !res.ok);
            render();
          });
          actions.appendChild(aBtn);

          head.appendChild(tw);
          head.appendChild(actions);
          card.appendChild(head);

          // Progress bar
          const track = document.createElement("div");
          track.className = "progress-track progress-track-lg";
          track.style.margin = "14px 0";
          const fill = document.createElement("div");
          fill.className = "progress-fill progress-fill-glow";
          fill.style.width = `${Math.min(100, ev.completionPct)}%`;
          track.appendChild(fill);
          card.appendChild(track);

          // Stats grid
          const sg = document.createElement("div");
          sg.className = "compare-grid";
          [
            { k: "Completed Days", v: `${ev.completedDays} / ${ev.durationDays} (${ev.completionPct}%)` },
            { k: "Missed / Partial", v: `${ev.missedDays} missed · ${ev.partialDays} partial` },
            { k: "Objectives Met", v: `${ev.completedObjectives} / ${ev.totalObjectives}` },
            { k: "XP Earned / Streak", v: `${ev.xpEarned} XP · ${ev.currentStreak}d` }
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
            sg.appendChild(box);
          });
          card.appendChild(sg);
          activeContainer.appendChild(card);
        }
      }

      // Challenge Calendar
      if (calendarContainer) {
        calendarContainer.innerHTML = "";
        if (!ev) {
          calendarContainer.hidden = true;
          if (dayDetailEl) dayDetailEl.hidden = true;
        } else {
          calendarContainer.hidden = false;
          if (dayDetailEl) dayDetailEl.hidden = false;

          const grid = document.createElement("div");
          grid.className = "challenge-calendar-grid";

          ev.days.forEach((d) => {
            const cell = document.createElement("button");
            cell.type = "button";
            cell.className = `cal-day-cell is-${d.status}` + (d.isToday ? " is-today" : "") + (d.date === selectedCalendarDate ? " is-selected" : "");
            const num = document.createElement("span");
            num.className = "cal-day-num";
            num.textContent = d.status === "paused" ? "II" : `D${d.dayNumber}`;
            const dt = document.createElement("span");
            dt.className = "cal-day-date";
            dt.textContent = d.date.slice(5);
            cell.appendChild(num);
            cell.appendChild(dt);
            cell.title = `${d.date} — ${d.status}`;
            cell.addEventListener("click", () => {
              selectedCalendarDate = d.date;
              render();
            });
            grid.appendChild(cell);
          });
          calendarContainer.appendChild(grid);
          renderDayDetail(ev);
        }
      }

      // Previous & Not-Started Challenges
      if (historyListEl) {
        historyListEl.innerHTML = "";
        const others = all.filter((c) => !active || c.id !== active.id);
        if (others.length === 0) {
          const empty = document.createElement("li");
          empty.className = "food-empty";
          empty.textContent = "No previous or saved challenges yet.";
          historyListEl.appendChild(empty);
        } else {
          others.forEach((c) => {
            const e = evaluateChallenge(c);
            const li = document.createElement("li");
            li.className = "food-row";
            const info = document.createElement("div");
            info.className = "food-row-main";
            const line = document.createElement("div");
            line.className = "food-name-line";
            const nm = document.createElement("span");
            nm.className = "food-name";
            nm.textContent = c.title;
            const st = document.createElement("span");
            st.className = c.status === "completed" ? "demo-tag" : (c.status === "abandoned" ? "nut-badge is-over" : "qty-pill");
            st.textContent = c.status.replace("_", " ").toUpperCase();
            line.appendChild(nm);
            line.appendChild(st);
            const sub = document.createElement("div");
            sub.className = "food-macros";
            sub.textContent = `${c.startDate} → ${e.challenge.endDate} · ${e.completedDays}/${e.durationDays} days · ${e.xpEarned} XP`;
            info.appendChild(line);
            info.appendChild(sub);

            const actions = document.createElement("div");
            actions.className = "food-actions";
            if (c.status === "not_started") {
              const sBtn = document.createElement("button");
              sBtn.type = "button";
              sBtn.className = "btn btn-primary btn-xs";
              sBtn.textContent = "Start";
              sBtn.addEventListener("click", () => {
                const res = startChallenge(c.id);
                showToast(res.ok ? `Started "${c.title}"!` : res.error, !res.ok);
                render();
              });
              actions.appendChild(sBtn);
            }
            li.appendChild(info);
            li.appendChild(actions);
            historyListEl.appendChild(li);
          });
        }
      }
    }

    // Bind preset launchers
    section.querySelectorAll("[data-chg-preset]").forEach((btn) => {
      btn.addEventListener("click", () => openModalWithPreset(btn.dataset.chgPreset));
    });

    document.querySelectorAll("[data-close-chg-modal]").forEach((btn) => btn.addEventListener("click", closeModal));
    if (modal) modal.addEventListener("click", (e) => { if (e.target === modal) closeModal(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && modal && !modal.hidden) closeModal(); });

    if (typeSelect) {
      typeSelect.addEventListener("change", () => {
        const p = PRESETS[typeSelect.value];
        if (!p) return;
        if (titleInput) titleInput.value = p.title;
        if (durationInput) durationInput.value = p.durationDays;
        if (wpwInput) wpwInput.value = p.workoutsPerWeek;
        if (xpInput) xpInput.value = p.xpReward;
      });
    }

    if (reviewBtn) {
      reviewBtn.addEventListener("click", () => {
        if (formErrors) formErrors.hidden = true;
        const enabledObjectives = {};
        objChecks.forEach((c) => { enabledObjectives[c.dataset.chgObj] = c.checked; });
        const durationDays = Number(durationInput ? durationInput.value : 7);
        const startDate = startInput ? startInput.value : Schema.getDateKey();

        if (!titleInput || !titleInput.value.trim()) {
          if (formErrors) { formErrors.textContent = "Challenge title is required."; formErrors.hidden = false; }
          return;
        }
        if (!Object.values(enabledObjectives).some(Boolean)) {
          if (formErrors) { formErrors.textContent = "Select at least one objective."; formErrors.hidden = false; }
          return;
        }
        if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 365) {
          if (formErrors) { formErrors.textContent = "Duration must be between 1 and 365 days."; formErrors.hidden = false; }
          return;
        }

        draftConfirmData = {
          challengeType: typeSelect ? typeSelect.value : "custom",
          title: titleInput.value.trim(),
          durationDays,
          startDate,
          calories: Number(calInput ? calInput.value : 2800),
          protein: Number(proInput ? proInput.value : 190),
          steps: Number(stepsInput ? stepsInput.value : 10000),
          supplementGoalPct: Number(suppPctInput ? suppPctInput.value : 100),
          workoutsPerWeek: Number(wpwInput ? wpwInput.value : 4),
          xpReward: Number(xpInput ? xpInput.value : 150),
          enabledObjectives
        };

        if (confirmSummary) {
          confirmSummary.innerHTML = "";
          const activeObjs = Object.keys(enabledObjectives).filter((k) => enabledObjectives[k]).join(", ");
          [
            `Title: ${draftConfirmData.title}`,
            `Duration: ${draftConfirmData.durationDays} days (${draftConfirmData.startDate} → ${computeEndDate(draftConfirmData.startDate, draftConfirmData.durationDays, [])})`,
            `Targets Snapshot: ${draftConfirmData.calories} kcal · ${draftConfirmData.protein}g P · ${draftConfirmData.steps.toLocaleString()} steps`,
            `Objectives: ${activeObjs}`,
            `Completion Reward: +${draftConfirmData.xpReward} XP`
          ].forEach((txt) => {
            const p = document.createElement("p");
            p.className = "confirm-line";
            p.textContent = txt;
            confirmSummary.appendChild(p);
          });
        }

        if (form) form.hidden = true;
        if (confirmStep) confirmStep.hidden = false;
      });
    }

    if (backBtn) {
      backBtn.addEventListener("click", () => {
        if (confirmStep) confirmStep.hidden = true;
        if (form) form.hidden = false;
      });
    }

    if (confirmStartBtn) {
      confirmStartBtn.addEventListener("click", () => {
        if (!draftConfirmData) return;
        const res = createChallenge({ ...draftConfirmData, startImmediately: true });
        if (!res.ok) {
          if (formErrors) { formErrors.textContent = res.error; formErrors.hidden = false; }
          if (confirmStep) confirmStep.hidden = true;
          if (form) form.hidden = false;
          return;
        }
        closeModal();
        showToast(`Started "${res.data.title}"!`);
        render();
      });
    }

    DB.subscribe((ev) => {
      if (
        ev.type.startsWith("foodEntries:") ||
        ev.type.startsWith("workoutRecords:") ||
        ev.type.startsWith("supplementRecords:") ||
        ev.type.startsWith("supplements:") ||
        ev.type.startsWith("stepRecords:") ||
        ev.type.startsWith("challenges:") ||
        ev.type === "xpTransactions:batch" ||
        ev.type === "data:imported" ||
        ev.type === "backup:restored" ||
        ev.type === "data:reset"
      ) {
        render();
      }
    });

    render();
  }

  window.BeastChallenges = {
    PRESETS,
    computeEndDate,
    evaluateDayObjectives,
    evaluateChallenge,
    listChallenges,
    getActiveChallenge,
    createChallenge,
    startChallenge,
    pauseChallenge,
    resumeChallenge,
    abandonChallenge,
    completeChallenge,
    getChallengeXpEvents,
    getChallengeAchievementMetrics,
    initUI
  };
})(window);
