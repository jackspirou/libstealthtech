// ============================================================================
// StealthTech Remote -- Settings Dialog
// The theme and the reset actions. Loads after shared.js.
// ============================================================================

(function () {
  "use strict";

  var ST = window.StealthTech;
  var $ = ST.$;
  var showModal = ST.showModal;
  var trackEvent = ST.trackEvent;

  // ---------- Settings Modal ----------

  function showSettings() {
    var theme = ST.theme();
    var m = showModal(
      "<h3>Settings</h3>" +
        '<div class="settings-section">' +
        '<span class="settings-label">Appearance</span>' +
        '<div class="button-group">' +
        '<button class="btn btn-option settings-theme-btn' +
        (theme === "auto" ? " active" : "") +
        '" data-theme-val="auto">Auto</button>' +
        '<button class="btn btn-option settings-theme-btn' +
        (theme === "light" ? " active" : "") +
        '" data-theme-val="light">Light</button>' +
        '<button class="btn btn-option settings-theme-btn' +
        (theme === "dark" ? " active" : "") +
        '" data-theme-val="dark">Dark</button>' +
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
          b.classList.remove("active");
        });
        btn.classList.add("active");
      });
    });

    m.overlay.querySelector(".settings-reset-btn").addEventListener("click", function () {
      ST.resetLayout();
      m.close();
    });

    m.overlay.querySelector(".settings-reset-tip-btn").addEventListener("click", function () {
      StealthTech.resetTip();
      m.close();
    });

    m.overlay.querySelector(".settings-forget-devices-btn").addEventListener("click", function () {
      StealthTech.forgetDevices();
      m.close();
    });

    m.overlay.querySelector(".settings-clear-profiles-btn").addEventListener("click", function () {
      StealthTech.clearProfiles();
      m.close();
    });

    m.overlay.querySelector(".settings-reset-all-btn").addEventListener("click", function () {
      StealthTech.resetAll();
      m.close();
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
