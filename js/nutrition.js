/**
 * BEAST MODE — Phase 3 Complete Nutrition Engine
 *
 * Exposes window.BeastNutrition:
 *  - Decimal-safe nutrition calculations (per 100g & per serving)
 *  - Live daily totals & remaining targets derived strictly from foodEntries
 *  - Meal grouping (Breakfast, Lunch, Dinner, Snacks)
 *  - Full Food Entry CRUD + Duplicate as new entry
 *  - Decoupled Custom Food Library (save, search, edit, delete, log)
 *  - Historical date navigation & logging
 *  - Accessible UI mounting for #view-nutrition and modals
 *
 * Reuses window.BeastDB and window.BeastSchema exclusively.
 */

(function (window) {
  "use strict";

  const DB = window.BeastDB;
  const Schema = window.BeastSchema;

  if (!DB || !Schema) {
    throw new Error("BeastNutrition requires js/schema.js and js/data-store.js to load first.");
  }

  const MEAL_META = Object.freeze([
    { key: "breakfast", label: "Breakfast", hint: "First fuel of the day" },
    { key: "lunch", label: "Lunch", hint: "Midday energy & protein" },
    { key: "dinner", label: "Dinner", hint: "Evening recovery meal" },
    { key: "snacks", label: "Snacks", hint: "Pre/post-workout & extras" }
  ]);

  // --------------------------------------------------------------------------
  // Decimal-Safe Math & Formatting Helpers
  // --------------------------------------------------------------------------

  function toTenths(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.round(n * 10);
  }

  function fromTenths(tenths) {
    return tenths / 10;
  }

  function sumNutritionEntries(entries) {
    let calT = 0;
    let proT = 0;
    let carbT = 0;
    let fatT = 0;

    (entries || []).forEach((entry) => {
      const calc = computeEntryNutrition(entry);
      calT += toTenths(calc.calories);
      proT += toTenths(calc.protein);
      carbT += toTenths(calc.carbs);
      fatT += toTenths(calc.fats);
    });

    return {
      calories: fromTenths(calT),
      protein: fromTenths(proT),
      carbs: fromTenths(carbT),
      fats: fromTenths(fatT)
    };
  }

  function subtractScaled(target, consumed) {
    return fromTenths(toTenths(target) - toTenths(consumed));
  }

  function computePercentage(consumed, target) {
    const t = Number(target);
    const c = Number(consumed);
    if (!Number.isFinite(t) || t <= 0 || !Number.isFinite(c) || c <= 0) {
      return 0;
    }
    return Schema.roundDecimal((c / t) * 100, 1);
  }

  function computeEntryNutrition(entry) {
    if (!entry || typeof entry !== "object") {
      return { calories: 0, protein: 0, carbs: 0, fats: 0 };
    }
    const basis = entry.basis ? Schema.normalizeBasis(entry.basis) : "perServing";
    const quantity = Number(entry.quantity !== undefined ? entry.quantity : (entry.servings || 1));

    if (entry.unitCalories !== undefined) {
      return Schema.computeNutritionFromBasis(basis, quantity, {
        calories: entry.unitCalories,
        protein: entry.unitProtein,
        carbs: entry.unitCarbs,
        fats: entry.unitFats
      });
    }

    return {
      calories: Schema.roundDecimal(Number(entry.calories) || 0, 1),
      protein: Schema.roundDecimal(Number(entry.protein) || 0, 1),
      carbs: Schema.roundDecimal(Number(entry.carbs) || 0, 1),
      fats: Schema.roundDecimal(Number(entry.fats) || 0, 1)
    };
  }

  function calculatePreview(basis, quantity, unitNutrition) {
    return Schema.computeNutritionFromBasis(basis, quantity, unitNutrition);
  }

  function formatNumber(value, maxDecimals) {
    const n = Number(value);
    if (!Number.isFinite(n)) return "0";
    const rounded = Schema.roundDecimal(n, maxDecimals !== undefined ? maxDecimals : 1);
    return rounded.toLocaleString(undefined, {
      minimumFractionDigits: 0,
      maximumFractionDigits: maxDecimals !== undefined ? maxDecimals : 1
    });
  }

  function formatQuantityLabel(entry) {
    const qty = formatNumber(entry.quantity !== undefined ? entry.quantity : (entry.servings || 1), 2);
    if (entry.basis === "per100g") {
      return `${qty} g`;
    }
    const numQty = Number(entry.quantity !== undefined ? entry.quantity : (entry.servings || 1));
    return `${qty} ${numQty === 1 ? "serving" : "servings"}`;
  }

  function shiftDateKey(dateKey, deltaDays) {
    const valid = Schema.isValidDateKey(dateKey) ? dateKey : Schema.getDateKey();
    const [y, m, d] = valid.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + deltaDays);
    return Schema.getDateKey(dt);
  }

  function formatFriendlyDate(dateKey) {
    const today = Schema.getDateKey();
    if (dateKey === today) return "Today";
    if (dateKey === shiftDateKey(today, -1)) return "Yesterday";
    if (dateKey === shiftDateKey(today, 1)) return "Tomorrow";
    const [y, m, d] = dateKey.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
  }

  // --------------------------------------------------------------------------
  // Pure Domain API (Delegates Strictly to BeastDB)
  // --------------------------------------------------------------------------

  function getDailySummary(dateInput) {
    const date = Schema.isValidDateKey(dateInput) ? dateInput : Schema.getDateKey(dateInput);
    const targets = DB.getTargets();
    const entries = DB.getFoodEntriesByDate(date);

    const grouped = {
      breakfast: [],
      lunch: [],
      dinner: [],
      snacks: []
    };

    entries.forEach((entry) => {
      const mealKey = Schema.normalizeMealType(entry.mealType);
      grouped[mealKey].push({
        ...entry,
        mealType: mealKey,
        computed: computeEntryNutrition(entry)
      });
    });

    const mealGroups = MEAL_META.map((meta) => ({
      ...meta,
      entries: grouped[meta.key],
      totals: sumNutritionEntries(grouped[meta.key])
    }));

    // Always derived dynamically from individual food entries (never stale cached totals!)
    const totals = sumNutritionEntries(entries);
    const remaining = {
      calories: subtractScaled(targets.calories, totals.calories),
      protein: subtractScaled(targets.protein, totals.protein),
      carbs: subtractScaled(targets.carbs, totals.carbs),
      fats: subtractScaled(targets.fats, totals.fats)
    };
    const percentages = {
      calories: computePercentage(totals.calories, targets.calories),
      protein: computePercentage(totals.protein, targets.protein),
      carbs: computePercentage(totals.carbs, targets.carbs),
      fats: computePercentage(totals.fats, targets.fats)
    };

    return {
      date,
      targets: {
        calories: targets.calories,
        protein: targets.protein,
        carbs: targets.carbs,
        fats: targets.fats
      },
      totals,
      remaining,
      percentages,
      mealGroups,
      entryCount: entries.length
    };
  }

  function addFoodEntry(dateInput, input) {
    const date = dateInput || (input && input.date) || Schema.getDateKey();
    if (!Schema.isValidDateKey(date)) {
      return { ok: false, data: null, error: "Please select a valid date.", errors: ["Please select a valid date."] };
    }

    const basis = Schema.normalizeBasis(input && input.basis);
    const payload = {
      name: input.name,
      mealType: Schema.normalizeMealType(input.mealType),
      basis,
      quantity: input.quantity,
      unitCalories: input.unitCalories !== undefined ? input.unitCalories : input.calories,
      unitProtein: input.unitProtein !== undefined ? input.unitProtein : input.protein,
      unitCarbs: input.unitCarbs !== undefined ? input.unitCarbs : input.carbs,
      unitFats: input.unitFats !== undefined ? input.unitFats : input.fats,
      sourceFoodId: input.sourceFoodId || null,
      notes: input.notes || ""
    };

    const created = DB.createFoodEntry(date, payload);
    if (created.ok) {
      // Ensure day metadata record exists cleanly without storing stale calculated totals
      DB.ensureDailyNutritionRecord(date);
    }
    return created;
  }

  function updateFoodEntry(id, patch) {
    const safePatch = { ...(patch || {}) };
    if (safePatch.mealType !== undefined) {
      safePatch.mealType = Schema.normalizeMealType(safePatch.mealType);
    }
    if (safePatch.basis !== undefined) {
      safePatch.basis = Schema.normalizeBasis(safePatch.basis);
    }
    if (safePatch.calories !== undefined && safePatch.unitCalories === undefined) {
      safePatch.unitCalories = safePatch.calories;
      delete safePatch.calories;
    }
    if (safePatch.protein !== undefined && safePatch.unitProtein === undefined) {
      safePatch.unitProtein = safePatch.protein;
      delete safePatch.protein;
    }
    if (safePatch.carbs !== undefined && safePatch.unitCarbs === undefined) {
      safePatch.unitCarbs = safePatch.carbs;
      delete safePatch.carbs;
    }
    if (safePatch.fats !== undefined && safePatch.unitFats === undefined) {
      safePatch.unitFats = safePatch.fats;
      delete safePatch.fats;
    }
    return DB.updateFoodEntry(id, safePatch);
  }

  function deleteFoodEntry(id) {
    return DB.deleteFoodEntry(id);
  }

  function duplicateFoodEntry(id, targetDate) {
    const existing = DB.getRecordById("foodEntries", id);
    if (!existing) {
      return { ok: false, data: null, error: "Food entry not found." };
    }
    const date = Schema.isValidDateKey(targetDate) ? targetDate : existing.date;
    return addFoodEntry(date, {
      name: existing.name,
      mealType: existing.mealType,
      basis: existing.basis,
      quantity: existing.quantity,
      unitCalories: existing.unitCalories,
      unitProtein: existing.unitProtein,
      unitCarbs: existing.unitCarbs,
      unitFats: existing.unitFats,
      sourceFoodId: existing.sourceFoodId || null,
      notes: existing.notes || ""
    });
  }

  // Custom Food Library (Completely Separate From Historical foodEntries)
  function getCustomFoods(query) {
    const all = DB.listCustomFoods().sort((a, b) => a.name.localeCompare(b.name));
    const q = typeof query === "string" ? query.trim().toLowerCase() : "";
    if (!q) return all;
    return all.filter((food) => {
      return (
        food.name.toLowerCase().includes(q) ||
        (food.notes && food.notes.toLowerCase().includes(q)) ||
        (food.defaultMealType && food.defaultMealType.toLowerCase().includes(q))
      );
    });
  }

  function saveCustomFood(input) {
    const payload = {
      name: input.name,
      defaultMealType: Schema.normalizeMealType(input.defaultMealType || input.mealType),
      basis: Schema.normalizeBasis(input.basis),
      defaultQuantity: input.defaultQuantity !== undefined ? input.defaultQuantity : input.quantity,
      calories: input.calories !== undefined ? input.calories : input.unitCalories,
      protein: input.protein !== undefined ? input.protein : input.unitProtein,
      carbs: input.carbs !== undefined ? input.carbs : input.unitCarbs,
      fats: input.fats !== undefined ? input.fats : input.unitFats,
      notes: input.notes || ""
    };
    return DB.createCustomFood(payload);
  }

  function updateCustomFood(id, patch) {
    return DB.updateCustomFood(id, patch);
  }

  function deleteCustomFood(id) {
    return DB.deleteCustomFood(id);
  }

  function logCustomFood(customFoodId, dateInput, mealType, quantity) {
    const saved = DB.getRecordById("customFoods", customFoodId);
    if (!saved) {
      return { ok: false, data: null, error: "Saved food not found." };
    }
    // Creates an independent snapshot entry so editing/deleting saved foods never alters history
    return addFoodEntry(dateInput || Schema.getDateKey(), {
      name: saved.name,
      mealType: mealType || saved.defaultMealType,
      basis: saved.basis,
      quantity: quantity !== undefined && quantity !== null ? quantity : saved.defaultQuantity,
      unitCalories: saved.calories,
      unitProtein: saved.protein,
      unitCarbs: saved.carbs,
      unitFats: saved.fats,
      sourceFoodId: saved.id,
      notes: saved.notes || ""
    });
  }

  function getHistoryDates() {
    return DB.getDatesWithRecords("foodEntries").slice().reverse();
  }

  // --------------------------------------------------------------------------
  // UI Controller for #view-nutrition
  // --------------------------------------------------------------------------

  let uiInitialized = false;

  function initUI() {
    if (uiInitialized) return;
    const section = document.getElementById("view-nutrition");
    if (!section) return;
    uiInitialized = true;

    let selectedDate = Schema.getDateKey();
    let editingEntryId = null;
    let editingCustomFoodId = null;
    let lastFocusTrigger = null;
    let toastTimer = null;

    // Elements
    const dateInput = document.getElementById("nutritionDateInput");
    const prevDayBtn = document.getElementById("nutritionPrevDayBtn");
    const nextDayBtn = document.getElementById("nutritionNextDayBtn");
    const todayBtn = document.getElementById("nutritionTodayBtn");
    const dateLabel = document.getElementById("nutritionDateLabel");
    const historySelect = document.getElementById("nutritionHistorySelect");
    const openAddFoodBtn = document.getElementById("openAddFoodBtn");
    const macroGrid = document.getElementById("nutritionMacroGrid");
    const mealsContainer = document.getElementById("nutritionMealsContainer");
    const librarySearchInput = document.getElementById("librarySearchInput");
    const openCustomFoodBtn = document.getElementById("openCustomFoodBtn");
    const libraryList = document.getElementById("customFoodLibraryList");
    const statusBanner = document.getElementById("nutritionToast");

    // Food Modal
    const foodModal = document.getElementById("foodModal");
    const foodModalTitle = document.getElementById("foodModalTitle");
    const foodForm = document.getElementById("foodForm");
    const foodNameInput = document.getElementById("foodNameInput");
    const foodMealSelect = document.getElementById("foodMealSelect");
    const foodDateInput = document.getElementById("foodDateInput");
    const foodBasisSelect = document.getElementById("foodBasisSelect");
    const foodQuantityLabel = document.getElementById("foodQuantityLabel");
    const foodQuantityInput = document.getElementById("foodQuantityInput");
    const foodQuantityUnit = document.getElementById("foodQuantityUnit");
    const foodCaloriesInput = document.getElementById("foodCaloriesInput");
    const foodProteinInput = document.getElementById("foodProteinInput");
    const foodCarbsInput = document.getElementById("foodCarbsInput");
    const foodFatsInput = document.getElementById("foodFatsInput");
    const foodBasisHint = document.getElementById("foodBasisHint");
    const foodSaveToLibraryRow = document.getElementById("foodSaveToLibraryRow");
    const foodSaveToLibraryCheck = document.getElementById("foodSaveToLibraryCheck");
    const foodPreviewCalories = document.getElementById("foodPreviewCalories");
    const foodPreviewProtein = document.getElementById("foodPreviewProtein");
    const foodPreviewCarbs = document.getElementById("foodPreviewCarbs");
    const foodPreviewFats = document.getElementById("foodPreviewFats");
    const foodFormErrors = document.getElementById("foodFormErrors");
    const foodSubmitBtn = document.getElementById("foodSubmitBtn");

    // Custom Food Modal
    const customFoodModal = document.getElementById("customFoodModal");
    const customFoodModalTitle = document.getElementById("customFoodModalTitle");
    const customFoodForm = document.getElementById("customFoodForm");
    const cfNameInput = document.getElementById("cfNameInput");
    const cfMealSelect = document.getElementById("cfMealSelect");
    const cfBasisSelect = document.getElementById("cfBasisSelect");
    const cfQuantityInput = document.getElementById("cfQuantityInput");
    const cfQuantityUnit = document.getElementById("cfQuantityUnit");
    const cfBasisHint = document.getElementById("cfBasisHint");
    const cfCaloriesInput = document.getElementById("cfCaloriesInput");
    const cfProteinInput = document.getElementById("cfProteinInput");
    const cfCarbsInput = document.getElementById("cfCarbsInput");
    const cfFatsInput = document.getElementById("cfFatsInput");
    const cfNotesInput = document.getElementById("cfNotesInput");
    const cfFormErrors = document.getElementById("cfFormErrors");
    const cfSubmitBtn = document.getElementById("cfSubmitBtn");

    function showToast(message, isError) {
      if (!statusBanner) return;
      statusBanner.textContent = message;
      statusBanner.classList.toggle("is-error", Boolean(isError));
      statusBanner.hidden = false;
      if (toastTimer) window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(() => {
        statusBanner.hidden = true;
      }, 3600);
    }

    function openModal(modal, focusEl) {
      if (!modal) return;
      lastFocusTrigger = document.activeElement;
      modal.hidden = false;
      modal.classList.add("is-open");
      document.body.style.overflow = "hidden";
      if (focusEl) {
        window.requestAnimationFrame(() => focusEl.focus());
      }
    }

    function closeModal(modal) {
      if (!modal) return;
      modal.classList.remove("is-open");
      modal.hidden = true;
      document.body.style.overflow = "";
      if (lastFocusTrigger && typeof lastFocusTrigger.focus === "function") {
        lastFocusTrigger.focus();
      }
    }

    function updateBasisUI(basis, labelEl, unitEl, hintEl, qtyInputEl) {
      const is100g = basis === "per100g";
      if (labelEl) labelEl.textContent = is100g ? "Quantity (grams)" : "Number of servings";
      if (unitEl) unitEl.textContent = is100g ? "g" : "srv";
      if (hintEl) hintEl.textContent = is100g ? "Nutrition values below are per 100g" : "Nutrition values below are per 1 serving";
      if (qtyInputEl) {
        qtyInputEl.step = is100g ? "1" : "0.25";
        qtyInputEl.min = is100g ? "0.1" : "0.01";
        qtyInputEl.max = is100g ? "10000" : "100";
      }
    }

    function updateFoodLivePreview() {
      const preview = calculatePreview(
        foodBasisSelect ? foodBasisSelect.value : "per100g",
        foodQuantityInput ? foodQuantityInput.value : 0,
        {
          calories: foodCaloriesInput ? foodCaloriesInput.value : 0,
          protein: foodProteinInput ? foodProteinInput.value : 0,
          carbs: foodCarbsInput ? foodCarbsInput.value : 0,
          fats: foodFatsInput ? foodFatsInput.value : 0
        }
      );
      if (foodPreviewCalories) foodPreviewCalories.textContent = `${formatNumber(preview.calories, 1)} kcal`;
      if (foodPreviewProtein) foodPreviewProtein.textContent = `${formatNumber(preview.protein, 1)} g`;
      if (foodPreviewCarbs) foodPreviewCarbs.textContent = `${formatNumber(preview.carbs, 1)} g`;
      if (foodPreviewFats) foodPreviewFats.textContent = `${formatNumber(preview.fats, 1)} g`;
    }

    function openAddFoodModal(preset) {
      const opts = preset || {};
      editingEntryId = opts.entryId || null;
      if (foodFormErrors) {
        foodFormErrors.textContent = "";
        foodFormErrors.hidden = true;
      }

      if (editingEntryId) {
        const existing = DB.getRecordById("foodEntries", editingEntryId);
        if (!existing) return;
        if (foodModalTitle) foodModalTitle.textContent = "Edit Food Entry";
        if (foodSubmitBtn) foodSubmitBtn.textContent = "Save Changes";
        if (foodSaveToLibraryRow) foodSaveToLibraryRow.hidden = true;
        if (foodNameInput) foodNameInput.value = existing.name;
        if (foodMealSelect) foodMealSelect.value = Schema.normalizeMealType(existing.mealType);
        if (foodDateInput) foodDateInput.value = existing.date;
        if (foodBasisSelect) foodBasisSelect.value = existing.basis || "perServing";
        if (foodQuantityInput) foodQuantityInput.value = existing.quantity;
        if (foodCaloriesInput) foodCaloriesInput.value = existing.unitCalories;
        if (foodProteinInput) foodProteinInput.value = existing.unitProtein;
        if (foodCarbsInput) foodCarbsInput.value = existing.unitCarbs;
        if (foodFatsInput) foodFatsInput.value = existing.unitFats;
      } else {
        if (foodModalTitle) foodModalTitle.textContent = opts.title || "Add Food Entry";
        if (foodSubmitBtn) foodSubmitBtn.textContent = "Log Food";
        if (foodSaveToLibraryRow) foodSaveToLibraryRow.hidden = Boolean(opts.fromLibrary);
        if (foodSaveToLibraryCheck) foodSaveToLibraryCheck.checked = false;
        if (foodNameInput) foodNameInput.value = opts.name || "";
        if (foodMealSelect) foodMealSelect.value = Schema.normalizeMealType(opts.mealType || "breakfast");
        if (foodDateInput) foodDateInput.value = opts.date || selectedDate;
        const basis = opts.basis ? Schema.normalizeBasis(opts.basis) : "per100g";
        if (foodBasisSelect) foodBasisSelect.value = basis;
        if (foodQuantityInput) foodQuantityInput.value = opts.quantity !== undefined ? opts.quantity : (basis === "per100g" ? 100 : 1);
        if (foodCaloriesInput) foodCaloriesInput.value = opts.calories !== undefined ? opts.calories : "";
        if (foodProteinInput) foodProteinInput.value = opts.protein !== undefined ? opts.protein : "";
        if (foodCarbsInput) foodCarbsInput.value = opts.carbs !== undefined ? opts.carbs : "";
        if (foodFatsInput) foodFatsInput.value = opts.fats !== undefined ? opts.fats : "";
      }

      foodForm.dataset.sourceFoodId = opts.sourceFoodId || "";
      updateBasisUI(
        foodBasisSelect ? foodBasisSelect.value : "per100g",
        foodQuantityLabel,
        foodQuantityUnit,
        foodBasisHint,
        foodQuantityInput
      );
      updateFoodLivePreview();
      openModal(foodModal, foodNameInput);
    }

    function openCustomFoodModal(customFood) {
      editingCustomFoodId = customFood ? customFood.id : null;
      if (cfFormErrors) {
        cfFormErrors.textContent = "";
        cfFormErrors.hidden = true;
      }

      if (customFood) {
        if (customFoodModalTitle) customFoodModalTitle.textContent = "Edit Saved Food";
        if (cfSubmitBtn) cfSubmitBtn.textContent = "Save Food Changes";
        if (cfNameInput) cfNameInput.value = customFood.name;
        if (cfMealSelect) cfMealSelect.value = Schema.normalizeMealType(customFood.defaultMealType);
        if (cfBasisSelect) cfBasisSelect.value = customFood.basis;
        if (cfQuantityInput) cfQuantityInput.value = customFood.defaultQuantity;
        if (cfCaloriesInput) cfCaloriesInput.value = customFood.calories;
        if (cfProteinInput) cfProteinInput.value = customFood.protein;
        if (cfCarbsInput) cfCarbsInput.value = customFood.carbs;
        if (cfFatsInput) cfFatsInput.value = customFood.fats;
        if (cfNotesInput) cfNotesInput.value = customFood.notes || "";
      } else {
        if (customFoodModalTitle) customFoodModalTitle.textContent = "Save Custom Food";
        if (cfSubmitBtn) cfSubmitBtn.textContent = "Save to Library";
        if (cfNameInput) cfNameInput.value = "";
        if (cfMealSelect) cfMealSelect.value = "breakfast";
        if (cfBasisSelect) cfBasisSelect.value = "per100g";
        if (cfQuantityInput) cfQuantityInput.value = 100;
        if (cfCaloriesInput) cfCaloriesInput.value = "";
        if (cfProteinInput) cfProteinInput.value = "";
        if (cfCarbsInput) cfCarbsInput.value = "";
        if (cfFatsInput) cfFatsInput.value = "";
        if (cfNotesInput) cfNotesInput.value = "";
      }

      updateBasisUI(
        cfBasisSelect ? cfBasisSelect.value : "per100g",
        null,
        cfQuantityUnit,
        cfBasisHint,
        cfQuantityInput
      );
      openModal(customFoodModal, cfNameInput);
    }

    function renderMacroCards(summary) {
      if (!macroGrid) return;
      macroGrid.innerHTML = "";

      const specs = [
        { key: "calories", label: "Calories", unit: "kcal" },
        { key: "protein", label: "Protein", unit: "g" },
        { key: "carbs", label: "Carbohydrates", unit: "g" },
        { key: "fats", label: "Fats", unit: "g" }
      ];

      specs.forEach((spec) => {
        const consumed = summary.totals[spec.key];
        const target = summary.targets[spec.key];
        const remaining = summary.remaining[spec.key];
        const pct = summary.percentages[spec.key];
        const isOver = remaining < 0;

        const card = document.createElement("article");
        card.className = spec.key === "calories" ? "stat-card stat-card-featured" : "stat-card";

        const head = document.createElement("div");
        head.className = "stat-card-head";
        const lbl = document.createElement("span");
        lbl.className = "stat-label";
        lbl.textContent = spec.label;
        const badge = document.createElement("span");
        badge.className = isOver ? "nut-badge is-over" : "demo-tag";
        badge.textContent = isOver ? "Over" : `${formatNumber(pct, 0)}%`;
        head.appendChild(lbl);
        head.appendChild(badge);

        const valueRow = document.createElement("div");
        valueRow.className = "stat-value-row";
        const valEl = document.createElement("span");
        valEl.className = "stat-value";
        valEl.textContent = formatNumber(consumed, 1);
        const unitEl = document.createElement("span");
        unitEl.className = "stat-unit";
        unitEl.textContent = `/ ${formatNumber(target, 0)} ${spec.unit}`;
        valueRow.appendChild(valEl);
        valueRow.appendChild(unitEl);

        const track = document.createElement("div");
        track.className = "progress-track";
        track.setAttribute("role", "progressbar");
        track.setAttribute("aria-valuenow", String(Math.min(100, Math.round(pct))));
        track.setAttribute("aria-valuemin", "0");
        track.setAttribute("aria-valuemax", "100");
        track.setAttribute("aria-label", `${spec.label} progress`);

        const fill = document.createElement("div");
        fill.className = isOver ? "progress-fill progress-fill-over" : "progress-fill";
        fill.style.width = `${Math.min(100, pct)}%`;
        track.appendChild(fill);

        const foot = document.createElement("div");
        foot.className = "stat-foot";
        const leftSpan = document.createElement("span");
        leftSpan.textContent = isOver
          ? `${formatNumber(Math.abs(remaining), 1)} ${spec.unit} over target`
          : `${formatNumber(remaining, 1)} ${spec.unit} remaining`;
        if (isOver) leftSpan.className = "over-text";
        const rightSpan = document.createElement("span");
        rightSpan.textContent = `${formatNumber(pct, 1)}%`;
        rightSpan.className = isOver ? "over-text" : "accent-text";
        foot.appendChild(leftSpan);
        foot.appendChild(rightSpan);

        card.appendChild(head);
        card.appendChild(valueRow);
        card.appendChild(track);
        card.appendChild(foot);
        macroGrid.appendChild(card);
      });
    }

    function renderMealGroups(summary) {
      if (!mealsContainer) return;
      mealsContainer.innerHTML = "";

      summary.mealGroups.forEach((group) => {
        const panel = document.createElement("article");
        panel.className = "panel-card meal-card";
        panel.dataset.meal = group.key;

        const head = document.createElement("div");
        head.className = "meal-card-head";

        const titleWrap = document.createElement("div");
        const title = document.createElement("h3");
        title.className = "panel-title";
        title.textContent = group.label;
        const sub = document.createElement("p");
        sub.className = "panel-sub";
        sub.textContent = group.entries.length > 0
          ? `${formatNumber(group.totals.calories, 1)} kcal · P ${formatNumber(group.totals.protein, 1)}g · C ${formatNumber(group.totals.carbs, 1)}g · F ${formatNumber(group.totals.fats, 1)}g`
          : group.hint;
        titleWrap.appendChild(title);
        titleWrap.appendChild(sub);

        const quickAddBtn = document.createElement("button");
        quickAddBtn.type = "button";
        quickAddBtn.className = "btn btn-ghost btn-sm";
        quickAddBtn.textContent = `+ Add`;
        quickAddBtn.setAttribute("aria-label", `Add food to ${group.label}`);
        quickAddBtn.addEventListener("click", () => {
          openAddFoodModal({ mealType: group.key, date: selectedDate });
        });

        head.appendChild(titleWrap);
        head.appendChild(quickAddBtn);
        panel.appendChild(head);

        const list = document.createElement("ul");
        list.className = "food-list";

        if (group.entries.length === 0) {
          const empty = document.createElement("li");
          empty.className = "food-empty";
          empty.textContent = `No ${group.label.toLowerCase()} entries logged for this date.`;
          list.appendChild(empty);
        } else {
          group.entries.forEach((entry) => {
            const li = document.createElement("li");
            li.className = "food-row";

            const info = document.createElement("div");
            info.className = "food-row-main";

            const nameLine = document.createElement("div");
            nameLine.className = "food-name-line";
            const nameEl = document.createElement("span");
            nameEl.className = "food-name";
            nameEl.textContent = entry.name;
            const qtyBadge = document.createElement("span");
            qtyBadge.className = "qty-pill";
            qtyBadge.textContent = formatQuantityLabel(entry);
            nameLine.appendChild(nameEl);
            nameLine.appendChild(qtyBadge);

            const macroLine = document.createElement("div");
            macroLine.className = "food-macros";
            macroLine.textContent = `P ${formatNumber(entry.computed.protein, 1)}g · C ${formatNumber(entry.computed.carbs, 1)}g · F ${formatNumber(entry.computed.fats, 1)}g`;

            info.appendChild(nameLine);
            info.appendChild(macroLine);

            const right = document.createElement("div");
            right.className = "food-row-right";

            const kcal = document.createElement("span");
            kcal.className = "food-kcal";
            kcal.textContent = `${formatNumber(entry.computed.calories, 1)} kcal`;

            const actions = document.createElement("div");
            actions.className = "food-actions";

            const editBtn = document.createElement("button");
            editBtn.type = "button";
            editBtn.className = "btn btn-ghost btn-xs";
            editBtn.textContent = "Edit";
            editBtn.addEventListener("click", () => openAddFoodModal({ entryId: entry.id }));

            const dupBtn = document.createElement("button");
            dupBtn.type = "button";
            dupBtn.className = "btn btn-ghost btn-xs";
            dupBtn.textContent = "Duplicate";
            dupBtn.addEventListener("click", () => {
              const res = duplicateFoodEntry(entry.id, selectedDate);
              if (res.ok) {
                showToast(`Duplicated "${entry.name}".`);
                render();
              } else {
                showToast(res.error, true);
              }
            });

            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "btn btn-danger-ghost btn-xs";
            delBtn.textContent = "Delete";
            delBtn.addEventListener("click", () => {
              const res = deleteFoodEntry(entry.id);
              if (res.ok) {
                showToast(`Deleted "${entry.name}".`);
                render();
              } else {
                showToast(res.error, true);
              }
            });

            actions.appendChild(editBtn);
            actions.appendChild(dupBtn);
            actions.appendChild(delBtn);

            right.appendChild(kcal);
            right.appendChild(actions);

            li.appendChild(info);
            li.appendChild(right);
            list.appendChild(li);
          });
        }

        panel.appendChild(list);
        mealsContainer.appendChild(panel);
      });
    }

    function renderCustomFoodLibrary() {
      if (!libraryList) return;
      const query = librarySearchInput ? librarySearchInput.value : "";
      const foods = getCustomFoods(query);
      libraryList.innerHTML = "";

      if (foods.length === 0) {
        const empty = document.createElement("li");
        empty.className = "food-empty";
        empty.textContent = query.trim()
          ? "No saved foods match your search."
          : "No custom foods saved yet. Save frequently eaten foods for quick reuse.";
        libraryList.appendChild(empty);
        return;
      }

      foods.forEach((food) => {
        const li = document.createElement("li");
        li.className = "library-row";

        const info = document.createElement("div");
        info.className = "food-row-main";

        const nameLine = document.createElement("div");
        nameLine.className = "food-name-line";
        const nameEl = document.createElement("span");
        nameEl.className = "food-name";
        nameEl.textContent = food.name;
        const basisTag = document.createElement("span");
        basisTag.className = "qty-pill";
        basisTag.textContent = food.basis === "per100g" ? "per 100g" : "per serving";
        nameLine.appendChild(nameEl);
        nameLine.appendChild(basisTag);

        const macroLine = document.createElement("div");
        macroLine.className = "food-macros";
        macroLine.textContent = `${formatNumber(food.calories, 1)} kcal · P ${formatNumber(food.protein, 1)}g · C ${formatNumber(food.carbs, 1)}g · F ${formatNumber(food.fats, 1)}g`;

        info.appendChild(nameLine);
        info.appendChild(macroLine);

        const actions = document.createElement("div");
        actions.className = "food-actions";

        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "btn btn-primary btn-xs";
        addBtn.textContent = "Add to Meal";
        addBtn.addEventListener("click", () => {
          openAddFoodModal({
            title: `Log ${food.name}`,
            fromLibrary: true,
            sourceFoodId: food.id,
            name: food.name,
            mealType: food.defaultMealType,
            date: selectedDate,
            basis: food.basis,
            quantity: food.defaultQuantity,
            calories: food.calories,
            protein: food.protein,
            carbs: food.carbs,
            fats: food.fats
          });
        });

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "btn btn-ghost btn-xs";
        editBtn.textContent = "Edit";
        editBtn.addEventListener("click", () => openCustomFoodModal(food));

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn btn-danger-ghost btn-xs";
        delBtn.textContent = "Delete";
        delBtn.addEventListener("click", () => {
          const res = deleteCustomFood(food.id);
          if (res.ok) {
            showToast(`Removed "${food.name}" from saved foods. Past logs remain unchanged.`);
            renderCustomFoodLibrary();
          } else {
            showToast(res.error, true);
          }
        });

        actions.appendChild(addBtn);
        actions.appendChild(editBtn);
        actions.appendChild(delBtn);

        li.appendChild(info);
        li.appendChild(actions);
        libraryList.appendChild(li);
      });
    }

    function renderHistorySelect() {
      if (!historySelect) return;
      const dates = getHistoryDates();
      historySelect.innerHTML = "";

      const defaultOpt = document.createElement("option");
      defaultOpt.value = "";
      defaultOpt.textContent = dates.length > 0 ? `History (${dates.length} day${dates.length === 1 ? "" : "s"})` : "No logged days yet";
      historySelect.appendChild(defaultOpt);

      dates.forEach((d) => {
        const opt = document.createElement("option");
        opt.value = d;
        const summary = getDailySummary(d);
        opt.textContent = `${d} — ${formatNumber(summary.totals.calories, 0)} kcal (${summary.entryCount})`;
        if (d === selectedDate) opt.selected = true;
        historySelect.appendChild(opt);
      });
    }

    function render() {
      if (dateInput) dateInput.value = selectedDate;
      if (dateLabel) dateLabel.textContent = formatFriendlyDate(selectedDate);
      const summary = getDailySummary(selectedDate);
      renderMacroCards(summary);
      renderMealGroups(summary);
      renderCustomFoodLibrary();
      renderHistorySelect();
    }

    // Date controls
    if (dateInput) {
      dateInput.addEventListener("change", () => {
        if (Schema.isValidDateKey(dateInput.value)) {
          selectedDate = dateInput.value;
          render();
        }
      });
    }
    if (prevDayBtn) {
      prevDayBtn.addEventListener("click", () => {
        selectedDate = shiftDateKey(selectedDate, -1);
        render();
      });
    }
    if (nextDayBtn) {
      nextDayBtn.addEventListener("click", () => {
        selectedDate = shiftDateKey(selectedDate, 1);
        render();
      });
    }
    if (todayBtn) {
      todayBtn.addEventListener("click", () => {
        selectedDate = Schema.getDateKey();
        render();
      });
    }
    if (historySelect) {
      historySelect.addEventListener("change", () => {
        if (Schema.isValidDateKey(historySelect.value)) {
          selectedDate = historySelect.value;
          render();
        }
      });
    }

    if (openAddFoodBtn) {
      openAddFoodBtn.addEventListener("click", () => openAddFoodModal({ date: selectedDate }));
    }
    if (openCustomFoodBtn) {
      openCustomFoodBtn.addEventListener("click", () => openCustomFoodModal(null));
    }
    if (librarySearchInput) {
      librarySearchInput.addEventListener("input", renderCustomFoodLibrary);
    }

    // Modal close buttons & backdrop clicks
    document.querySelectorAll("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.closeModal;
        closeModal(document.getElementById(id));
      });
    });

    [foodModal, customFoodModal].forEach((modal) => {
      if (!modal) return;
      modal.addEventListener("click", (event) => {
        if (event.target === modal) closeModal(modal);
      });
    });

    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      if (foodModal && !foodModal.hidden) closeModal(foodModal);
      if (customFoodModal && !customFoodModal.hidden) closeModal(customFoodModal);
    });

    // Live calculation preview bindings in Add Food Modal
    [foodQuantityInput, foodCaloriesInput, foodProteinInput, foodCarbsInput, foodFatsInput].forEach((el) => {
      if (el) el.addEventListener("input", updateFoodLivePreview);
    });

    if (foodBasisSelect) {
      foodBasisSelect.addEventListener("change", () => {
        updateBasisUI(
          foodBasisSelect.value,
          foodQuantityLabel,
          foodQuantityUnit,
          foodBasisHint,
          foodQuantityInput
        );
        updateFoodLivePreview();
      });
    }

    if (cfBasisSelect) {
      cfBasisSelect.addEventListener("change", () => {
        updateBasisUI(cfBasisSelect.value, null, cfQuantityUnit, cfBasisHint, cfQuantityInput);
      });
    }

    // Submit Add / Edit Food Form
    if (foodForm) {
      foodForm.addEventListener("submit", (event) => {
        event.preventDefault();
        const entryDate = foodDateInput ? foodDateInput.value : selectedDate;
        const payload = {
          name: foodNameInput ? foodNameInput.value : "",
          mealType: foodMealSelect ? foodMealSelect.value : "breakfast",
          basis: foodBasisSelect ? foodBasisSelect.value : "per100g",
          quantity: foodQuantityInput ? foodQuantityInput.value : "",
          unitCalories: foodCaloriesInput ? foodCaloriesInput.value : "",
          unitProtein: foodProteinInput ? foodProteinInput.value : "",
          unitCarbs: foodCarbsInput ? foodCarbsInput.value : "",
          unitFats: foodFatsInput ? foodFatsInput.value : "",
          sourceFoodId: foodForm.dataset.sourceFoodId || null
        };

        const res = editingEntryId
          ? updateFoodEntry(editingEntryId, { ...payload, date: entryDate })
          : addFoodEntry(entryDate, payload);

        if (!res.ok) {
          if (foodFormErrors) {
            foodFormErrors.textContent = (res.errors || [res.error]).join(" ");
            foodFormErrors.hidden = false;
          }
          return;
        }

        // Optional: also save to custom food library as an independent template
        if (!editingEntryId && foodSaveToLibraryCheck && foodSaveToLibraryCheck.checked) {
          saveCustomFood({
            name: payload.name,
            defaultMealType: payload.mealType,
            basis: payload.basis,
            defaultQuantity: payload.quantity,
            calories: payload.unitCalories,
            protein: payload.unitProtein,
            carbs: payload.unitCarbs,
            fats: payload.unitFats
          });
        }

        selectedDate = entryDate;
        closeModal(foodModal);
        showToast(editingEntryId ? `Updated "${res.data.name}".` : `Logged "${res.data.name}" (${formatNumber(res.data.calories, 1)} kcal).`);
        render();
      });
    }

    // Submit Save / Edit Custom Food Form
    if (customFoodForm) {
      customFoodForm.addEventListener("submit", (event) => {
        event.preventDefault();
        const payload = {
          name: cfNameInput ? cfNameInput.value : "",
          defaultMealType: cfMealSelect ? cfMealSelect.value : "breakfast",
          basis: cfBasisSelect ? cfBasisSelect.value : "per100g",
          defaultQuantity: cfQuantityInput ? cfQuantityInput.value : "",
          calories: cfCaloriesInput ? cfCaloriesInput.value : "",
          protein: cfProteinInput ? cfProteinInput.value : "",
          carbs: cfCarbsInput ? cfCarbsInput.value : "",
          fats: cfFatsInput ? cfFatsInput.value : "",
          notes: cfNotesInput ? cfNotesInput.value : ""
        };

        const res = editingCustomFoodId
          ? updateCustomFood(editingCustomFoodId, payload)
          : saveCustomFood(payload);

        if (!res.ok) {
          if (cfFormErrors) {
            cfFormErrors.textContent = (res.errors || [res.error]).join(" ");
            cfFormErrors.hidden = false;
          }
          return;
        }

        closeModal(customFoodModal);
        showToast(
          editingCustomFoodId
            ? `Updated saved food "${res.data.name}". Past logged meals remain unchanged.`
            : `Saved "${res.data.name}" to your food library.`
        );
        renderCustomFoodLibrary();
      });
    }

    // React to external DB changes (e.g., targets updated in Settings or backup restored)
    DB.subscribe((event) => {
      if (
        event.type === "targets:updated" ||
        event.type === "data:imported" ||
        event.type === "backup:restored" ||
        event.type === "data:reset"
      ) {
        render();
      }
    });

    render();
  }

  window.BeastNutrition = {
    MEAL_META,
    computeEntryNutrition,
    calculatePreview,
    sumNutritionEntries,
    formatNumber,
    formatQuantityLabel,
    shiftDateKey,
    getDailySummary,
    addFoodEntry,
    updateFoodEntry,
    deleteFoodEntry,
    duplicateFoodEntry,
    getCustomFoods,
    saveCustomFood,
    updateCustomFood,
    deleteCustomFood,
    logCustomFood,
    getHistoryDates,
    initUI
  };
})(window);
