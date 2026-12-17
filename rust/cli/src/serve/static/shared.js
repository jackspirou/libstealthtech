// ============================================================================
// StealthTech Remote -- Shared Module
// Theme, toast, log, mode switching, transport abstraction,
// and unified control handlers.
// ============================================================================

(function () {
  "use strict";

  // ---------- DOM helpers ----------

  var $ = function (sel) {
    return document.querySelector(sel);
  };
  var $$ = function (sel) {
    return document.querySelectorAll(sel);
  };

  // ---------- DOM references ----------

  var statusDot = $("#status-dot");
  var statusText = $("#status-text");
  var logContainer = $("#log-container");
  var logEmpty = $("#log-empty");
  var clearLogBtn = $("#clear-log-btn");
  var themeToggle = $("#theme-toggle");
  var themeIcon = $("#theme-icon");

  // Connection card elements (used by updateUI)
  var connectionPanel = $("#connection-panel");
  var connectedDevice = $("#connected-device");
  var connDeviceName = $("#connected-device-name");
  var connFwText = $("#connected-firmware-text");
  var fwBanner = $("#firmware-update-banner");
  var btConnectingIndicator = $("#connecting-indicator");
  var btConnectionControls = $("#connection-controls");
  var srvConnectingIndicator = $("#server-connecting-indicator");
  var srvConnectionControls = $("#server-connection-controls");
  var subRow = $("#subwoofer-row");
  var subStatus = $("#subwoofer-status");
  var mediaControls = $("#media-controls");
  var connectionSummary = $("#connection-summary");

  // Profile elements
  var profileButtonsContainer = $("#profile-buttons");
  var newProfileBtn = $("#new-profile-btn");
  var profileEmpty = $("#profile-empty");
  // renderProfiles() makes these buttons and owns the list
  var profileButtons = [];

  // Button groups. The page has these from the start, so the lists are constant.
  var inputButtons = $$("[data-input]");
  var modeButtons = $$(".btn-option[data-mode]");
  var shapeButtons = $$("[data-shape]");
  var mediaButtons = [
    { el: $("#play-pause-btn"), action: "play-pause", value: 1, label: "Play/Pause" },
    { el: $("#skip-fwd-btn"), action: "skip", value: 0, label: "Skip forward" },
    { el: $("#skip-back-btn"), action: "skip", value: 1, label: "Skip back" },
  ];

  // The saved device row and the "or" divider of each transport
  var savedDeviceRows = [$("#server-saved-device"), $("#bt-saved-device")];
  var scanDividers = [$("#server-scan-divider"), $("#bt-scan-divider")];

  // The button of a group that shows as selected, or null
  function activeButton(buttons) {
    for (var i = 0; i < buttons.length; i++) {
      if (buttons[i].classList.contains("active")) return buttons[i];
    }
    return null;
  }

  // Show one button of a group as selected. With null, no button is selected.
  function selectButton(buttons, selected) {
    buttons.forEach(function (btn) {
      btn.classList.toggle("active", btn === selected);
    });
  }

  // ---------- Percentage display helper ----------

  function toPercent(value, max) {
    if (!max) return "0%";
    return Math.round((value / max) * 100) + "%";
  }

  function setSlider(key, value) {
    if (sliders[key]._dragging || sliders[key]._pending) return;
    sliders[key].el.value = value;
    sliders[key].val.textContent = toPercent(value, parseInt(sliders[key].el.max, 10));
  }

  // Sliders
  var sliders = {
    volume: { el: $("#volume-slider"), val: $("#volume-value") },
    bass: { el: $("#bass-slider"), val: $("#bass-value") },
    treble: { el: $("#treble-slider"), val: $("#treble-value") },
    "center-volume": { el: $("#center-volume-slider"), val: $("#center-volume-value") },
    "rear-volume": { el: $("#rear-volume-slider"), val: $("#rear-volume-value") },
    balance: { el: $("#balance-slider"), val: $("#balance-value") },
  };

  // Toggle buttons
  var toggles = {
    power: { el: $("#power-btn") },
    mute: { el: $("#mute-btn") },
    quietCouch: { el: $("#quiet-couch-btn") },
  };

  // ---------- Theme ----------

  var THEME_KEY = "stealthtech-theme";
  var themes = ["auto", "light", "dark"];
  var currentThemeIndex = 0;

  function initTheme() {
    var saved = localStorage.getItem(THEME_KEY);
    if (saved) {
      currentThemeIndex = themes.indexOf(saved);
      if (currentThemeIndex < 0) currentThemeIndex = 0;
    }
    applyTheme();
  }

  function applyTheme() {
    var theme = themes[currentThemeIndex];
    var root = document.documentElement;

    if (theme === "auto") {
      root.removeAttribute("data-theme");
    } else {
      root.setAttribute("data-theme", theme);
    }

    if (themeIcon) {
      themeIcon.textContent = theme === "auto" ? "\u2699" : theme === "light" ? "\u2600" : "\u263E";
    }
    localStorage.setItem(THEME_KEY, theme);
  }

  if (themeToggle) {
    themeToggle.addEventListener("click", function () {
      currentThemeIndex = (currentThemeIndex + 1) % themes.length;
      applyTheme();
      trackEvent("theme_change", { theme: themes[currentThemeIndex] });
    });
  }

  initTheme();

  // ---------- Analytics helper ----------

  function trackEvent(name, params) {
    if (typeof gtag === "function") gtag("event", name, params);
  }

  var docsLink = document.querySelector(".docs-link");
  if (docsLink) docsLink.addEventListener("click", function () { trackEvent("docs_click"); });

  var githubLink = document.querySelector(".github-link");
  if (githubLink) githubLink.addEventListener("click", function () { trackEvent("github_click"); });

  // ---------- Toast notifications ----------

  var toastEl = null;
  var toastTimeout = null;

  function showError(message) {
    showToast(message, "error");
  }

  function showToast(message, type) {
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.setAttribute("role", "alert");
      document.body.appendChild(toastEl);
    }

    toastEl.className = type === "error" ? "error-toast" : "info-toast";
    toastEl.textContent = message;
    toastEl.classList.add("visible");

    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(function () {
      toastEl.classList.remove("visible");
    }, type === "error" ? 4000 : 2000);
  }

  // ---------- Notification log ----------

  // The log card is closed by default. The entries stay in memory, and the
  // page gets their nodes only while the card is open.
  var LOG_LIMIT = 200;
  var logCard = $("#log-card");
  var logEntries = [];
  var logStale = false; // the entries changed while the card was closed
  var logTimeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "numeric", second: "numeric", hour12: true });

  function logNode(entry) {
    var node = document.createElement("div");
    node.className = "log-entry";
    node.innerHTML =
      '<span class="log-time">' +
      logTimeFormat.format(entry.time) +
      "." +
      String(entry.time.getMilliseconds()).padStart(3, "0") +
      '</span><span class="log-message">' +
      escapeHtml(entry.message) +
      "</span>";
    return node;
  }

  // Make the list again from the entries in memory. The empty text stays
  // the first child.
  function showLog() {
    logStale = false;
    logContainer.textContent = "";
    logEmpty.style.display = logEntries.length ? "none" : "";
    logContainer.appendChild(logEmpty);
    logEntries.forEach(function (entry) {
      logContainer.appendChild(logNode(entry));
    });
    logContainer.scrollTop = logContainer.scrollHeight;
  }

  function addLogEntry(message) {
    var entry = { time: new Date(), message: message };
    logEntries.push(entry);
    if (logEntries.length > LOG_LIMIT) logEntries.shift();
    if (logCard.classList.contains("collapsed")) {
      logStale = true;
      return;
    }
    if (logStale) {
      showLog();
      return;
    }
    logEmpty.style.display = "none";
    logContainer.appendChild(logNode(entry));
    while (logContainer.children.length > LOG_LIMIT + 1) {
      logContainer.removeChild(logContainer.children[1]);
    }
    logContainer.scrollTop = logContainer.scrollHeight;
  }

  function escapeHtml(text) {
    return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  clearLogBtn.addEventListener("click", function () {
    logEntries = [];
    showLog();
    trackEvent("log_clear");
  });

  // ---------- Transport abstraction ----------

  var transports = {};
  var activeMode = null; // set after transports register
  var transportResolved = false;

  function registerTransport(name, transport) {
    transports[name] = transport;
    // A transport that registers after the first resolution changes the result
    if (transportResolved) {
      resolveTransports();
    }
  }

  function getActiveTransport() {
    return transports[activeMode] || null;
  }

  function isActiveTransport(name) {
    return activeMode === name;
  }

  // ---------- Mode tab switching ----------

  var modeTabs = $$(".mode-tab");
  var modeTabsContainer = $(".mode-tabs");
  var serverConnection = $("#server-connection");
  var bluetoothConnection = $("#bluetooth-connection");

  var _switching = false;

  async function switchMode(mode) {
    if (_switching || mode === activeMode) return;
    _switching = true;

    try {
      // Set activeMode FIRST so isActiveTransport guards take effect immediately
      var oldMode = activeMode;
      activeMode = mode;
      localStorage.setItem("stealthtech-mode", mode);

      // Update tab visuals
      modeTabs.forEach(function (tab) {
        tab.classList.toggle("active", tab.dataset.mode === mode);
      });

      // Show/hide connection panels
      if (serverConnection) serverConnection.style.display = mode === "server" ? "" : "none";
      if (bluetoothConnection) bluetoothConnection.style.display = mode === "bluetooth" ? "" : "none";

      // Disconnect old transport (awaited so BLE lock is released)
      var oldTransport = transports[oldMode];
      if (oldTransport && oldTransport.isConnected && oldTransport.isConnected()) {
        await oldTransport.disconnect();
        // The transport's disconnect may skip updateUI due to isActiveTransport
        // guard (activeMode already changed). Ensure shared UI reflects disconnect.
        updateUI({ connected: false });
      }

      // Initialize new transport (awaited so _switching guard holds until ready)
      var newTransport = transports[mode];
      if (newTransport && newTransport.init) {
        await newTransport.init();
      }
    } finally {
      _switching = false;
    }
  }

  modeTabs.forEach(function (tab) {
    tab.addEventListener("click", function () {
      switchMode(tab.dataset.mode);
      trackEvent("transport_switch", { mode: tab.dataset.mode });
    });
  });

  // ---------- Auto-detect available transports ----------
  // When the document is ready, decide mode and tab visibility.

  function resolveTransports() {
    transportResolved = true;
    var names = Object.keys(transports);
    var saved = localStorage.getItem("stealthtech-mode");

    // Show or hide tabs based on how many transports registered
    if (modeTabsContainer) {
      modeTabsContainer.style.display = names.length <= 1 ? "none" : "";
    }

    // Pick mode: prefer saved choice if that transport exists,
    // otherwise prefer "server" (CLI context), fall back to whatever registered.
    var mode;
    if (saved && transports[saved]) {
      mode = saved;
    } else if (transports["server"]) {
      mode = "server";
    } else if (names.length > 0) {
      mode = names[0];
    } else {
      mode = "server"; // nothing registered yet, show server panel as default
    }

    switchMode(mode);
  }

  // Each transport script registers before the document is ready: app.js when
  // it runs, and the bluetooth.js module before it waits for its WASM. If a
  // script does not load, the event occurs with the transports that did.
  document.addEventListener("DOMContentLoaded", resolveTransports);

  // ---------- Controls enabled/disabled ----------

  // The connection and the power state that the UI shows. Each is null until
  // a transport reports it.
  var deviceConnected = null;
  var devicePoweredOn = null;

  // The controls work only with a connected device. In standby, only the
  // power button works. Until the device reports its power state, the
  // controls show as enabled, but their handlers ignore each action.
  function controlsEnabled() {
    return deviceConnected === true && devicePoweredOn !== false;
  }

  var shownControls = null;

  function applyControlState() {
    var next = deviceConnected !== true ? "off" : controlsEnabled() ? "on" : "standby";
    if (next === shownControls) return;
    shownControls = next;
    setControlsEnabled(next === "on", next !== "off");
  }

  function setControlsEnabled(enabled, powerEnabled) {
    Object.keys(sliders).forEach(function (key) {
      sliders[key].el.disabled = !enabled;
    });
    Object.keys(toggles).forEach(function (key) {
      toggles[key].el.disabled = key === "power" ? !powerEnabled : !enabled;
    });
    [inputButtons, modeButtons, shapeButtons, profileButtons].forEach(function (buttons) {
      buttons.forEach(function (btn) {
        btn.disabled = !enabled;
      });
    });
    if (newProfileBtn) newProfileBtn.disabled = !enabled;
    mediaButtons.forEach(function (cfg) {
      if (cfg.el) cfg.el.disabled = !enabled;
    });
  }

  // Start with controls disabled
  applyControlState();

  // ---------- UI state updates ----------

  // Normalize server API format strings to match WASM/protocol enum values
  var inputNormalize = {
    "HDMI ARC": "HdmiArc",
    Bluetooth: "Bluetooth",
    AUX: "Aux",
    Optical: "Optical",
    // Already-normalized values pass through
    HdmiArc: "HdmiArc",
  };

  var modeNormalize = {
    TV: "Tv",
    Movies: "Movies",
    Music: "Music",
    News: "News",
    Manual: "Manual",
    // Already-normalized values pass through
    Tv: "Tv",
  };

  // Mapping from data-* attribute values to normalized enum values
  var inputMap = {
    hdmi: "HdmiArc",
    bluetooth: "Bluetooth",
    aux: "Aux",
    optical: "Optical",
  };

  var modeMap = {
    movies: "Movies",
    music: "Music",
    tv: "Tv",
    news: "News",
  };

  var shapeNormalize = {
    Straight: "Straight",
    "L-Shape": "LShape",
    "U-Shape": "UShape",
    Pit: "Pit",
    LShape: "LShape",
    UShape: "UShape",
  };

  var shapeMap = {
    straight: "Straight",
    lshape: "LShape",
    ushape: "UShape",
    pit: "Pit",
  };

  var shownDeviceName = null;

  // Show a report of the connection state. A transport sends the state with
  // each update, so only a change has an effect. A transport also changes the
  // connection card when it starts a connection or when a connection fails.
  // Thus the state of the card is a part of the comparison.
  function showConnection(connected, name) {
    var card = connected ? "connected" : "disconnected";
    var changed = connected !== deviceConnected || !connectionPanel || connectionPanel.dataset.state !== card;
    if (!changed && name === shownDeviceName) return;
    deviceConnected = connected;
    shownDeviceName = name;

    if (connected) {
      statusDot.className = "status-dot connected";
      statusText.innerHTML =
        "Connected" + (name ? ' <span class="status-device-name">- ' + escapeHtml(name) + "</span>" : "");
      document.title = "Connected" + (name ? " - " + name : "") + " | StealthTech";

      // Update card state
      if (connectionPanel) connectionPanel.dataset.state = "connected";
      if (connectedDevice) connectedDevice.style.display = "";

      // Hide connecting indicators and connection controls for both modes
      if (btConnectingIndicator) btConnectingIndicator.style.display = "none";
      if (btConnectionControls) btConnectionControls.style.display = "none";
      if (srvConnectingIndicator) srvConnectingIndicator.style.display = "none";
      if (srvConnectionControls) srvConnectionControls.style.display = "none";

      // Hide saved device rows, labels, and "or" dividers while connected
      savedDeviceRows.concat(scanDividers).forEach(function (el) {
        if (el) el.style.display = "none";
      });

      // Set device name in the connected panel
      if (connDeviceName) connDeviceName.textContent = name || "StealthTech Device";
      if (connectionSummary) connectionSummary.innerHTML = '<span class="card-summary-dot connected"></span>' + escapeHtml(name || "Connected");
      if (changed) trackEvent("device_connected", { device_name: name || undefined, transport: activeMode });
    } else {
      statusDot.className = "status-dot";
      statusText.textContent = "Disconnected";
      if (connectionSummary) connectionSummary.innerHTML = '<span class="card-summary-dot"></span>Disconnected';
      trackEvent("device_disconnected");
      devicePoweredOn = null;
      _defaultInitialized = false;
      defaultProfile = null;
      _endTransition();
      _profileGeneration++;
      saveActiveProfileName(null);
      renderProfiles();
      document.title = "StealthTech Remote";

      // Update card state
      if (connectionPanel) connectionPanel.dataset.state = "disconnected";
      if (connectedDevice) connectedDevice.style.display = "none";

      // Hide connecting indicators, restore connection controls for both modes
      if (btConnectingIndicator) btConnectingIndicator.style.display = "none";
      if (btConnectionControls) btConnectionControls.style.display = "";
      if (srvConnectingIndicator) srvConnectingIndicator.style.display = "none";
      if (srvConnectionControls) srvConnectionControls.style.display = "";

      // Clear firmware text and hide update banner
      if (connFwText) connFwText.textContent = "";
      if (fwBanner) fwBanner.style.display = "none";
    }
  }

  var sliderStateKeys = {
    volume: "volume",
    bass: "bass",
    treble: "treble",
    "center-volume": "center_volume",
    "rear-volume": "rear_channel_volume",
    balance: "balance",
  };

  // Show the connection, the power state, and the enabled state of the
  // controls. These always apply at once: the control handlers read them, and
  // a power-off report is authoritative also during a profile transition.
  function showStatus(state) {
    if (state.connected != null) {
      showConnection(!!state.connected, state.connected ? state.name || null : null);
    }
    if (state.power != null) {
      toggles.power.el.classList.toggle("active", !!state.power);
      toggles.power.el.setAttribute("aria-pressed", state.power);
      // A report that comes with no connection says nothing about the next device
      if (deviceConnected === true) devicePoweredOn = !!state.power;
    }
    applyControlState();
  }

  // Add the values of one state report to a view. A later report replaces
  // the values of an earlier one. A profile transition and a slider in use
  // refuse a value when the report arrives, as they did before.
  function collectValues(view, state) {
    if (state.mute != null) view.mute = state.mute;
    if (state.quiet_couch != null) view.quietCouch = state.quiet_couch;

    // Normalize both server and BLE format strings
    var input = state.input ? inputNormalize[state.input] || state.input : null;
    // The reports during a profile transition are stale. The success handler
    // of sendProfileCommands sets the sliders, the input, and the sound mode.
    if (!applyingProfile) {
      Object.keys(sliderStateKeys).forEach(function (key) {
        var value = state[sliderStateKeys[key]];
        if (value != null && !sliders[key]._dragging && !sliders[key]._pending) view.sliders[key] = value;
      });
      // A report with no input or no sound mode clears that selection
      view.selection = {
        input: input,
        mode: state.sound_mode ? modeNormalize[state.sound_mode] || state.sound_mode : null,
      };
    }
    // The media controls follow the input of the last report
    view.mediaInput = input;
    if (state.config_shape != null) view.shape = shapeNormalize[state.config_shape] || state.config_shape;
    if (state.subwoofer_connected != null) view.subwoofer = !!state.subwoofer_connected;
    if (state.firmware) view.firmware = state.firmware;
  }

  function showValues(view) {
    if (view.mute != null) {
      toggles.mute.el.classList.toggle("active", !!view.mute);
      toggles.mute.el.setAttribute("aria-pressed", view.mute);
    }
    if (view.quietCouch != null) {
      toggles.quietCouch.el.classList.toggle("active", !!view.quietCouch);
      toggles.quietCouch.el.setAttribute("aria-pressed", view.quietCouch);
    }

    // A transition can start between the report and the frame that shows it
    if (!applyingProfile) {
      Object.keys(view.sliders).forEach(function (key) {
        setSlider(key, view.sliders[key]);
      });
      if (view.selection) {
        inputButtons.forEach(function (btn) {
          btn.classList.toggle("active", view.selection.input === inputMap[btn.dataset.input]);
        });
        modeButtons.forEach(function (btn) {
          btn.classList.toggle("active", view.selection.mode === modeMap[btn.dataset.mode]);
        });
      }
    }

    updateSaveRowVisibility();

    // Capture default profile during initialization (connect); after that, only autoUpdateActiveProfile can update it
    if (!_defaultInitialized && !applyingProfile) {
      defaultProfile = buildProfileFromSliders();
    }

    if (view.shape != null) {
      shapeButtons.forEach(function (btn) {
        btn.classList.toggle("active", view.shape === shapeMap[btn.dataset.shape]);
      });
    }

    // Subwoofer status (read-only)
    if (view.subwoofer != null && subRow && subStatus) {
      subRow.style.display = "";
      subStatus.textContent = view.subwoofer ? "Connected" : "Disconnected";
      subStatus.className = "status-badge " + (view.subwoofer ? "badge-connected" : "badge-disconnected");
    }

    // Media controls visibility — show only when input is Bluetooth
    if (mediaControls) mediaControls.style.display = view.mediaInput === "Bluetooth" ? "" : "none";

    if (view.firmware) updateFirmwareDisplay(view.firmware);
  }

  // The values of the notifications that wait for the next frame
  var queuedView = null;

  // A control handler calls this before it shows the change of the user, so
  // a report that came before the change cannot replace it in the next frame.
  // Code that reads the shown values calls it first, so that it reads the
  // values of the last report.
  function showQueuedValues() {
    var view = queuedView;
    queuedView = null;
    if (view) showValues(view);
  }

  // Show a state report at once. Use this for a command reply and for a
  // change that the page makes.
  function updateUI(state) {
    if (!state) return;
    // The reports that came first show first
    showQueuedValues();
    showStatus(state);
    var view = { sliders: {} };
    collectValues(view, state);
    showValues(view);
  }

  // Show a state report from a notification. A device sends a burst of
  // reports after a connect and during a change, so the values of all reports
  // of one frame show together. A hidden tab shows them when it shows again.
  function queueUpdate(state) {
    if (!state) return;
    showStatus(state);
    if (!queuedView) {
      queuedView = { sliders: {} };
      requestAnimationFrame(showQueuedValues);
    }
    collectValues(queuedView, state);
  }

  // ---------- Firmware display ----------

  function buildFirmwareString(fw) {
    var parts = [];
    if (fw.mcu && fw.mcu.current) parts.push("MCU " + fw.mcu.current);
    if (fw.dsp && fw.dsp.current) parts.push("DSP " + fw.dsp.current);
    if (fw.eq && fw.eq.current) parts.push("EQ " + fw.eq.current);
    return parts.join(" / ");
  }

  function updateFirmwareDisplay(fw) {
    // fw shape: { mcu: {current, latest, up_to_date}, dsp: ..., eq: ..., update_available }
    var components = ["mcu", "dsp", "eq"];
    var labels = { mcu: "MCU", dsp: "DSP", eq: "EQ" };

    var fwStr = buildFirmwareString(fw);
    if (fwStr && connFwText) {
      connFwText.textContent = fwStr;
    }

    // Update banner with upgrade details
    if (fwBanner) {
      if (fw.update_available) {
        var upgrades = [];
        components.forEach(function (key) {
          var c = fw[key];
          if (c && c.current && c.latest && c.up_to_date === false) {
            upgrades.push(labels[key] + " " + c.current + " \u2192 " + c.latest);
          }
        });
        var msg = "Firmware update available";
        if (upgrades.length > 0) msg += ": " + upgrades.join(", ");
        msg += ". ";
        fwBanner.innerHTML =
          msg +
          '<a href="https://www.lovesac.com/stealthtech-firmware-updates" target="_blank" rel="noopener">Learn more</a>';
        fwBanner.style.display = "";
      } else {
        fwBanner.style.display = "none";
      }
    }
  }

  // ---------- Slider handlers ----------

  Object.keys(sliders).forEach(function (key) {
    var slider = sliders[key];
    slider._dragging = false;

    // Track drag state so updateUI won't overwrite mid-drag
    slider.el.addEventListener("pointerdown", function () {
      // Before `_dragging`, which refuses the value of a report
      showQueuedValues();
      slider._dragging = true;
      slider._committed = parseInt(slider.el.value, 10);
    });

    // Immediate visual feedback (percentage)
    slider.el.addEventListener("input", function () {
      slider.val.textContent = toPercent(parseInt(slider.el.value, 10), parseInt(slider.el.max, 10));
    });

    // Send only when the user releases the slider
    slider.el.addEventListener("change", function () {
      slider._dragging = false;
      if (!devicePoweredOn) {
        if (slider._committed != null) {
          slider.el.value = slider._committed;
          slider.val.textContent = toPercent(slider._committed, parseInt(slider.el.max, 10));
        }
        return;
      }
      var value = parseInt(slider.el.value, 10);
      var prev = slider._committed;
      var t = getActiveTransport();
      if (!t || !t.send) return;

      slider._pending = true;
      // After `_pending`, which keeps the value that the user set
      showQueuedValues();
      t.send(key, value)
        .then(function (state) {
          slider._committed = value;
          slider._pending = false;
          if (state) updateUI(state);
          autoUpdateActiveProfile();
          trackSuccess();
          trackEvent("slider_change", { slider: key, value: value });
        })
        .catch(function (e) {
          slider._pending = false;
          if (prev != null) {
            slider.el.value = prev;
            slider.val.textContent = toPercent(prev, parseInt(slider.el.max, 10));
          }
          showError("Failed to set " + key + ": " + e.message);
        });
    });
  });

  // ---------- Toggle handlers ----------

  Object.keys(toggles).forEach(function (key) {
    var toggle = toggles[key];
    toggle.el.addEventListener("click", function () {
      showQueuedValues();
      if (key !== "power" && !devicePoweredOn) return;
      var currentValue = toggle.el.classList.contains("active");
      var newValue = !currentValue;

      // Optimistic update
      toggle.el.classList.toggle("active", newValue);
      toggle.el.setAttribute("aria-pressed", newValue);

      var t = getActiveTransport();
      if (!t || !t.send) return;

      t.send(key, newValue)
        .then(function (state) {
          if (state) updateUI(state);
          trackSuccess();
          trackEvent("toggle", { control: key, state: newValue });
        })
        .catch(function (e) {
          toggle.el.classList.toggle("active", currentValue);
          toggle.el.setAttribute("aria-pressed", currentValue);
          showError("Failed to toggle " + key + ": " + e.message);
        });
    });
  });

  // ---------- Input button handlers ----------

  inputButtons.forEach(function (btn) {
    btn.addEventListener("click", function () {
      showQueuedValues();
      if (!devicePoweredOn) return;
      var input = btn.dataset.input;
      var prevActive = activeButton(inputButtons);

      // Optimistic update
      selectButton(inputButtons, btn);

      var t = getActiveTransport();
      if (!t || !t.send) return;

      t.send("input", input)
        .then(function (state) {
          if (state) updateUI(state);
          autoUpdateActiveProfile();
          trackSuccess();
          trackEvent("input_select", { input: input });
        })
        .catch(function (e) {
          selectButton(inputButtons, prevActive);
          showError("Failed to set input: " + e.message);
        });
    });
  });

  // ---------- Mode button handlers ----------

  modeButtons.forEach(function (btn) {
    btn.addEventListener("click", function () {
      showQueuedValues();
      if (!devicePoweredOn) return;
      var wasActive = btn.classList.contains("active");
      var mode = wasActive ? "manual" : btn.dataset.mode;
      var prevActive = activeButton(modeButtons);

      // Optimistic update
      selectButton(modeButtons, wasActive ? null : btn);

      updateSaveRowVisibility();

      var t = getActiveTransport();
      if (!t || !t.send) return;

      t.send("mode", mode)
        .then(function (state) {
          if (state) updateUI(state);
          autoUpdateActiveProfile();
          trackSuccess();
          trackEvent("mode_select", { mode: mode });
        })
        .catch(function (e) {
          selectButton(modeButtons, prevActive);
          updateSaveRowVisibility();
          showError("Failed to set mode: " + e.message);
        });
    });
  });

  // ---------- Shape button handlers ----------

  shapeButtons.forEach(function (btn) {
    btn.addEventListener("click", function () {
      showQueuedValues();
      if (!devicePoweredOn) return;
      var shape = btn.dataset.shape;
      var prevActive = activeButton(shapeButtons);

      // Optimistic update
      selectButton(shapeButtons, btn);

      var t = getActiveTransport();
      if (!t || !t.send) return;

      t.send("config-shape", shape)
        .then(function (state) {
          if (state) updateUI(state);
          trackSuccess();
          trackEvent("shape_select", { shape: shape });
        })
        .catch(function (e) {
          selectButton(shapeButtons, prevActive);
          showError("Failed to set shape: " + e.message);
        });
    });
  });

  // ---------- Media control handlers ----------

  mediaButtons.forEach(function (cfg) {
    if (!cfg.el) return;
    cfg.el.addEventListener("click", function () {
      if (!devicePoweredOn) return;
      var t = getActiveTransport();
      if (!t || !t.send) return;

      t.send(cfg.action, cfg.value)
        .then(function () {
          trackSuccess();
          trackEvent("media_control", { action: cfg.action });
        })
        .catch(function (e) {
          showError(cfg.label + " failed: " + e.message);
        });
    });
  });

  // ---------- Unified disconnect button ----------

  var deviceDisconnectBtn = $("#device-disconnect-btn");
  if (deviceDisconnectBtn) {
    deviceDisconnectBtn.addEventListener("click", function () {
      trackEvent("disconnect_click");
      var t = getActiveTransport();
      if (t && t.disconnect) t.disconnect();
    });
  }

  // ---------- Tip tooltip ----------

  var TIP_ACTIONS_KEY = "stealthtech-tip-actions";
  var TIP_DISMISSED_KEY = "stealthtech-tip-dismissed-count";
  var TIP_CLICKED_KEY = "stealthtech-tip-clicked";
  var FIRST_SHOW = 5;
  var RESHOW_GAP = 25;

  var tipTooltip = $("#tip-tooltip");
  var tipClose = $("#tip-tooltip-close");
  var kofiLink = $("#kofi-link");

  var tipActions, tipDismissed, tipClicked;

  // Memory copies of the stored tip counters, so a command reads no storage
  function loadTipCounters() {
    tipActions = parseInt(localStorage.getItem(TIP_ACTIONS_KEY) || "0", 10);
    tipDismissed = parseInt(localStorage.getItem(TIP_DISMISSED_KEY) || "0", 10);
    tipClicked = !!localStorage.getItem(TIP_CLICKED_KEY);
  }
  loadTipCounters();

  function trackSuccess() {
    if (tipClicked) return;
    tipActions += 1;
    localStorage.setItem(TIP_ACTIONS_KEY, tipActions);
    if (tipDismissed === 0 ? tipActions >= FIRST_SHOW : tipActions >= tipDismissed + RESHOW_GAP) showTip();
  }

  function tipDismissCount() {
    if (tipDismissed === 0) return 0;
    return Math.floor((tipActions - FIRST_SHOW) / RESHOW_GAP) + 1;
  }

  function showTip() {
    if (tipTooltip) tipTooltip.classList.add("visible");
    trackEvent("tip_shown", { action_count: tipActions, times_dismissed: tipDismissCount() });
  }

  function hideTip() {
    if (tipTooltip) tipTooltip.classList.remove("visible");
  }

  if (tipClose) {
    tipClose.addEventListener("click", function (e) {
      e.preventDefault();
      trackEvent("tip_dismissed", { action_count: tipActions, times_dismissed: tipDismissCount() + 1 });
      tipDismissed = tipActions;
      localStorage.setItem(TIP_DISMISSED_KEY, tipDismissed);
      hideTip();
    });
  }

  if (kofiLink) {
    kofiLink.addEventListener("click", function () {
      tipClicked = true;
      localStorage.setItem(TIP_CLICKED_KEY, "1");
      hideTip();
      trackEvent("kofi_click", { action_count: tipActions, times_dismissed: tipDismissCount() });
    });
  }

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
    if (name) localStorage.setItem(ACTIVE_PROFILE_KEY, name);
    else localStorage.removeItem(ACTIVE_PROFILE_KEY);
  }

  function updateSaveRowVisibility() {
    if (!newProfileBtn) return;
    newProfileBtn.style.display = "";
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
        saveProfilesToStorage(profiles);
        clearTimeout(_autoSaveToastTimer);
        _autoSaveToastTimer = setTimeout(function () {
          showToast("Sound Profile '" + activeProfileName + "' saved");
        }, 600);
        break;
      }
    }
  }

  // Memory copy of the stored profiles text. Each caller gets its own list.
  var profilesText = localStorage.getItem(PROFILES_KEY);

  function loadProfiles() {
    try {
      return JSON.parse(profilesText) || [];
    } catch (e) {
      return [];
    }
  }

  function saveProfilesToStorage(profiles) {
    var text = JSON.stringify(profiles);
    if (text === profilesText) return;
    localStorage.setItem(PROFILES_KEY, text);
    profilesText = text;
  }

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
          if (defaultProfile && devicePoweredOn) {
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

    updateSaveRowVisibility();
  }

  function buildProfileFromSliders() {
    // A profile has the values of each report that came before it
    showQueuedValues();
    var activeModeBtn = activeButton(modeButtons);
    var activeInputBtn = activeButton(inputButtons);
    return {
      volume: parseInt(sliders.volume.el.value, 10),
      soundMode: activeModeBtn ? activeModeBtn.dataset.mode : "manual",
      input: activeInputBtn ? activeInputBtn.dataset.input : null,
      bass: parseInt(sliders.bass.el.value, 10),
      treble: parseInt(sliders.treble.el.value, 10),
      balance: parseInt(sliders.balance.el.value, 10),
      centerVolume: parseInt(sliders["center-volume"].el.value, 10),
      rearVolume: parseInt(sliders["rear-volume"].el.value, 10),
    };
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

    var mode = profile.soundMode || "manual";

    function stale() { return gen !== _profileGeneration; }

    // The commands of the profile, in the order of the writes
    var actions = [];
    if (profile.input) actions.push(["input", profile.input]);
    actions.push(["mode", mode]);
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

        if (profile.volume != null) setSlider("volume", profile.volume);
        setSlider("bass", profile.bass);
        setSlider("treble", profile.treble);
        setSlider("balance", profile.balance);
        setSlider("center-volume", profile.centerVolume);
        setSlider("rear-volume", profile.rearVolume);

        modeButtons.forEach(function (b) {
          b.classList.toggle("active", b.dataset.mode === mode);
        });

        if (profile.input) {
          inputButtons.forEach(function (b) {
            b.classList.toggle("active", b.dataset.input === profile.input);
          });
        }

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
    if (!devicePoweredOn) return;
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

  function showModal(innerHtml) {
    if ($(".confirm-overlay")) return null;
    var overlay = document.createElement("div");
    overlay.className = "confirm-overlay";
    overlay.innerHTML =
      '<div class="confirm-dialog">' +
      '<button class="confirm-close" aria-label="Close">&times;</button>' +
      innerHtml +
      "</div>";

    function close() {
      document.removeEventListener("keydown", onKey);
      overlay.classList.remove("visible");
      setTimeout(function () {
        overlay.remove();
      }, 200);
    }

    function onKey(e) {
      if (e.key === "Escape") close();
    }

    overlay.querySelector(".confirm-close").addEventListener("click", close);
    overlay.addEventListener("click", function (e) {
      if (e.target === overlay) close();
    });
    document.addEventListener("keydown", onKey);

    document.body.appendChild(overlay);
    overlay.offsetHeight; // eslint-disable-line no-unused-expressions
    overlay.classList.add("visible");

    return { overlay: overlay, close: close };
  }

  function showConfirm(title, message, onConfirm) {
    var m = showModal(
      "<h3>" +
        escapeHtml(title) +
        "</h3>" +
        "<p>" +
        escapeHtml(message) +
        "</p>" +
        '<div class="confirm-actions">' +
        '<button class="btn btn-secondary btn-sm confirm-no">No</button>' +
        '<button class="btn btn-danger btn-sm confirm-yes">Yes</button>' +
        "</div>",
    );
    if (!m) return;
    m.overlay.querySelector(".confirm-no").addEventListener("click", m.close);
    m.overlay.querySelector(".confirm-yes").addEventListener("click", function () {
      m.close();
      onConfirm();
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
  var savedActive = localStorage.getItem(ACTIVE_PROFILE_KEY);
  if (savedActive) {
    var profiles = loadProfiles();
    if (profiles.some(function (p) { return p.name === savedActive; })) {
      activeProfileName = savedActive;
    } else {
      localStorage.removeItem(ACTIVE_PROFILE_KEY);
    }
  }

  renderProfiles();

  // ---------- Card Collapse ----------

  var COLLAPSED_KEY = "stealthtech-card-collapsed";

  var collapsedState;

  function loadCollapsed() {
    try {
      collapsedState = JSON.parse(localStorage.getItem(COLLAPSED_KEY)) || {};
    } catch (e) {
      collapsedState = {};
    }
  }
  loadCollapsed();

  // Another tab changed the storage: read the memory copies again
  window.addEventListener("storage", function () {
    loadTipCounters();
    profilesText = localStorage.getItem(PROFILES_KEY);
    loadCollapsed();
  });

  function setCardCollapsed(card, collapsed, animate) {
    var body = card.querySelector(".card-body");
    var header = card.querySelector(".card-header");
    if (!body || !header) return;

    if (collapsed) {
      if (animate) {
        body.style.maxHeight = body.scrollHeight + "px";
        // Force reflow so the browser registers the start value
        body.offsetHeight; // eslint-disable-line no-unused-expressions
        body.style.maxHeight = "0";
      }
      card.classList.add("collapsed");
      header.setAttribute("aria-expanded", "false");
    } else {
      card.classList.remove("collapsed");
      header.setAttribute("aria-expanded", "true");
      if (card === logCard && logStale) showLog();
      if (animate) {
        body.style.maxHeight = body.scrollHeight + "px";
        var onEnd = function () {
          body.removeEventListener("transitionend", onEnd);
          if (!card.classList.contains("collapsed")) {
            body.style.maxHeight = "";
          }
        };
        body.addEventListener("transitionend", onEnd);
      } else {
        body.style.maxHeight = "";
      }
    }

    var id = card.dataset.cardId;
    if (id && collapsedState[id] !== collapsed) {
      collapsedState[id] = collapsed;
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsedState));
    }
  }

  function initCollapse() {
    var state = Object.assign({}, collapsedState);

    // Default log card to collapsed if user hasn't explicitly toggled it
    if (!state.hasOwnProperty("log")) {
      state["log"] = true;
    }

    // Default profiles card based on whether any profiles exist
    if (!state.hasOwnProperty("profiles")) {
      state["profiles"] = loadProfiles().length === 0;
    }

    $$("[data-card-id]").forEach(function (card) {
      var id = card.dataset.cardId;
      if (state[id]) {
        setCardCollapsed(card, true, false);
      }
    });

    $("main").addEventListener("click", function (e) {
      var header = e.target.closest(".card-header");
      if (!header) return;
      if (e.target.closest(".drag-handle")) return;
      if (e.target.closest(".log-clear-btn")) return;
      if (e.target.closest("#new-profile-btn")) return;
      var card = header.closest("[data-card-id]");
      if (!card) return;
      var willCollapse = !card.classList.contains("collapsed");
      setCardCollapsed(card, willCollapse, true);
      trackEvent("card_toggle", { card: card.dataset.cardId, collapsed: willCollapse });
    });

    $("main").addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      var header = e.target.closest(".card-header");
      if (!header || e.target.closest(".drag-handle")) return;
      e.preventDefault();
      var card = header.closest("[data-card-id]");
      if (!card) return;
      setCardCollapsed(card, !card.classList.contains("collapsed"), true);
    });
  }

  // ---------- Card Drag-and-Drop ----------

  var ORDER_KEY = "stealthtech-card-order";
  var DEFAULT_ORDER = ["connection", "system", "profiles", "input", "mode", "volume", "eq", "shape", "log"];

  function loadOrder() {
    try {
      return JSON.parse(localStorage.getItem(ORDER_KEY));
    } catch (e) {
      return null;
    }
  }

  function saveOrder(order) {
    localStorage.setItem(ORDER_KEY, JSON.stringify(order));
  }

  function applyOrder(order) {
    var main = $("main");
    if (!main) return;

    // Build lookup of existing cards
    var cards = {};
    $$("[data-card-id]").forEach(function (card) {
      cards[card.dataset.cardId] = card;
    });

    // Ensure connection is always first
    var sorted = ["connection"];
    order.forEach(function (id) {
      if (id !== "connection" && cards[id] && sorted.indexOf(id) === -1) {
        sorted.push(id);
      }
    });
    // Append any cards not in the saved order
    DEFAULT_ORDER.forEach(function (id) {
      if (sorted.indexOf(id) === -1 && cards[id]) {
        sorted.push(id);
      }
    });

    sorted.forEach(function (id) {
      if (cards[id]) main.appendChild(cards[id]);
    });
  }

  function getCurrentOrder() {
    var order = [];
    $$("[data-card-id]").forEach(function (card) {
      order.push(card.dataset.cardId);
    });
    return order;
  }

  function initDragAndDrop() {
    var main = $("main");
    if (!main) return;

    var dropIndicator = document.createElement("div");
    dropIndicator.className = "drop-indicator";
    document.body.appendChild(dropIndicator);

    var dragging = null;
    var placeholder = null;
    var startX = 0;
    var startY = 0;
    var offsetX = 0;
    var offsetY = 0;
    var dragStarted = false;
    var DEAD_ZONE = 5;
    var slots = null;

    // The rectangles of the other cards and of main. A drag measures them one
    // time, and again after a scroll, not on each pointer move.
    function measureSlots() {
      var cards = [];
      $$("[data-card-id]").forEach(function (c) {
        if (c === dragging || c.dataset.pinned === "true" || c.style.display === "none") return;
        var cr = c.getBoundingClientRect();
        cards.push({ el: c, top: cr.top, mid: cr.top + cr.height / 2, bottom: cr.bottom });
      });
      var mainR = main.getBoundingClientRect();
      slots = { cards: cards, left: mainR.left, width: mainR.width };
    }

    // The first card with its middle below the pointer, or null for the end
    function slotAt(y) {
      if (!slots) measureSlots();
      for (var i = 0; i < slots.cards.length; i++) {
        if (y < slots.cards[i].mid) return slots.cards[i];
      }
      return null;
    }

    function forgetSlots() {
      slots = null;
    }

    main.addEventListener("pointerdown", function (e) {
      var handle = e.target.closest(".drag-handle");
      if (!handle) return;
      var card = handle.closest("[data-card-id]");
      if (!card || card.dataset.pinned === "true") return;

      e.preventDefault();
      handle.setPointerCapture(e.pointerId);

      dragging = card;
      startX = e.clientX;
      startY = e.clientY;
      dragStarted = false;

      var rect = card.getBoundingClientRect();
      offsetX = e.clientX - rect.left;
      offsetY = e.clientY - rect.top;

      var onMove = function (ev) {
        if (!dragging) return;

        if (!dragStarted) {
          var dx = ev.clientX - startX;
          var dy = ev.clientY - startY;
          if (Math.sqrt(dx * dx + dy * dy) < DEAD_ZONE) return;
          dragStarted = true;

          // Create placeholder
          var r = dragging.getBoundingClientRect();
          placeholder = document.createElement("div");
          placeholder.className = "card-placeholder";
          placeholder.style.height = r.height + "px";
          dragging.parentNode.insertBefore(placeholder, dragging);

          // Make card fixed
          dragging.classList.add("dragging");
          dragging.style.width = r.width + "px";
          dragging.style.height = r.height + "px";
        }

        dragging.style.left = ev.clientX - offsetX + "px";
        dragging.style.top = ev.clientY - offsetY + "px";

        // Show the drop indicator above the slot, or below the last card
        var slot = slotAt(ev.clientY);
        var last = slots.cards[slots.cards.length - 1];
        if (slot || last) {
          dropIndicator.style.display = "block";
          dropIndicator.style.top = (slot ? slot.top - 2 : last.bottom + 2) + "px";
          dropIndicator.style.left = slots.left + "px";
          dropIndicator.style.width = slots.width + "px";
        }
      };

      var onUp = function () {
        if (!dragging) return;

        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
        handle.removeEventListener("pointercancel", onUp);
        window.removeEventListener("scroll", forgetSlots, true);

        if (dragStarted) {
          // Find drop target
          var slot = slotAt(parseInt(dragging.style.top, 10) + offsetY);

          // Remove placeholder
          if (placeholder && placeholder.parentNode) {
            placeholder.parentNode.removeChild(placeholder);
          }

          // Reset card styles
          dragging.classList.remove("dragging");
          dragging.style.width = "";
          dragging.style.height = "";
          dragging.style.left = "";
          dragging.style.top = "";
          dragging.style.position = "";

          // Insert at new position
          if (slot) {
            main.insertBefore(dragging, slot.el);
          } else {
            main.appendChild(dragging);
          }

          dropIndicator.style.display = "none";
          saveOrder(getCurrentOrder());
        }

        placeholder = null;
        dragging = null;
        dragStarted = false;
        slots = null;
      };

      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
      handle.addEventListener("pointercancel", onUp);
      window.addEventListener("scroll", forgetSlots, true);
    });
  }

  // ---------- Card Layout Init ----------

  function initCardLayout() {
    var savedOrder = loadOrder();
    if (savedOrder) applyOrder(savedOrder);
    initCollapse();
    initDragAndDrop();
  }

  initCardLayout();

  // ---------- Reset Layout ----------

  function resetLayout() {
    localStorage.removeItem(COLLAPSED_KEY);
    localStorage.removeItem(ORDER_KEY);
    collapsedState = {};
    applyOrder(DEFAULT_ORDER);
    $$("[data-card-id]").forEach(function (card) {
      var collapse = card.dataset.cardId === "log";
      setCardCollapsed(card, collapse, false);
    });
  }

  var resetBtn = $("#reset-layout-btn");
  if (resetBtn) {
    resetBtn.addEventListener("click", function () {
      resetLayout();
      trackEvent("layout_reset");
    });
  }

  // ---------- Settings Modal ----------

  function showSettings() {
    var theme = themes[currentThemeIndex];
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
        var val = btn.getAttribute("data-theme-val");
        currentThemeIndex = themes.indexOf(val);
        applyTheme();
        themeBtns.forEach(function (b) {
          b.classList.remove("active");
        });
        btn.classList.add("active");
      });
    });

    m.overlay.querySelector(".settings-reset-btn").addEventListener("click", function () {
      resetLayout();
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

  // ---------- Saved device row helper ----------

  function renderSavedDevice(container, opts) {
    var name = escapeHtml(opts.name || "device");
    var address = opts.address ? escapeHtml(opts.address) : "";
    var details = "";
    if (opts.firmware) details += '<span class="device-identity-firmware">' + escapeHtml(opts.firmware) + '</span>';
    if (opts.subwoofer != null) {
      var cls = "badge-muted";
      var txt = opts.subwoofer ? "Connected" : "Disconnected";
      details += '<span class="device-identity-sub">Subwoofer <span class="status-badge ' + cls + '">' + txt + '</span></span>';
    }
    var icon = '<div class="device-identity-icon muted">' +
      '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="2" width="16" height="20" rx="2" ry="2"/><circle cx="12" cy="14" r="4"/><line x1="12" y1="6" x2="12.01" y2="6"/></svg>' +
      '</div>';
    container.innerHTML =
      '<span class="saved-label">Previous Connection:</span>' +
      '<div class="device-item">' +
        icon +
        '<div class="device-info">' +
          '<span class="device-name">' + name + '</span>' +
          (address ? '<span class="device-address">' + address + '</span>' : '') +
          details +
        '</div>' +
        '<div class="saved-device-actions">' +
          '<button class="btn btn-primary btn-sm btn-reconnect">Reconnect</button>' +
          '<button class="btn-forget btn-forget-device">Forget</button>' +
        '</div>' +
      '</div>';
    container.style.display = "";
    if (opts.orEl) opts.orEl.style.display = "";
    if (opts.controlsEl) opts.controlsEl.classList.add("slim");
    container.querySelector(".btn-reconnect").addEventListener("click", opts.onReconnect);
    container.querySelector(".btn-forget-device").addEventListener("click", opts.onForget);
  }

  // ---------- Public API ----------

  window.StealthTech = {
    registerTransport: registerTransport,
    getActiveTransport: getActiveTransport,
    isActiveTransport: isActiveTransport,
    activeMode: function () {
      return activeMode;
    },
    updateUI: updateUI,
    queueUpdate: queueUpdate,
    addLogEntry: addLogEntry,
    showError: showError,
    escapeHtml: escapeHtml,
    renderSavedDevice: renderSavedDevice,
    buildFirmwareString: buildFirmwareString,
    $: $,
    $$: $$,
    resetTip: function () {
      localStorage.removeItem(TIP_ACTIONS_KEY);
      localStorage.removeItem(TIP_DISMISSED_KEY);
      localStorage.removeItem(TIP_CLICKED_KEY);
      loadTipCounters();
      hideTip();
    },
    forgetDevices: function () {
      localStorage.removeItem("stealthtech-last-device");
      localStorage.removeItem("stealthtech-last-bt-device");
      savedDeviceRows.forEach(function (row) {
        if (row) { row.style.display = "none"; row.innerHTML = ""; }
      });
      scanDividers.forEach(function (el) {
        if (el) el.style.display = "none";
      });
      if (srvConnectionControls) srvConnectionControls.classList.remove("slim");
      if (btConnectionControls) btConnectionControls.classList.remove("slim");
    },
    clearProfiles: function () {
      localStorage.removeItem(PROFILES_KEY);
      profilesText = null;
      saveActiveProfileName(null);
      renderProfiles();
      updateSaveRowVisibility();
    },
    resetAll: function () {
      StealthTech.resetLayout();
      StealthTech.resetTip();
      StealthTech.forgetDevices();
      StealthTech.clearProfiles();
    },
    resetLayout: resetLayout,
  };
})();
