/**
 * BEAST MODE — Phase 5 Manual Daily Step Tracker Engine
 *
 * Manual tracking only — does not claim automatic phone sensor tracking.
 *
 * Exposes window.BeastSteps:
 *  - Manual daily step entry (create/edit one canonical record per date)
 *  - Custom step target (default 10,000, synced via BeastDB.updateTargets)
 *  - Estimated walking distance (0.000762 km/step average stride)
 *  - Weekly bar chart & stats (total, average, goal completion)
 *  - Full daily history with edit & delete controls
 *  - Reactive UI controller for #view-steps via BeastDB.subscribe()
 */

(function (window) {
  "use strict";

  const DB = window.BeastDB;
  const Schema = window.BeastSchema;

  if (!DB || !Schema) {
    throw new Error("BeastSteps requires js/schema.js and js/data-store.js to load first.");
  }

  const KM_PER_STEP = 0.000762; // ~76.2 cm average walking stride (estimate only)

  function estimateDistanceKm(steps) {
    const n = Math.max(0, Number(steps) || 0);
    return Schema.roundDecimal(n * KM_PER_STEP, 2);
  }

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

  // --------------------------------------------------------------------------
  // CRUD & Analytics API
  // --------------------------------------------------------------------------

  function setDailySteps(dateInput, rawSteps, notes) {
    const dateKey = dateInput && Schema.isValidDateKey(dateInput) ? dateInput : "";
    if (!dateKey) {
      return { ok: false, data: null, error: "Please select a valid date." };
    }

    const num = Number(rawSteps);
    if (rawSteps === "" || rawSteps === null || rawSteps === undefined || !Number.isFinite(num) || !Number.isInteger(num) || num < 0 || num > 200000) {
      return { ok: false, data: null, error: "Steps must be a whole number between 0 and 200,000." };
    }

    const distanceKm = estimateDistanceKm(num);
    const existing = DB.getStepRecordsByDate(dateKey);

    if (existing.length > 0) {
      // Update primary canonical record and remove any duplicate records for that date
      const updated = DB.updateStepRecord(existing[0].id, {
        steps: num,
        distanceKm,
        source: "manual",
        notes: notes !== undefined ? notes : existing[0].notes
      });
      if (updated.ok && existing.length > 1) {
        existing.slice(1).forEach((dup) => DB.deleteStepRecord(dup.id));
      }
      return updated;
    }

    return DB.createStepRecord(dateKey, {
      steps: num,
      distanceKm,
      source: "manual",
      notes: notes || ""
    });
  }

  function deleteDailySteps(dateKey) {
    const existing = DB.getStepRecordsByDate(dateKey);
    if (existing.length === 0) {
      return { ok: false, error: "No step entry found for this date." };
    }
    existing.forEach((r) => DB.deleteStepRecord(r.id));
    return { ok: true, error: null };
  }

  function deleteStepRecordById(id) {
    return DB.deleteStepRecord(id);
  }

  function updateStepTarget(rawTarget) {
    return DB.updateTargets({ steps: rawTarget });
  }

  function getDailyStats(dateInput) {
    const date = Schema.isValidDateKey(dateInput) ? dateInput : Schema.getDateKey();
    const targets = DB.getTargets();
    const target = Number(targets.steps) || 10000;
    const records = DB.getStepRecordsByDate(date);
    const steps = records.reduce((sum, r) => sum + (Number(r.steps) || 0), 0);
    const remaining = Math.max(0, target - steps);
    const percentage = target > 0 ? Schema.roundDecimal((steps / target) * 100, 1) : 0;

    return {
      date,
      steps,
      target,
      remaining,
      percentage,
      goalReached: steps >= target,
      distanceKm: estimateDistanceKm(steps),
      notes: records[0] ? (records[0].notes || "") : "",
      hasEntry: records.length > 0,
      records
    };
  }

  function getWeeklyStats(refDateInput) {
    const today = Schema.isValidDateKey(refDateInput) ? refDateInput : Schema.getDateKey();
    const monday = getMondayOfWeek(today);
    const target = Number(DB.getTargets().steps) || 10000;
    const labels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    const days = [];

    let totalSteps = 0;
    let loggedDays = 0;

    for (let i = 0; i < 7; i += 1) {
      const dateKey = shiftDateKey(monday, i);
      const st = getDailyStats(dateKey);
      totalSteps += st.steps;
      if (st.hasEntry) loggedDays += 1;
      days.push({
        label: labels[i],
        date: dateKey,
        steps: st.steps,
        target,
        distanceKm: st.distanceKm,
        goalReached: st.goalReached,
        isToday: dateKey === today,
        hasEntry: st.hasEntry
      });
    }

    return {
      weekStart: monday,
      target,
      days,
      totalSteps,
      loggedDays,
      averageLoggedSteps: loggedDays > 0 ? Math.round(totalSteps / loggedDays) : 0,
      averageSevenDaySteps: Math.round(totalSteps / 7),
      totalDistanceKm: estimateDistanceKm(totalSteps)
    };
  }

  function getHistory() {
    const dates = DB.getDatesWithRecords("stepRecords").slice().reverse();
    return dates.map((d) => getDailyStats(d));
  }

  function getSummaryStats() {
    const history = getHistory();
    const totalChallengeSteps = history.reduce((sum, d) => sum + d.steps, 0);
    const daysLogged = history.length;
    const goalDaysHit = history.filter((d) => d.goalReached).length;
    const averageDailySteps = daysLogged > 0 ? Math.round(totalChallengeSteps / daysLogged) : 0;

    return {
      totalChallengeSteps,
      totalDistanceKm: estimateDistanceKm(totalChallengeSteps),
      daysLogged,
      goalDaysHit,
      averageDailySteps
    };
  }

  // --------------------------------------------------------------------------
  // UI Controller for #view-steps
  // --------------------------------------------------------------------------

  let uiInitialized = false;

  function initUI() {
    if (uiInitialized) return;
    const section = document.getElementById("view-steps");
    if (!section) return;
    uiInitialized = true;

    let selectedDate = Schema.getDateKey();
    let toastTimer = null;

    const toastEl = document.getElementById("stepsToast");
    const statsGrid = document.getElementById("stepsStatsGrid");
    const dateInput = document.getElementById("stepsDateInput");
    const prevBtn = document.getElementById("stepsPrevDayBtn");
    const nextBtn = document.getElementById("stepsNextDayBtn");
    const todayBtn = document.getElementById("stepsTodayBtn");
    const stepForm = document.getElementById("stepsEntryForm");
    const stepsCountInput = document.getElementById("stepsCountInput");
    const stepsNotesInput = document.getElementById("stepsNotesInput");
    const stepsEntryError = document.getElementById("stepsEntryError");
    const targetForm = document.getElementById("stepsTargetForm");
    const targetInput = document.getElementById("stepsTargetInput");
    const targetError = document.getElementById("stepsTargetError");
    const chartEl = document.getElementById("stepsWeeklyChart");
    const weeklyMetaEl = document.getElementById("stepsWeeklyMeta");
    const historyEl = document.getElementById("stepsHistoryList");

    function showToast(msg, isError) {
      if (!toastEl) return;
      toastEl.textContent = msg;
      toastEl.classList.toggle("is-error", Boolean(isError));
      toastEl.hidden = false;
      if (toastTimer) window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(() => { toastEl.hidden = true; }, 3800);
    }

    function renderChart(week) {
      if (!chartEl) return;
      chartEl.innerHTML = "";
      const maxVal = Math.max(week.target, ...week.days.map((d) => d.steps), 1);

      const plot = document.createElement("div");
      plot.className = "step-chart-plot";

      const targetLine = document.createElement("div");
      targetLine.className = "step-chart-target-line";
      targetLine.style.bottom = `${Math.min(100, (week.target / maxVal) * 100)}%`;
      const targetLbl = document.createElement("span");
      targetLbl.className = "step-chart-target-lbl";
      targetLbl.textContent = `Goal ${week.target.toLocaleString()}`;
      targetLine.appendChild(targetLbl);
      plot.appendChild(targetLine);

      const bars = document.createElement("div");
      bars.className = "step-chart-bars";

      const labelsRow = document.createElement("div");
      labelsRow.className = "step-chart-labels";

      week.days.forEach((d) => {
        const trackBtn = document.createElement("button");
        trackBtn.type = "button";
        trackBtn.className = "step-bar-track-btn" + (d.isToday ? " is-today" : "");
        trackBtn.title = `${d.date}: ${d.steps.toLocaleString()} steps (${d.distanceKm} km est.)`;
        trackBtn.addEventListener("click", () => {
          selectedDate = d.date;
          render();
        });

        const track = document.createElement("div");
        track.className = "step-bar-track";
        const fill = document.createElement("div");
        fill.className = "step-bar-fill" + (d.goalReached ? " is-goal" : "");
        fill.style.height = `${Math.max(d.steps > 0 ? 4 : 0, (d.steps / maxVal) * 100)}%`;
        track.appendChild(fill);
        trackBtn.appendChild(track);
        bars.appendChild(trackBtn);

        const lblWrap = document.createElement("div");
        lblWrap.className = "step-bar-label-group" + (d.isToday ? " is-today" : "");
        const val = document.createElement("span");
        val.className = "step-bar-val";
        val.textContent = d.steps >= 1000 ? `${(d.steps / 1000).toFixed(1)}k` : String(d.steps);
        const lbl = document.createElement("span");
        lbl.className = "step-bar-lbl";
        lbl.textContent = d.label;
        lblWrap.appendChild(val);
        lblWrap.appendChild(lbl);
        labelsRow.appendChild(lblWrap);
      });

      plot.appendChild(bars);
      chartEl.appendChild(plot);
      chartEl.appendChild(labelsRow);
    }

    function render() {
      const daily = getDailyStats(selectedDate);
      const week = getWeeklyStats(selectedDate);
      const summary = getSummaryStats();
      const history = getHistory();

      if (dateInput) dateInput.value = selectedDate;
      if (stepsCountInput) stepsCountInput.value = daily.hasEntry ? daily.steps : "";
      if (stepsNotesInput) stepsNotesInput.value = daily.notes || "";
      if (targetInput) targetInput.value = daily.target;

      if (statsGrid) {
        statsGrid.innerHTML = "";
        const cards = [
          {
            label: "Selected Day Steps",
            val: daily.steps.toLocaleString(),
            unit: `/ ${daily.target.toLocaleString()}`,
            pct: daily.percentage,
            left: daily.goalReached ? "Goal reached" : `${daily.remaining.toLocaleString()} remaining`,
            right: `${daily.distanceKm} km est.`,
            featured: true
          },
          {
            label: "Average Daily Steps",
            val: summary.averageDailySteps.toLocaleString(),
            unit: "steps/day",
            pct: daily.target > 0 ? (summary.averageDailySteps / daily.target) * 100 : 0,
            left: `${summary.daysLogged} day(s) logged`,
            right: `${summary.goalDaysHit} goal hit`
          },
          {
            label: "Total Challenge Steps",
            val: summary.totalChallengeSteps.toLocaleString(),
            unit: "steps",
            pct: 100,
            left: `${summary.totalDistanceKm} km est. total`,
            right: "All-time"
          },
          {
            label: "Weekly Steps",
            val: week.totalSteps.toLocaleString(),
            unit: "steps",
            pct: (week.totalSteps / (week.target * 7)) * 100,
            left: `Avg ${week.averageLoggedSteps.toLocaleString()} / logged day`,
            right: `${week.totalDistanceKm} km est.`
          }
        ];

        cards.forEach((c) => {
          const art = document.createElement("article");
          art.className = c.featured ? "stat-card stat-card-featured" : "stat-card";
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

          const track = document.createElement("div");
          track.className = "progress-track";
          const fill = document.createElement("div");
          fill.className = "progress-fill";
          fill.style.width = `${Math.min(100, Math.max(0, c.pct))}%`;
          track.appendChild(fill);

          const f = document.createElement("div");
          f.className = "stat-foot";
          const ls = document.createElement("span");
          ls.textContent = c.left;
          const rs = document.createElement("span");
          rs.className = "accent-text";
          rs.textContent = c.right;
          f.appendChild(ls);
          f.appendChild(rs);

          art.appendChild(h);
          art.appendChild(vr);
          art.appendChild(track);
          art.appendChild(f);
          statsGrid.appendChild(art);
        });
      }

      if (weeklyMetaEl) {
        weeklyMetaEl.textContent = `Week of ${week.weekStart} · ${week.totalSteps.toLocaleString()} total · Avg ${week.averageLoggedSteps.toLocaleString()}/day`;
      }
      renderChart(week);

      if (historyEl) {
        historyEl.innerHTML = "";
        if (history.length === 0) {
          const empty = document.createElement("li");
          empty.className = "food-empty";
          empty.textContent = "No manual step entries recorded yet.";
          historyEl.appendChild(empty);
        } else {
          history.forEach((h) => {
            const li = document.createElement("li");
            li.className = "food-row";

            const info = document.createElement("div");
            info.className = "food-row-main";
            const line = document.createElement("div");
            line.className = "food-name-line";
            const dt = document.createElement("span");
            dt.className = "food-name";
            dt.textContent = h.date;
            const badge = document.createElement("span");
            badge.className = h.goalReached ? "demo-tag" : "qty-pill";
            badge.textContent = h.goalReached ? "Goal Hit" : `${Math.round(h.percentage)}%`;
            line.appendChild(dt);
            line.appendChild(badge);
            const sub = document.createElement("div");
            sub.className = "food-macros";
            sub.textContent = `${h.distanceKm} km est.${h.notes ? ` · ${h.notes}` : ""}`;
            info.appendChild(line);
            info.appendChild(sub);

            const right = document.createElement("div");
            right.className = "food-row-right";
            const val = document.createElement("span");
            val.className = "food-kcal";
            val.textContent = `${h.steps.toLocaleString()} steps`;
            const actions = document.createElement("div");
            actions.className = "food-actions";
            const editBtn = document.createElement("button");
            editBtn.type = "button";
            editBtn.className = "btn btn-ghost btn-xs";
            editBtn.textContent = "Edit";
            editBtn.addEventListener("click", () => {
              selectedDate = h.date;
              render();
              if (stepsCountInput) stepsCountInput.focus();
            });
            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "btn btn-danger-ghost btn-xs";
            delBtn.textContent = "Delete";
            delBtn.addEventListener("click", () => {
              if (!window.confirm(`Delete step entry for ${h.date}?`)) return;
              deleteDailySteps(h.date);
              showToast(`Deleted steps for ${h.date}.`);
              render();
            });
            actions.appendChild(editBtn);
            actions.appendChild(delBtn);
            right.appendChild(val);
            right.appendChild(actions);

            li.appendChild(info);
            li.appendChild(right);
            historyEl.appendChild(li);
          });
        }
      }
    }

    if (dateInput) dateInput.addEventListener("change", () => { if (Schema.isValidDateKey(dateInput.value)) { selectedDate = dateInput.value; render(); } });
    if (prevBtn) prevBtn.addEventListener("click", () => { selectedDate = shiftDateKey(selectedDate, -1); render(); });
    if (nextBtn) nextBtn.addEventListener("click", () => { selectedDate = shiftDateKey(selectedDate, 1); render(); });
    if (todayBtn) todayBtn.addEventListener("click", () => { selectedDate = Schema.getDateKey(); render(); });

    if (stepForm) {
      stepForm.addEventListener("submit", (e) => {
        e.preventDefault();
        if (stepsEntryError) stepsEntryError.hidden = true;
        const res = setDailySteps(
          selectedDate,
          stepsCountInput ? stepsCountInput.value : "",
          stepsNotesInput ? stepsNotesInput.value : ""
        );
        if (!res.ok) {
          if (stepsEntryError) { stepsEntryError.textContent = res.error; stepsEntryError.hidden = false; }
          return;
        }
        showToast(`Saved ${res.data.steps.toLocaleString()} steps for ${selectedDate}.`);
        render();
      });
    }

    if (targetForm) {
      targetForm.addEventListener("submit", (e) => {
        e.preventDefault();
        if (targetError) targetError.hidden = true;
        const res = updateStepTarget(targetInput ? targetInput.value : "");
        if (!res.ok) {
          if (targetError) { targetError.textContent = (res.errors || [res.error]).join(" "); targetError.hidden = false; }
          return;
        }
        showToast(`Step target updated to ${res.data.steps.toLocaleString()} steps/day.`);
        render();
      });
    }

    DB.subscribe((ev) => {
      if (
        ev.type === "targets:updated" ||
        ev.type === "data:imported" ||
        ev.type === "backup:restored" ||
        ev.type === "data:reset"
      ) {
        render();
      }
    });

    render();
  }

  window.BeastSteps = {
    KM_PER_STEP,
    estimateDistanceKm,
    setDailySteps,
    deleteDailySteps,
    deleteStepRecordById,
    updateStepTarget,
    getDailyStats,
    getWeeklyStats,
    getHistory,
    getSummaryStats,
    initUI
  };
})(window);
