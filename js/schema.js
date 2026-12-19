/**
 * BEAST MODE — Phase 2 Data Schema, Validators & Migration Engine
 *
 * Defines:
 *  - Storage version & keys
 *  - Unique ID generator
 *  - Local YYYY-MM-DD date grouping helpers
 *  - Structured defaults for all 11 domain collections
 *  - Field validation & sanitization
 *  - Sequential migration architecture for future schema upgrades
 */

(function (window) {
  "use strict";

  const APP_ID = "BEAST_MODE";
  const SCHEMA_VERSION = 6;

  const STORAGE_KEYS = Object.freeze({
    DATA: "beast_mode_db_v1",
    BACKUPS: "beast_mode_backups_v1",
    CORRUPT_QUARANTINE: "beast_mode_corrupted_raw_v1"
  });

  const DATE_GROUPED_COLLECTIONS = Object.freeze([
    "nutritionRecords",
    "foodEntries",
    "workoutRecords",
    "exerciseSets",
    "supplementRecords",
    "stepRecords",
    "xpTransactions"
  ]);

  const LIST_COLLECTIONS = Object.freeze([
    "customFoods",
    "exerciseLibrary",
    "workoutRoutines",
    "personalRecords",
    "supplements",
    "challenges",
    "achievements"
  ]);

  const ALL_COLLECTIONS = Object.freeze([
    ...DATE_GROUPED_COLLECTIONS,
    ...LIST_COLLECTIONS
  ]);

  const SUPPLEMENT_CATEGORIES = Object.freeze([
    "protein",
    "creatine",
    "vitamins",
    "minerals",
    "hydration",
    "pre_workout",
    "recovery",
    "other"
  ]);

  const SCHEDULE_TYPES = Object.freeze([
    "daily",
    "weekdays",
    "custom_dates"
  ]);

  function normalizeSupplementSchedule(raw) {
    const obj = isPlainObject(raw) ? raw : {};
    const type = SCHEDULE_TYPES.includes(String(obj.type || "").trim().toLowerCase())
      ? String(obj.type).trim().toLowerCase()
      : "daily";
    const weekdays = Array.isArray(obj.weekdays)
      ? Array.from(new Set(obj.weekdays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))).sort((a, b) => a - b)
      : [];
    const customDates = Array.isArray(obj.customDates)
      ? Array.from(new Set(obj.customDates.filter((d) => isValidDateKey(d)))).sort()
      : [];
    return { type, weekdays, customDates };
  }

  function normalizeSupplementCategory(val) {
    const raw = typeof val === "string" ? val.trim().toLowerCase() : "";
    return SUPPLEMENT_CATEGORIES.includes(raw) ? raw : "other";
  }

  const ID_PREFIXES = Object.freeze({
    profile: "usr",
    nutritionRecords: "nut",
    foodEntries: "food",
    customFoods: "cfd",
    workoutRecords: "wrk",
    exerciseSets: "set",
    exerciseLibrary: "exr",
    workoutRoutines: "rtn",
    personalRecords: "pr",
    supplementRecords: "sup",
    supplements: "spd",
    stepRecords: "stp",
    challenges: "chg",
    xpTransactions: "xpt",
    achievements: "ach",
    backup: "bkp"
  });

  const EXERCISE_CATEGORIES = Object.freeze([
    "chest",
    "back",
    "shoulders",
    "biceps",
    "triceps",
    "legs",
    "abs",
    "other"
  ]);

  const WORKOUT_STATUSES = Object.freeze([
    "in_progress",
    "completed",
    "cancelled"
  ]);

  const STARTER_EXERCISES = Object.freeze([
    { id: "exr_starter_bench_press", name: "Barbell Bench Press", muscleGroup: "chest", equipment: "Barbell", description: "Compound flat press for chest, front delts, and triceps." },
    { id: "exr_starter_incline_db_press", name: "Incline Dumbbell Press", muscleGroup: "chest", equipment: "Dumbbell", description: "Upper-chest focused pressing movement." },
    { id: "exr_starter_cable_fly", name: "Cable Chest Fly", muscleGroup: "chest", equipment: "Cable", description: "Constant-tension isolation movement for pecs." },
    { id: "exr_starter_pullup", name: "Pull-Up", muscleGroup: "back", equipment: "Bodyweight", description: "Vertical pulling compound targeting lats and upper back." },
    { id: "exr_starter_barbell_row", name: "Barbell Bent-Over Row", muscleGroup: "back", equipment: "Barbell", description: "Horizontal pull for back thickness and lats." },
    { id: "exr_starter_lat_pulldown", name: "Lat Pulldown", muscleGroup: "back", equipment: "Cable", description: "Controlled vertical pull targeting lat width." },
    { id: "exr_starter_deadlift", name: "Conventional Deadlift", muscleGroup: "back", equipment: "Barbell", description: "Full posterior-chain strength compound." },
    { id: "exr_starter_ohp", name: "Overhead Barbell Press", muscleGroup: "shoulders", equipment: "Barbell", description: "Standing compound press for delts and core." },
    { id: "exr_starter_lateral_raise", name: "Dumbbell Lateral Raise", muscleGroup: "shoulders", equipment: "Dumbbell", description: "Isolation movement for lateral deltoids." },
    { id: "exr_starter_face_pull", name: "Cable Face Pull", muscleGroup: "shoulders", equipment: "Cable", description: "Rear delt and rotator cuff health movement." },
    { id: "exr_starter_barbell_curl", name: "Barbell Curl", muscleGroup: "biceps", equipment: "Barbell", description: "Classic mass builder for biceps." },
    { id: "exr_starter_hammer_curl", name: "Dumbbell Hammer Curl", muscleGroup: "biceps", equipment: "Dumbbell", description: "Targets brachialis and forearms." },
    { id: "exr_starter_incline_curl", name: "Incline Dumbbell Curl", muscleGroup: "biceps", equipment: "Dumbbell", description: "Stretch-focused biceps isolation." },
    { id: "exr_starter_pushdown", name: "Cable Tricep Pushdown", muscleGroup: "triceps", equipment: "Cable", description: "Targeted triceps extension with constant tension." },
    { id: "exr_starter_skull_crusher", name: "EZ-Bar Skull Crusher", muscleGroup: "triceps", equipment: "EZ-Bar", description: "Long-head focused triceps mass builder." },
    { id: "exr_starter_dip", name: "Weighted Dip", muscleGroup: "triceps", equipment: "Bodyweight", description: "Compound push for triceps and lower chest." },
    { id: "exr_starter_squat", name: "Barbell Back Squat", muscleGroup: "legs", equipment: "Barbell", description: "Primary lower-body strength and quad builder." },
    { id: "exr_starter_rdl", name: "Romanian Deadlift", muscleGroup: "legs", equipment: "Barbell", description: "Hip-hinge targeting hamstrings and glutes." },
    { id: "exr_starter_leg_press", name: "Leg Press", muscleGroup: "legs", equipment: "Machine", description: "High-stability quad and glute compound." },
    { id: "exr_starter_calf_raise", name: "Standing Calf Raise", muscleGroup: "legs", equipment: "Machine", description: "Full-range calf hypertrophy movement." },
    { id: "exr_starter_hanging_leg_raise", name: "Hanging Leg Raise", muscleGroup: "abs", equipment: "Bodyweight", description: "Lower-ab and hip-flexor control drill." },
    { id: "exr_starter_cable_crunch", name: "Cable Crunch", muscleGroup: "abs", equipment: "Cable", description: "Loadable spinal flexion for rectus abdominis." },
    { id: "exr_starter_plank", name: "Weighted Plank", muscleGroup: "abs", equipment: "Bodyweight", description: "Isometric core stability hold." },
    { id: "exr_starter_farmer_carry", name: "Farmer's Carry", muscleGroup: "other", equipment: "Dumbbell", description: "Grip strength, traps, and full-body conditioning." }
  ]);

  function normalizeExerciseCategory(value) {
    const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
    return EXERCISE_CATEGORIES.includes(raw) ? raw : "other";
  }

  function normalizeWorkoutStatus(value, completedFlag) {
    const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
    if (WORKOUT_STATUSES.includes(raw)) return raw;
    return completedFlag ? "completed" : "in_progress";
  }

  function buildStarterExerciseRecords(timestamp) {
    const ts = timestamp || nowIso();
    return STARTER_EXERCISES.map((ex) => ({
      id: ex.id,
      name: ex.name,
      muscleGroup: ex.muscleGroup,
      equipment: ex.equipment,
      description: ex.description,
      notes: "",
      isStarter: true,
      createdAt: ts,
      updatedAt: ts
    }));
  }

  const MEAL_CATEGORIES = Object.freeze([
    "breakfast",
    "lunch",
    "dinner",
    "snacks"
  ]);

  const NUTRITION_BASES = Object.freeze([
    "per100g",
    "perServing"
  ]);

  const NUTRITION_LIMITS = Object.freeze({
    quantityPer100g: { min: 0.1, max: 10000 },
    quantityPerServing: { min: 0.01, max: 100 },
    unitCalories: { min: 0, max: 5000 },
    unitProtein: { min: 0, max: 500 },
    unitCarbs: { min: 0, max: 500 },
    unitFats: { min: 0, max: 500 },
    totalCalories: { min: 0, max: 15000 },
    totalMacro: { min: 0, max: 1500 }
  });

  function roundDecimal(value, decimals) {
    const factor = Math.pow(10, decimals);
    return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
  }

  function normalizeMealType(value) {
    const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
    if (raw === "breakfast" || raw === "lunch" || raw === "dinner" || raw === "snacks") {
      return raw;
    }
    if (raw === "snack" || raw === "pre-workout" || raw === "post-workout") {
      return "snacks";
    }
    return "snacks";
  }

  function normalizeBasis(value) {
    const raw = typeof value === "string" ? value.trim() : "";
    if (raw === "per100g" || raw.toLowerCase() === "per100g" || raw.toLowerCase() === "per 100g") {
      return "per100g";
    }
    return "perServing";
  }

  function computeNutritionFromBasis(basis, quantity, unitNutrition) {
    const safeBasis = normalizeBasis(basis);
    const qty = Number(quantity);
    const safeQty = Number.isFinite(qty) && qty > 0 ? qty : 0;
    const multiplier = safeBasis === "per100g" ? safeQty / 100 : safeQty;

    // Multiply using integer-scaled math to avoid floating-point artifacts (e.g. 0.1 + 0.2)
    const calc = (val) => {
      const n = Number(val);
      if (!Number.isFinite(n) || n < 0) return 0;
      const scaledUnit = Math.round(n * 1000);
      const scaledQty = Math.round(multiplier * 10000);
      return roundDecimal((scaledUnit * scaledQty) / 10000000, 1);
    };

    return {
      calories: calc(unitNutrition.calories),
      protein: calc(unitNutrition.protein),
      carbs: calc(unitNutrition.carbs),
      fats: calc(unitNutrition.fats)
    };
  }

  const CHALLENGE_STATUSES = Object.freeze([
    "not_started",
    "active",
    "paused",
    "abandoned",
    "completed",
    "expired",
    "archived"
  ]);

  const CHALLENGE_TYPES = Object.freeze([
    "starter_7",
    "discipline_14",
    "beast_28",
    "custom"
  ]);

  function addDaysToDateKey(dateKey, days) {
    if (!isValidDateKey(dateKey)) return getDateKey();
    const [y, m, d] = dateKey.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + Math.round(Number(days) || 0));
    return formatLocalDate(dt);
  }

  function normalizeChallengeRulesSnapshot(raw) {
    const obj = isPlainObject(raw) ? raw : {};
    const en = isPlainObject(obj.enabledObjectives) ? obj.enabledObjectives : {};
    const cal = toFiniteNumber(obj.calories);
    const pro = toFiniteNumber(obj.protein);
    const stp = toFiniteNumber(obj.steps);
    const wpw = toFiniteNumber(obj.workoutsPerWeek);
    const supPct = toFiniteNumber(obj.supplementGoalPct);

    return {
      calories: !Number.isNaN(cal) && cal >= 800 && cal <= 10000 ? Math.round(cal) : DEFAULT_TARGETS.calories,
      protein: !Number.isNaN(pro) && pro >= 20 && pro <= 500 ? Math.round(pro) : DEFAULT_TARGETS.protein,
      steps: !Number.isNaN(stp) && stp >= 500 && stp <= 100000 ? Math.round(stp) : DEFAULT_TARGETS.steps,
      workoutsPerWeek: !Number.isNaN(wpw) && wpw >= 1 && wpw <= 7 ? Math.round(wpw) : 4,
      supplementGoalPct: !Number.isNaN(supPct) && supPct >= 0 && supPct <= 100 ? Math.round(supPct) : 100,
      enabledObjectives: {
        calories: en.calories !== undefined ? Boolean(en.calories) : true,
        protein: en.protein !== undefined ? Boolean(en.protein) : true,
        steps: en.steps !== undefined ? Boolean(en.steps) : true,
        workout: en.workout !== undefined ? Boolean(en.workout) : true,
        supplements: en.supplements !== undefined ? Boolean(en.supplements) : true
      }
    };
  }

  const DEFAULT_RPG_REWARDS = Object.freeze({
    foodMealLogged: 10,
    workoutCompleted: 50,
    workoutSetsBonus: 20,
    supplementChecklist: 15,
    proteinTarget: 30,
    calorieTarget: 20,
    steps5000: 10,
    steps7500: 15,
    steps10000: 25,
    dailyGoalsCompleted: 25,
    missionLog3Meals: 15,
    missionWeeklyWorkouts: 60,
    missionWeeklySteps: 60,
    missionWeeklyNutrition: 50,
    missionWeeklySupps: 50
  });

  const DEFAULT_RPG_CONFIG = Object.freeze({
    xpPerLevel: 500,
    rewards: DEFAULT_RPG_REWARDS,
    streakActivities: Object.freeze({
      nutrition: true,
      workouts: true,
      supplements: true,
      steps: true
    }),
    streakRequireAll: false
  });

  const XP_TX_STATUSES = Object.freeze([
    "awarded",
    "reversed",
    "correction"
  ]);

  function createDefaultRpgConfig() {
    return {
      xpPerLevel: DEFAULT_RPG_CONFIG.xpPerLevel,
      rewards: { ...DEFAULT_RPG_REWARDS },
      streakActivities: { ...DEFAULT_RPG_CONFIG.streakActivities },
      streakRequireAll: false
    };
  }

  function normalizeRpgConfig(raw) {
    const base = createDefaultRpgConfig();
    if (!isPlainObject(raw)) return base;

    const xpl = toFiniteNumber(raw.xpPerLevel);
    if (!Number.isNaN(xpl) && Number.isInteger(xpl) && xpl >= 100 && xpl <= 10000) {
      base.xpPerLevel = xpl;
    }

    if (isPlainObject(raw.rewards)) {
      Object.keys(DEFAULT_RPG_REWARDS).forEach((key) => {
        const val = toFiniteNumber(raw.rewards[key]);
        if (!Number.isNaN(val) && Number.isInteger(val) && val >= 0 && val <= 5000) {
          base.rewards[key] = val;
        }
      });
    }

    if (isPlainObject(raw.streakActivities)) {
      Object.keys(base.streakActivities).forEach((key) => {
        if (Object.prototype.hasOwnProperty.call(raw.streakActivities, key)) {
          base.streakActivities[key] = Boolean(raw.streakActivities[key]);
        }
      });
    }

    base.streakRequireAll = Boolean(raw.streakRequireAll);
    return base;
  }

  const TARGET_LIMITS = Object.freeze({
    calories: { min: 800, max: 10000, label: "Daily calorie target", unit: "kcal" },
    protein: { min: 20, max: 500, label: "Protein target", unit: "g" },
    carbs: { min: 0, max: 1200, label: "Carbohydrate target", unit: "g" },
    fats: { min: 15, max: 350, label: "Fat target", unit: "g" },
    steps: { min: 500, max: 100000, label: "Daily step target", unit: "steps" }
  });

  const DEFAULT_TARGETS = Object.freeze({
    calories: 2800,
    protein: 190,
    carbs: 310,
    fats: 80,
    steps: 10000
  });

  // --------------------------------------------------------------------------
  // ID & Date Helpers
  // --------------------------------------------------------------------------

  let idSequence = 0;

  function generateId(prefix) {
    const safePrefix = typeof prefix === "string" && prefix ? prefix : "rec";
    idSequence = (idSequence + 1) % 1000000;

    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return `${safePrefix}_${window.crypto.randomUUID()}`;
    }

    const timePart = Date.now().toString(36);
    const seqPart = idSequence.toString(36).padStart(4, "0");
    const randPart = Math.random().toString(36).slice(2, 10);
    return `${safePrefix}_${timePart}_${seqPart}_${randPart}`;
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function getDateKey(dateInput) {
    if (typeof dateInput === "string" && isValidDateKey(dateInput)) {
      return dateInput;
    }
    const date = dateInput instanceof Date ? dateInput : new Date();
    if (Number.isNaN(date.getTime())) {
      const fallback = new Date();
      return formatLocalDate(fallback);
    }
    return formatLocalDate(date);
  }

  function formatLocalDate(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function isValidDateKey(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return false;
    }
    const [year, month, day] = value.split("-").map(Number);
    const check = new Date(year, month - 1, day);
    return (
      check.getFullYear() === year &&
      check.getMonth() === month - 1 &&
      check.getDate() === day
    );
  }

  // --------------------------------------------------------------------------
  // Generic Field Coercion Helpers
  // --------------------------------------------------------------------------

  function isPlainObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }

  function cleanString(value, maxLength, fallback) {
    if (typeof value !== "string") {
      return fallback !== undefined ? fallback : "";
    }
    const trimmed = value.trim();
    return typeof maxLength === "number" ? trimmed.slice(0, maxLength) : trimmed;
  }

  function toFiniteNumber(value) {
    if (typeof value === "number") {
      return Number.isFinite(value) ? value : NaN;
    }
    if (typeof value === "string" && value.trim() !== "") {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : NaN;
    }
    return NaN;
  }

  function clampNumber(value, min, max) {
    if (value < min) return min;
    if (value > max) return max;
    return value;
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  // --------------------------------------------------------------------------
  // Default State Factory
  // --------------------------------------------------------------------------

  function createEmptyState() {
    const timestamp = nowIso();
    return {
      app: APP_ID,
      schemaVersion: SCHEMA_VERSION,
      meta: {
        createdAt: timestamp,
        updatedAt: timestamp,
        lastMigratedAt: timestamp,
        migrationHistory: []
      },
      profile: {
        id: generateId(ID_PREFIXES.profile),
        displayName: "Athlete",
        title: "Iron Vanguard",
        unitSystem: "metric",
        createdAt: timestamp,
        updatedAt: timestamp
      },
      targets: {
        ...DEFAULT_TARGETS,
        updatedAt: timestamp
      },
      rpgConfig: createDefaultRpgConfig(),
      // Date-grouped historical collections: { "YYYY-MM-DD": [record, ...] }
      nutritionRecords: {},
      foodEntries: {},
      workoutRecords: {},
      exerciseSets: {},
      supplementRecords: {},
      stepRecords: {},
      xpTransactions: {},
      // Global list collections
      customFoods: [],
      exerciseLibrary: buildStarterExerciseRecords(timestamp),
      workoutRoutines: [],
      personalRecords: [],
      supplements: [],
      challenges: [],
      achievements: []
    };
  }

  // --------------------------------------------------------------------------
  // Validation Functions
  // --------------------------------------------------------------------------

  function validateTargets(input, options) {
    const opts = options || {};
    const partial = Boolean(opts.partial);
    const errors = [];
    const values = {};

    if (!isPlainObject(input)) {
      return { ok: false, data: null, errors: ["Targets must be an object."] };
    }

    Object.keys(TARGET_LIMITS).forEach((key) => {
      if (partial && !Object.prototype.hasOwnProperty.call(input, key)) {
        return;
      }
      const rule = TARGET_LIMITS[key];
      const num = toFiniteNumber(input[key]);

      if (Number.isNaN(num)) {
        errors.push(`${rule.label} must be a valid number.`);
        return;
      }
      if (!Number.isInteger(num)) {
        errors.push(`${rule.label} must be a whole number.`);
        return;
      }
      if (num < rule.min || num > rule.max) {
        errors.push(`${rule.label} must be between ${rule.min.toLocaleString()} and ${rule.max.toLocaleString()} ${rule.unit}.`);
        return;
      }
      values[key] = num;
    });

    if (errors.length > 0) {
      return { ok: false, data: null, errors };
    }

    return { ok: true, data: values, errors: [] };
  }

  function validateProfilePatch(input) {
    if (!isPlainObject(input)) {
      return { ok: false, data: null, errors: ["Profile update must be an object."] };
    }
    const errors = [];
    const patch = {};

    if (Object.prototype.hasOwnProperty.call(input, "displayName")) {
      const name = cleanString(input.displayName, 60);
      if (!name) {
        errors.push("Display name cannot be empty.");
      } else {
        patch.displayName = name;
      }
    }

    if (Object.prototype.hasOwnProperty.call(input, "title")) {
      patch.title = cleanString(input.title, 60, "Iron Vanguard");
    }

    if (Object.prototype.hasOwnProperty.call(input, "unitSystem")) {
      if (input.unitSystem !== "metric" && input.unitSystem !== "imperial") {
        errors.push("Unit system must be 'metric' or 'imperial'.");
      } else {
        patch.unitSystem = input.unitSystem;
      }
    }

    if (errors.length > 0) {
      return { ok: false, data: null, errors };
    }
    return { ok: true, data: patch, errors: [] };
  }

  function validateAndNormalizeRecord(collection, rawInput, options) {
    const opts = options || {};
    const existing = opts.existing || null;
    const isUpdate = Boolean(existing);

    if (!isPlainObject(rawInput)) {
      return { ok: false, data: null, errors: ["Record payload must be an object."] };
    }

    const base = isUpdate ? clone(existing) : {};
    const merged = { ...base, ...rawInput };
    const timestamp = nowIso();
    const errors = [];

    const id = cleanString(merged.id, 120) || generateId(ID_PREFIXES[collection]);
    const createdAt = cleanString(base.createdAt || merged.createdAt, 64) || timestamp;
    const updatedAt = timestamp;

    // Helper for date-grouped collections
    let date = null;
    if (DATE_GROUPED_COLLECTIONS.includes(collection)) {
      const candidateDate = merged.date !== undefined ? merged.date : (opts.date || getDateKey());
      if (!isValidDateKey(candidateDate)) {
        errors.push("Record date must be a valid YYYY-MM-DD date.");
      } else {
        date = candidateDate;
      }
    }

    let normalized = null;

    switch (collection) {
      case "nutritionRecords": {
        const waterMl = merged.waterMl !== undefined ? toFiniteNumber(merged.waterMl) : 0;
        if (Number.isNaN(waterMl) || waterMl < 0 || waterMl > 20000) {
          errors.push("Water intake (waterMl) must be between 0 and 20,000.");
        }
        normalized = {
          id,
          date,
          waterMl: Number.isNaN(waterMl) ? 0 : Math.round(waterMl),
          notes: cleanString(merged.notes, 500, ""),
          createdAt,
          updatedAt
        };
        break;
      }

      case "foodEntries": {
        const name = cleanString(merged.name, 100);
        if (!name) errors.push("Food name is required.");

        const hasExplicitBasis = rawInput.basis !== undefined || existing && existing.basis !== undefined;
        const basis = hasExplicitBasis ? normalizeBasis(merged.basis) : "perServing";

        const rawQuantity = rawInput.quantity !== undefined
          ? rawInput.quantity
          : (rawInput.servings !== undefined
              ? rawInput.servings
              : (merged.quantity !== undefined ? merged.quantity : (merged.servings !== undefined ? merged.servings : 1)));
        const quantity = toFiniteNumber(rawQuantity);
        const qtyRule = basis === "per100g" ? NUTRITION_LIMITS.quantityPer100g : NUTRITION_LIMITS.quantityPerServing;

        if (Number.isNaN(quantity) || quantity <= 0) {
          errors.push("Quantity must be greater than 0.");
        } else if (quantity < qtyRule.min || quantity > qtyRule.max) {
          const unitLabel = basis === "per100g" ? "g" : "servings";
          errors.push(`Quantity must be between ${qtyRule.min} and ${qtyRule.max.toLocaleString()} ${unitLabel}.`);
        }

        const hasExplicitUnitFields =
          rawInput.unitCalories !== undefined ||
          rawInput.unitProtein !== undefined ||
          rawInput.unitCarbs !== undefined ||
          rawInput.unitFats !== undefined;
        const hasLegacyTotalPatch =
          rawInput.calories !== undefined ||
          rawInput.protein !== undefined ||
          rawInput.carbs !== undefined ||
          rawInput.fats !== undefined;
        const useUnitFields = hasExplicitUnitFields || (!hasLegacyTotalPatch && existing && existing.unitCalories !== undefined);

        let unitCalories;
        let unitProtein;
        let unitCarbs;
        let unitFats;

        if (useUnitFields) {
          unitCalories = toFiniteNumber(merged.unitCalories !== undefined ? merged.unitCalories : 0);
          unitProtein = toFiniteNumber(merged.unitProtein !== undefined ? merged.unitProtein : 0);
          unitCarbs = toFiniteNumber(merged.unitCarbs !== undefined ? merged.unitCarbs : 0);
          unitFats = toFiniteNumber(merged.unitFats !== undefined ? merged.unitFats : 0);
        } else {
          // Legacy Phase 2 compatibility: derive unit values from total values when basis/unit* are omitted
          const rawCal = toFiniteNumber(rawInput.calories !== undefined ? rawInput.calories : (merged.calories !== undefined ? merged.calories : 0));
          const rawPro = toFiniteNumber(rawInput.protein !== undefined ? rawInput.protein : (merged.protein !== undefined ? merged.protein : 0));
          const rawCarb = toFiniteNumber(rawInput.carbs !== undefined ? rawInput.carbs : (merged.carbs !== undefined ? merged.carbs : 0));
          const rawFat = toFiniteNumber(rawInput.fats !== undefined ? rawInput.fats : (merged.fats !== undefined ? merged.fats : 0));
          const div = !Number.isNaN(quantity) && quantity > 0
            ? (basis === "per100g" ? quantity / 100 : quantity)
            : 1;
          unitCalories = Number.isNaN(rawCal) ? NaN : roundDecimal(rawCal / div, 2);
          unitProtein = Number.isNaN(rawPro) ? NaN : roundDecimal(rawPro / div, 2);
          unitCarbs = Number.isNaN(rawCarb) ? NaN : roundDecimal(rawCarb / div, 2);
          unitFats = Number.isNaN(rawFat) ? NaN : roundDecimal(rawFat / div, 2);
        }

        if (Number.isNaN(unitCalories) || unitCalories < 0 || unitCalories > NUTRITION_LIMITS.unitCalories.max) {
          errors.push(`Calories (${basis === "per100g" ? "per 100g" : "per serving"}) must be between 0 and ${NUTRITION_LIMITS.unitCalories.max.toLocaleString()} kcal.`);
        }
        if (Number.isNaN(unitProtein) || unitProtein < 0 || unitProtein > NUTRITION_LIMITS.unitProtein.max) {
          errors.push(`Protein (${basis === "per100g" ? "per 100g" : "per serving"}) must be between 0 and ${NUTRITION_LIMITS.unitProtein.max} g.`);
        }
        if (Number.isNaN(unitCarbs) || unitCarbs < 0 || unitCarbs > NUTRITION_LIMITS.unitCarbs.max) {
          errors.push(`Carbohydrates (${basis === "per100g" ? "per 100g" : "per serving"}) must be between 0 and ${NUTRITION_LIMITS.unitCarbs.max} g.`);
        }
        if (Number.isNaN(unitFats) || unitFats < 0 || unitFats > NUTRITION_LIMITS.unitFats.max) {
          errors.push(`Fats (${basis === "per100g" ? "per 100g" : "per serving"}) must be between 0 and ${NUTRITION_LIMITS.unitFats.max} g.`);
        }

        const safeQty = Number.isNaN(quantity) || quantity <= 0 ? 1 : roundDecimal(quantity, 2);
        const safeUnit = {
          calories: Number.isNaN(unitCalories) || unitCalories < 0 ? 0 : roundDecimal(unitCalories, 2),
          protein: Number.isNaN(unitProtein) || unitProtein < 0 ? 0 : roundDecimal(unitProtein, 2),
          carbs: Number.isNaN(unitCarbs) || unitCarbs < 0 ? 0 : roundDecimal(unitCarbs, 2),
          fats: Number.isNaN(unitFats) || unitFats < 0 ? 0 : roundDecimal(unitFats, 2)
        };

        const computed = computeNutritionFromBasis(basis, safeQty, safeUnit);
        if (computed.calories > NUTRITION_LIMITS.totalCalories.max) {
          errors.push(`Calculated calories (${computed.calories.toLocaleString()} kcal) exceed maximum allowed limit (${NUTRITION_LIMITS.totalCalories.max.toLocaleString()} kcal).`);
        }

        const mealType = normalizeMealType(merged.mealType);

        normalized = {
          id,
          date,
          name,
          mealType,
          basis,
          quantity: safeQty,
          servings: basis === "perServing" ? safeQty : roundDecimal(safeQty / 100, 2),
          unitCalories: safeUnit.calories,
          unitProtein: safeUnit.protein,
          unitCarbs: safeUnit.carbs,
          unitFats: safeUnit.fats,
          calories: computed.calories,
          protein: computed.protein,
          carbs: computed.carbs,
          fats: computed.fats,
          sourceFoodId: cleanString(merged.sourceFoodId, 120) || null,
          notes: cleanString(merged.notes, 300, ""),
          createdAt,
          updatedAt
        };
        break;
      }

      case "customFoods": {
        const name = cleanString(merged.name, 100);
        if (!name) errors.push("Food name is required.");

        const basis = normalizeBasis(merged.basis);
        const defaultQuantity = toFiniteNumber(
          merged.defaultQuantity !== undefined
            ? merged.defaultQuantity
            : (basis === "per100g" ? 100 : 1)
        );
        const qtyRule = basis === "per100g" ? NUTRITION_LIMITS.quantityPer100g : NUTRITION_LIMITS.quantityPerServing;

        if (Number.isNaN(defaultQuantity) || defaultQuantity <= 0 || defaultQuantity < qtyRule.min || defaultQuantity > qtyRule.max) {
          errors.push(`Default quantity must be between ${qtyRule.min} and ${qtyRule.max.toLocaleString()} ${basis === "per100g" ? "g" : "servings"}.`);
        }

        const calories = toFiniteNumber(merged.calories !== undefined ? merged.calories : 0);
        const protein = toFiniteNumber(merged.protein !== undefined ? merged.protein : 0);
        const carbs = toFiniteNumber(merged.carbs !== undefined ? merged.carbs : 0);
        const fats = toFiniteNumber(merged.fats !== undefined ? merged.fats : 0);

        if (Number.isNaN(calories) || calories < 0 || calories > NUTRITION_LIMITS.unitCalories.max) {
          errors.push(`Calories must be between 0 and ${NUTRITION_LIMITS.unitCalories.max.toLocaleString()} kcal.`);
        }
        if (Number.isNaN(protein) || protein < 0 || protein > NUTRITION_LIMITS.unitProtein.max) {
          errors.push(`Protein must be between 0 and ${NUTRITION_LIMITS.unitProtein.max} g.`);
        }
        if (Number.isNaN(carbs) || carbs < 0 || carbs > NUTRITION_LIMITS.unitCarbs.max) {
          errors.push(`Carbohydrates must be between 0 and ${NUTRITION_LIMITS.unitCarbs.max} g.`);
        }
        if (Number.isNaN(fats) || fats < 0 || fats > NUTRITION_LIMITS.unitFats.max) {
          errors.push(`Fats must be between 0 and ${NUTRITION_LIMITS.unitFats.max} g.`);
        }

        normalized = {
          id,
          name,
          defaultMealType: normalizeMealType(merged.defaultMealType || merged.mealType),
          basis,
          defaultQuantity: Number.isNaN(defaultQuantity) || defaultQuantity <= 0
            ? (basis === "per100g" ? 100 : 1)
            : roundDecimal(defaultQuantity, 2),
          calories: Number.isNaN(calories) ? 0 : roundDecimal(calories, 2),
          protein: Number.isNaN(protein) ? 0 : roundDecimal(protein, 2),
          carbs: Number.isNaN(carbs) ? 0 : roundDecimal(carbs, 2),
          fats: Number.isNaN(fats) ? 0 : roundDecimal(fats, 2),
          notes: cleanString(merged.notes, 300, ""),
          createdAt,
          updatedAt
        };
        break;
      }

      case "workoutRecords": {
        const name = cleanString(merged.name, 100);
        if (!name) errors.push("Workout name is required.");

        const durationMin = toFiniteNumber(merged.durationMin !== undefined ? merged.durationMin : 0);
        if (Number.isNaN(durationMin) || durationMin < 0 || durationMin > 600) {
          errors.push("Duration (durationMin) must be between 0 and 600 minutes.");
        }

        // Preserve explicit status vs legacy completed boolean cleanly
        let status;
        if (rawInput.status !== undefined) {
          status = normalizeWorkoutStatus(rawInput.status, false);
        } else if (rawInput.completed !== undefined) {
          status = rawInput.completed ? "completed" : (existing && existing.status === "cancelled" ? "cancelled" : "in_progress");
        } else if (existing && existing.status) {
          status = normalizeWorkoutStatus(existing.status, existing.completed);
        } else {
          status = "in_progress";
        }

        const completed = status === "completed";
        const rawExerciseNotes = isPlainObject(merged.exerciseNotes) ? merged.exerciseNotes : {};
        const cleanExerciseNotes = {};
        Object.keys(rawExerciseNotes).forEach((k) => {
          const safeKey = cleanString(k, 120);
          if (safeKey) {
            cleanExerciseNotes[safeKey] = cleanString(rawExerciseNotes[k], 400, "");
          }
        });

        normalized = {
          id,
          date,
          name,
          splitType: cleanString(merged.splitType, 40, "general"),
          routineId: cleanString(merged.routineId, 120) || null,
          status,
          completed,
          durationMin: Number.isNaN(durationMin) ? 0 : Math.round(durationMin),
          startedAt: cleanString(merged.startedAt, 64) || createdAt,
          completedAt: completed ? (cleanString(merged.completedAt, 64) || timestamp) : null,
          cancelledAt: status === "cancelled" ? (cleanString(merged.cancelledAt, 64) || timestamp) : null,
          exerciseNotes: cleanExerciseNotes,
          notes: cleanString(merged.notes, 500, ""),
          createdAt,
          updatedAt
        };
        break;
      }

      case "exerciseSets": {
        const exerciseName = cleanString(merged.exerciseName, 100);
        if (!exerciseName) errors.push("Exercise name is required.");

        const setNumber = toFiniteNumber(merged.setNumber !== undefined ? merged.setNumber : 1);
        const reps = toFiniteNumber(merged.reps !== undefined ? merged.reps : 0);
        const weightKg = toFiniteNumber(merged.weightKg !== undefined ? merged.weightKg : 0);
        const rpe = merged.rpe !== undefined && merged.rpe !== null && merged.rpe !== ""
          ? toFiniteNumber(merged.rpe)
          : null;

        if (Number.isNaN(setNumber) || !Number.isInteger(setNumber) || setNumber < 1 || setNumber > 100) {
          errors.push("Set number must be an integer between 1 and 100.");
        }
        if (Number.isNaN(reps) || !Number.isInteger(reps) || reps < 0 || reps > 500) {
          errors.push("Reps must be an integer between 0 and 500.");
        }
        if (Number.isNaN(weightKg) || weightKg < 0 || weightKg > 1500) {
          errors.push("Weight (weightKg) must be between 0 and 1,500 kg.");
        }
        if (rpe !== null && (Number.isNaN(rpe) || rpe < 1 || rpe > 10)) {
          errors.push("RPE must be between 1 and 10.");
        }

        normalized = {
          id,
          date,
          workoutId: cleanString(merged.workoutId, 120) || null,
          exerciseId: cleanString(merged.exerciseId, 120) || null,
          exerciseName,
          muscleGroup: merged.muscleGroup ? normalizeExerciseCategory(merged.muscleGroup) : null,
          setNumber: Number.isNaN(setNumber) ? 1 : setNumber,
          reps: Number.isNaN(reps) ? 0 : reps,
          weightKg: Number.isNaN(weightKg) ? 0 : roundDecimal(weightKg, 2),
          rpe: rpe === null || Number.isNaN(rpe) ? null : roundDecimal(rpe, 1),
          completed: merged.completed !== undefined ? Boolean(merged.completed) : true,
          notes: cleanString(merged.notes, 300, ""),
          createdAt,
          updatedAt
        };
        break;
      }

      case "exerciseLibrary": {
        const name = cleanString(merged.name, 100);
        if (!name) errors.push("Exercise name is required.");

        normalized = {
          id,
          name,
          muscleGroup: normalizeExerciseCategory(merged.muscleGroup),
          equipment: cleanString(merged.equipment, 50, "Other") || "Other",
          description: cleanString(merged.description, 400, ""),
          notes: cleanString(merged.notes, 400, ""),
          isStarter: Boolean(merged.isStarter),
          createdAt,
          updatedAt
        };
        break;
      }

      case "workoutRoutines": {
        const name = cleanString(merged.name, 100);
        if (!name) errors.push("Routine name is required.");

        const rawList = Array.isArray(merged.exercises) ? merged.exercises : [];
        const exercises = [];
        rawList.forEach((item, idx) => {
          if (!isPlainObject(item)) return;
          const exName = cleanString(item.exerciseName || item.name, 100);
          if (!exName) {
            errors.push(`Routine exercise #${idx + 1} requires a name.`);
            return;
          }
          const tSets = toFiniteNumber(item.targetSets !== undefined ? item.targetSets : 3);
          const tReps = toFiniteNumber(item.targetReps !== undefined ? item.targetReps : 10);
          if (Number.isNaN(tSets) || !Number.isInteger(tSets) || tSets < 1 || tSets > 30) {
            errors.push(`Target sets for "${exName}" must be an integer between 1 and 30.`);
            return;
          }
          if (Number.isNaN(tReps) || !Number.isInteger(tReps) || tReps < 1 || tReps > 200) {
            errors.push(`Target reps for "${exName}" must be an integer between 1 and 200.`);
            return;
          }
          exercises.push({
            exerciseId: cleanString(item.exerciseId, 120) || null,
            exerciseName: exName,
            muscleGroup: normalizeExerciseCategory(item.muscleGroup),
            targetSets: tSets,
            targetReps: tReps,
            notes: cleanString(item.notes, 300, "")
          });
        });

        normalized = {
          id,
          name,
          description: cleanString(merged.description, 400, ""),
          exercises,
          createdAt,
          updatedAt
        };
        break;
      }

      case "personalRecords": {
        const exerciseName = cleanString(merged.exerciseName, 100);
        const exerciseKey = cleanString(merged.exerciseKey, 120) || exerciseName.toLowerCase();
        if (!exerciseName) errors.push("Exercise name is required for personal record.");

        normalized = {
          id,
          exerciseKey,
          exerciseName,
          highestWeightKg: roundDecimal(Math.max(0, Number(merged.highestWeightKg) || 0), 2),
          highestWeightReps: Math.max(0, Math.round(Number(merged.highestWeightReps) || 0)),
          highestWeightDate: merged.highestWeightDate && isValidDateKey(merged.highestWeightDate) ? merged.highestWeightDate : null,
          highestWeightSetId: cleanString(merged.highestWeightSetId, 120) || null,
          previousBestWeightKg: merged.previousBestWeightKg !== undefined && merged.previousBestWeightKg !== null
            ? roundDecimal(Math.max(0, Number(merged.previousBestWeightKg) || 0), 2)
            : null,
          bestE1rmKg: roundDecimal(Math.max(0, Number(merged.bestE1rmKg) || 0), 1),
          bestE1rmWeightKg: roundDecimal(Math.max(0, Number(merged.bestE1rmWeightKg) || 0), 2),
          bestE1rmReps: Math.max(0, Math.round(Number(merged.bestE1rmReps) || 0)),
          bestE1rmDate: merged.bestE1rmDate && isValidDateKey(merged.bestE1rmDate) ? merged.bestE1rmDate : null,
          bestE1rmSetId: cleanString(merged.bestE1rmSetId, 120) || null,
          previousBestE1rmKg: merged.previousBestE1rmKg !== undefined && merged.previousBestE1rmKg !== null
            ? roundDecimal(Math.max(0, Number(merged.previousBestE1rmKg) || 0), 1)
            : null,
          bestSetWeightKg: roundDecimal(Math.max(0, Number(merged.bestSetWeightKg) || 0), 2),
          bestSetReps: Math.max(0, Math.round(Number(merged.bestSetReps) || 0)),
          bestSetVolumeKg: roundDecimal(Math.max(0, Number(merged.bestSetVolumeKg) || 0), 2),
          bestSetDate: merged.bestSetDate && isValidDateKey(merged.bestSetDate) ? merged.bestSetDate : null,
          bestSetId: cleanString(merged.bestSetId, 120) || null,
          updatedAt
        };
        break;
      }

      case "supplements": {
        const name = cleanString(merged.name, 100);
        if (!name) errors.push("Supplement name is required.");

        const schedule = normalizeSupplementSchedule(merged.schedule);
        if (schedule.type === "weekdays" && schedule.weekdays.length === 0) {
          errors.push("Select at least one weekday for a weekday schedule.");
        }
        if (schedule.type === "custom_dates" && schedule.customDates.length === 0) {
          errors.push("Add at least one valid date for a custom date schedule.");
        }

        normalized = {
          id,
          name,
          category: normalizeSupplementCategory(merged.category),
          servingDescription: cleanString(merged.servingDescription, 80, ""),
          schedule,
          active: merged.active !== undefined ? Boolean(merged.active) : true,
          notes: cleanString(merged.notes, 300, ""),
          createdDate: merged.createdDate && isValidDateKey(merged.createdDate) ? merged.createdDate : getDateKey(createdAt ? new Date(createdAt) : new Date()),
          createdAt,
          updatedAt
        };
        break;
      }

      case "supplementRecords": {
        const name = cleanString(merged.name, 100);
        if (!name) errors.push("Supplement name is required.");

        const taken = Boolean(merged.taken);

        normalized = {
          id,
          date,
          supplementId: cleanString(merged.supplementId, 120) || null,
          name,
          category: merged.category ? normalizeSupplementCategory(merged.category) : "other",
          servingDescription: cleanString(merged.servingDescription !== undefined ? merged.servingDescription : merged.dosage, 80, ""),
          dosage: cleanString(merged.dosage !== undefined ? merged.dosage : merged.servingDescription, 60, ""),
          timing: cleanString(merged.timing, 40, "anytime"),
          taken,
          completedAt: taken ? (cleanString(merged.completedAt, 64) || timestamp) : null,
          notes: cleanString(merged.notes, 300, ""),
          createdAt,
          updatedAt
        };
        break;
      }

      case "stepRecords": {
        const steps = toFiniteNumber(merged.steps);
        if (Number.isNaN(steps) || !Number.isInteger(steps) || steps < 0 || steps > 200000) {
          errors.push("Steps must be an integer between 0 and 200,000.");
        }
        const distanceKm = merged.distanceKm !== undefined && merged.distanceKm !== null && merged.distanceKm !== ""
          ? toFiniteNumber(merged.distanceKm)
          : null;
        if (distanceKm !== null && (Number.isNaN(distanceKm) || distanceKm < 0 || distanceKm > 200)) {
          errors.push("Distance (distanceKm) must be between 0 and 200.");
        }

        normalized = {
          id,
          date,
          steps: Number.isNaN(steps) ? 0 : steps,
          distanceKm: distanceKm === null || Number.isNaN(distanceKm) ? null : Math.round(distanceKm * 100) / 100,
          source: cleanString(merged.source, 40, "manual"),
          notes: cleanString(merged.notes, 300, ""),
          createdAt,
          updatedAt
        };
        break;
      }

      case "xpTransactions": {
        const amount = toFiniteNumber(merged.amount);
        if (Number.isNaN(amount) || !Number.isInteger(amount) || amount < -100000 || amount > 100000 || amount === 0) {
          errors.push("XP amount must be a non-zero integer between -100,000 and 100,000.");
        }
        const reason = cleanString(merged.reason, 180);
        if (!reason) errors.push("XP transaction reason is required.");

        const rawStatus = cleanString(merged.status, 20, amount < 0 ? "reversed" : "awarded").toLowerCase();
        const status = XP_TX_STATUSES.includes(rawStatus) ? rawStatus : (amount < 0 ? "reversed" : "awarded");

        normalized = {
          id,
          date,
          amount: Number.isNaN(amount) ? 0 : amount,
          sourceType: cleanString(merged.sourceType, 40, "manual"),
          sourceId: cleanString(merged.sourceId, 120) || null,
          eventKey: cleanString(merged.eventKey, 160) || null,
          status,
          reversesTransactionId: cleanString(merged.reversesTransactionId, 120) || null,
          reason,
          createdAt
        };
        break;
      }

      case "challenges": {
        const title = cleanString(merged.title, 120);
        if (!title) errors.push("Challenge title is required.");

        const targetValue = toFiniteNumber(merged.targetValue !== undefined ? merged.targetValue : (merged.durationDays || 7));
        const currentValue = toFiniteNumber(merged.currentValue !== undefined ? merged.currentValue : 0);
        const durationDaysRaw = merged.durationDays !== undefined ? toFiniteNumber(merged.durationDays) : Math.max(1, Math.round(targetValue || 7));
        const xpReward = toFiniteNumber(merged.xpReward !== undefined ? merged.xpReward : 150);
        const dailyObjectiveXp = toFiniteNumber(merged.dailyObjectiveXp !== undefined ? merged.dailyObjectiveXp : 10);
        const milestoneXp = toFiniteNumber(merged.milestoneXp !== undefined ? merged.milestoneXp : 50);

        if (Number.isNaN(targetValue) || targetValue <= 0 || targetValue > 10000000) {
          errors.push("Challenge targetValue must be greater than 0.");
        }
        if (Number.isNaN(durationDaysRaw) || !Number.isInteger(durationDaysRaw) || durationDaysRaw < 1 || durationDaysRaw > 365) {
          errors.push("Challenge durationDays must be an integer between 1 and 365.");
        }
        if (Number.isNaN(currentValue) || currentValue < 0) {
          errors.push("Challenge currentValue cannot be negative.");
        }
        if (Number.isNaN(xpReward) || !Number.isInteger(xpReward) || xpReward < 0 || xpReward > 100000) {
          errors.push("Challenge xpReward must be an integer between 0 and 100,000.");
        }

        const startDate = merged.startDate ? cleanString(merged.startDate, 10) : getDateKey();
        if (!isValidDateKey(startDate)) errors.push("Challenge startDate must be YYYY-MM-DD.");

        const safeStart = isValidDateKey(startDate) ? startDate : getDateKey();
        const safeDuration = !Number.isNaN(durationDaysRaw) && durationDaysRaw >= 1 ? Math.round(durationDaysRaw) : 7;
        const pausedDates = Array.isArray(merged.pausedDates)
          ? Array.from(new Set(merged.pausedDates.filter((d) => isValidDateKey(d)))).sort()
          : [];

        const computedEnd = addDaysToDateKey(safeStart, (safeDuration - 1) + pausedDates.length);
        const rawEnd = merged.endDate ? cleanString(merged.endDate, 10) : null;
        if (rawEnd !== null && !isValidDateKey(rawEnd)) errors.push("Challenge endDate must be YYYY-MM-DD.");
        const endDate = rawEnd && isValidDateKey(rawEnd) ? rawEnd : computedEnd;

        const rawStatus = cleanString(merged.status, 20, "active").toLowerCase();
        const status = CHALLENGE_STATUSES.includes(rawStatus) ? rawStatus : "active";
        const rawType = cleanString(merged.challengeType, 24, "custom").toLowerCase();
        const challengeType = CHALLENGE_TYPES.includes(rawType) ? rawType : "custom";

        normalized = {
          id,
          title,
          challengeType,
          category: cleanString(merged.category, 40, "challenge"),
          description: cleanString(merged.description, 400, ""),
          durationDays: safeDuration,
          targetValue: Number.isNaN(targetValue) ? safeDuration : targetValue,
          currentValue: Number.isNaN(currentValue) ? 0 : currentValue,
          xpReward: Number.isNaN(xpReward) ? 0 : xpReward,
          dailyObjectiveXp: !Number.isNaN(dailyObjectiveXp) && dailyObjectiveXp >= 0 ? Math.round(dailyObjectiveXp) : 10,
          milestoneXp: !Number.isNaN(milestoneXp) && milestoneXp >= 0 ? Math.round(milestoneXp) : 50,
          startDate: safeStart,
          endDate,
          pausedDates,
          rulesSnapshot: normalizeChallengeRulesSnapshot(merged.rulesSnapshot),
          status,
          startedAt: cleanString(merged.startedAt, 64) || (status === "active" || status === "completed" ? createdAt : null),
          pausedAt: status === "paused" ? (cleanString(merged.pausedAt, 64) || timestamp) : null,
          completedAt: status === "completed" ? (cleanString(merged.completedAt, 64) || timestamp) : null,
          abandonedAt: status === "abandoned" ? (cleanString(merged.abandonedAt, 64) || timestamp) : null,
          createdAt,
          updatedAt
        };
        break;
      }

      case "achievements": {
        const title = cleanString(merged.title, 120);
        const code = cleanString(merged.code, 60);
        if (!title) errors.push("Achievement title is required.");
        if (!code) errors.push("Achievement code is required.");

        const unlocked = Boolean(merged.unlocked);
        const unlockedDate = unlocked
          ? (merged.unlockedDate && isValidDateKey(merged.unlockedDate) ? merged.unlockedDate : getDateKey())
          : null;

        normalized = {
          id,
          code,
          title,
          description: cleanString(merged.description, 400, ""),
          category: cleanString(merged.category, 40, "milestone"),
          unlocked,
          unlockedAt: unlocked ? (cleanString(merged.unlockedAt, 64) || timestamp) : null,
          unlockedDate,
          createdAt,
          updatedAt
        };
        break;
      }

      default:
        errors.push(`Unknown collection: ${collection}`);
    }

    if (errors.length > 0) {
      return { ok: false, data: null, errors };
    }

    return { ok: true, data: normalized, errors: [] };
  }

  // --------------------------------------------------------------------------
  // State Integrity & Migration Engine
  // --------------------------------------------------------------------------

  /**
   * Migration registry keyed by target version.
   * When SCHEMA_VERSION bumps to 2, add:
   *   2: (state) => { ... return upgradedState; }
   */
  const MIGRATIONS = Object.freeze({
    // v1 -> v2: Add separate customFoods library & basis-aware foodEntries
    2: (state) => {
      const upgraded = clone(state);
      if (!Array.isArray(upgraded.customFoods)) {
        upgraded.customFoods = [];
      }
      if (isPlainObject(upgraded.foodEntries)) {
        Object.keys(upgraded.foodEntries).forEach((dateKey) => {
          const list = upgraded.foodEntries[dateKey];
          if (!Array.isArray(list)) return;
          upgraded.foodEntries[dateKey] = list.map((entry) => {
            if (!isPlainObject(entry)) return entry;
            const qty = toFiniteNumber(entry.quantity !== undefined ? entry.quantity : (entry.servings || 1));
            const safeQty = !Number.isNaN(qty) && qty > 0 ? qty : 1;
            const basis = entry.basis ? normalizeBasis(entry.basis) : "perServing";
            const div = basis === "per100g" ? safeQty / 100 : safeQty;
            return {
              ...entry,
              mealType: normalizeMealType(entry.mealType),
              basis,
              quantity: safeQty,
              unitCalories: entry.unitCalories !== undefined ? entry.unitCalories : roundDecimal((Number(entry.calories) || 0) / div, 2),
              unitProtein: entry.unitProtein !== undefined ? entry.unitProtein : roundDecimal((Number(entry.protein) || 0) / div, 2),
              unitCarbs: entry.unitCarbs !== undefined ? entry.unitCarbs : roundDecimal((Number(entry.carbs) || 0) / div, 2),
              unitFats: entry.unitFats !== undefined ? entry.unitFats : roundDecimal((Number(entry.fats) || 0) / div, 2)
            };
          });
        });
      }
      return upgraded;
    },

    // v2 -> v3: Add exerciseLibrary, workoutRoutines, personalRecords & workout status fields
    3: (state) => {
      const upgraded = clone(state);
      const ts = nowIso();
      if (!Array.isArray(upgraded.exerciseLibrary) || upgraded.exerciseLibrary.length === 0) {
        upgraded.exerciseLibrary = buildStarterExerciseRecords(ts);
      } else {
        const existingIds = new Set(upgraded.exerciseLibrary.map((e) => e && e.id));
        buildStarterExerciseRecords(ts).forEach((starter) => {
          if (!existingIds.has(starter.id)) {
            upgraded.exerciseLibrary.push(starter);
          }
        });
      }
      if (!Array.isArray(upgraded.workoutRoutines)) {
        upgraded.workoutRoutines = [];
      }
      if (!Array.isArray(upgraded.personalRecords)) {
        upgraded.personalRecords = [];
      }
      if (isPlainObject(upgraded.workoutRecords)) {
        Object.keys(upgraded.workoutRecords).forEach((dateKey) => {
          const list = upgraded.workoutRecords[dateKey];
          if (!Array.isArray(list)) return;
          upgraded.workoutRecords[dateKey] = list.map((wrk) => {
            if (!isPlainObject(wrk)) return wrk;
            const status = normalizeWorkoutStatus(wrk.status, wrk.completed);
            return {
              ...wrk,
              status,
              completed: status === "completed",
              routineId: wrk.routineId || null,
              startedAt: wrk.startedAt || wrk.createdAt || ts,
              completedAt: status === "completed" ? (wrk.completedAt || wrk.updatedAt || ts) : null,
              cancelledAt: status === "cancelled" ? (wrk.cancelledAt || wrk.updatedAt || ts) : null,
              exerciseNotes: isPlainObject(wrk.exerciseNotes) ? wrk.exerciseNotes : {}
            };
          });
        });
      }
      return upgraded;
    },

    // v3 -> v4: Add supplements definitions collection & snapshot metadata on supplementRecords
    4: (state) => {
      const upgraded = clone(state);
      const ts = nowIso();
      if (!Array.isArray(upgraded.supplements)) {
        upgraded.supplements = [];
      }
      if (isPlainObject(upgraded.supplementRecords)) {
        Object.keys(upgraded.supplementRecords).forEach((dateKey) => {
          const list = upgraded.supplementRecords[dateKey];
          if (!Array.isArray(list)) return;
          upgraded.supplementRecords[dateKey] = list.map((rec) => {
            if (!isPlainObject(rec)) return rec;
            return {
              ...rec,
              supplementId: rec.supplementId || null,
              category: rec.category ? normalizeSupplementCategory(rec.category) : "other",
              servingDescription: rec.servingDescription !== undefined ? rec.servingDescription : (rec.dosage || ""),
              completedAt: rec.taken ? (rec.completedAt || rec.updatedAt || ts) : null
            };
          });
        });
      }
      return upgraded;
    },

    // v4 -> v5: Add rpgConfig & auditable status/eventKey fields on xpTransactions
    5: (state) => {
      const upgraded = clone(state);
      upgraded.rpgConfig = normalizeRpgConfig(upgraded.rpgConfig);
      if (isPlainObject(upgraded.xpTransactions)) {
        Object.keys(upgraded.xpTransactions).forEach((dateKey) => {
          const list = upgraded.xpTransactions[dateKey];
          if (!Array.isArray(list)) return;
          upgraded.xpTransactions[dateKey] = list.map((tx) => {
            if (!isPlainObject(tx)) return tx;
            const amount = Number(tx.amount) || 0;
            return {
              ...tx,
              eventKey: tx.eventKey || null,
              status: XP_TX_STATUSES.includes(tx.status) ? tx.status : (amount < 0 ? "reversed" : "awarded"),
              reversesTransactionId: tx.reversesTransactionId || null
            };
          });
        });
      }
      return upgraded;
    },

    // v5 -> v6: Add challenge snapshot rules, lifecycle fields & pause tracking
    6: (state) => {
      const upgraded = clone(state);
      if (Array.isArray(upgraded.challenges)) {
        upgraded.challenges = upgraded.challenges.map((c) => {
          if (!isPlainObject(c)) return c;
          const dur = Number.isInteger(c.durationDays) && c.durationDays >= 1
            ? c.durationDays
            : Math.max(1, Math.round(Number(c.targetValue) || 7));
          const start = isValidDateKey(c.startDate) ? c.startDate : getDateKey();
          const pausedDates = Array.isArray(c.pausedDates) ? c.pausedDates.filter((d) => isValidDateKey(d)) : [];
          return {
            ...c,
            durationDays: dur,
            challengeType: CHALLENGE_TYPES.includes(c.challengeType) ? c.challengeType : "custom",
            pausedDates,
            endDate: isValidDateKey(c.endDate) ? c.endDate : addDaysToDateKey(start, (dur - 1) + pausedDates.length),
            rulesSnapshot: normalizeChallengeRulesSnapshot(c.rulesSnapshot || state.targets),
            dailyObjectiveXp: Number.isInteger(c.dailyObjectiveXp) ? c.dailyObjectiveXp : 10,
            milestoneXp: Number.isInteger(c.milestoneXp) ? c.milestoneXp : 50
          };
        });
      }
      return upgraded;
    }
  });

  function sanitizeStateShape(raw) {
    if (!isPlainObject(raw)) {
      return { ok: false, state: null, error: "Root data must be a JSON object." };
    }

    const base = createEmptyState();
    const version = Number.isInteger(raw.schemaVersion) ? raw.schemaVersion : 0;

    if (version > SCHEMA_VERSION) {
      return {
        ok: false,
        state: null,
        error: `Unsupported future schema version (${version}). Current app supports up to v${SCHEMA_VERSION}.`
      };
    }

    const state = {
      app: APP_ID,
      schemaVersion: version || SCHEMA_VERSION,
      meta: isPlainObject(raw.meta)
        ? {
            createdAt: cleanString(raw.meta.createdAt, 64) || base.meta.createdAt,
            updatedAt: cleanString(raw.meta.updatedAt, 64) || base.meta.updatedAt,
            lastMigratedAt: cleanString(raw.meta.lastMigratedAt, 64) || base.meta.lastMigratedAt,
            migrationHistory: Array.isArray(raw.meta.migrationHistory) ? clone(raw.meta.migrationHistory) : []
          }
        : base.meta,
      profile: isPlainObject(raw.profile)
        ? {
            id: cleanString(raw.profile.id, 120) || base.profile.id,
            displayName: cleanString(raw.profile.displayName, 60) || base.profile.displayName,
            title: cleanString(raw.profile.title, 60) || base.profile.title,
            unitSystem: raw.profile.unitSystem === "imperial" ? "imperial" : "metric",
            createdAt: cleanString(raw.profile.createdAt, 64) || base.profile.createdAt,
            updatedAt: cleanString(raw.profile.updatedAt, 64) || base.profile.updatedAt
          }
        : base.profile,
      targets: { ...base.targets },
      rpgConfig: normalizeRpgConfig(raw.rpgConfig),
      nutritionRecords: {},
      foodEntries: {},
      workoutRecords: {},
      exerciseSets: {},
      supplementRecords: {},
      stepRecords: {},
      xpTransactions: {},
      customFoods: [],
      exerciseLibrary: [],
      workoutRoutines: [],
      personalRecords: [],
      supplements: [],
      challenges: [],
      achievements: []
    };

    // Safely apply targets
    if (isPlainObject(raw.targets)) {
      Object.keys(TARGET_LIMITS).forEach((key) => {
        const rule = TARGET_LIMITS[key];
        const num = toFiniteNumber(raw.targets[key]);
        if (!Number.isNaN(num) && Number.isInteger(num)) {
          state.targets[key] = clampNumber(num, rule.min, rule.max);
        }
      });
      state.targets.updatedAt = cleanString(raw.targets.updatedAt, 64) || base.targets.updatedAt;
    }

    // Safely copy date-grouped collections
    const skipped = [];
    DATE_GROUPED_COLLECTIONS.forEach((col) => {
      const source = raw[col];
      if (!isPlainObject(source)) return;
      Object.keys(source).forEach((dateKey) => {
        if (!isValidDateKey(dateKey) || !Array.isArray(source[dateKey])) {
          skipped.push(`${col}.${dateKey}`);
          return;
        }
        const validItems = [];
        source[dateKey].forEach((entry) => {
          const check = validateAndNormalizeRecord(col, { ...entry, date: dateKey });
          if (check.ok) {
            validItems.push(check.data);
          } else {
            skipped.push(`${col}.${dateKey}`);
          }
        });
        if (validItems.length > 0) {
          state[col][dateKey] = validItems;
        }
      });
    });

    // Safely copy list collections
    LIST_COLLECTIONS.forEach((col) => {
      const source = raw[col];
      if (!Array.isArray(source)) return;
      source.forEach((entry) => {
        const check = validateAndNormalizeRecord(col, entry);
        if (check.ok) {
          state[col].push(check.data);
        } else {
          skipped.push(col);
        }
      });
    });

    return { ok: true, state, skippedCount: skipped.length, skipped, error: null };
  }

  function migrateState(raw) {
    if (!isPlainObject(raw)) {
      return { ok: false, state: null, migrated: false, error: "Cannot migrate non-object state." };
    }

    let current = clone(raw);
    const startVersion = Number.isInteger(current.schemaVersion) ? current.schemaVersion : 0;

    if (startVersion > SCHEMA_VERSION) {
      return {
        ok: false,
        state: null,
        migrated: false,
        error: `Data schema v${startVersion} is newer than supported v${SCHEMA_VERSION}.`
      };
    }

    let migrated = false;
    let version = startVersion < 1 ? 1 : startVersion;

    while (version < SCHEMA_VERSION) {
      const nextVersion = version + 1;
      const migrator = MIGRATIONS[nextVersion];
      if (typeof migrator === "function") {
        current = migrator(current);
        migrated = true;
      }
      current.schemaVersion = nextVersion;
      if (!isPlainObject(current.meta)) current.meta = {};
      if (!Array.isArray(current.meta.migrationHistory)) current.meta.migrationHistory = [];
      current.meta.migrationHistory.push({
        from: version,
        to: nextVersion,
        at: nowIso()
      });
      current.meta.lastMigratedAt = nowIso();
      version = nextVersion;
    }

    if (startVersion !== SCHEMA_VERSION) {
      current.schemaVersion = SCHEMA_VERSION;
      migrated = true;
    }

    const sanitized = sanitizeStateShape(current);
    if (!sanitized.ok) {
      return { ok: false, state: null, migrated: false, error: sanitized.error };
    }

    return {
      ok: true,
      state: sanitized.state,
      migrated,
      fromVersion: startVersion,
      toVersion: SCHEMA_VERSION,
      skippedCount: sanitized.skippedCount,
      error: null
    };
  }

  function countRecords(state) {
    const counts = {};
    let total = 0;

    DATE_GROUPED_COLLECTIONS.forEach((col) => {
      let colCount = 0;
      const group = state && isPlainObject(state[col]) ? state[col] : {};
      Object.keys(group).forEach((dateKey) => {
        if (Array.isArray(group[dateKey])) {
          colCount += group[dateKey].length;
        }
      });
      counts[col] = colCount;
      total += colCount;
    });

    LIST_COLLECTIONS.forEach((col) => {
      const colCount = state && Array.isArray(state[col]) ? state[col].length : 0;
      counts[col] = colCount;
      total += colCount;
    });

    return { counts, total };
  }

  window.BeastSchema = {
    APP_ID,
    SCHEMA_VERSION,
    STORAGE_KEYS,
    DATE_GROUPED_COLLECTIONS,
    LIST_COLLECTIONS,
    ALL_COLLECTIONS,
    ID_PREFIXES,
    TARGET_LIMITS,
    DEFAULT_TARGETS,
    DEFAULT_RPG_REWARDS,
    DEFAULT_RPG_CONFIG,
    XP_TX_STATUSES,
    CHALLENGE_STATUSES,
    CHALLENGE_TYPES,
    addDaysToDateKey,
    normalizeChallengeRulesSnapshot,
    createDefaultRpgConfig,
    normalizeRpgConfig,
    MEAL_CATEGORIES,
    NUTRITION_BASES,
    NUTRITION_LIMITS,
    EXERCISE_CATEGORIES,
    WORKOUT_STATUSES,
    STARTER_EXERCISES,
    SUPPLEMENT_CATEGORIES,
    SCHEDULE_TYPES,
    normalizeSupplementSchedule,
    normalizeSupplementCategory,
    normalizeExerciseCategory,
    normalizeWorkoutStatus,
    buildStarterExerciseRecords,
    roundDecimal,
    normalizeMealType,
    normalizeBasis,
    computeNutritionFromBasis,
    generateId,
    nowIso,
    getDateKey,
    isValidDateKey,
    isPlainObject,
    clone,
    createEmptyState,
    validateTargets,
    validateProfilePatch,
    validateAndNormalizeRecord,
    sanitizeStateShape,
    migrateState,
    countRecords
  };
})(window);
