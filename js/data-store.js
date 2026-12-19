/**
 * BEAST MODE — Phase 2 Centralized Data Architecture & Storage Engine
 *
 * Exposes window.BeastDB:
 *  - Safe versioned initialization with malformed-data quarantine
 *  - Migration-ready load pipeline
 *  - Date-grouped historical record persistence (YYYY-MM-DD)
 *  - Full CRUD across all 11 structured collections
 *  - Profile & fitness targets configuration
 *  - JSON export & import (merge-by-default overwrite protection)
 *  - Backup snapshot & restore system
 *  - Observer subscriptions for future Phase 3+ UI modules
 */

(function (window) {
  "use strict";

  const Storage = window.BeastStorage;
  const Schema = window.BeastSchema;

  if (!Storage || !Schema) {
    throw new Error("BeastDB requires js/storage.js and js/schema.js to load first.");
  }

  const MAX_BACKUPS = 10;
  const listeners = new Set();

  let state = null;
  let lastWarning = null;
  let recoveryMode = false;

  // --------------------------------------------------------------------------
  // Internal Persistence Helpers
  // --------------------------------------------------------------------------

  function notify(eventType, detail) {
    listeners.forEach((listener) => {
      try {
        listener({ type: eventType, detail: detail || null, health: getHealthStatus() });
      } catch (error) {
        // Never allow a subscriber exception to corrupt storage writes.
      }
    });
  }

  function persistState(nextState) {
    const candidate = Schema.clone(nextState);
    candidate.meta = candidate.meta || {};
    candidate.meta.updatedAt = Schema.nowIso();

    const writeResult = Storage.writeJson(Schema.STORAGE_KEYS.DATA, candidate);
    if (!writeResult.ok) {
      return { ok: false, error: writeResult.error };
    }

    state = candidate;
    recoveryMode = false;
    return { ok: true, error: null };
  }

  function readBackupsArray() {
    const res = Storage.readJson(Schema.STORAGE_KEYS.BACKUPS);
    if (!res.ok || !res.exists || !Array.isArray(res.data)) {
      return [];
    }
    return res.data.filter(
      (b) => Schema.isPlainObject(b) && typeof b.id === "string" && Schema.isPlainObject(b.data)
    );
  }

  function writeBackupsArray(backups) {
    const trimmed = backups.slice(0, MAX_BACKUPS);
    const res = Storage.writeJson(Schema.STORAGE_KEYS.BACKUPS, trimmed);
    if (!res.ok) {
      return { ok: false, error: res.error };
    }
    return { ok: true, backups: trimmed, error: null };
  }

  function quarantineRaw(rawValue, reason) {
    const existing = Storage.readJson(Schema.STORAGE_KEYS.CORRUPT_QUARANTINE);
    const entries = existing.ok && Array.isArray(existing.data) ? existing.data : [];
    entries.unshift({
      at: Schema.nowIso(),
      reason: String(reason || "Malformed storage payload"),
      raw: typeof rawValue === "string" ? rawValue.slice(0, 50000) : String(rawValue)
    });
    Storage.writeJson(Schema.STORAGE_KEYS.CORRUPT_QUARANTINE, entries.slice(0, 5));
  }

  // --------------------------------------------------------------------------
  // Initialization & Migration
  // --------------------------------------------------------------------------

  function init() {
    lastWarning = null;
    recoveryMode = false;

    const loadRes = Storage.readJson(Schema.STORAGE_KEYS.DATA);

    // Case 1: Empty storage — create initial v1 state cleanly
    if (loadRes.ok && !loadRes.exists) {
      const fresh = Schema.createEmptyState();
      const saved = persistState(fresh);
      if (!saved.ok) {
        state = fresh;
        lastWarning = saved.error;
      }
      notify("init", { status: "created" });
      return { ok: true, status: "created", warning: lastWarning };
    }

    // Case 2: Storage read error or malformed JSON — quarantine without wiping raw data
    if (!loadRes.ok) {
      if (loadRes.exists && loadRes.raw !== null) {
        quarantineRaw(loadRes.raw, loadRes.error);
      }
      recoveryMode = true;
      lastWarning = `Existing data could not be parsed (${loadRes.error}). Raw bytes were quarantined safely.`;
      // Keep clean in-memory state WITHOUT overwriting the raw storage key automatically
      state = Schema.createEmptyState();
      notify("init", { status: "recovery", warning: lastWarning });
      return { ok: false, status: "recovery", error: lastWarning };
    }

    // Case 3: Existing JSON found — migrate and validate
    const migration = Schema.migrateState(loadRes.data);
    if (!migration.ok) {
      quarantineRaw(loadRes.raw, migration.error);
      recoveryMode = true;
      lastWarning = `Existing data failed validation (${migration.error}). Raw bytes were quarantined safely.`;
      state = Schema.createEmptyState();
      notify("init", { status: "recovery", warning: lastWarning });
      return { ok: false, status: "recovery", error: lastWarning };
    }

    if (migration.migrated) {
      // Snapshot pre-migration payload safely BEFORE persisting upgraded schema
      // (skipEnsureReady prevents re-entrant init() recursion when migrating on cold start)
      createBackup(`Pre-migration backup (v${migration.fromVersion} → v${migration.toVersion})`, loadRes.data, true);
      const saved = persistState(migration.state);
      if (!saved.ok) {
        state = migration.state;
        lastWarning = saved.error;
      }
      notify("init", { status: "migrated", fromVersion: migration.fromVersion, toVersion: migration.toVersion });
      return { ok: true, status: "migrated", fromVersion: migration.fromVersion, toVersion: migration.toVersion };
    }

    // Valid existing v1 data — preserve untouched!
    state = migration.state;
    if (migration.skippedCount > 0) {
      lastWarning = `${migration.skippedCount} invalid record(s) were skipped during validation.`;
    }
    notify("init", { status: "loaded", warning: lastWarning });
    return { ok: true, status: "loaded", warning: lastWarning };
  }

  function ensureReady() {
    if (!state) {
      init();
    }
  }

  // --------------------------------------------------------------------------
  // Profile & Fitness Targets
  // --------------------------------------------------------------------------

  function getProfile() {
    ensureReady();
    return Schema.clone(state.profile);
  }

  function updateProfile(patch) {
    ensureReady();
    const validation = Schema.validateProfilePatch(patch);
    if (!validation.ok) {
      return { ok: false, data: null, error: validation.errors[0], errors: validation.errors };
    }

    const next = Schema.clone(state);
    next.profile = {
      ...next.profile,
      ...validation.data,
      updatedAt: Schema.nowIso()
    };

    const saved = persistState(next);
    if (!saved.ok) {
      return { ok: false, data: null, error: saved.error, errors: [saved.error] };
    }

    notify("profile:updated", next.profile);
    return { ok: true, data: Schema.clone(next.profile), error: null, errors: [] };
  }

  function getTargets() {
    ensureReady();
    return Schema.clone(state.targets);
  }

  function updateTargets(patch, options) {
    ensureReady();
    const opts = options || {};
    const validation = Schema.validateTargets(patch, { partial: opts.partial !== false });
    if (!validation.ok) {
      return { ok: false, data: null, error: validation.errors[0], errors: validation.errors };
    }

    const next = Schema.clone(state);
    next.targets = {
      ...next.targets,
      ...validation.data,
      updatedAt: Schema.nowIso()
    };

    const saved = persistState(next);
    if (!saved.ok) {
      return { ok: false, data: null, error: saved.error, errors: [saved.error] };
    }

    notify("targets:updated", next.targets);
    return { ok: true, data: Schema.clone(next.targets), error: null, errors: [] };
  }

  // --------------------------------------------------------------------------
  // Date-Grouped Collection CRUD
  // --------------------------------------------------------------------------

  function assertDateCollection(collection) {
    if (!Schema.DATE_GROUPED_COLLECTIONS.includes(collection)) {
      return { ok: false, error: `'${collection}' is not a valid date-grouped collection.` };
    }
    return { ok: true, error: null };
  }

  function locateDailyRecord(collection, id) {
    const group = state[collection];
    const dates = Object.keys(group);
    for (let i = 0; i < dates.length; i += 1) {
      const dateKey = dates[i];
      const bucket = group[dateKey];
      if (!Array.isArray(bucket)) continue;
      const index = bucket.findIndex((item) => item.id === id);
      if (index !== -1) {
        return { dateKey, index, record: bucket[index] };
      }
    }
    return null;
  }

  function createDailyRecord(collection, dateInput, payload) {
    ensureReady();
    const colCheck = assertDateCollection(collection);
    if (!colCheck.ok) {
      return { ok: false, data: null, error: colCheck.error, errors: [colCheck.error] };
    }

    const dateKey = dateInput !== undefined && dateInput !== null ? dateInput : Schema.getDateKey();
    if (!Schema.isValidDateKey(dateKey)) {
      const err = "Date must be in YYYY-MM-DD format.";
      return { ok: false, data: null, error: err, errors: [err] };
    }

    const mergedPayload = { ...(Schema.isPlainObject(payload) ? payload : {}), date: dateKey };
    const validated = Schema.validateAndNormalizeRecord(collection, mergedPayload, { date: dateKey });
    if (!validated.ok) {
      return { ok: false, data: null, error: validated.errors[0], errors: validated.errors };
    }

    // Prevent accidental duplicate ID overwrite
    if (locateDailyRecord(collection, validated.data.id)) {
      const err = `A record with id '${validated.data.id}' already exists in ${collection}.`;
      return { ok: false, data: null, error: err, errors: [err] };
    }

    const next = Schema.clone(state);
    if (!Array.isArray(next[collection][dateKey])) {
      next[collection][dateKey] = [];
    }
    next[collection][dateKey].push(validated.data);

    const saved = persistState(next);
    if (!saved.ok) {
      return { ok: false, data: null, error: saved.error, errors: [saved.error] };
    }

    notify(`${collection}:created`, validated.data);
    return { ok: true, data: Schema.clone(validated.data), error: null, errors: [] };
  }

  function getDailyRecords(collection, dateInput) {
    ensureReady();
    const colCheck = assertDateCollection(collection);
    if (!colCheck.ok) return [];
    const dateKey = Schema.isValidDateKey(dateInput) ? dateInput : Schema.getDateKey(dateInput);
    const bucket = state[collection][dateKey];
    return Array.isArray(bucket) ? Schema.clone(bucket) : [];
  }

  function getAllRecords(collection) {
    ensureReady();
    if (Schema.LIST_COLLECTIONS.includes(collection)) {
      return Schema.clone(state[collection]);
    }
    if (!Schema.DATE_GROUPED_COLLECTIONS.includes(collection)) {
      return [];
    }
    const group = state[collection];
    const results = [];
    Object.keys(group)
      .sort()
      .forEach((dateKey) => {
        if (Array.isArray(group[dateKey])) {
          group[dateKey].forEach((entry) => results.push(Schema.clone(entry)));
        }
      });
    return results;
  }

  function getDatesWithRecords(collection) {
    ensureReady();
    const colCheck = assertDateCollection(collection);
    if (!colCheck.ok) return [];
    const group = state[collection];
    return Object.keys(group)
      .filter((dateKey) => Array.isArray(group[dateKey]) && group[dateKey].length > 0)
      .sort();
  }

  function getRecordById(collection, id) {
    ensureReady();
    if (Schema.LIST_COLLECTIONS.includes(collection)) {
      const found = state[collection].find((item) => item.id === id);
      return found ? Schema.clone(found) : null;
    }
    if (Schema.DATE_GROUPED_COLLECTIONS.includes(collection)) {
      const located = locateDailyRecord(collection, id);
      return located ? Schema.clone(located.record) : null;
    }
    return null;
  }

  function updateDailyRecord(collection, id, patch) {
    ensureReady();
    const colCheck = assertDateCollection(collection);
    if (!colCheck.ok) {
      return { ok: false, data: null, error: colCheck.error, errors: [colCheck.error] };
    }

    const located = locateDailyRecord(collection, id);
    if (!located) {
      const err = `Record '${id}' not found in ${collection}.`;
      return { ok: false, data: null, error: err, errors: [err] };
    }

    const safePatch = { ...(Schema.isPlainObject(patch) ? patch : {}), id: located.record.id };
    const validated = Schema.validateAndNormalizeRecord(collection, safePatch, {
      existing: located.record,
      date: safePatch.date !== undefined ? safePatch.date : located.dateKey
    });

    if (!validated.ok) {
      return { ok: false, data: null, error: validated.errors[0], errors: validated.errors };
    }

    const next = Schema.clone(state);
    const targetDate = validated.data.date;

    if (targetDate === located.dateKey) {
      next[collection][located.dateKey][located.index] = validated.data;
    } else {
      // Safely move record to new date bucket while preserving history cleanly
      next[collection][located.dateKey].splice(located.index, 1);
      if (next[collection][located.dateKey].length === 0) {
        delete next[collection][located.dateKey];
      }
      if (!Array.isArray(next[collection][targetDate])) {
        next[collection][targetDate] = [];
      }
      next[collection][targetDate].push(validated.data);
    }

    const saved = persistState(next);
    if (!saved.ok) {
      return { ok: false, data: null, error: saved.error, errors: [saved.error] };
    }

    notify(`${collection}:updated`, validated.data);
    return { ok: true, data: Schema.clone(validated.data), error: null, errors: [] };
  }

  function deleteDailyRecord(collection, id) {
    ensureReady();
    const colCheck = assertDateCollection(collection);
    if (!colCheck.ok) {
      return { ok: false, deleted: null, error: colCheck.error };
    }

    const located = locateDailyRecord(collection, id);
    if (!located) {
      return { ok: false, deleted: null, error: `Record '${id}' not found in ${collection}.` };
    }

    const next = Schema.clone(state);
    const [removed] = next[collection][located.dateKey].splice(located.index, 1);
    if (next[collection][located.dateKey].length === 0) {
      delete next[collection][located.dateKey];
    }

    const saved = persistState(next);
    if (!saved.ok) {
      return { ok: false, deleted: null, error: saved.error };
    }

    notify(`${collection}:deleted`, removed);
    return { ok: true, deleted: Schema.clone(removed), error: null };
  }

  // --------------------------------------------------------------------------
  // List Collection CRUD (Challenges, Achievements)
  // --------------------------------------------------------------------------

  function assertListCollection(collection) {
    if (!Schema.LIST_COLLECTIONS.includes(collection)) {
      return { ok: false, error: `'${collection}' is not a valid list collection.` };
    }
    return { ok: true, error: null };
  }

  function createItem(collection, payload) {
    ensureReady();
    const colCheck = assertListCollection(collection);
    if (!colCheck.ok) {
      return { ok: false, data: null, error: colCheck.error, errors: [colCheck.error] };
    }

    const validated = Schema.validateAndNormalizeRecord(collection, payload);
    if (!validated.ok) {
      return { ok: false, data: null, error: validated.errors[0], errors: validated.errors };
    }

    if (state[collection].some((item) => item.id === validated.data.id)) {
      const err = `An item with id '${validated.data.id}' already exists in ${collection}.`;
      return { ok: false, data: null, error: err, errors: [err] };
    }

    const next = Schema.clone(state);
    next[collection].push(validated.data);

    const saved = persistState(next);
    if (!saved.ok) {
      return { ok: false, data: null, error: saved.error, errors: [saved.error] };
    }

    notify(`${collection}:created`, validated.data);
    return { ok: true, data: Schema.clone(validated.data), error: null, errors: [] };
  }

  function listItems(collection) {
    ensureReady();
    const colCheck = assertListCollection(collection);
    if (!colCheck.ok) return [];
    return Schema.clone(state[collection]);
  }

  function updateItem(collection, id, patch) {
    ensureReady();
    const colCheck = assertListCollection(collection);
    if (!colCheck.ok) {
      return { ok: false, data: null, error: colCheck.error, errors: [colCheck.error] };
    }

    const index = state[collection].findIndex((item) => item.id === id);
    if (index === -1) {
      const err = `Item '${id}' not found in ${collection}.`;
      return { ok: false, data: null, error: err, errors: [err] };
    }

    const existing = state[collection][index];
    const safePatch = { ...(Schema.isPlainObject(patch) ? patch : {}), id: existing.id };
    const validated = Schema.validateAndNormalizeRecord(collection, safePatch, { existing });
    if (!validated.ok) {
      return { ok: false, data: null, error: validated.errors[0], errors: validated.errors };
    }

    const next = Schema.clone(state);
    next[collection][index] = validated.data;

    const saved = persistState(next);
    if (!saved.ok) {
      return { ok: false, data: null, error: saved.error, errors: [saved.error] };
    }

    notify(`${collection}:updated`, validated.data);
    return { ok: true, data: Schema.clone(validated.data), error: null, errors: [] };
  }

  function deleteItem(collection, id) {
    ensureReady();
    const colCheck = assertListCollection(collection);
    if (!colCheck.ok) {
      return { ok: false, deleted: null, error: colCheck.error };
    }

    const index = state[collection].findIndex((item) => item.id === id);
    if (index === -1) {
      return { ok: false, deleted: null, error: `Item '${id}' not found in ${collection}.` };
    }

    const next = Schema.clone(state);
    const [removed] = next[collection].splice(index, 1);

    const saved = persistState(next);
    if (!saved.ok) {
      return { ok: false, deleted: null, error: saved.error };
    }

    notify(`${collection}:deleted`, removed);
    return { ok: true, deleted: Schema.clone(removed), error: null };
  }

  // --------------------------------------------------------------------------
  // Backup & Restore System
  // --------------------------------------------------------------------------

  function createBackup(label, customStateSnapshot, skipEnsureReady) {
    if (!skipEnsureReady) {
      ensureReady();
    }
    const snapshot = Schema.clone(customStateSnapshot || state);
    const counts = Schema.countRecords(snapshot);
    const backup = {
      id: Schema.generateId(Schema.ID_PREFIXES.backup),
      label: typeof label === "string" && label.trim() ? label.trim().slice(0, 80) : "Manual backup",
      createdAt: Schema.nowIso(),
      schemaVersion: snapshot.schemaVersion || Schema.SCHEMA_VERSION,
      totalRecords: counts.total,
      data: snapshot
    };

    const existing = readBackupsArray();
    const updated = [backup, ...existing];
    const writeRes = writeBackupsArray(updated);
    if (!writeRes.ok) {
      return { ok: false, backup: null, error: writeRes.error };
    }

    if (!skipEnsureReady) {
      notify("backup:created", { id: backup.id, label: backup.label, totalRecords: backup.totalRecords });
    }
    return {
      ok: true,
      backup: {
        id: backup.id,
        label: backup.label,
        createdAt: backup.createdAt,
        schemaVersion: backup.schemaVersion,
        totalRecords: backup.totalRecords
      },
      error: null
    };
  }

  function listBackups() {
    return readBackupsArray().map((b) => ({
      id: b.id,
      label: b.label,
      createdAt: b.createdAt,
      schemaVersion: b.schemaVersion,
      totalRecords: typeof b.totalRecords === "number" ? b.totalRecords : Schema.countRecords(b.data).total
    }));
  }

  function restoreBackup(backupId) {
    ensureReady();
    const backups = readBackupsArray();
    const target = backups.find((b) => b.id === backupId);
    if (!target) {
      return { ok: false, error: "Selected backup was not found." };
    }

    const migration = Schema.migrateState(target.data);
    if (!migration.ok) {
      return { ok: false, error: `Backup cannot be restored: ${migration.error}` };
    }

    // Automatically snapshot current state before restoring (prevents accidental loss)
    if (Schema.countRecords(state).total > 0 || !recoveryMode) {
      createBackup("Auto-backup before restore");
    }

    const saved = persistState(migration.state);
    if (!saved.ok) {
      return { ok: false, error: saved.error };
    }

    notify("backup:restored", { id: backupId, label: target.label });
    return { ok: true, restoredLabel: target.label, totalRecords: Schema.countRecords(state).total, error: null };
  }

  function deleteBackup(backupId) {
    const existing = readBackupsArray();
    const filtered = existing.filter((b) => b.id !== backupId);
    if (filtered.length === existing.length) {
      return { ok: false, error: "Backup not found." };
    }
    const writeRes = writeBackupsArray(filtered);
    if (!writeRes.ok) {
      return { ok: false, error: writeRes.error };
    }
    notify("backup:deleted", { id: backupId });
    return { ok: true, error: null };
  }

  // --------------------------------------------------------------------------
  // JSON Export & Import (Safe Merge Default)
  // --------------------------------------------------------------------------

  function exportJson(options) {
    ensureReady();
    const opts = options || {};
    const pretty = opts.pretty !== false;
    const snapshot = Schema.clone(state);
    const { counts, total } = Schema.countRecords(snapshot);

    const envelope = {
      app: Schema.APP_ID,
      formatVersion: 1,
      schemaVersion: snapshot.schemaVersion,
      exportedAt: Schema.nowIso(),
      integrity: {
        totalRecords: total,
        collections: counts
      },
      data: snapshot
    };

    return pretty ? JSON.stringify(envelope, null, 2) : JSON.stringify(envelope);
  }

  function mergeStates(existingState, incomingState) {
    const merged = Schema.clone(existingState);
    let addedCount = 0;
    let skippedDuplicates = 0;

    // Preserve existing profile/targets unless caller explicitly replaces
    Schema.DATE_GROUPED_COLLECTIONS.forEach((col) => {
      const incomingGroup = incomingState[col] || {};
      Object.keys(incomingGroup).forEach((dateKey) => {
        if (!Array.isArray(merged[col][dateKey])) {
          merged[col][dateKey] = [];
        }
        const existingIds = new Set();
        Object.keys(merged[col]).forEach((dk) => {
          merged[col][dk].forEach((r) => existingIds.add(r.id));
        });

        incomingGroup[dateKey].forEach((entry) => {
          if (existingIds.has(entry.id)) {
            skippedDuplicates += 1;
            return;
          }
          merged[col][dateKey].push(entry);
          existingIds.add(entry.id);
          addedCount += 1;
        });
      });
    });

    Schema.LIST_COLLECTIONS.forEach((col) => {
      const existingIds = new Set(merged[col].map((item) => item.id));
      incomingState[col].forEach((entry) => {
        if (existingIds.has(entry.id)) {
          skippedDuplicates += 1;
          return;
        }
        merged[col].push(entry);
        existingIds.add(entry.id);
        addedCount += 1;
      });
    });

    return { merged, addedCount, skippedDuplicates };
  }

  function importJson(jsonString, options) {
    ensureReady();
    const opts = options || {};
    const mode = opts.mode === "replace" ? "replace" : "merge";

    if (typeof jsonString !== "string" || !jsonString.trim()) {
      return { ok: false, error: "Import file is empty." };
    }

    let parsed;
    try {
      parsed = JSON.parse(jsonString);
    } catch (error) {
      return { ok: false, error: "Invalid JSON syntax. Import aborted without changing existing data." };
    }

    if (!Schema.isPlainObject(parsed)) {
      return { ok: false, error: "Import root must be a valid JSON object." };
    }

    // Accept either canonical envelope { app, data } or raw state object
    let rawState = parsed;
    if (Object.prototype.hasOwnProperty.call(parsed, "data") && Schema.isPlainObject(parsed.data)) {
      if (parsed.app && parsed.app !== Schema.APP_ID) {
        return { ok: false, error: `Unexpected app identifier '${parsed.app}'. Expected '${Schema.APP_ID}'.` };
      }
      rawState = parsed.data;
    }

    // Guard against replacing existing user data accidentally
    if (mode === "replace" && !opts.confirmReplace) {
      return {
        ok: false,
        error: "Replace mode requires explicit confirmation (confirmReplace: true) to prevent overwriting existing data."
      };
    }

    const migration = Schema.migrateState(rawState);
    if (!migration.ok) {
      return { ok: false, error: `Import validation failed: ${migration.error}` };
    }

    // Always snapshot existing state before importing
    createBackup(`Auto-backup before ${mode} import`);

    if (mode === "replace") {
      const saved = persistState(migration.state);
      if (!saved.ok) {
        return { ok: false, error: saved.error };
      }
      const stats = Schema.countRecords(state);
      notify("data:imported", { mode, totalRecords: stats.total });
      return {
        ok: true,
        mode,
        addedCount: stats.total,
        skippedDuplicates: 0,
        skippedInvalid: migration.skippedCount || 0,
        totalRecords: stats.total,
        error: null
      };
    }

    const mergeRes = mergeStates(state, migration.state);
    const saved = persistState(mergeRes.merged);
    if (!saved.ok) {
      return { ok: false, error: saved.error };
    }

    const stats = Schema.countRecords(state);
    notify("data:imported", { mode, addedCount: mergeRes.addedCount });
    return {
      ok: true,
      mode,
      addedCount: mergeRes.addedCount,
      skippedDuplicates: mergeRes.skippedDuplicates,
      skippedInvalid: migration.skippedCount || 0,
      totalRecords: stats.total,
      error: null
    };
  }

  // --------------------------------------------------------------------------
  // Diagnostics, Subscriptions & Reset
  // --------------------------------------------------------------------------

  function getHealthStatus() {
    ensureReady();
    const { counts, total } = Schema.countRecords(state);
    const dataBytes = Storage.getByteSize(Schema.STORAGE_KEYS.DATA);
    const backupBytes = Storage.getByteSize(Schema.STORAGE_KEYS.BACKUPS);
    const quarantine = Storage.readJson(Schema.STORAGE_KEYS.CORRUPT_QUARANTINE);

    return {
      storageAvailable: Storage.isAvailable,
      schemaVersion: state.schemaVersion,
      recoveryMode,
      warning: lastWarning,
      totalRecords: total,
      collections: counts,
      backupCount: readBackupsArray().length,
      quarantinedCount: quarantine.ok && Array.isArray(quarantine.data) ? quarantine.data.length : 0,
      bytesUsed: dataBytes + backupBytes,
      updatedAt: state.meta ? state.meta.updatedAt : null
    };
  }

  function resetAllData(options) {
    ensureReady();
    const opts = options || {};
    if (!opts.confirm) {
      return { ok: false, error: "Reset requires explicit confirmation ({ confirm: true })." };
    }
    if (!opts.skipBackup) {
      createBackup("Auto-backup before reset");
    }
    const fresh = Schema.createEmptyState();
    const saved = persistState(fresh);
    if (!saved.ok) {
      return { ok: false, error: saved.error };
    }
    notify("data:reset", null);
    return { ok: true, error: null };
  }

  function subscribe(listener) {
    if (typeof listener !== "function") {
      return () => {};
    }
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  // Auto-initialize once loaded
  init();

  window.BeastDB = {
    // Lifecycle
    init,
    getHealthStatus,
    subscribe,
    resetAllData,
    // Helpers
    getDateKey: Schema.getDateKey,
    generateId: Schema.generateId,
    // Profile & Fitness Targets
    getProfile,
    updateProfile,
    getTargets,
    updateTargets,
    getRpgConfig() {
      ensureReady();
      return Schema.clone(state.rpgConfig || Schema.createDefaultRpgConfig());
    },
    updateRpgConfig(patch) {
      ensureReady();
      const current = state.rpgConfig || Schema.createDefaultRpgConfig();
      const merged = {
        xpPerLevel: patch && patch.xpPerLevel !== undefined ? patch.xpPerLevel : current.xpPerLevel,
        rewards: { ...current.rewards, ...(patch && Schema.isPlainObject(patch.rewards) ? patch.rewards : {}) },
        streakActivities: { ...current.streakActivities, ...(patch && Schema.isPlainObject(patch.streakActivities) ? patch.streakActivities : {}) },
        streakRequireAll: patch && patch.streakRequireAll !== undefined ? patch.streakRequireAll : current.streakRequireAll
      };
      const next = Schema.clone(state);
      next.rpgConfig = Schema.normalizeRpgConfig(merged);
      const saved = persistState(next);
      if (!saved.ok) {
        return { ok: false, data: null, error: saved.error };
      }
      notify("rpgConfig:updated", next.rpgConfig);
      return { ok: true, data: Schema.clone(next.rpgConfig), error: null };
    },
    appendXpTransactionsBatch(txArray) {
      ensureReady();
      if (!Array.isArray(txArray) || txArray.length === 0) {
        return { ok: true, added: [], error: null };
      }
      const next = Schema.clone(state);
      const added = [];
      for (let i = 0; i < txArray.length; i += 1) {
        const check = Schema.validateAndNormalizeRecord("xpTransactions", txArray[i]);
        if (!check.ok) continue;
        const dKey = check.data.date;
        if (!Array.isArray(next.xpTransactions[dKey])) {
          next.xpTransactions[dKey] = [];
        }
        next.xpTransactions[dKey].push(check.data);
        added.push(check.data);
      }
      if (added.length === 0) {
        return { ok: true, added: [], error: null };
      }
      const saved = persistState(next);
      if (!saved.ok) {
        return { ok: false, added: [], error: saved.error };
      }
      notify("xpTransactions:batch", { count: added.length });
      return { ok: true, added: Schema.clone(added), error: null };
    },
    // Generic Date-Grouped CRUD
    createDailyRecord,
    getDailyRecords,
    getAllRecords,
    getDatesWithRecords,
    getRecordById,
    updateDailyRecord,
    deleteDailyRecord,
    // Generic List CRUD
    createItem,
    listItems,
    updateItem,
    deleteItem,
    // Domain Convenience Interfaces (Storage Only — Engines in Phase 3+)
    ensureDailyNutritionRecord(date, payload) {
      const existing = getDailyRecords("nutritionRecords", date);
      if (existing.length > 0) {
        return { ok: true, data: existing[0], created: false, error: null };
      }
      const created = createDailyRecord("nutritionRecords", date, payload || {});
      return { ...created, created: created.ok };
    },
    getFoodEntriesByDate: (date) => getDailyRecords("foodEntries", date),
    createFoodEntry: (date, payload) => createDailyRecord("foodEntries", date, payload),
    updateFoodEntry: (id, patch) => updateDailyRecord("foodEntries", id, patch),
    deleteFoodEntry: (id) => deleteDailyRecord("foodEntries", id),
    listCustomFoods: () => listItems("customFoods"),
    createCustomFood: (payload) => createItem("customFoods", payload),
    updateCustomFood: (id, patch) => updateItem("customFoods", id, patch),
    deleteCustomFood: (id) => deleteItem("customFoods", id),
    getWorkoutsByDate: (date) => getDailyRecords("workoutRecords", date),
    createWorkout: (date, payload) => createDailyRecord("workoutRecords", date, payload),
    updateWorkout: (id, patch) => updateDailyRecord("workoutRecords", id, patch),
    deleteWorkout: (id) => deleteDailyRecord("workoutRecords", id),
    getExerciseSetsByDate: (date) => getDailyRecords("exerciseSets", date),
    createExerciseSet: (date, payload) => createDailyRecord("exerciseSets", date, payload),
    updateExerciseSet: (id, patch) => updateDailyRecord("exerciseSets", id, patch),
    deleteExerciseSet: (id) => deleteDailyRecord("exerciseSets", id),
    listExercises: () => listItems("exerciseLibrary"),
    createExercise: (payload) => createItem("exerciseLibrary", payload),
    updateExercise: (id, patch) => updateItem("exerciseLibrary", id, patch),
    deleteExercise: (id) => deleteItem("exerciseLibrary", id),
    listRoutines: () => listItems("workoutRoutines"),
    createRoutine: (payload) => createItem("workoutRoutines", payload),
    updateRoutine: (id, patch) => updateItem("workoutRoutines", id, patch),
    deleteRoutine: (id) => deleteItem("workoutRoutines", id),
    listPersonalRecords: () => listItems("personalRecords"),
    replacePersonalRecords(recordsArray) {
      ensureReady();
      const valid = [];
      (Array.isArray(recordsArray) ? recordsArray : []).forEach((rec) => {
        const check = Schema.validateAndNormalizeRecord("personalRecords", rec);
        if (check.ok) valid.push(check.data);
      });
      const next = Schema.clone(state);
      next.personalRecords = valid;
      const saved = persistState(next);
      if (!saved.ok) {
        return { ok: false, data: [], error: saved.error };
      }
      notify("personalRecords:updated", { count: valid.length });
      return { ok: true, data: Schema.clone(valid), error: null };
    },
    listSupplements: () => listItems("supplements"),
    createSupplement: (payload) => createItem("supplements", payload),
    updateSupplement: (id, patch) => updateItem("supplements", id, patch),
    deleteSupplement: (id) => deleteItem("supplements", id),
    getSupplementsByDate: (date) => getDailyRecords("supplementRecords", date),
    createSupplementRecord: (date, payload) => createDailyRecord("supplementRecords", date, payload),
    updateSupplementRecord: (id, patch) => updateDailyRecord("supplementRecords", id, patch),
    deleteSupplementRecord: (id) => deleteDailyRecord("supplementRecords", id),
    getStepRecordsByDate: (date) => getDailyRecords("stepRecords", date),
    createStepRecord: (date, payload) => createDailyRecord("stepRecords", date, payload),
    updateStepRecord: (id, patch) => updateDailyRecord("stepRecords", id, patch),
    deleteStepRecord: (id) => deleteDailyRecord("stepRecords", id),
    getXpTransactionsByDate: (date) => getDailyRecords("xpTransactions", date),
    createXpTransaction: (date, payload) => createDailyRecord("xpTransactions", date, payload),
    deleteXpTransaction: (id) => deleteDailyRecord("xpTransactions", id),
    listChallenges: () => listItems("challenges"),
    createChallenge: (payload) => createItem("challenges", payload),
    updateChallenge: (id, patch) => updateItem("challenges", id, patch),
    deleteChallenge: (id) => deleteItem("challenges", id),
    listAchievements: () => listItems("achievements"),
    createAchievement: (payload) => createItem("achievements", payload),
    updateAchievement: (id, patch) => updateItem("achievements", id, patch),
    deleteAchievement: (id) => deleteItem("achievements", id),
    // Export / Import / Backup / Restore
    exportJson,
    importJson,
    createBackup,
    listBackups,
    restoreBackup,
    deleteBackup
  };
})(window);
