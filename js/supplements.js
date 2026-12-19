/**
 * BEAST MODE — Phase 5 Supplement Tracker Engine
 *
 * Tracking tool ONLY — does not recommend doses or medical treatments.
 *
 * Exposes window.BeastSupplements:
 *  - Custom supplement definitions (decoupled from historical intake logs)
 *  - Flexible schedules: daily, selected weekdays, custom dates
 *  - Complete / Undo intake with duplicate prevention
 *  - Missed scheduled intake detection (past dates strictly < today)
 *  - Historical intake view with full edit & delete control
 *  - Reactive UI controller for #view-supplements via BeastDB.subscribe()
 */

(function (window) {
  "use strict";

  const DB = window.BeastDB;
  const Schema = window.BeastSchema;

  if (!DB || !Schema) {
    throw new Error("BeastSupplements requires js/schema.js and js/data-store.js to load first.");
  }

  const WEEKDAY_LABELS = Object.freeze(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);

  const CATEGORY_LABELS = Object.freeze({
    protein: "Protein",
    creatine: "Creatine",
    vitamins: "Vitamins",
    minerals: "Minerals",
    hydration: "Hydration",
    pre_workout: "Pre-Workout",
    recovery: "Recovery",
    other: "Other"
  });

  function shiftDateKey(dateKey, deltaDays) {
    const valid = Schema.isValidDateKey(dateKey) ? dateKey : Schema.getDateKey();
    const [y, m, d] = valid.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + deltaDays);
    return Schema.getDateKey(dt);
  }

  function getWeekdayIndex(dateKey) {
    const [y, m, d] = dateKey.split("-").map(Number);
    return new Date(y, m - 1, d).getDay();
  }

  function formatScheduleLabel(schedule) {
    const s = Schema.normalizeSupplementSchedule(schedule);
    if (s.type === "daily") return "Every day";
    if (s.type === "weekdays") {
      return s.weekdays.map((d) => WEEKDAY_LABELS[d]).join(", ");
    }
    return `${s.customDates.length} custom date${s.customDates.length === 1 ? "" : "s"}`;
  }

  function isScheduledOnDate(supplement, dateKey) {
    if (!supplement || !supplement.active) return false;
    if (!Schema.isValidDateKey(dateKey)) return false;
    const sched = Schema.normalizeSupplementSchedule(supplement.schedule);
    if (sched.type === "daily") return true;
    if (sched.type === "weekdays") {
      return sched.weekdays.includes(getWeekdayIndex(dateKey));
    }
    if (sched.type === "custom_dates") {
      return sched.customDates.includes(dateKey);
    }
    return false;
  }

  // --------------------------------------------------------------------------
  // Supplement Definitions CRUD (Decoupled From Historical Intake Logs)
  // --------------------------------------------------------------------------

  function listSupplements(options) {
    const opts = options || {};
    return DB.listSupplements()
      .filter((s) => (opts.activeOnly ? s.active : true))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  function createSupplement(input) {
    return DB.createSupplement({
      name: input.name,
      category: input.category || "other",
      servingDescription: input.servingDescription || "",
      schedule: input.schedule || { type: "daily", weekdays: [], customDates: [] },
      active: input.active !== undefined ? Boolean(input.active) : true,
      notes: input.notes || "",
      createdDate: input.createdDate && Schema.isValidDateKey(input.createdDate) ? input.createdDate : Schema.getDateKey()
    });
  }

  function updateSupplement(id, patch) {
    // Editing a supplement definition NEVER rewrites historical supplementRecords.
    return DB.updateSupplement(id, patch);
  }

  function deleteSupplement(id) {
    // Deleting a definition leaves historical intake records intact.
    return DB.deleteSupplement(id);
  }

  // --------------------------------------------------------------------------
  // Intake Records API (Duplicate-Safe Complete / Undo / History)
  // --------------------------------------------------------------------------

  function findIntakeRecord(supplementId, dateKey) {
    if (!supplementId || !Schema.isValidDateKey(dateKey)) return null;
    return DB.getSupplementsByDate(dateKey).find((r) => r.supplementId === supplementId) || null;
  }

  function completeIntake(supplementId, dateInput, notes) {
    const dateKey = dateInput && Schema.isValidDateKey(dateInput) ? dateInput : Schema.getDateKey();
    const supp = DB.getRecordById("supplements", supplementId);
    if (!supp) {
      return { ok: false, data: null, error: "Supplement not found." };
    }

    const existing = findIntakeRecord(supplementId, dateKey);
    if (existing) {
      if (existing.taken) {
        return { ok: false, data: existing, error: "Intake for this supplement and date is already completed." };
      }
      return DB.updateSupplementRecord(existing.id, {
        taken: true,
        completedAt: Schema.nowIso(),
        notes: notes !== undefined ? notes : existing.notes
      });
    }

    // Create independent snapshot intake record (name/category/serving copied at log time)
    return DB.createSupplementRecord(dateKey, {
      supplementId: supp.id,
      name: supp.name,
      category: supp.category,
      servingDescription: supp.servingDescription || "",
      dosage: supp.servingDescription || "",
      timing: "anytime",
      taken: true,
      completedAt: Schema.nowIso(),
      notes: notes || ""
    });
  }

  function undoIntake(supplementIdOrRecordId, dateInput) {
    // Accept either a direct intake record ID or (supplementId, dateKey)
    const direct = DB.getRecordById("supplementRecords", supplementIdOrRecordId);
    const target = direct || findIntakeRecord(supplementIdOrRecordId, dateInput || Schema.getDateKey());
    if (!target) {
      return { ok: false, data: null, error: "Intake record not found." };
    }
    return DB.updateSupplementRecord(target.id, {
      taken: false,
      completedAt: null
    });
  }

  function updateIntakeRecord(recordId, patch) {
    return DB.updateSupplementRecord(recordId, patch);
  }

  function deleteIntakeRecord(recordId) {
    return DB.deleteSupplementRecord(recordId);
  }

  function getDailyChecklist(dateInput) {
    const today = Schema.getDateKey();
    const dateKey = dateInput && Schema.isValidDateKey(dateInput) ? dateInput : today;
    const isPast = dateKey < today;

    const definitions = listSupplements({ activeOnly: true });
    const logs = DB.getSupplementsByDate(dateKey);
    const matchedLogIds = new Set();

    const items = [];

    definitions.forEach((supp) => {
      const log = logs.find((l) => l.supplementId === supp.id) || null;
      const scheduled = isScheduledOnDate(supp, dateKey);
      if (!scheduled && !log) return;

      if (log) matchedLogIds.add(log.id);
      const taken = Boolean(log && log.taken);
      const status = taken ? "completed" : (isPast && scheduled ? "missed" : "pending");

      items.push({
        supplementId: supp.id,
        recordId: log ? log.id : null,
        name: log ? log.name : supp.name,
        category: log ? log.category : supp.category,
        servingDescription: log ? (log.servingDescription || "") : (supp.servingDescription || ""),
        scheduleLabel: formatScheduleLabel(supp.schedule),
        scheduled,
        taken,
        status,
        notes: log ? (log.notes || "") : (supp.notes || "")
      });
    });

    // Include historical snapshot records whose definition was later deactivated or deleted
    logs.forEach((log) => {
      if (matchedLogIds.has(log.id)) return;
      items.push({
        supplementId: log.supplementId || null,
        recordId: log.id,
        name: log.name,
        category: log.category || "other",
        servingDescription: log.servingDescription || log.dosage || "",
        scheduleLabel: "Historical log",
        scheduled: false,
        taken: Boolean(log.taken),
        status: log.taken ? "completed" : "pending",
        notes: log.notes || ""
      });
    });

    const scheduledCount = items.filter((i) => i.scheduled).length;
    const completedScheduledCount = items.filter((i) => i.scheduled && i.taken).length;
    const totalCompletedCount = items.filter((i) => i.taken).length;
    const missedCount = items.filter((i) => i.status === "missed").length;
    const percentage = scheduledCount > 0 ? Math.round((completedScheduledCount / scheduledCount) * 1000) / 10 : 0;

    return {
      date: dateKey,
      items,
      scheduledCount,
      completedScheduledCount,
      totalCompletedCount,
      missedCount,
      percentage
    };
  }

  function getMissedScheduledIntakes(daysBack) {
    const count = Math.max(1, Math.min(60, Number(daysBack) || 14));
    const today = Schema.getDateKey();
    const defs = listSupplements({ activeOnly: true });
    const missed = [];

    for (let offset = 1; offset <= count; offset += 1) {
      const dateKey = shiftDateKey(today, -offset);
      const logs = DB.getSupplementsByDate(dateKey);

      defs.forEach((supp) => {
        if (supp.createdDate && dateKey < supp.createdDate) return;
        if (!isScheduledOnDate(supp, dateKey)) return;
        const done = logs.some((l) => l.supplementId === supp.id && l.taken);
        if (!done) {
          missed.push({
            date: dateKey,
            supplementId: supp.id,
            name: supp.name,
            category: supp.category,
            servingDescription: supp.servingDescription || ""
          });
        }
      });
    }

    return missed;
  }

  function getIntakeHistory() {
    return DB.getAllRecords("supplementRecords").sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      return String(b.createdAt).localeCompare(String(a.createdAt));
    });
  }

  // --------------------------------------------------------------------------
  // UI Controller for #view-supplements
  // --------------------------------------------------------------------------

  let uiInitialized = false;

  function initUI() {
    if (uiInitialized) return;
    const section = document.getElementById("view-supplements");
    if (!section) return;
    uiInitialized = true;

    let activeTab = "checklist";
    let selectedDate = Schema.getDateKey();
    let editingSuppId = null;
    let toastTimer = null;

    const toastEl = document.getElementById("suppToast");
    const tabBtns = Array.from(section.querySelectorAll("[data-supp-tab]"));
    const tabPanels = Array.from(section.querySelectorAll("[data-supp-panel]"));
    const dateInput = document.getElementById("suppDateInput");
    const prevBtn = document.getElementById("suppPrevDayBtn");
    const nextBtn = document.getElementById("suppNextDayBtn");
    const todayBtn = document.getElementById("suppTodayBtn");
    const statsGrid = document.getElementById("suppStatsGrid");
    const checklistEl = document.getElementById("suppChecklist");
    const defsListEl = document.getElementById("suppDefsList");
    const missedListEl = document.getElementById("suppMissedList");
    const historyListEl = document.getElementById("suppHistoryList");
    const openAddBtn = document.getElementById("openAddSuppBtn");

    // Modal
    const modal = document.getElementById("suppModal");
    const modalTitle = document.getElementById("suppModalTitle");
    const form = document.getElementById("suppForm");
    const nameInput = document.getElementById("suppNameInput");
    const categorySelect = document.getElementById("suppCategorySelect");
    const servingInput = document.getElementById("suppServingInput");
    const activeCheck = document.getElementById("suppActiveCheck");
    const scheduleTypeSelect = document.getElementById("suppScheduleType");
    const weekdayGroup = document.getElementById("suppWeekdayGroup");
    const customDatesGroup = document.getElementById("suppCustomDatesGroup");
    const customDatesInput = document.getElementById("suppCustomDatesInput");
    const notesInput = document.getElementById("suppNotesInput");
    const formErrors = document.getElementById("suppFormErrors");
    const weekdayChecks = Array.from(document.querySelectorAll("[data-supp-weekday]"));

    function showToast(msg, isError) {
      if (!toastEl) return;
      toastEl.textContent = msg;
      toastEl.classList.toggle("is-error", Boolean(isError));
      toastEl.hidden = false;
      if (toastTimer) window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(() => { toastEl.hidden = true; }, 3800);
    }

    function openModal(supp) {
      editingSuppId = supp ? supp.id : null;
      if (formErrors) { formErrors.textContent = ""; formErrors.hidden = true; }
      if (modalTitle) modalTitle.textContent = supp ? "Edit Supplement" : "Add Supplement";
      if (nameInput) nameInput.value = supp ? supp.name : "";
      if (categorySelect) categorySelect.value = supp ? supp.category : "protein";
      if (servingInput) servingInput.value = supp ? (supp.servingDescription || "") : "";
      if (activeCheck) activeCheck.checked = supp ? Boolean(supp.active) : true;
      const sched = supp ? Schema.normalizeSupplementSchedule(supp.schedule) : { type: "daily", weekdays: [1, 3, 5], customDates: [] };
      if (scheduleTypeSelect) scheduleTypeSelect.value = sched.type;
      weekdayChecks.forEach((chk) => {
        chk.checked = sched.weekdays.includes(Number(chk.dataset.suppWeekday));
      });
      if (customDatesInput) customDatesInput.value = sched.customDates.join(", ");
      if (notesInput) notesInput.value = supp ? (supp.notes || "") : "";
      syncScheduleFields();
      if (modal) {
        modal.hidden = false;
        modal.classList.add("is-open");
        document.body.style.overflow = "hidden";
        if (nameInput) window.requestAnimationFrame(() => nameInput.focus());
      }
    }

    function closeModal() {
      if (!modal) return;
      modal.classList.remove("is-open");
      modal.hidden = true;
      document.body.style.overflow = "";
    }

    function syncScheduleFields() {
      const t = scheduleTypeSelect ? scheduleTypeSelect.value : "daily";
      if (weekdayGroup) weekdayGroup.hidden = t !== "weekdays";
      if (customDatesGroup) customDatesGroup.hidden = t !== "custom_dates";
    }

    function switchTab(tabId) {
      activeTab = tabId;
      tabBtns.forEach((btn) => {
        const match = btn.dataset.suppTab === tabId;
        btn.classList.toggle("is-active", match);
        btn.setAttribute("aria-selected", String(match));
      });
      tabPanels.forEach((p) => { p.hidden = p.dataset.suppPanel !== tabId; });
      render();
    }

    function render() {
      if (dateInput) dateInput.value = selectedDate;
      const cl = getDailyChecklist(selectedDate);
      const allDefs = listSupplements();
      const missed = getMissedScheduledIntakes(14);
      const history = getIntakeHistory();

      if (statsGrid) {
        statsGrid.innerHTML = "";
        [
          { label: "Scheduled Today", val: `${cl.completedScheduledCount} / ${cl.scheduledCount}`, unit: "done", foot: `${cl.percentage}% adherence` },
          { label: "Active Supplements", val: String(allDefs.filter((s) => s.active).length), unit: "items", foot: `${allDefs.length} total defined` },
          { label: "Missed (14 Days)", val: String(missed.length), unit: "entries", foot: missed.length > 0 ? "Review in History" : "All caught up" }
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

      // Checklist
      if (checklistEl) {
        checklistEl.innerHTML = "";
        if (cl.items.length === 0) {
          const empty = document.createElement("li");
          empty.className = "food-empty";
          empty.textContent = "No supplements scheduled for this date. Add a custom supplement to begin tracking.";
          checklistEl.appendChild(empty);
        } else {
          cl.items.forEach((item) => {
            const li = document.createElement("li");
            li.className = "food-row";

            const info = document.createElement("div");
            info.className = "food-row-main";
            const line = document.createElement("div");
            line.className = "food-name-line";
            const nm = document.createElement("span");
            nm.className = "food-name";
            nm.textContent = item.name;
            const cat = document.createElement("span");
            cat.className = "qty-pill";
            cat.textContent = CATEGORY_LABELS[item.category] || item.category;
            const st = document.createElement("span");
            st.className = item.status === "completed" ? "demo-tag" : (item.status === "missed" ? "nut-badge is-over" : "qty-pill");
            st.textContent = item.status === "completed" ? "Completed" : (item.status === "missed" ? "Missed" : "Pending");
            line.appendChild(nm);
            line.appendChild(cat);
            line.appendChild(st);

            const sub = document.createElement("div");
            sub.className = "food-macros";
            sub.textContent = `${item.servingDescription ? `${item.servingDescription} · ` : ""}${item.scheduleLabel}${item.notes ? ` · ${item.notes}` : ""}`;
            info.appendChild(line);
            info.appendChild(sub);

            const actions = document.createElement("div");
            actions.className = "food-actions";
            if (item.taken) {
              const undoBtn = document.createElement("button");
              undoBtn.type = "button";
              undoBtn.className = "btn btn-ghost btn-xs";
              undoBtn.textContent = "Undo";
              undoBtn.addEventListener("click", () => {
                const res = undoIntake(item.recordId || item.supplementId, selectedDate);
                if (res.ok) showToast(`Undid intake for "${item.name}".`);
                else showToast(res.error, true);
                render();
              });
              actions.appendChild(undoBtn);
            } else if (item.supplementId) {
              const doneBtn = document.createElement("button");
              doneBtn.type = "button";
              doneBtn.className = "btn btn-primary btn-xs";
              doneBtn.textContent = "Mark Taken";
              doneBtn.addEventListener("click", () => {
                const res = completeIntake(item.supplementId, selectedDate);
                if (res.ok) showToast(`Logged "${item.name}".`);
                else showToast(res.error, true);
                render();
              });
              actions.appendChild(doneBtn);
            }

            li.appendChild(info);
            li.appendChild(actions);
            checklistEl.appendChild(li);
          });
        }
      }

      // Definitions
      if (defsListEl) {
        defsListEl.innerHTML = "";
        if (allDefs.length === 0) {
          const empty = document.createElement("li");
          empty.className = "food-empty";
          empty.textContent = "No custom supplements defined yet.";
          defsListEl.appendChild(empty);
        } else {
          allDefs.forEach((supp) => {
            const li = document.createElement("li");
            li.className = "food-row";
            const info = document.createElement("div");
            info.className = "food-row-main";
            const line = document.createElement("div");
            line.className = "food-name-line";
            const nm = document.createElement("span");
            nm.className = "food-name";
            nm.textContent = supp.name;
            const cat = document.createElement("span");
            cat.className = "qty-pill";
            cat.textContent = CATEGORY_LABELS[supp.category] || supp.category;
            const act = document.createElement("span");
            act.className = supp.active ? "demo-tag" : "qty-pill";
            act.textContent = supp.active ? "Active" : "Inactive";
            line.appendChild(nm);
            line.appendChild(cat);
            line.appendChild(act);

            const sub = document.createElement("div");
            sub.className = "food-macros";
            sub.textContent = `${formatScheduleLabel(supp.schedule)}${supp.servingDescription ? ` · ${supp.servingDescription}` : ""}${supp.notes ? ` · ${supp.notes}` : ""}`;
            info.appendChild(line);
            info.appendChild(sub);

            const actions = document.createElement("div");
            actions.className = "food-actions";
            const editBtn = document.createElement("button");
            editBtn.type = "button";
            editBtn.className = "btn btn-ghost btn-xs";
            editBtn.textContent = "Edit";
            editBtn.addEventListener("click", () => openModal(supp));

            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "btn btn-danger-ghost btn-xs";
            delBtn.textContent = "Delete";
            delBtn.addEventListener("click", () => {
              if (!window.confirm(`Delete supplement "${supp.name}"? Past intake history will remain intact.`)) return;
              deleteSupplement(supp.id);
              showToast(`Deleted "${supp.name}". Historical logs preserved.`);
              render();
            });
            actions.appendChild(editBtn);
            actions.appendChild(delBtn);

            li.appendChild(info);
            li.appendChild(actions);
            defsListEl.appendChild(li);
          });
        }
      }

      // Missed scheduled intakes
      if (missedListEl) {
        missedListEl.innerHTML = "";
        if (missed.length === 0) {
          const empty = document.createElement("li");
          empty.className = "food-empty";
          empty.textContent = "No missed scheduled intakes in the past 14 days.";
          missedListEl.appendChild(empty);
        } else {
          missed.slice(0, 20).forEach((m) => {
            const li = document.createElement("li");
            li.className = "food-row";
            const info = document.createElement("div");
            info.className = "food-row-main";
            const nm = document.createElement("span");
            nm.className = "food-name";
            nm.textContent = m.name;
            const sub = document.createElement("div");
            sub.className = "food-macros";
            sub.textContent = `${m.date} · Missed scheduled intake`;
            info.appendChild(nm);
            info.appendChild(sub);

            const markBtn = document.createElement("button");
            markBtn.type = "button";
            markBtn.className = "btn btn-ghost btn-xs";
            markBtn.textContent = "Log Now";
            markBtn.addEventListener("click", () => {
              completeIntake(m.supplementId, m.date);
              showToast(`Marked "${m.name}" completed for ${m.date}.`);
              render();
            });

            li.appendChild(info);
            li.appendChild(markBtn);
            missedListEl.appendChild(li);
          });
        }
      }

      // Intake History
      if (historyListEl) {
        historyListEl.innerHTML = "";
        if (history.length === 0) {
          const empty = document.createElement("li");
          empty.className = "food-empty";
          empty.textContent = "No historical intake records logged yet.";
          historyListEl.appendChild(empty);
        } else {
          history.slice(0, 40).forEach((r) => {
            const li = document.createElement("li");
            li.className = "food-row";
            const info = document.createElement("div");
            info.className = "food-row-main";
            const line = document.createElement("div");
            line.className = "food-name-line";
            const nm = document.createElement("span");
            nm.className = "food-name";
            nm.textContent = r.name;
            const badge = document.createElement("span");
            badge.className = r.taken ? "demo-tag" : "qty-pill";
            badge.textContent = r.taken ? "Completed" : "Undone";
            line.appendChild(nm);
            line.appendChild(badge);
            const sub = document.createElement("div");
            sub.className = "food-macros";
            sub.textContent = `${r.date}${r.servingDescription ? ` · ${r.servingDescription}` : ""}${r.notes ? ` · ${r.notes}` : ""}`;
            info.appendChild(line);
            info.appendChild(sub);

            const actions = document.createElement("div");
            actions.className = "food-actions";
            const toggleBtn = document.createElement("button");
            toggleBtn.type = "button";
            toggleBtn.className = "btn btn-ghost btn-xs";
            toggleBtn.textContent = r.taken ? "Undo" : "Mark Done";
            toggleBtn.addEventListener("click", () => {
              updateIntakeRecord(r.id, { taken: !r.taken, completedAt: !r.taken ? Schema.nowIso() : null });
              render();
            });
            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "btn btn-danger-ghost btn-xs";
            delBtn.textContent = "Delete";
            delBtn.addEventListener("click", () => {
              if (!window.confirm(`Delete historical intake record for "${r.name}" (${r.date})?`)) return;
              deleteIntakeRecord(r.id);
              showToast("Intake record deleted.");
              render();
            });
            actions.appendChild(toggleBtn);
            actions.appendChild(delBtn);

            li.appendChild(info);
            li.appendChild(actions);
            historyListEl.appendChild(li);
          });
        }
      }
    }

    // Bind events
    tabBtns.forEach((btn) => btn.addEventListener("click", () => switchTab(btn.dataset.suppTab)));
    if (dateInput) dateInput.addEventListener("change", () => { if (Schema.isValidDateKey(dateInput.value)) { selectedDate = dateInput.value; render(); } });
    if (prevBtn) prevBtn.addEventListener("click", () => { selectedDate = shiftDateKey(selectedDate, -1); render(); });
    if (nextBtn) nextBtn.addEventListener("click", () => { selectedDate = shiftDateKey(selectedDate, 1); render(); });
    if (todayBtn) todayBtn.addEventListener("click", () => { selectedDate = Schema.getDateKey(); render(); });
    if (openAddBtn) openAddBtn.addEventListener("click", () => openModal(null));
    if (scheduleTypeSelect) scheduleTypeSelect.addEventListener("change", syncScheduleFields);

    document.querySelectorAll("[data-close-supp-modal]").forEach((btn) => btn.addEventListener("click", closeModal));
    if (modal) modal.addEventListener("click", (e) => { if (e.target === modal) closeModal(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && modal && !modal.hidden) closeModal(); });

    if (form) {
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const type = scheduleTypeSelect ? scheduleTypeSelect.value : "daily";
        const weekdays = weekdayChecks.filter((c) => c.checked).map((c) => Number(c.dataset.suppWeekday));
        const customDates = customDatesInput
          ? customDatesInput.value.split(",").map((s) => s.trim()).filter(Boolean)
          : [];

        const payload = {
          name: nameInput ? nameInput.value : "",
          category: categorySelect ? categorySelect.value : "other",
          servingDescription: servingInput ? servingInput.value : "",
          active: activeCheck ? activeCheck.checked : true,
          schedule: { type, weekdays, customDates },
          notes: notesInput ? notesInput.value : ""
        };

        const res = editingSuppId ? updateSupplement(editingSuppId, payload) : createSupplement(payload);
        if (!res.ok) {
          if (formErrors) { formErrors.textContent = (res.errors || [res.error]).join(" "); formErrors.hidden = false; }
          return;
        }
        closeModal();
        showToast(editingSuppId ? `Updated "${res.data.name}". Past logs unchanged.` : `Added "${res.data.name}".`);
        render();
      });
    }

    DB.subscribe((ev) => {
      if (ev.type === "data:imported" || ev.type === "backup:restored" || ev.type === "data:reset") {
        render();
      }
    });

    render();
  }

  window.BeastSupplements = {
    WEEKDAY_LABELS,
    CATEGORY_LABELS,
    isScheduledOnDate,
    formatScheduleLabel,
    listSupplements,
    createSupplement,
    updateSupplement,
    deleteSupplement,
    completeIntake,
    undoIntake,
    updateIntakeRecord,
    deleteIntakeRecord,
    getDailyChecklist,
    getMissedScheduledIntakes,
    getIntakeHistory,
    initUI
  };
})(window);
