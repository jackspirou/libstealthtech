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
  var showHeldValues = ST.showHeldValues;
  var dropHeldValues = ST.dropHeldValues;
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
  // Earlier versions stored the active profile name here. After a page load
  // the couch can have other values than the profile, so the name now stays
  // in memory only.
  var RETIRED_ACTIVE_PROFILE_KEY = "stealthtech-active-profile";
  var activeProfileName = null;
  // True from the click on a profile until the reports of its writes end
  var applyingProfile = false;
  // True in the last part of that time: the writes are complete, and the
  // page waits for the reports of the writes to end
  var _settling = false;
  var _transitionTimer = null;
  var _profileGeneration = 0;

  var _autoSaveToastTimer = null;

  // Write the value of one control to the active profile. A value from a
  // report (the physical remote, a reload, another tab) changes no profile.
  function autoUpdateActiveProfile(field) {
    // During the writes of a profile, the controls show the old values
    if (applyingProfile && !_settling) return;
    if (!activeProfileName) return;
    var name = activeProfileName;
    var profiles = loadProfiles();
    for (var i = 0; i < profiles.length; i++) {
      if (profiles[i].name === name) {
        profiles[i][field] = buildProfileFromSliders()[field];
        var stored = saveProfilesToStorage(profiles);
        clearTimeout(_autoSaveToastTimer);
        if (stored) {
          _autoSaveToastTimer = setTimeout(function () {
            showToast('Sound profile "' + name + '" saved');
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

  // The fields of a profile and their types. A stored profile loses each
  // of these fields that has the wrong type. A profile apply skips a field
  // that the profile does not have, and the control keeps its value.
  var PROFILE_NUMBERS = ["volume", "bass", "treble", "balance", "centerVolume", "rearVolume"];
  var PROFILE_STRINGS = ["soundMode", "input"];

  // A copy of a stored entry, or null when the entry is not a profile
  function validProfile(entry) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    if (typeof entry.name !== "string" || !entry.name) return null;
    var profile = Object.assign({}, entry);
    PROFILE_NUMBERS.forEach(function (field) {
      if (typeof profile[field] !== "number" || !isFinite(profile[field])) delete profile[field];
    });
    PROFILE_STRINGS.forEach(function (field) {
      if (typeof profile[field] !== "string" || !profile[field]) delete profile[field];
    });
    return profile;
  }

  // The stored profiles. A stored value of the wrong shape gives no profile,
  // and an entry with no name is not a profile.
  function loadProfiles() {
    var list;
    try {
      list = JSON.parse(profilesText);
    } catch (e) {
      return [];
    }
    if (!Array.isArray(list)) return [];
    return list.map(validProfile).filter(function (p) {
      return p !== null;
    });
  }

  function findProfile(name) {
    var profiles = loadProfiles();
    for (var i = 0; i < profiles.length; i++) {
      if (profiles[i].name === name) return profiles[i];
    }
    return null;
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

  // The settings and the layout use these. They are here, before the code
  // that renders, so that they work also when a later step fails at load.
  ST.profileCount = function () {
    return loadProfiles().length;
  };

  ST.clearProfiles = function () {
    storage.remove(PROFILES_KEY);
    profilesText = null;
    profilesStored = true;
    activeProfileName = null;
    renderProfiles();
  };

  // Another tab changed the stored profiles, or cleared the storage (no
  // key): read the memory copy again and show the new list
  window.addEventListener("storage", function (event) {
    if (event.key !== null && event.key !== PROFILES_KEY) return;
    profilesText = storage.get(PROFILES_KEY);
    profilesStored = true;
    if (activeProfileName && !findProfile(activeProfileName)) activeProfileName = null;
    renderProfiles();
  });

  // The open profile menu and its button, or null
  var _popover = null;
  var _popoverButton = null;
  var _popoverOutsideClick = null;

  function closeProfilePopover() {
    if (_popover) _popover.remove();
    if (_popoverButton) _popoverButton.setAttribute("aria-expanded", "false");
    _popover = null;
    _popoverButton = null;
    if (_popoverOutsideClick) {
      document.removeEventListener("click", _popoverOutsideClick);
      _popoverOutsideClick = null;
    }
  }

  // Close the menu and give the focus to its button, if the button is still
  // in the page
  function closeProfilePopoverToButton() {
    var btn = _popoverButton;
    closeProfilePopover();
    if (btn && document.contains(btn)) btn.focus();
  }

  function showProfilePopover(menuBtn, profileName) {
    closeProfilePopover();
    var pop = document.createElement("div");
    pop.className = "profile-popover";
    pop.setAttribute("role", "menu");
    pop.setAttribute("aria-label", "Options for " + profileName);

    var editBtn = document.createElement("button");
    editBtn.className = "profile-popover-action";
    editBtn.setAttribute("role", "menuitem");
    editBtn.textContent = "Rename";
    editBtn.addEventListener("click", function () {
      // The dialog gives the focus back to the menu button
      closeProfilePopoverToButton();
      renameProfile(profileName);
    });

    var delBtn = document.createElement("button");
    delBtn.className = "profile-popover-action danger";
    delBtn.setAttribute("role", "menuitem");
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", function () {
      closeProfilePopoverToButton();
      deleteProfile(profileName);
    });

    var items = [editBtn, delBtn];

    // Escape closes the menu. The arrow keys go from item to item.
    pop.addEventListener("keydown", function (e) {
      var i = items.indexOf(document.activeElement);
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeProfilePopoverToButton();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        items[(i + 1) % items.length].focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        items[(i - 1 + items.length) % items.length].focus();
      }
    });

    pop.appendChild(editBtn);
    pop.appendChild(delBtn);
    document.body.appendChild(pop);
    _popover = pop;
    _popoverButton = menuBtn;
    menuBtn.setAttribute("aria-expanded", "true");

    // Position relative to the menu button
    var rect = menuBtn.getBoundingClientRect();
    pop.style.top = rect.bottom + 4 + "px";
    pop.style.left = rect.right - pop.offsetWidth + "px";
    editBtn.focus();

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

  // Opens a dialog that asks for a sound profile name. Enter in the input
  // saves. With an error, the dialog shows it under the input and stays
  // open. onSave gives the error text, or null when the dialog can close.
  function showNameDialog(title, inputId, value, onSave) {
    var errorId = inputId + "-error";
    var m = showModal(
      "<h3>" + escapeHtml(title) + "</h3>" +
        '<input type="text" class="profile-name-input" id="' + inputId + '" ' +
        'value="' + escapeHtml(value) + '" placeholder="Sound profile name" maxlength="20" aria-label="Sound profile name">' +
        '<p class="field-error" id="' + errorId + '" role="alert" hidden></p>' +
        '<div class="confirm-actions" style="margin-top:16px">' +
        '<button class="btn btn-secondary btn-sm confirm-no">Cancel</button>' +
        '<button class="btn btn-primary btn-sm confirm-yes">Save</button>' +
        "</div>",
    );
    if (!m) return null;
    var input = m.overlay.querySelector("#" + inputId);
    var errorEl = m.overlay.querySelector("#" + errorId);

    function clearError() {
      errorEl.hidden = true;
      errorEl.textContent = "";
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
    }

    function save() {
      var error = onSave(input.value.trim());
      if (error === null) {
        m.close();
        return;
      }
      errorEl.textContent = error;
      errorEl.hidden = false;
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", errorId);
      input.focus();
    }

    input.addEventListener("input", clearError);
    input.addEventListener("keydown", function (e) {
      if (e.key !== "Enter") return;
      e.preventDefault();
      save();
    });
    m.overlay.querySelector(".confirm-no").addEventListener("click", m.close);
    m.overlay.querySelector(".confirm-yes").addEventListener("click", save);
    input.focus();
    return input;
  }

  // The error text for a name, or null when no other profile has the name.
  // The names are not case sensitive.
  function nameError(name, profiles, ownName) {
    if (!name) return "Enter a name for the sound profile.";
    var lower = name.toLowerCase();
    for (var i = 0; i < profiles.length; i++) {
      if (profiles[i].name.toLowerCase() === lower && profiles[i].name !== ownName) {
        return 'A sound profile named "' + profiles[i].name + '" already exists.';
      }
    }
    return null;
  }

  // A refused write keeps the change in memory, so each dialog closes after
  // a save. saveProfilesToStorage tells the user one time.
  function renameProfile(oldName) {
    var input = showNameDialog("Rename Sound Profile", "rename-profile-input", oldName, function (newName) {
      if (newName === oldName) return null;
      var profiles = loadProfiles();
      var error = nameError(newName, profiles, oldName);
      if (error) return error;
      for (var i = 0; i < profiles.length; i++) {
        if (profiles[i].name === oldName) {
          profiles[i].name = newName;
          break;
        }
      }
      saveProfilesToStorage(profiles);
      if (activeProfileName === oldName) activeProfileName = newName;
      renderProfiles();
      return null;
    });
    if (input) input.select();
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
      var name = p.name;
      var wrap = document.createElement("div");
      wrap.className = "profile-btn-wrap";

      var btn = document.createElement("button");
      btn.className = "btn btn-option";
      btn.textContent = name;
      btn.disabled = !controlsEnabled();
      btn.addEventListener("click", function () {
        // A second click during the apply of this profile changes nothing
        if (applyingProfile && activeProfileName === name) return;
        // A click on the active profile removes its mark and sends nothing.
        // The couch keeps its values, and a later change is not saved.
        if (activeProfileName === name) {
          activeProfileName = null;
          renderProfiles();
          return;
        }
        // Before a transition, which holds the values of a report
        showQueuedValues();
        // The stored profile, which another tab can have changed
        var profile = findProfile(name);
        if (!profile) {
          renderProfiles();
          return;
        }
        applyProfile(profile);
        trackEvent("profile_apply", { name: name });
      });

      var active = activeProfileName === name;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");

      var menuBtn = document.createElement("button");
      menuBtn.className = "profile-menu-btn";
      menuBtn.textContent = "\u22ee";
      menuBtn.title = "Sound profile options";
      menuBtn.setAttribute("aria-label", "Options for " + name);
      menuBtn.setAttribute("aria-haspopup", "menu");
      menuBtn.setAttribute("aria-expanded", "false");
      menuBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        showProfilePopover(menuBtn, name);
      });

      wrap.appendChild(btn);
      wrap.appendChild(menuBtn);
      profileButtonsContainer.appendChild(wrap);
      profileButtons.push(btn);
    });
  }

  // Single cleanup point for all profile transition exit paths. After a
  // failed apply, the couch has some of the profile values. The reports
  // that came during the transition tell which, so the controls show them.
  function _endTransition(failed) {
    applyingProfile = false;
    _settling = false;
    clearTimeout(_transitionTimer);
    if (failed === true) showHeldValues();
    else dropHeldValues();
  }

  function sendProfileCommands(profile, onSuccess, onError) {
    var gen = ++_profileGeneration;
    // The settle timer of an earlier profile must not end this transition
    clearTimeout(_transitionTimer);
    _settling = false;
    var t = getActiveTransport();
    if (!t || !t.send) {
      _endTransition();
      if (onError) onError(new Error("No transport available"));
      return;
    }

    // Legacy profiles may store "manual", which has no MCU command; skip it.
    var mode = profile.soundMode && profile.soundMode !== "manual" ? profile.soundMode : null;

    function stale() { return gen !== _profileGeneration; }

    // The commands of the profile, in the order of the writes. A value that
    // the profile does not have is not sent.
    var actions = [];
    if (profile.input) actions.push(["input", profile.input]);
    if (mode) actions.push(["mode", mode]);
    [
      ["volume", profile.volume],
      ["bass", profile.bass],
      ["treble", profile.treble],
      ["balance", profile.balance],
      ["center-volume", profile.centerVolume],
      ["rear-volume", profile.rearVolume],
    ].forEach(function (a) {
      if (a[1] != null) actions.push(a);
    });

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
        _settling = true;
        clearTimeout(_transitionTimer);
        _transitionTimer = setTimeout(function () {
          _endTransition();
          // The ignored reports can include a change from the remote or from
          // a control of this page. Read the state of the device again, so
          // the page shows what the device has. A transport without
          // requestState keeps the profile values.
          var active = getActiveTransport();
          if (active && active.requestState) {
            active.requestState().catch(function () {});
          }
        }, 800);

        if (onSuccess) onSuccess();
      })
      .catch(function (e) {
        if (stale()) return;
        _endTransition(true);
        if (onError) onError(e);
      });
  }

  function applyProfile(profile) {
    if (!poweredOn()) return;
    var t = getActiveTransport();
    if (!t || !t.send) return;

    applyingProfile = true;
    activeProfileName = profile.name;
    renderProfiles();

    sendProfileCommands(profile, function () {
      trackSuccess();
    }, function (e) {
      activeProfileName = null;
      renderProfiles();
      showError(
        'Could not apply "' + profile.name + '": ' + e.message +
          ". The couch possibly has some of its settings. Select it again.",
      );
    });
  }

  function deleteProfile(name) {
    showConfirm("Delete Sound Profile", 'Delete the sound profile "' + name + '"? You cannot undo this.', function () {
      var profiles = loadProfiles().filter(function (p) {
        return p.name !== name;
      });
      saveProfilesToStorage(profiles);
      if (activeProfileName === name) activeProfileName = null;
      renderProfiles();
      trackEvent("profile_delete", { name: name });
    }, "Delete");
  }

  if (newProfileBtn) {
    newProfileBtn.addEventListener("click", function () {
      showNameDialog("New Sound Profile", "new-profile-input", "", function (name) {
        var profiles = loadProfiles();
        var error = nameError(name, profiles, null);
        if (error) return error;
        var eq = buildProfileFromSliders();
        eq.name = name;
        profiles.push(eq);
        saveProfilesToStorage(profiles);
        activeProfileName = name;
        renderProfiles();
        trackEvent("profile_create", { name: name });
        return null;
      });
    });
  }

  storage.remove(RETIRED_ACTIVE_PROFILE_KEY);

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
    // The user changed one control. `field` is its profile field.
    controlChanged: autoUpdateActiveProfile,
    deviceDisconnected: function () {
      _endTransition();
      _profileGeneration++;
      activeProfileName = null;
      renderProfiles();
    },
  });

  // The core set the state of its controls before this file loaded
  if (newProfileBtn) newProfileBtn.disabled = !controlsEnabled();
})();
