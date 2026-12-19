/**
 * BEAST MODE — Phase 2 Storage Layer (Low-Level Safe localStorage Wrapper)
 *
 * Extends the Phase 1 UI preference helper without breaking existing APIs.
 * Provides safe JSON read/write/remove helpers with graceful error handling
 * for quota exhaustion, private browsing, or malformed JSON.
 */

(function (window) {
  "use strict";

  const UI_PREFS_KEY = "beast_mode_ui_prefs_v1";

  const DEFAULT_PREFS = Object.freeze({
    rememberLastView: false,
    lastView: "dashboard"
  });

  function isStorageAvailable() {
    try {
      const testKey = "__bm_storage_check__";
      window.localStorage.setItem(testKey, "1");
      window.localStorage.removeItem(testKey);
      return true;
    } catch (error) {
      return false;
    }
  }

  const storageEnabled = isStorageAvailable();

  // --------------------------------------------------------------------------
  // Low-Level Safe Storage Primitives (Phase 2)
  // --------------------------------------------------------------------------

  function getRawItem(key) {
    if (!storageEnabled || typeof key !== "string" || !key) {
      return { ok: false, exists: false, value: null, error: "Storage unavailable" };
    }
    try {
      const value = window.localStorage.getItem(key);
      return { ok: true, exists: value !== null, value, error: null };
    } catch (error) {
      return { ok: false, exists: false, value: null, error: error.message || "Read failed" };
    }
  }

  function setRawItem(key, value) {
    if (!storageEnabled || typeof key !== "string" || !key) {
      return { ok: false, error: "Storage unavailable" };
    }
    try {
      window.localStorage.setItem(key, String(value));
      return { ok: true, error: null };
    } catch (error) {
      return {
        ok: false,
        error: error && error.name === "QuotaExceededError"
          ? "Browser storage quota exceeded. Export and remove old backups to free space."
          : (error.message || "Write failed")
      };
    }
  }

  function readJson(key) {
    const rawResult = getRawItem(key);
    if (!rawResult.ok) {
      return { ok: false, exists: false, data: null, raw: null, error: rawResult.error };
    }
    if (!rawResult.exists) {
      return { ok: true, exists: false, data: null, raw: null, error: null };
    }
    try {
      const data = JSON.parse(rawResult.value);
      return { ok: true, exists: true, data, raw: rawResult.value, error: null };
    } catch (error) {
      return {
        ok: false,
        exists: true,
        data: null,
        raw: rawResult.value,
        error: "Malformed JSON detected in storage"
      };
    }
  }

  function writeJson(key, value) {
    let serialized;
    try {
      serialized = JSON.stringify(value);
    } catch (error) {
      return { ok: false, error: "Data could not be serialized to JSON" };
    }
    return setRawItem(key, serialized);
  }

  function removeKey(key) {
    if (!storageEnabled || typeof key !== "string" || !key) {
      return { ok: false, error: "Storage unavailable" };
    }
    try {
      window.localStorage.removeItem(key);
      return { ok: true, error: null };
    } catch (error) {
      return { ok: false, error: error.message || "Delete failed" };
    }
  }

  function getByteSize(key) {
    const rawResult = getRawItem(key);
    if (!rawResult.ok || !rawResult.exists || typeof rawResult.value !== "string") {
      return 0;
    }
    // UTF-16 code units * 2 approximates localStorage byte footprint
    return rawResult.value.length * 2;
  }

  // --------------------------------------------------------------------------
  // Phase 1 UI Preferences API (Preserved & Backwards-Compatible)
  // --------------------------------------------------------------------------

  function loadUiPrefs() {
    const result = readJson(UI_PREFS_KEY);
    if (!result.ok || !result.exists || !result.data || typeof result.data !== "object") {
      return { ...DEFAULT_PREFS };
    }
    return {
      rememberLastView: Boolean(result.data.rememberLastView),
      lastView: typeof result.data.lastView === "string" ? result.data.lastView : "dashboard"
    };
  }

  function saveUiPrefs(partialPrefs) {
    const nextPrefs = {
      ...loadUiPrefs(),
      ...(partialPrefs && typeof partialPrefs === "object" ? partialPrefs : {})
    };
    writeJson(UI_PREFS_KEY, nextPrefs);
    return nextPrefs;
  }

  function resetUiPrefs() {
    removeKey(UI_PREFS_KEY);
    return { ...DEFAULT_PREFS };
  }

  window.BeastStorage = {
    isAvailable: storageEnabled,
    // Low-level safe primitives (Phase 2)
    getRawItem,
    setRawItem,
    readJson,
    writeJson,
    removeKey,
    getByteSize,
    // UI preferences (Phase 1 compatible)
    UI_PREFS_KEY,
    loadUiPrefs,
    saveUiPrefs,
    resetUiPrefs
  };
})(window);
