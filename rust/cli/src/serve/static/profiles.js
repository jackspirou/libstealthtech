// ============================================================================
// StealthTech Remote -- Sound Profiles
// The saved sound profiles, their buttons and dialogs, and the transition
// that applies a profile. Loads after shared.js.
// ============================================================================

(function () {
  "use strict";

  var ST = window.StealthTech;
  var storage = ST.storage;
  var $ = ST.$;
  var escapeHtml = ST.escapeHtml;
  var showError = ST.showError;
  var showToast = ST.showToast;
  var showModal = ST.showModal;
  var showConfirm = ST.showConfirm;
  var trackEvent = ST.trackEvent;
  var trackSuccess = ST.trackSuccess;
  var getActiveTransport = ST.getActiveTransport;
  var controlsEnabled = ST.controlsEnabled;
  var poweredOn = ST.poweredOn;
  var showQueuedValues = ST.showQueuedValues;
  var buildProfileFromSliders = ST.buildProfileFromSliders;
  var showProfileValues = ST.showProfileValues;

  // Profile elements
  var profileButtonsContainer = $("#profile-buttons");
  var newProfileBtn = $("#new-profile-btn");
  var profileEmpty = $("#profile-empty");
  // renderProfiles() makes these buttons and owns the list
  var profileButtons = [];

  // ---------- Custom Profiles ----------

  var PROFILES_KEY = "stealthtech-profiles";
  var ACTIVE_PROFILE_KEY = "stealthtech-active-profile";
  var activeProfileName = null;
  var applyingProfile = false;
  var defaultProfile = null;
  var _defaultInitialized = false;
  var _transitionTimer = null;
  var _profileGeneration = 0;

  function saveActiveProfileName(name) {
    activeProfileName = name;
    if (name) storage.set(ACTIVE_PROFILE_KEY, name);
    else storage.remove(ACTIVE_PROFILE_KEY);
  }

  var _autoSaveToastTimer = null;

  function autoUpdateActiveProfile() {
    if (applyingProfile) return;
    if (!activeProfileName) {
      _defaultInitialized = true;
      defaultProfile = buildProfileFromSliders();
      return;
    }
    var profiles = loadProfiles();
    for (var i = 0; i < profiles.length; i++) {
      if (profiles[i].name === activeProfileName) {
        var eq = buildProfileFromSliders();
        eq.name = activeProfileName;
        profiles[i] = eq;
        var stored = saveProfilesToStorage(profiles);
        clearTimeout(_autoSaveToastTimer);
        if (stored) {
          _autoSaveToastTimer = setTimeout(function () {
            showToast("Sound Profile '" + activeProfileName + "' saved");
          }, 600);
        }
        break;
      }
    }
  }

  // Memory copy of the profiles text. Each caller gets its own list. After a
  // write that the browser refused, the copy is newer than the storage.
  var profilesText = storage.get(PROFILES_KEY);
  var profilesStored = true;
  var profilesRefusalShown = false;

  function loadProfiles() {
    try {
      return JSON.parse(profilesText) || [];
    } catch (e) {
      return [];
    }
  }

  // Gives false when the browser refused the write. The profiles then stay
  // in memory, and the user gets the reason one time.
  function saveProfilesToStorage(profiles) {
    var text = JSON.stringify(profiles);
    if (text === profilesText && profilesStored) return true;
    profilesText = text;
    profilesStored = storage.set(PROFILES_KEY, text);
    if (!profilesStored && !profilesRefusalShown) {
      profilesRefusalShown = true;
      showError("The browser did not store the sound profiles. They stay until this page closes.");
    }
    return profilesStored;
  }

  // Another tab changed the stored profiles: read the memory copy again
  window.addEventListener("storage", function (event) {
    if (event.key !== null && event.key !== PROFILES_KEY) return;
    profilesText = storage.get(PROFILES_KEY);
    profilesStored = true;
  });

  var _popoverOutsideClick = null;

  function closeProfilePopover() {
    var existing = $(".profile-popover");
    if (existing) existing.remove();
    if (_popoverOutsideClick) {
      document.removeEventListener("click", _popoverOutsideClick);
      _popoverOutsideClick = null;
    }
  }

  function showProfilePopover(menuBtn, profileName) {
    closeProfilePopover();
    var pop = document.createElement("div");
    pop.className = "profile-popover";

    var editBtn = document.createElement("button");
    editBtn.className = "profile-popover-action";
    editBtn.textContent = "Edit Name";
    editBtn.addEventListener("click", function () {
      closeProfilePopover();
      renameProfile(profileName);
    });

    var delBtn = document.createElement("button");
    delBtn.className = "profile-popover-action danger";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", function () {
      closeProfilePopover();
      deleteProfile(profileName);
    });

    pop.appendChild(editBtn);
    pop.appendChild(delBtn);
    document.body.appendChild(pop);

    // Position relative to the menu button
    var rect = menuBtn.getBoundingClientRect();
    pop.style.top = rect.bottom + 4 + "px";
    pop.style.left = rect.right - pop.offsetWidth + "px";

    function onOutsideClick(e) {
      if (!pop.contains(e.target) && e.target !== menuBtn) {
        closeProfilePopover();
      }
    }
    _popoverOutsideClick = onOutsideClick;
    setTimeout(function () {
      document.addEventListener("click", onOutsideClick);
    }, 0);
  }

  function renameProfile(oldName) {
    var m = showModal(
      "<h3>Rename Profile</h3>" +
        '<input type="text" class="profile-name-input" id="rename-profile-input" ' +
        'value="' +
        escapeHtml(oldName) +
        '" maxlength="20" aria-label="Profile name">' +
        '<div class="confirm-actions" style="margin-top:16px">' +
        '<button class="btn btn-secondary btn-sm confirm-no">Cancel</button>' +
        '<button class="btn btn-primary btn-sm confirm-yes">Save</button>' +
        "</div>",
    );
    if (!m) return;
    var input = m.overlay.querySelector("#rename-profile-input");
    input.focus();
    input.select();
    m.overlay.querySelector(".confirm-no").addEventListener("click", m.close);
    m.overlay.querySelector(".confirm-yes").addEventListener("click", function () {
      var newName = input.value.trim();
      if (!newName) {
        showError("Enter a profile name");
        return;
      }
      if (newName === oldName) {
        m.close();
        return;
      }
      var profiles = loadProfiles();
      var newNameLower = newName.toLowerCase();
      for (var i = 0; i < profiles.length; i++) {
        if (profiles[i].name.toLowerCase() === newNameLower && profiles[i].name !== oldName) {
          showError('A profile named "' + profiles[i].name + '" already exists');
          return;
        }
      }
      for (var i = 0; i < profiles.length; i++) {
        if (profiles[i].name === oldName) {
          profiles[i].name = newName;
          break;
        }
      }
      saveProfilesToStorage(profiles);
      if (activeProfileName === oldName) saveActiveProfileName(newName);
      renderProfiles();
      m.close();
    });
  }

  function renderProfiles() {
    if (!profileButtonsContainer) return;
    var profiles = loadProfiles();
    profileButtonsContainer.innerHTML = "";
    profileButtons = [];

    profileButtonsContainer.style.display = profiles.length ? "" : "none";
    if (profileEmpty) {
      profileEmpty.style.display = profiles.length ? "none" : "";
    }

    profiles.forEach(function (p) {
      var wrap = document.createElement("div");
      wrap.className = "profile-btn-wrap";

      var btn = document.createElement("button");
      btn.className = "btn btn-option";
      btn.textContent = p.name;
      btn.disabled = !controlsEnabled();
      btn.addEventListener("click", function () {
        // Before a transition, which refuses the values of a report. The
        // default profile has the values of each report before the click.
        showQueuedValues();
        if (activeProfileName === p.name) {
          saveActiveProfileName(null);
          if (defaultProfile && poweredOn()) {
            _defaultInitialized = true;
            applyingProfile = true;
            renderProfiles();
            sendProfileCommands(defaultProfile, null, function (e) {
              showError("Failed to restore defaults: " + e.message);
            });
          } else {
            renderProfiles();
          }
          return;
        }
        applyProfile(p);
        trackEvent("profile_apply", { name: p.name });
      });

      if (activeProfileName === p.name) {
        btn.classList.add("active");
      }

      var menuBtn = document.createElement("button");
      menuBtn.className = "profile-menu-btn";
      menuBtn.textContent = "\u22ee";
      menuBtn.title = "Profile options";
      menuBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        showProfilePopover(menuBtn, p.name);
      });

      wrap.appendChild(btn);
      wrap.appendChild(menuBtn);
      profileButtonsContainer.appendChild(wrap);
      profileButtons.push(btn);
    });
  }

  // Single cleanup point for all profile transition exit paths.
  function _endTransition() {
    applyingProfile = false;
    clearTimeout(_transitionTimer);
  }

  function sendProfileCommands(profile, onSuccess, onError) {
    var gen = ++_profileGeneration;
    var t = getActiveTransport();
    if (!t || !t.send) {
      _endTransition();
      if (onError) onError(new Error("No transport available"));
      return;
    }

    // Legacy profiles may store "manual", which has no MCU command; skip it.
    var mode = profile.soundMode && profile.soundMode !== "manual" ? profile.soundMode : null;

    function stale() { return gen !== _profileGeneration; }

    // The commands of the profile, in the order of the writes
    var actions = [];
    if (profile.input) actions.push(["input", profile.input]);
    if (mode) actions.push(["mode", mode]);
    if (profile.volume != null) actions.push(["volume", profile.volume]);
    actions.push(
      ["bass", profile.bass],
      ["treble", profile.treble],
      ["balance", profile.balance],
      ["center-volume", profile.centerVolume],
      ["rear-volume", profile.rearVolume],
    );

    // One step for the full list when the transport can send a list. If
    // not, one step for each command. A newer profile stops the later steps.
    var steps = t.sendAll
      ? [function () { return t.sendAll(actions); }]
      : actions.map(function (a) {
          return function () { return t.send(a[0], a[1]); };
        });

    steps
      .reduce(function (chain, step) {
        return chain.then(function () {
          if (!stale()) return step();
        });
      }, Promise.resolve())
      .then(function () {
        if (stale()) return;

        showProfileValues(profile);

        // All BLE writes are complete, but the device will still send
        // back notification confirmations for ~500-800ms.  Keep
        // applyingProfile true so updateUI ignores those stale values,
        // then clear after a settling window.
        clearTimeout(_transitionTimer);
        _transitionTimer = setTimeout(_endTransition, 800);

        if (onSuccess) onSuccess();
      })
      .catch(function (e) {
        if (stale()) return;
        _endTransition();
        if (onError) onError(e);
      });
  }

  function applyProfile(profile) {
    if (!poweredOn()) return;
    var t = getActiveTransport();
    if (!t || !t.send) return;

    _defaultInitialized = true;
    applyingProfile = true;
    saveActiveProfileName(profile.name);
    renderProfiles();

    sendProfileCommands(profile, function () {
      trackSuccess();
    }, function (e) {
      saveActiveProfileName(null);
      renderProfiles();
      showError("Failed to apply profile: " + e.message);
    });
  }

  function deleteProfile(name) {
    showConfirm("Delete Profile", 'Delete "' + name + '"? This cannot be undone.', function () {
      var profiles = loadProfiles().filter(function (p) {
        return p.name !== name;
      });
      saveProfilesToStorage(profiles);
      if (activeProfileName === name) saveActiveProfileName(null);
      renderProfiles();
      trackEvent("profile_delete", { name: name });
    });
  }

  if (newProfileBtn) {
    newProfileBtn.addEventListener("click", function () {
      var m = showModal(
        "<h3>New Profile</h3>" +
          '<input type="text" class="profile-name-input" id="new-profile-input" ' +
          'placeholder="Profile name" maxlength="20" aria-label="Profile name">' +
          '<div class="confirm-actions" style="margin-top:16px">' +
          '<button class="btn btn-secondary btn-sm confirm-no">Cancel</button>' +
          '<button class="btn btn-primary btn-sm confirm-yes">Save</button>' +
          "</div>",
      );
      if (!m) return;
      var input = m.overlay.querySelector("#new-profile-input");
      input.focus();
      m.overlay.querySelector(".confirm-no").addEventListener("click", m.close);
      m.overlay.querySelector(".confirm-yes").addEventListener("click", function () {
        var name = input.value.trim();
        if (!name) {
          showError("Enter a profile name");
          return;
        }
        var profiles = loadProfiles();
        var nameLower = name.toLowerCase();
        for (var i = 0; i < profiles.length; i++) {
          if (profiles[i].name.toLowerCase() === nameLower) {
            showError('A profile named "' + profiles[i].name + '" already exists');
            return;
          }
        }
        var eq = buildProfileFromSliders();
        eq.name = name;
        profiles.push(eq);
        saveProfilesToStorage(profiles);
        saveActiveProfileName(name);
        renderProfiles();
        trackEvent("profile_create", { name: name });
        m.close();
      });
    });
  }

  // Restore active profile from localStorage
  var savedActive = storage.get(ACTIVE_PROFILE_KEY);
  if (savedActive) {
    var profiles = loadProfiles();
    if (profiles.some(function (p) { return p.name === savedActive; })) {
      activeProfileName = savedActive;
    } else {
      storage.remove(ACTIVE_PROFILE_KEY);
    }
  }

  renderProfiles();

  // ---------- Core boundary ----------

  ST.registerProfiles({
    // True during a profile transition, when the reports are stale
    applying: function () {
      return applyingProfile;
    },
    setEnabled: function (enabled) {
      profileButtons.forEach(function (btn) {
        btn.disabled = !enabled;
      });
      if (newProfileBtn) newProfileBtn.disabled = !enabled;
    },
    valuesShown: function () {
      // Capture default profile during initialization (connect); after that, only autoUpdateActiveProfile can update it
      if (!_defaultInitialized && !applyingProfile) {
        defaultProfile = buildProfileFromSliders();
      }
    },
    controlChanged: autoUpdateActiveProfile,
    deviceDisconnected: function () {
      _defaultInitialized = false;
      defaultProfile = null;
      _endTransition();
      _profileGeneration++;
      saveActiveProfileName(null);
      renderProfiles();
    },
  });

  // The core set the state of its controls before this file loaded
  if (newProfileBtn) newProfileBtn.disabled = !controlsEnabled();

  ST.profileCount = function () {
    return loadProfiles().length;
  };

  ST.clearProfiles = function () {
    storage.remove(PROFILES_KEY);
    profilesText = null;
    profilesStored = true;
    saveActiveProfileName(null);
    renderProfiles();
  };
})();
