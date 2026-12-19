// ============================================================================
// StealthTech Remote -- Settings Dialog
// The theme and the reset actions. Loads after shared.js.
// ============================================================================

(function () {
  "use strict";

  var ST = window.StealthTech;
  var $ = ST.$;
  var showModal = ST.showModal;
  var showConfirm = ST.showConfirm;
  var showToast = ST.showToast;
  var trackEvent = ST.trackEvent;

  // ---------- Settings Modal ----------

  // One theme button, shown as selected when it is the current theme
  function themeButton(value, label, theme) {
    var selected = value === theme;
    return (
      '<button class="btn btn-option settings-theme-btn' +
      (selected ? " active" : "") +
      '" aria-pressed="' + selected + '" data-theme-val="' + value + '">' + label + "</button>"
    );
  }

  function showSettings() {
    var theme = ST.theme();
    var m = showModal(
      "<h3>Settings</h3>" +
        '<div class="settings-section">' +
        '<span class="settings-label">Appearance</span>' +
        '<div class="button-group">' +
        themeButton("auto", "Auto", theme) +
        themeButton("light", "Light", theme) +
        themeButton("dark", "Dark", theme) +
        "</div>" +
        "</div>" +
        '<div class="settings-section">' +
        '<span class="settings-label">Layout</span>' +
        '<button class="btn btn-secondary settings-reset-btn">Reset Layout</button>' +
        "</div>" +
        '<div class="settings-section">' +
        '<span class="settings-label">Tips</span>' +
        '<button class="btn btn-secondary settings-reset-tip-btn">Reset Tip Memory</button>' +
        "</div>" +
        '<div class="settings-section">' +
        '<span class="settings-label">Saved Devices</span>' +
        '<button class="btn btn-secondary settings-forget-devices-btn">Forget Saved Devices</button>' +
        "</div>" +
        '<div class="settings-section">' +
        '<span class="settings-label">Sound Profiles</span>' +
        '<button class="btn btn-secondary settings-clear-profiles-btn">Clear Sound Profiles</button>' +
        "</div>" +
        '<div class="settings-section">' +
        '<button class="btn btn-danger settings-reset-all-btn">Reset All</button>' +
        "</div>",
    );
    if (!m) return;

    var themeBtns = m.overlay.querySelectorAll(".settings-theme-btn");
    themeBtns.forEach(function (btn) {
      btn.addEventListener("click", function () {
        ST.setTheme(btn.getAttribute("data-theme-val"));
        themeBtns.forEach(function (b) {
          b.classList.toggle("active", b === btn);
          b.setAttribute("aria-pressed", b === btn ? "true" : "false");
        });
      });
    });

    m.overlay.querySelector(".settings-reset-btn").addEventListener("click", function () {
      m.close();
      ST.resetLayout();
      showToast("Layout reset");
    });

    m.overlay.querySelector(".settings-reset-tip-btn").addEventListener("click", function () {
      m.close();
      StealthTech.resetTip();
      showToast("Tips reset");
    });

    m.overlay.querySelector(".settings-forget-devices-btn").addEventListener("click", function () {
      m.close();
      StealthTech.forgetDevices();
      showToast("Saved devices forgotten");
    });

    // The Settings dialog closes first, so that the question can open
    m.overlay.querySelector(".settings-clear-profiles-btn").addEventListener("click", function () {
      m.close();
      var count = StealthTech.profileCount();
      function clear() {
        StealthTech.clearProfiles();
        showToast(count === 0 ? "No sound profiles to delete" : "Sound profiles deleted");
      }
      // With no valid profile, the clear still removes a stored value that has a bad shape
      if (count === 0) {
        clear();
        return;
      }
      showConfirm(
        "Delete all sound profiles?",
        "This deletes " + count + (count === 1 ? " sound profile" : " sound profiles") + ". You cannot undo this.",
        clear,
        "Delete All",
      );
    });

    m.overlay.querySelector(".settings-reset-all-btn").addEventListener("click", function () {
      m.close();
      showConfirm(
        "Reset everything?",
        "This resets the appearance, the layout, and the tips, forgets the saved devices, and deletes all sound profiles. You cannot undo this.",
        function () {
          StealthTech.resetAll();
          showToast("Everything reset");
        },
        "Reset All",
      );
    });
  }

  var settingsBtn = $("#settings-btn");
  if (settingsBtn) {
    settingsBtn.addEventListener("click", function () {
      showSettings();
      trackEvent("settings_open");
    });
  }
})();
