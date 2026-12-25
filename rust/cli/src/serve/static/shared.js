// ============================================================================
// StealthTech Remote -- Shared Module
// Theme, toast, log, mode switching, transport abstraction,
// and unified control handlers.
// The page scripts (profiles.js, layout.js, settings.js) and the transports
// (app.js, bluetooth.js) load after this file and use window.StealthTech.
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

  // ---------- Browser storage ----------
  // The browser can refuse a storage operation: the quota is full, or the
  // user blocks site data. The page then works from the values in memory
  // until it closes.

  var storage = {
    // The stored text, or null
    get: function (key) {
      try {
        return localStorage.getItem(key);
      } catch (e) {
        return null;
      }
    },
    // True when the browser stored the value
    set: function (key, value) {
      try {
        localStorage.setItem(key, value);
        return true;
      } catch (e) {
        return false;
      }
    },
    remove: function (key) {
      try {
        localStorage.removeItem(key);
      } catch (e) {
        // Nothing is stored, so nothing stays
      }
    },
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

  // Button groups. The page has these from the start, so the lists are constant.
  var inputButtons = $$("[data-input]");
  var modeButtons = $$(".btn-option[data-mode]");
  var shapeButtons = $$("[data-shape]");
  // Play/Pause (0=play, 1=pause) and Skip (2=previous, 3=next) come from MCU
  // V1.71 firmware. No report gives the play state, so Play and Pause are
  // separate buttons.
  var mediaButtons = [
    { el: $("#play-btn"), action: "play-pause", value: 0, label: "Play" },
    { el: $("#pause-btn"), action: "play-pause", value: 1, label: "Pause" },
    { el: $("#skip-fwd-btn"), action: "skip", value: 3, label: "Next track" },
    { el: $("#skip-back-btn"), action: "skip", value: 2, label: "Previous track" },
  ];

  // The storage key of the saved device of each transport. Each transport
  // reads and writes its own key. Forget Saved Devices removes both.
  var DEVICE_KEYS = {
    server: "stealthtech-last-device",
    bluetooth: "stealthtech-last-bt-device",
  };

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

  // Show one option button as selected or not, also to a screen reader
  function setSelected(btn, selected) {
    btn.classList.toggle("active", selected);
    btn.setAttribute("aria-pressed", selected ? "true" : "false");
  }

  // Show one button of a group as selected. With null, no button is selected.
  function selectButton(buttons, selected) {
    buttons.forEach(function (btn) {
      setSelected(btn, btn === selected);
    });
  }

  // Show each button of an input as selected. With null, no button is
  // selected. The Bluetooth input has a second button in the music guide.
  function selectInput(input) {
    inputButtons.forEach(function (btn) {
      setSelected(btn, btn.dataset.input === input);
    });
  }

  // ---------- Percentage display helper ----------

  function toPercent(value, max) {
    if (!max) return "0%";
    return Math.round((value / max) * 100) + "%";
  }

  function updateSliderDisplay(slider, value) {
    var pct = toPercent(value, parseInt(slider.el.max, 10));
    slider.val.textContent = pct;
    slider.el.setAttribute("aria-valuetext", pct);
  }

  function setSlider(key, value) {
    if (sliders[key]._dragging || sliders[key]._pending) return;
    sliders[key].el.value = value;
    sliders[key]._committed = value;
    updateSliderDisplay(sliders[key], value);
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

  // The sound profile field of each slider
  var profileFields = {
    volume: "volume",
    bass: "bass",
    treble: "treble",
    "center-volume": "centerVolume",
    "rear-volume": "rearVolume",
    balance: "balance",
  };

  // The name of each slider in an error message
  var sliderLabels = {
    volume: "master volume",
    bass: "bass",
    treble: "treble",
    "center-volume": "center volume",
    "rear-volume": "rear volume",
    balance: "balance",
  };

  // Toggle buttons
  var toggles = {
    power: { el: $("#power-btn"), label: "Power" },
    mute: { el: $("#mute-btn"), label: "Mute" },
    quietCouch: { el: $("#quiet-couch-btn"), label: "Quiet Couch" },
  };

  // ---------- Theme ----------

  var THEME_KEY = "stealthtech-theme";
  var themes = ["auto", "light", "dark"];
  var currentThemeIndex = 0;

  function initTheme() {
    var saved = storage.get(THEME_KEY);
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
    storage.set(THEME_KEY, theme);
  }

  if (themeToggle) {
    themeToggle.addEventListener("click", function () {
      currentThemeIndex = (currentThemeIndex + 1) % themes.length;
      applyTheme();
      trackEvent("theme_change", { theme: themes[currentThemeIndex] });
    });
  }

  function setTheme(theme) {
    currentThemeIndex = themes.indexOf(theme);
    applyTheme();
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
  // About 14 characters in a second, a slow rate for a person who reads
  var ERROR_READ_MS_PER_CHARACTER = 70;

  function showError(message) {
    showToast(message, "error");
  }

  function showToast(message, type) {
    if (!toastEl) {
      toastEl = document.createElement("div");
      document.body.appendChild(toastEl);
    }

    // A screen reader reads an error at once, and other news when it can
    toastEl.setAttribute("role", type === "error" ? "alert" : "status");
    toastEl.className = type === "error" ? "error-toast" : "info-toast";
    toastEl.textContent = message;
    toastEl.classList.add("visible");

    // An error stays for the time that a person needs to read it
    var duration = type === "error" ? Math.max(4000, message.length * ERROR_READ_MS_PER_CHARACTER) : 2000;
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(function () {
      toastEl.classList.remove("visible");
    }, duration);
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

  // The card layout calls this before it measures a card that opens
  function showStaleLog(card) {
    if (card === logCard && logStale) showLog();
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

  // The inline script in index.html reads the same key before this file loads
  var MODE_KEY = "stealthtech-mode";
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
  var noTransportBanner = $("#no-transport-banner");

  var _switching = false;

  async function switchMode(mode) {
    if (_switching || mode === activeMode) return;
    _switching = true;

    try {
      // Set activeMode FIRST so isActiveTransport guards take effect immediately
      var oldMode = activeMode;
      activeMode = mode;
      storage.set(MODE_KEY, mode);

      // Update tab visuals
      modeTabs.forEach(function (tab) {
        tab.classList.toggle("active", tab.dataset.mode === mode);
      });

      // Show/hide connection panels. The style sheet hides each panel that
      // the initial mode does not name, so the shown panel needs a value.
      if (serverConnection) serverConnection.style.display = mode === "server" ? "block" : "none";
      if (bluetoothConnection) bluetoothConnection.style.display = mode === "bluetooth" ? "block" : "none";

      // Disconnect old transport (awaited so BLE lock is released)
      var oldTransport = transports[oldMode];
      if (oldTransport) {
        if (oldTransport.isConnected && oldTransport.isConnected()) {
          await oldTransport.disconnect();
        }
        // The card shows no state of the old transport. Its disconnect skips
        // updateUI because of the isActiveTransport guard (activeMode changed
        // already), and its scan or its connect can be in progress.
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
    var saved = storage.get(MODE_KEY);

    // Show or hide tabs based on how many transports registered
    if (modeTabsContainer) {
      modeTabsContainer.style.display = names.length <= 1 ? "none" : "";
    }

    // With no transport script, no panel can connect. A browser does not
    // load the Bluetooth module of the exported page from a file.
    if (noTransportBanner) {
      noTransportBanner.textContent = window.location.protocol === "file:"
        ? "This page does not operate when the browser opens it as a file. " +
          "Start a web server in the directory of the page, then open the address of that server."
        : "The control scripts of this page did not load. Load the page again.";
      noTransportBanner.style.display = names.length === 0 ? "block" : "none";
    }
    if (names.length === 0) {
      if (serverConnection) serverConnection.style.display = "none";
      if (bluetoothConnection) bluetoothConnection.style.display = "none";
      return;
    }

    // Pick mode: prefer saved choice if that transport exists,
    // otherwise prefer "server" (CLI context), fall back to whatever registered.
    var mode;
    if (saved && transports[saved]) {
      mode = saved;
    } else if (transports["server"]) {
      mode = "server";
    } else {
      mode = names[0];
    }

    switchMode(mode);
  }

  // Each transport script registers before the document is ready: app.js when
  // it runs, and the bluetooth.js module before it waits for its WASM. If a
  // script does not load, the event occurs with the transports that did.
  document.addEventListener("DOMContentLoaded", resolveTransports);

  // ---------- Sound profiles ----------

  // profiles.js owns the sound profiles and registers its functions here.
  // Until then, the controls work with no profile.
  var soundProfiles = {
    // True during a profile transition, when the reports are stale
    applying: function () {
      return false;
    },
    setEnabled: function () {},
    controlChanged: function () {},
    deviceDisconnected: function () {},
  };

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
    [inputButtons, modeButtons, shapeButtons].forEach(function (buttons) {
      buttons.forEach(function (btn) {
        btn.disabled = !enabled;
      });
    });
    soundProfiles.setEnabled(enabled);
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
      soundProfiles.deviceDisconnected();
      document.title = "StealthTech Remote";

      // Update card state
      if (connectionPanel) connectionPanel.dataset.state = "disconnected";
      if (connectedDevice) connectedDevice.style.display = "none";

      // Hide connecting indicators, restore connection controls for both modes
      if (btConnectingIndicator) btConnectingIndicator.style.display = "none";
      if (btConnectionControls) btConnectionControls.style.display = "";
      if (srvConnectingIndicator) srvConnectingIndicator.style.display = "none";
      if (srvConnectionControls) srvConnectionControls.style.display = "";

      // Clear firmware text, hide update banner, and reset subwoofer status
      if (connFwText) connFwText.textContent = "";
      if (fwBanner) fwBanner.style.display = "none";
      if (subRow) subRow.style.display = "none";
      if (subStatus) {
        subStatus.textContent = "";
        subStatus.className = "status-badge";
      }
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

  // The slider values and the selection of the reports that came during a
  // profile transition. The values of the profile replace them after a
  // successful apply. After a failed apply they show, because they are the
  // last values that the couch reported.
  var heldValues = null;

  function showControlValues(sliderValues, selection) {
    Object.keys(sliderValues).forEach(function (key) {
      setSlider(key, sliderValues[key]);
    });
    if (selection) {
      inputButtons.forEach(function (btn) {
        setSelected(btn, selection.input === inputMap[btn.dataset.input]);
      });
      modeButtons.forEach(function (btn) {
        setSelected(btn, selection.mode === modeMap[btn.dataset.mode]);
      });
    }
  }

  function showHeldValues() {
    var held = heldValues;
    heldValues = null;
    if (held) showControlValues(held.sliders, held.selection);
  }

  function dropHeldValues() {
    heldValues = null;
  }

  // Add the values of one state report to a view. A later report replaces
  // the values of an earlier one. A slider in use refuses a value when the
  // report arrives. A profile transition holds the slider values and the
  // selection.
  function collectValues(view, state) {
    if (state.mute != null) view.mute = state.mute;
    if (state.quiet_couch != null) view.quietCouch = state.quiet_couch;

    // Normalize both server and BLE format strings
    var input = state.input ? inputNormalize[state.input] || state.input : null;
    // The reports during a profile transition are stale. The success handler
    // of sendProfileCommands sets the sliders, the input, and the sound mode.
    var target = view;
    if (soundProfiles.applying()) {
      if (!heldValues) heldValues = { sliders: {} };
      target = heldValues;
    }
    Object.keys(sliderStateKeys).forEach(function (key) {
      var value = state[sliderStateKeys[key]];
      if (value != null && !sliders[key]._dragging && !sliders[key]._pending) target.sliders[key] = value;
    });
    // A report with no input or no sound mode clears that selection
    target.selection = {
      input: input,
      mode: state.sound_mode ? modeNormalize[state.sound_mode] || state.sound_mode : null,
    };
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
    if (!soundProfiles.applying()) showControlValues(view.sliders, view.selection);

    if (view.shape != null) {
      shapeButtons.forEach(function (btn) {
        setSelected(btn, view.shape === shapeMap[btn.dataset.shape]);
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
    if (fw.bt && fw.bt.current) parts.push("BT " + fw.bt.current);
    return parts.join(" / ");
  }

  function updateFirmwareDisplay(fw) {
    // fw shape: { mcu: {current, latest, up_to_date}, dsp: ..., eq: ..., bt: ..., update_available }
    var components = ["mcu", "dsp", "eq", "bt"];
    var labels = { mcu: "MCU", dsp: "DSP", eq: "EQ", bt: "BT" };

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
    slider.el.addEventListener("pointerdown", function (event) {
      // Before `_dragging`, which refuses the value of a report
      showQueuedValues();
      slider._dragging = true;
      slider._pointer = event.pointerId;
      slider._committed = parseInt(slider.el.value, 10);
    });

    // Immediate visual feedback (percentage)
    slider.el.addEventListener("input", function () {
      updateSliderDisplay(slider, parseInt(slider.el.value, 10));
    });

    // Send only when the user releases the slider
    slider.el.addEventListener("change", function () {
      slider._dragging = false;
      if (!devicePoweredOn) {
        if (slider._committed != null) {
          slider.el.value = slider._committed;
          updateSliderDisplay(slider, slider._committed);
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
          soundProfiles.controlChanged(profileFields[key]);
          trackSuccess();
          trackEvent("slider_change", { slider: key, value: value });
        })
        .catch(function (e) {
          slider._pending = false;
          if (prev != null) {
            slider.el.value = prev;
            updateSliderDisplay(slider, prev);
          }
          showError("Could not set " + sliderLabels[key] + ": " + e.message);
        });
    });
  });

  // The `change` handler ends a drag. No `change` event follows a release
  // with the value of the press, or a press that the browser cancels, so
  // those end here. The release can be outside the slider.
  function endSliderPress(event) {
    Object.keys(sliders).forEach(function (key) {
      var slider = sliders[key];
      if (!slider._dragging || slider._pointer !== event.pointerId) return;
      if (event.type === "pointerup" && parseInt(slider.el.value, 10) !== slider._committed) return;
      slider._dragging = false;
    });
  }
  window.addEventListener("pointerup", endSliderPress, true);
  window.addEventListener("pointercancel", endSliderPress, true);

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
          showError("Could not change " + toggle.label + ": " + e.message);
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
      var prevInput = prevActive ? prevActive.dataset.input : null;

      // Optimistic update
      selectInput(input);

      var t = getActiveTransport();
      if (!t || !t.send) return;

      t.send("input", input)
        .then(function (state) {
          if (state) updateUI(state);
          soundProfiles.controlChanged("input");
          trackSuccess();
          trackEvent("input_select", { input: input });
        })
        .catch(function (e) {
          selectInput(prevInput);
          showError("Could not change the input source: " + e.message);
        });
    });
  });

  // ---------- Mode button handlers ----------

  modeButtons.forEach(function (btn) {
    btn.addEventListener("click", function () {
      showQueuedValues();
      if (!devicePoweredOn) return;
      // The firmware has no "manual" preset; clicking the active mode is a no-op.
      if (btn.classList.contains("active")) return;
      var mode = btn.dataset.mode;
      var prevActive = activeButton(modeButtons);

      // Optimistic update
      selectButton(modeButtons, btn);

      var t = getActiveTransport();
      if (!t || !t.send) return;

      t.send("mode", mode)
        .then(function (state) {
          if (state) updateUI(state);
          soundProfiles.controlChanged("soundMode");
          trackSuccess();
          trackEvent("mode_select", { mode: mode });
        })
        .catch(function (e) {
          selectButton(modeButtons, prevActive);
          showError("Could not change the sound mode: " + e.message);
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
          showError("Could not change the couch shape: " + e.message);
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
          // The couch reports no play state, so the button shows only that
          // the command went out
          cfg.el.classList.add("sent");
          clearTimeout(cfg.sentTimer);
          cfg.sentTimer = setTimeout(function () {
            cfg.el.classList.remove("sent");
          }, 600);
          trackSuccess();
          trackEvent("media_control", { action: cfg.action });
        })
        .catch(function (e) {
          showError("Could not send " + cfg.label + ": " + e.message);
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
    tipActions = parseInt(storage.get(TIP_ACTIONS_KEY) || "0", 10);
    tipDismissed = parseInt(storage.get(TIP_DISMISSED_KEY) || "0", 10);
    tipClicked = !!storage.get(TIP_CLICKED_KEY);
  }
  loadTipCounters();

  // Another tab changed a tip counter, or cleared the storage (no key): read
  // the memory copies again
  window.addEventListener("storage", function (event) {
    if (event.key !== null && event.key !== TIP_ACTIONS_KEY && event.key !== TIP_DISMISSED_KEY && event.key !== TIP_CLICKED_KEY) return;
    loadTipCounters();
  });

  function trackSuccess() {
    if (tipClicked) return;
    tipActions += 1;
    storage.set(TIP_ACTIONS_KEY, tipActions);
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
      storage.set(TIP_DISMISSED_KEY, tipDismissed);
      hideTip();
    });
  }

  if (kofiLink) {
    kofiLink.addEventListener("click", function () {
      tipClicked = true;
      storage.set(TIP_CLICKED_KEY, "1");
      hideTip();
      trackEvent("kofi_click", { action_count: tipActions, times_dismissed: tipDismissCount() });
    });
  }

  // ---------- Sound profile values ----------

  function buildProfileFromSliders() {
    // A profile has the values of each report that came before it
    showQueuedValues();
    var activeModeBtn = activeButton(modeButtons);
    var activeInputBtn = activeButton(inputButtons);
    return {
      volume: parseInt(sliders.volume.el.value, 10),
      soundMode: activeModeBtn ? activeModeBtn.dataset.mode : null,
      input: activeInputBtn ? activeInputBtn.dataset.input : null,
      bass: parseInt(sliders.bass.el.value, 10),
      treble: parseInt(sliders.treble.el.value, 10),
      balance: parseInt(sliders.balance.el.value, 10),
      centerVolume: parseInt(sliders["center-volume"].el.value, 10),
      rearVolume: parseInt(sliders["rear-volume"].el.value, 10),
    };
  }

  // Shows the values of a profile on the controls. A control keeps its value
  // when the profile has no value for it.
  function showProfileValues(profile) {
    var mode = profile.soundMode && profile.soundMode !== "manual" ? profile.soundMode : null;

    Object.keys(profileFields).forEach(function (key) {
      var value = profile[profileFields[key]];
      if (value != null) setSlider(key, value);
    });

    if (mode) {
      modeButtons.forEach(function (b) {
        setSelected(b, b.dataset.mode === mode);
      });
    }

    if (profile.input) selectInput(profile.input);
  }

  // ---------- Dialogs ----------

  // Each dialog heading gets its own id. A closed dialog stays in the page
  // for its fade, so the next dialog can be there at the same time.
  var dialogCount = 0;

  // The elements of a dialog that Tab can go to
  function focusableIn(dialog) {
    return Array.prototype.filter.call(
      dialog.querySelectorAll("button, input, select, textarea, a[href], [tabindex]"),
      function (el) {
        return !el.disabled && el.tabIndex >= 0 && !el.hidden;
      },
    );
  }

  // Opens a dialog. Only one dialog is open at a time: with an open dialog,
  // this gives null. A dialog that closes can open the next dialog at once.
  // Focus goes to the first input or to the Cancel button, else to the
  // close button. Tab stays in the dialog. Close gives the focus back.
  function showModal(innerHtml) {
    if ($(".confirm-overlay.visible")) return null;
    var opener = document.activeElement;
    var overlay = document.createElement("div");
    overlay.className = "confirm-overlay";
    overlay.innerHTML =
      '<div class="confirm-dialog" role="dialog" aria-modal="true">' +
      '<button class="confirm-close" aria-label="Close">&times;</button>' +
      innerHtml +
      "</div>";
    var dialog = overlay.querySelector(".confirm-dialog");
    var heading = dialog.querySelector("h3");
    if (heading) {
      heading.id = "dialog-title-" + ++dialogCount;
      dialog.setAttribute("aria-labelledby", heading.id);
    } else {
      dialog.setAttribute("aria-label", "Dialog");
    }

    var closed = false;

    function close() {
      if (closed) return;
      closed = true;
      document.removeEventListener("keydown", onKey);
      overlay.classList.remove("visible");
      // A dialog that opens next takes the focus from here
      if (opener && opener.focus && document.contains(opener)) opener.focus();
      setTimeout(function () {
        overlay.remove();
      }, 200);
    }

    function onKey(e) {
      if (e.key === "Escape") {
        close();
        return;
      }
      if (e.key !== "Tab") return;
      var items = focusableIn(dialog);
      if (!items.length) return;
      var first = items[0];
      var last = items[items.length - 1];
      var inside = dialog.contains(document.activeElement);
      if (e.shiftKey && (!inside || document.activeElement === first)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (!inside || document.activeElement === last)) {
        e.preventDefault();
        first.focus();
      }
    }

    overlay.querySelector(".confirm-close").addEventListener("click", close);
    overlay.addEventListener("click", function (e) {
      if (e.target === overlay) close();
    });
    document.addEventListener("keydown", onKey);

    document.body.appendChild(overlay);
    overlay.offsetHeight; // eslint-disable-line no-unused-expressions
    overlay.classList.add("visible");
    (dialog.querySelector("input, .confirm-no") || dialog.querySelector(".confirm-close")).focus();

    return { overlay: overlay, close: close };
  }

  // Asks the user before an action. The button that confirms has the verb
  // of the action as its label.
  function showConfirm(title, message, onConfirm, confirmLabel) {
    var m = showModal(
      "<h3>" +
        escapeHtml(title) +
        "</h3>" +
        "<p>" +
        escapeHtml(message) +
        "</p>" +
        '<div class="confirm-actions">' +
        '<button class="btn btn-secondary btn-sm confirm-no">Cancel</button>' +
        '<button class="btn btn-danger btn-sm confirm-yes">' +
        escapeHtml(confirmLabel || "OK") +
        "</button>" +
        "</div>",
    );
    if (!m) return;
    m.overlay.querySelector(".confirm-no").addEventListener("click", m.close);
    m.overlay.querySelector(".confirm-yes").addEventListener("click", function () {
      m.close();
      onConfirm();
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
    storage: storage,
    deviceKeys: DEVICE_KEYS,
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
    // For the page scripts that load after this file
    trackEvent: trackEvent,
    showModal: showModal,
    theme: function () {
      return themes[currentThemeIndex];
    },
    setTheme: setTheme,
    showStaleLog: showStaleLog,
    showToast: showToast,
    showConfirm: showConfirm,
    trackSuccess: trackSuccess,
    controlsEnabled: controlsEnabled,
    poweredOn: function () {
      return devicePoweredOn === true;
    },
    showQueuedValues: showQueuedValues,
    showHeldValues: showHeldValues,
    dropHeldValues: dropHeldValues,
    buildProfileFromSliders: buildProfileFromSliders,
    showProfileValues: showProfileValues,
    registerProfiles: function (owner) {
      soundProfiles = owner;
    },
    resetTip: function () {
      storage.remove(TIP_ACTIONS_KEY);
      storage.remove(TIP_DISMISSED_KEY);
      storage.remove(TIP_CLICKED_KEY);
      loadTipCounters();
      hideTip();
    },
    forgetDevices: function () {
      // A transport can hold more than the saved device, such as a
      // permission of the browser.
      Object.keys(transports).forEach(function (name) {
        if (transports[name].forget) transports[name].forget();
      });
      storage.remove(DEVICE_KEYS.server);
      storage.remove(DEVICE_KEYS.bluetooth);
      savedDeviceRows.forEach(function (row) {
        if (row) { row.style.display = "none"; row.innerHTML = ""; }
      });
      scanDividers.forEach(function (el) {
        if (el) el.style.display = "none";
      });
      if (srvConnectionControls) srvConnectionControls.classList.remove("slim");
      if (btConnectionControls) btConnectionControls.classList.remove("slim");
    },
    // Each reset that a page script defined. A page script that failed at
    // load can lack its reset, or its reset can fail. The other resets
    // still run.
    resetAll: function () {
      setTheme("auto");
      ["resetLayout", "resetTip", "forgetDevices", "clearProfiles"].forEach(function (name) {
        if (typeof StealthTech[name] !== "function") return;
        try {
          StealthTech[name]();
        } catch (e) {
          // The next reset runs
        }
      });
    },
  };
})();
