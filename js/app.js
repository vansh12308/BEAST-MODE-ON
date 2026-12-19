/**
 * BEAST MODE — Phase 1 App Controller
 * Handles view navigation, responsive sidebar drawer, URL hash sync,
 * and lightweight UI preference controls.
 */

(function () {
  "use strict";

  const VIEW_META = {
    dashboard: {
      title: "Dashboard",
      subtitle: "Daily performance overview & RPG status"
    },
    nutrition: {
      title: "Nutrition",
      subtitle: "Live calorie & macro tracking, meals & saved food library"
    },
    workouts: {
      title: "Workouts",
      subtitle: "Sessions, routines, exercise library, volume & PR tracking"
    },
    supplements: {
      title: "Supplements",
      subtitle: "Personal supplement schedules, daily checklist & intake history"
    },
    steps: {
      title: "Daily Steps",
      subtitle: "Manual daily step tracking, distance estimate & weekly chart"
    },
    challenges: {
      title: "Challenges",
      subtitle: "7, 14 & 28-day BEAST MODE challenges, calendar & live objectives"
    },
    achievements: {
      title: "Achievements & RPG",
      subtitle: "Ranks, badges, daily & weekly missions, streaks & auditable XP ledger"
    },
    analytics: {
      title: "Analytics",
      subtitle: "Cross-module trends, SVG charts, heatmaps & personal progress report"
    },
    settings: {
      title: "Settings",
      subtitle: "Fitness targets, storage engine, backups & UI preferences"
    }
  };

  const DEFAULT_VIEW = "dashboard";

  function init() {
    const sidebar = document.getElementById("sidebar");
    const sidebarBackdrop = document.getElementById("sidebarBackdrop");
    const menuToggleBtn = document.getElementById("menuToggleBtn");
    const sidebarCloseBtn = document.getElementById("sidebarCloseBtn");
    const pageTitle = document.getElementById("pageTitle");
    const pageSubtitle = document.getElementById("pageSubtitle");
    const topbarDataPillText = document.getElementById("topbarDataPillText");
    const mainContent = document.getElementById("mainContent");
    const rememberViewToggle = document.getElementById("rememberViewToggle");
    const resetUiPrefsBtn = document.getElementById("resetUiPrefsBtn");
    const settingsFeedback = document.getElementById("settingsFeedback");
    const targetsForm = document.getElementById("targetsForm");
    const targetsFeedback = document.getElementById("targetsFeedback");
    const targetCalories = document.getElementById("targetCalories");
    const targetProtein = document.getElementById("targetProtein");
    const targetCarbs = document.getElementById("targetCarbs");
    const targetFats = document.getElementById("targetFats");
    const targetSteps = document.getElementById("targetSteps");
    const dbSchemaBadge = document.getElementById("dbSchemaBadge");
    const dbWarningBanner = document.getElementById("dbWarningBanner");
    const dbTotalRecords = document.getElementById("dbTotalRecords");
    const dbBackupCount = document.getElementById("dbBackupCount");
    const dbBytesUsed = document.getElementById("dbBytesUsed");
    const exportJsonBtn = document.getElementById("exportJsonBtn");
    const importModeSelect = document.getElementById("importModeSelect");
    const importJsonInput = document.getElementById("importJsonInput");
    const createBackupBtn = document.getElementById("createBackupBtn");
    const backupList = document.getElementById("backupList");
    const dataFeedback = document.getElementById("dataFeedback");

    const navButtons = Array.from(document.querySelectorAll("[data-view-target]"));
    const jumpTriggers = Array.from(document.querySelectorAll("[data-nav-target]"));
    const views = Array.from(document.querySelectorAll(".page-view"));

    let activeView = DEFAULT_VIEW;
    let feedbackTimer = null;

    function isValidView(viewId) {
      return Object.prototype.hasOwnProperty.call(VIEW_META, viewId);
    }

    function showFeedback(message) {
      if (!settingsFeedback) return;
      settingsFeedback.textContent = message;
      if (feedbackTimer) {
        window.clearTimeout(feedbackTimer);
      }
      feedbackTimer = window.setTimeout(() => {
        settingsFeedback.textContent = "";
      }, 2800);
    }

    function setDrawerOpen(open) {
      if (!sidebar || !sidebarBackdrop || !menuToggleBtn) return;
      sidebar.classList.toggle("is-open", open);
      sidebarBackdrop.classList.toggle("is-open", open);
      sidebarBackdrop.setAttribute("aria-hidden", String(!open));
      menuToggleBtn.setAttribute("aria-expanded", String(open));
      document.body.style.overflow = open ? "hidden" : "";
    }

    function updateUrlHash(viewId) {
      const targetHash = "#" + viewId;
      if (window.location.hash !== targetHash) {
        try {
          window.history.pushState(null, "", targetHash);
        } catch (error) {
          window.location.hash = viewId;
        }
      }
    }

    function renderView(viewId, options) {
      const opts = options || {};
      const nextView = isValidView(viewId) ? viewId : DEFAULT_VIEW;
      activeView = nextView;

      // Toggle visible section
      views.forEach((section) => {
        const isMatch = section.dataset.view === nextView;
        section.hidden = !isMatch;
        section.classList.toggle("is-active", isMatch);
      });

      // Update sidebar active state
      navButtons.forEach((btn) => {
        const isMatch = btn.dataset.viewTarget === nextView;
        btn.classList.toggle("is-active", isMatch);
        if (isMatch) {
          btn.setAttribute("aria-current", "page");
        } else {
          btn.removeAttribute("aria-current");
        }
      });

      // Update header copy & document title
      const meta = VIEW_META[nextView];
      if (pageTitle) pageTitle.textContent = meta.title;
      if (pageSubtitle) pageSubtitle.textContent = meta.subtitle;
      if (topbarDataPillText) {
        topbarDataPillText.textContent = "Live Storage";
      }
      document.title = `${meta.title} — BEAST MODE`;

      // Update hash if triggered by click
      if (opts.updateHash !== false) {
        updateUrlHash(nextView);
      }

      // Persist last active view only if user opted in
      if (window.BeastStorage) {
        const prefs = window.BeastStorage.loadUiPrefs();
        if (prefs.rememberLastView) {
          window.BeastStorage.saveUiPrefs({ lastView: nextView });
        }
      }

      // Close mobile drawer on navigation
      setDrawerOpen(false);

      // Scroll back to top of main canvas smoothly on explicit navigation
      if (opts.scrollTop !== false) {
        window.scrollTo({ top: 0, behavior: "auto" });
      }

      if (opts.moveFocus && mainContent) {
        mainContent.focus({ preventScroll: true });
      }

      if (nextView === "analytics" && window.BeastAnalytics && typeof window.BeastAnalytics.refreshIfNeeded === "function") {
        window.BeastAnalytics.refreshIfNeeded();
      }
    }

    // Bind sidebar navigation clicks
    navButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.viewTarget;
        renderView(target, { updateHash: true, moveFocus: true, scrollTop: true });
      });
    });

    // Bind inline navigation links/buttons (brand logo, hero CTAs, back buttons)
    jumpTriggers.forEach((el) => {
      el.addEventListener("click", (event) => {
        event.preventDefault();
        const target = el.dataset.navTarget;
        renderView(target, { updateHash: true, moveFocus: true, scrollTop: true });
      });
    });

    // Mobile drawer controls
    if (menuToggleBtn) {
      menuToggleBtn.addEventListener("click", () => {
        const isOpen = sidebar && sidebar.classList.contains("is-open");
        setDrawerOpen(!isOpen);
      });
    }

    if (sidebarCloseBtn) {
      sidebarCloseBtn.addEventListener("click", () => setDrawerOpen(false));
    }

    if (sidebarBackdrop) {
      sidebarBackdrop.addEventListener("click", () => setDrawerOpen(false));
    }

    // Keyboard & resize handling
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && sidebar && sidebar.classList.contains("is-open")) {
        setDrawerOpen(false);
        if (menuToggleBtn) menuToggleBtn.focus();
      }
    });

    window.addEventListener("resize", () => {
      if (window.innerWidth > 1024 && sidebar && sidebar.classList.contains("is-open")) {
        setDrawerOpen(false);
      }
    });

    // Browser back/forward hash navigation
    window.addEventListener("hashchange", () => {
      const hashView = window.location.hash.replace(/^#/, "");
      if (isValidView(hashView) && hashView !== activeView) {
        renderView(hashView, { updateHash: false, moveFocus: false, scrollTop: true });
      } else if (!hashView && activeView !== DEFAULT_VIEW) {
        renderView(DEFAULT_VIEW, { updateHash: false, moveFocus: false, scrollTop: true });
      }
    });

    // Settings UI preference wiring (UI state only — no database)
    if (rememberViewToggle && window.BeastStorage) {
      const initialPrefs = window.BeastStorage.loadUiPrefs();
      rememberViewToggle.checked = initialPrefs.rememberLastView;

      rememberViewToggle.addEventListener("change", () => {
        const enabled = rememberViewToggle.checked;
        window.BeastStorage.saveUiPrefs({
          rememberLastView: enabled,
          lastView: enabled ? activeView : DEFAULT_VIEW
        });
        showFeedback(
          enabled
            ? "Preference saved: the last visited view will restore on reload."
            : "Preference updated: reloads will open on Dashboard."
        );
      });
    }

    if (resetUiPrefsBtn && window.BeastStorage) {
      resetUiPrefsBtn.addEventListener("click", () => {
        const defaults = window.BeastStorage.resetUiPrefs();
        if (rememberViewToggle) {
          rememberViewToggle.checked = defaults.rememberLastView;
        }
        showFeedback("UI preferences cleared. Stored profile, targets, and records were preserved.");
      });
    }

    // ------------------------------------------------------------------------
    // Phase 2 Settings Wiring: Fitness Targets, Export/Import, Backup/Restore
    // ------------------------------------------------------------------------

    let targetsTimer = null;
    let dataTimer = null;

    function showStatusMessage(el, message, isError, timerRef) {
      if (!el) return null;
      el.textContent = message;
      el.classList.toggle("is-error", Boolean(isError));
      if (timerRef) {
        window.clearTimeout(timerRef);
      }
      return window.setTimeout(() => {
        el.textContent = "";
        el.classList.remove("is-error");
      }, 4500);
    }

    function formatBytes(bytes) {
      if (!bytes || bytes < 1024) return `${bytes || 0} B`;
      return `${(bytes / 1024).toFixed(1)} KB`;
    }

    function formatTimestamp(iso) {
      if (!iso) return "Unknown time";
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return iso;
      return d.toLocaleString();
    }

    function syncTargetsForm() {
      if (!window.BeastDB) return;
      const targets = window.BeastDB.getTargets();
      if (targetCalories) targetCalories.value = targets.calories;
      if (targetProtein) targetProtein.value = targets.protein;
      if (targetCarbs) targetCarbs.value = targets.carbs;
      if (targetFats) targetFats.value = targets.fats;
      if (targetSteps) targetSteps.value = targets.steps;
    }

    function renderBackupList() {
      if (!backupList || !window.BeastDB) return;
      const backups = window.BeastDB.listBackups();
      backupList.innerHTML = "";

      if (backups.length === 0) {
        const empty = document.createElement("li");
        empty.className = "backup-empty";
        empty.textContent = "No local backups created yet. Click \"Create Backup\" to capture a snapshot.";
        backupList.appendChild(empty);
        return;
      }

      backups.forEach((b) => {
        const li = document.createElement("li");
        li.className = "backup-item";

        const meta = document.createElement("div");
        meta.className = "backup-meta";

        const label = document.createElement("span");
        label.className = "backup-label";
        label.textContent = b.label;

        const sub = document.createElement("span");
        sub.className = "backup-sub";
        sub.textContent = `${formatTimestamp(b.createdAt)} · ${b.totalRecords} record(s) · v${b.schemaVersion}`;

        meta.appendChild(label);
        meta.appendChild(sub);

        const actions = document.createElement("div");
        actions.className = "backup-actions";

        const restoreBtn = document.createElement("button");
        restoreBtn.type = "button";
        restoreBtn.className = "btn btn-ghost btn-sm";
        restoreBtn.textContent = "Restore";
        restoreBtn.addEventListener("click", () => {
          const confirmed = window.confirm(
            `Restore backup "${b.label}"? A safety backup of your current data will be created first.`
          );
          if (!confirmed) return;
          const res = window.BeastDB.restoreBackup(b.id);
          if (res.ok) {
            dataTimer = showStatusMessage(
              dataFeedback,
              `Restored "${res.restoredLabel}" (${res.totalRecords} record(s)).`,
              false,
              dataTimer
            );
            syncTargetsForm();
            renderStorageHealth();
          } else {
            dataTimer = showStatusMessage(dataFeedback, res.error, true, dataTimer);
          }
        });

        const deleteBtn = document.createElement("button");
        deleteBtn.type = "button";
        deleteBtn.className = "btn btn-danger-ghost btn-sm";
        deleteBtn.textContent = "Delete";
        deleteBtn.addEventListener("click", () => {
          const res = window.BeastDB.deleteBackup(b.id);
          if (res.ok) {
            dataTimer = showStatusMessage(dataFeedback, "Backup snapshot deleted.", false, dataTimer);
            renderStorageHealth();
          } else {
            dataTimer = showStatusMessage(dataFeedback, res.error, true, dataTimer);
          }
        });

        actions.appendChild(restoreBtn);
        actions.appendChild(deleteBtn);
        li.appendChild(meta);
        li.appendChild(actions);
        backupList.appendChild(li);
      });
    }

    function renderStorageHealth() {
      if (!window.BeastDB) return;
      const health = window.BeastDB.getHealthStatus();
      if (dbSchemaBadge) dbSchemaBadge.textContent = `Schema v${health.schemaVersion}`;
      if (dbTotalRecords) dbTotalRecords.textContent = String(health.totalRecords);
      if (dbBackupCount) dbBackupCount.textContent = String(health.backupCount);
      if (dbBytesUsed) dbBytesUsed.textContent = formatBytes(health.bytesUsed);

      if (dbWarningBanner) {
        if (health.warning) {
          dbWarningBanner.hidden = false;
          dbWarningBanner.textContent = health.warning;
        } else {
          dbWarningBanner.hidden = true;
          dbWarningBanner.textContent = "";
        }
      }

      renderBackupList();
    }

    if (window.BeastDB) {
      syncTargetsForm();
      renderStorageHealth();

      window.BeastDB.subscribe(() => {
        renderStorageHealth();
      });

      if (targetsForm) {
        targetsForm.addEventListener("submit", (event) => {
          event.preventDefault();
          const result = window.BeastDB.updateTargets({
            calories: targetCalories ? targetCalories.value : "",
            protein: targetProtein ? targetProtein.value : "",
            carbs: targetCarbs ? targetCarbs.value : "",
            fats: targetFats ? targetFats.value : "",
            steps: targetSteps ? targetSteps.value : ""
          });

          if (!result.ok) {
            targetsTimer = showStatusMessage(targetsFeedback, result.errors.join(" "), true, targetsTimer);
            return;
          }

          targetsTimer = showStatusMessage(
            targetsFeedback,
            "Targets saved to localStorage.",
            false,
            targetsTimer
          );
        });
      }

      if (exportJsonBtn) {
        exportJsonBtn.addEventListener("click", () => {
          try {
            const payload = window.BeastDB.exportJson({ pretty: true });
            const blob = new Blob([payload], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `beast-mode-export-${window.BeastDB.getDateKey()}.json`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
            dataTimer = showStatusMessage(dataFeedback, "JSON export downloaded.", false, dataTimer);
          } catch (error) {
            dataTimer = showStatusMessage(dataFeedback, "Failed to export JSON file.", true, dataTimer);
          }
        });
      }

      if (importJsonInput) {
        importJsonInput.addEventListener("change", () => {
          const file = importJsonInput.files && importJsonInput.files[0];
          if (!file) return;

          const mode = importModeSelect ? importModeSelect.value : "merge";
          if (mode === "replace") {
            const confirmed = window.confirm(
              "Replace ALL current BEAST MODE data with this JSON file? A safety backup will be created first."
            );
            if (!confirmed) {
              importJsonInput.value = "";
              return;
            }
          }

          const reader = new FileReader();
          reader.onload = () => {
            const res = window.BeastDB.importJson(String(reader.result || ""), {
              mode,
              confirmReplace: mode === "replace"
            });
            importJsonInput.value = "";
            if (!res.ok) {
              dataTimer = showStatusMessage(dataFeedback, res.error, true, dataTimer);
              return;
            }
            syncTargetsForm();
            renderStorageHealth();
            dataTimer = showStatusMessage(
              dataFeedback,
              mode === "replace"
                ? `Import replaced data (${res.totalRecords} record(s)).`
                : `Merged ${res.addedCount} new record(s) (${res.skippedDuplicates} duplicate(s) skipped).`,
              false,
              dataTimer
            );
          };
          reader.onerror = () => {
            importJsonInput.value = "";
            dataTimer = showStatusMessage(dataFeedback, "Could not read selected file.", true, dataTimer);
          };
          reader.readAsText(file);
        });
      }

      if (createBackupBtn) {
        createBackupBtn.addEventListener("click", () => {
          const res = window.BeastDB.createBackup("Manual backup");
          if (res.ok) {
            dataTimer = showStatusMessage(
              dataFeedback,
              `Backup saved (${res.backup.totalRecords} record(s)).`,
              false,
              dataTimer
            );
            renderStorageHealth();
          } else {
            dataTimer = showStatusMessage(dataFeedback, res.error, true, dataTimer);
          }
        });
      }
    }

    // Resolve initial view (URL hash takes priority, then saved UI preference)
    const hashView = window.location.hash.replace(/^#/, "");
    let startView = DEFAULT_VIEW;

    if (isValidView(hashView)) {
      startView = hashView;
    } else if (window.BeastStorage) {
      const prefs = window.BeastStorage.loadUiPrefs();
      if (prefs.rememberLastView && isValidView(prefs.lastView)) {
        startView = prefs.lastView;
      }
    }

    // ------------------------------------------------------------------------
    // Live Reactive Dashboard (Zero Hardcoded Stats — Subscribes to BeastDB)
    // ------------------------------------------------------------------------

    function makeStatCard(label, valueText, unitText, pct, leftFoot, rightFoot, featured, isOver) {
      const card = document.createElement("article");
      card.className = featured ? "stat-card stat-card-featured" : "stat-card";

      const head = document.createElement("div");
      head.className = "stat-card-head";
      const lbl = document.createElement("span");
      lbl.className = "stat-label";
      lbl.textContent = label;
      const badge = document.createElement("span");
      badge.className = isOver ? "nut-badge is-over" : "demo-tag";
      badge.textContent = isOver ? "Over" : `${Math.round(pct)}%`;
      head.appendChild(lbl);
      head.appendChild(badge);

      const row = document.createElement("div");
      row.className = "stat-value-row";
      const val = document.createElement("span");
      val.className = "stat-value";
      val.textContent = valueText;
      const unit = document.createElement("span");
      unit.className = "stat-unit";
      unit.textContent = unitText;
      row.appendChild(val);
      row.appendChild(unit);

      const track = document.createElement("div");
      track.className = "progress-track";
      track.setAttribute("role", "progressbar");
      track.setAttribute("aria-valuenow", String(Math.min(100, Math.round(pct))));
      track.setAttribute("aria-valuemin", "0");
      track.setAttribute("aria-valuemax", "100");
      const fill = document.createElement("div");
      fill.className = isOver ? "progress-fill progress-fill-over" : "progress-fill";
      fill.style.width = `${Math.min(100, Math.max(0, pct))}%`;
      track.appendChild(fill);

      const foot = document.createElement("div");
      foot.className = "stat-foot";
      const lf = document.createElement("span");
      lf.textContent = leftFoot;
      if (isOver) lf.className = "over-text";
      const rf = document.createElement("span");
      rf.textContent = rightFoot;
      rf.className = isOver ? "over-text" : "accent-text";
      foot.appendChild(lf);
      foot.appendChild(rf);

      card.appendChild(head);
      card.appendChild(row);
      card.appendChild(track);
      card.appendChild(foot);
      return card;
    }

    function renderLiveDashboard() {
      if (!window.BeastDB || !window.BeastSchema) return;

      const today = window.BeastSchema.getDateKey();
      const profile = window.BeastDB.getProfile();
      const targets = window.BeastDB.getTargets();

      // Real XP & Level computed strictly via BeastRPG auditable ledger
      const levelInfo = window.BeastRPG
        ? window.BeastRPG.getLevelInfo()
        : { totalXp: 0, xpPerLevel: 500, level: 1, rank: "Rookie", xpInLevel: 0, xpToNextLevel: 500, progressPct: 0 };
      const streak = window.BeastRPG
        ? window.BeastRPG.getStreakStats()
        : { currentStreak: 0, longestStreak: 0, previousStreak: 0 };
      const todayXp = window.BeastRPG ? window.BeastRPG.getTodayXp(today) : 0;
      const totalXp = levelInfo.totalXp;
      const XP_PER_LEVEL = levelInfo.xpPerLevel;
      const level = levelInfo.level;
      const xpInLevel = levelInfo.xpInLevel;
      const xpPct = levelInfo.progressPct;
      const rank = levelInfo.rank;

      // Sidebar profile chip
      const sbName = document.getElementById("sidebarAthleteName");
      const sbRank = document.getElementById("sidebarAthleteRank");
      if (sbName) sbName.textContent = profile.displayName || "Athlete";
      if (sbRank) sbRank.textContent = `LVL ${level} · ${rank} · ${totalXp.toLocaleString()} XP`;

      // Hero card
      const heroTitle = document.getElementById("dashHeroTitle");
      const heroDate = document.getElementById("dashHeroDate");
      const heroLevel = document.getElementById("dashHeroLevel");
      const heroXpVal = document.getElementById("dashHeroXpValue");
      const heroXpFill = document.getElementById("dashHeroXpFill");
      const heroXpTrack = document.getElementById("dashHeroXpTrack");
      const heroXpFoot = document.getElementById("dashHeroXpFoot");
      const schemaPill = document.getElementById("dashSchemaPill");

      if (heroTitle) heroTitle.textContent = `${rank} · ${profile.displayName || "Athlete"}`;
      if (heroDate) heroDate.textContent = `${today} · ${streak.currentStreak}d Streak`;
      if (heroLevel) heroLevel.textContent = `LVL ${level}`;
      if (heroXpVal) heroXpVal.textContent = `${xpInLevel.toLocaleString()} / ${XP_PER_LEVEL.toLocaleString()} XP`;
      if (heroXpFill) heroXpFill.style.width = `${xpPct}%`;
      if (heroXpTrack) heroXpTrack.setAttribute("aria-valuenow", String(Math.round(xpPct)));
      if (heroXpFoot) {
        heroXpFoot.textContent = `${levelInfo.xpToNextLevel.toLocaleString()} XP remaining to reach Level ${level + 1} · Total: ${totalXp.toLocaleString()} XP`;
      }
      if (schemaPill) schemaPill.textContent = `Schema v${window.BeastDB.getHealthStatus().schemaVersion}`;

      // RPG Grid (Level, XP, Steps, Workout Progress)
      const rpgGrid = document.getElementById("dashRpgGrid");
      if (rpgGrid) {
        rpgGrid.innerHTML = "";

        // Level radial card
        const lvlCard = document.createElement("article");
        lvlCard.className = "stat-card stat-card-featured";
        lvlCard.innerHTML = `<div class="stat-card-head"><span class="stat-label">Level</span><span class="demo-tag">Live</span></div>`;
        const lvlDisp = document.createElement("div");
        lvlDisp.className = "level-display";
        const ring = document.createElement("div");
        ring.className = "radial-ring";
        ring.style.setProperty("--progress", String(xpPct));
        const inner = document.createElement("div");
        inner.className = "radial-ring-inner";
        const rVal = document.createElement("span");
        rVal.className = "radial-value";
        rVal.textContent = String(level);
        inner.appendChild(rVal);
        ring.appendChild(inner);
        const lMeta = document.createElement("div");
        lMeta.className = "level-meta";
        const lTitle = document.createElement("p");
        lTitle.className = "stat-value";
        lTitle.textContent = rank;
        const lSub = document.createElement("p");
        lSub.className = "stat-sub";
        lSub.textContent = `${streak.currentStreak}d streak · Best ${streak.longestStreak}d`;
        const lChip = document.createElement("p");
        lChip.className = "stat-chip";
        lChip.textContent = `${xpPct}% to Level ${level + 1}`;
        lMeta.appendChild(lTitle);
        lMeta.appendChild(lSub);
        lMeta.appendChild(lChip);
        lvlDisp.appendChild(ring);
        lvlDisp.appendChild(lMeta);
        lvlCard.appendChild(lvlDisp);
        rpgGrid.appendChild(lvlCard);

        // XP card
        rpgGrid.appendChild(
          makeStatCard(
            "Experience (XP)",
            xpInLevel.toLocaleString(),
            `/ ${XP_PER_LEVEL.toLocaleString()} XP`,
            xpPct,
            `${totalXp.toLocaleString()} lifetime`,
            todayXp > 0 ? `+${todayXp} today` : "0 today",
            false,
            false
          )
        );

        // Live Steps card
        const stepDaily = window.BeastSteps
          ? window.BeastSteps.getDailyStats(today)
          : { steps: 0, target: targets.steps, remaining: targets.steps, percentage: 0, distanceKm: 0, goalReached: false };
        const stepWeek = window.BeastSteps ? window.BeastSteps.getWeeklyStats(today) : null;
        rpgGrid.appendChild(
          makeStatCard(
            "Daily Steps",
            stepDaily.steps.toLocaleString(),
            `/ ${stepDaily.target.toLocaleString()}`,
            stepDaily.percentage,
            stepDaily.goalReached ? `Goal hit · ${stepDaily.distanceKm} km est.` : `${stepDaily.remaining.toLocaleString()} left · ${stepDaily.distanceKm} km est.`,
            stepWeek ? `Wk avg ${stepWeek.averageLoggedSteps.toLocaleString()}` : `${Math.round(stepDaily.percentage)}%`,
            false,
            false
          )
        );

        // Live Workout Progress card
        const weekStats = window.BeastWorkouts ? window.BeastWorkouts.getWeeklyStats(today) : { completedSessions: 0, totalVolumeKg: 0, days: [] };
        const wrkCard = document.createElement("article");
        wrkCard.className = "stat-card";
        const wHead = document.createElement("div");
        wHead.className = "stat-card-head";
        const wLbl = document.createElement("span");
        wLbl.className = "stat-label";
        wLbl.textContent = "Workout Progress";
        const wBadge = document.createElement("span");
        wBadge.className = "demo-tag";
        wBadge.textContent = "Live";
        wHead.appendChild(wLbl);
        wHead.appendChild(wBadge);
        const wRow = document.createElement("div");
        wRow.className = "stat-value-row";
        const wVal = document.createElement("span");
        wVal.className = "stat-value";
        wVal.textContent = String(weekStats.completedSessions);
        const wUnit = document.createElement("span");
        wUnit.className = "stat-unit";
        wUnit.textContent = "sessions / wk";
        wRow.appendChild(wVal);
        wRow.appendChild(wUnit);
        const tracker = document.createElement("div");
        tracker.className = "week-tracker";
        weekStats.days.forEach((d) => {
          const pill = document.createElement("span");
          pill.className = "day-pill" + (d.isDone ? " is-done" : d.isToday ? " is-next" : "");
          pill.textContent = d.label;
          pill.title = `${d.date}${d.isDone ? ` — ${d.sessionCount} completed` : ""}`;
          tracker.appendChild(pill);
        });
        const wFoot = document.createElement("div");
        wFoot.className = "stat-foot";
        wFoot.textContent = `${window.BeastWorkouts ? window.BeastWorkouts.formatVolume(weekStats.totalVolumeKg) : "0"} kg weekly volume`;
        wrkCard.appendChild(wHead);
        wrkCard.appendChild(wRow);
        wrkCard.appendChild(tracker);
        wrkCard.appendChild(wFoot);
        rpgGrid.appendChild(wrkCard);
      }

      // Live Nutrition Macros Grid
      const macroGrid = document.getElementById("dashMacroGrid");
      if (macroGrid && window.BeastNutrition) {
        macroGrid.innerHTML = "";
        const nut = window.BeastNutrition.getDailySummary(today);
        const fmt = window.BeastNutrition.formatNumber;
        [
          { key: "calories", label: "Calories", unit: "kcal" },
          { key: "protein", label: "Protein", unit: "g" },
          { key: "carbs", label: "Carbs", unit: "g" },
          { key: "fats", label: "Fats", unit: "g" }
        ].forEach((m) => {
          const rem = nut.remaining[m.key];
          const isOver = rem < 0;
          macroGrid.appendChild(
            makeStatCard(
              m.label,
              fmt(nut.totals[m.key], 1),
              `/ ${fmt(nut.targets[m.key], 0)} ${m.unit}`,
              nut.percentages[m.key],
              isOver ? `${fmt(Math.abs(rem), 1)} ${m.unit} over` : `${fmt(rem, 1)} ${m.unit} left`,
              `${fmt(nut.percentages[m.key], 1)}%`,
              false,
              isOver
            )
          );
        });
      }

      // Live Daily & Weekly Missions
      if (window.BeastRPG) {
        const fillMissions = (elId, items) => {
          const el = document.getElementById(elId);
          if (!el) return;
          el.innerHTML = "";
          items.forEach((m) => {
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
        };
        fillMissions("dashDailyMissions", window.BeastRPG.getDailyMissions(today));
        fillMissions("dashWeeklyMissions", window.BeastRPG.getWeeklyMissions(today));

        // Recent XP Transactions
        const xpEl = document.getElementById("dashRecentXp");
        if (xpEl) {
          xpEl.innerHTML = "";
          const recentTxs = window.BeastRPG.getXpTransactions().slice(0, 4);
          if (recentTxs.length === 0) {
            const li = document.createElement("li");
            li.className = "food-empty";
            li.textContent = "Log a meal, workout, steps, or supplement to earn XP.";
            xpEl.appendChild(li);
          } else {
            recentTxs.forEach((tx) => {
              const li = document.createElement("li");
              li.className = "quest-item";
              const inf = document.createElement("div");
              inf.className = "quest-info";
              const nm = document.createElement("span");
              nm.className = "quest-name";
              nm.textContent = tx.reason;
              const dt = document.createElement("span");
              dt.className = "quest-detail";
              dt.textContent = `${tx.date} · ${tx.status}`;
              inf.appendChild(nm);
              inf.appendChild(dt);
              const amt = document.createElement("span");
              amt.className = tx.amount < 0 ? "over-text" : "quest-xp";
              amt.textContent = `${tx.amount > 0 ? "+" : ""}${tx.amount} XP`;
              li.appendChild(inf);
              li.appendChild(amt);
              xpEl.appendChild(li);
            });
          }
        }

        // Recent Achievements
        const achEl = document.getElementById("dashRecentAchievements");
        if (achEl) {
          achEl.innerHTML = "";
          const unlocked = window.BeastRPG.getAchievements().filter((a) => a.unlocked).slice(0, 4);
          if (unlocked.length === 0) {
            const li = document.createElement("li");
            li.className = "food-empty";
            li.textContent = "Complete your first workout or 10k steps to unlock badges.";
            achEl.appendChild(li);
          } else {
            unlocked.forEach((a) => {
              const li = document.createElement("li");
              li.className = "quest-item";
              const inf = document.createElement("div");
              inf.className = "quest-info";
              const nm = document.createElement("span");
              nm.className = "quest-name";
              nm.textContent = a.title;
              const dt = document.createElement("span");
              dt.className = "quest-detail";
              dt.textContent = a.description;
              inf.appendChild(nm);
              inf.appendChild(dt);
              const tag = document.createElement("span");
              tag.className = "demo-tag";
              tag.textContent = a.unlockedDate || "Unlocked";
              li.appendChild(inf);
              li.appendChild(tag);
              achEl.appendChild(li);
            });
          }
        }
      }

      // Live Today's Supplements panel
      const suppBox = document.getElementById("dashSuppSummary");
      if (suppBox && window.BeastSupplements) {
        suppBox.innerHTML = "";
        const cl = window.BeastSupplements.getDailyChecklist(today);
        const missed = window.BeastSupplements.getMissedScheduledIntakes(14);
        const wrap = document.createElement("div");
        wrap.className = "dash-supp-progress";
        const row = document.createElement("div");
        row.className = "dash-supp-stat";
        const num = document.createElement("span");
        num.className = "dash-supp-num";
        num.textContent = `${cl.completedScheduledCount} / ${cl.scheduledCount}`;
        const pct = document.createElement("span");
        pct.className = "accent-text";
        pct.textContent = `${cl.percentage}% completed`;
        row.appendChild(num);
        row.appendChild(pct);
        const track = document.createElement("div");
        track.className = "progress-track";
        const fill = document.createElement("div");
        fill.className = "progress-fill";
        fill.style.width = `${Math.min(100, cl.percentage)}%`;
        track.appendChild(fill);
        const foot = document.createElement("p");
        foot.className = "panel-sub";
        foot.textContent = cl.scheduledCount === 0
          ? "No supplements scheduled today."
          : `${missed.length > 0 ? `${missed.length} missed in past 14 days.` : "No missed intakes in past 14 days."}`;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-ghost btn-sm";
        btn.textContent = "Open Supplements";
        btn.addEventListener("click", () => renderView("supplements", { updateHash: true, moveFocus: true, scrollTop: true }));
        wrap.appendChild(row);
        wrap.appendChild(track);
        wrap.appendChild(foot);
        wrap.appendChild(btn);
        suppBox.appendChild(wrap);
      }

      // Live Recent PRs List
      const prList = document.getElementById("dashPrList");
      if (prList && window.BeastWorkouts) {
        prList.innerHTML = "";
        const prs = window.BeastWorkouts.getPersonalRecords().slice(0, 4);
        if (prs.length === 0) {
          const li = document.createElement("li");
          li.className = "food-empty";
          li.textContent = "Complete a workout session to start tracking personal records.";
          prList.appendChild(li);
        } else {
          prs.forEach((pr) => {
            const li = document.createElement("li");
            li.className = "quest-item";
            const info = document.createElement("div");
            info.className = "quest-info";
            const n = document.createElement("span");
            n.className = "quest-name";
            n.textContent = pr.exerciseName;
            const d = document.createElement("span");
            d.className = "quest-detail";
            d.textContent = `Heaviest: ${window.BeastWorkouts.formatWeight(pr.highestWeightKg)} kg × ${pr.highestWeightReps} (${pr.highestWeightDate || ""})`;
            info.appendChild(n);
            info.appendChild(d);
            const xp = document.createElement("span");
            xp.className = "quest-xp";
            xp.textContent = `Est. 1RM ${window.BeastWorkouts.formatWeight(pr.bestE1rmKg)} kg`;
            li.appendChild(info);
            li.appendChild(xp);
            prList.appendChild(li);
          });
        }
      }
    }

    if (window.BeastNutrition && typeof window.BeastNutrition.initUI === "function") {
      window.BeastNutrition.initUI();
    }

    if (window.BeastWorkouts && typeof window.BeastWorkouts.initUI === "function") {
      window.BeastWorkouts.initUI();
    }

    if (window.BeastSupplements && typeof window.BeastSupplements.initUI === "function") {
      window.BeastSupplements.initUI();
    }

    if (window.BeastSteps && typeof window.BeastSteps.initUI === "function") {
      window.BeastSteps.initUI();
    }

    if (window.BeastChallenges && typeof window.BeastChallenges.initUI === "function") {
      window.BeastChallenges.initUI((targetView) => {
        renderView(targetView, { updateHash: true, moveFocus: true, scrollTop: true });
      });
    }

    if (window.BeastRPG && typeof window.BeastRPG.initUI === "function") {
      window.BeastRPG.initUI();
    }

    if (window.BeastAnalytics && typeof window.BeastAnalytics.initUI === "function") {
      window.BeastAnalytics.initUI();
    }

    renderLiveDashboard();
    if (window.BeastDB) {
      window.BeastDB.subscribe(() => {
        renderLiveDashboard();
      });
    }

    renderView(startView, { updateHash: Boolean(hashView), moveFocus: false, scrollTop: false });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
