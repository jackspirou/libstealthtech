// ============================================================================
// StealthTech Remote -- Web Bluetooth Transport
// ES module using WASM protocol bindings + navigator.bluetooth.
// Registers as the "bluetooth" transport with shared.js.
// ============================================================================

import init, * as lib from "./pkg/libstealthtech_wasm.js";

const ST = window.StealthTech;
const $ = ST.$;

// ---------- WASM module ----------

// The WASM module loads while the page starts, so this script does not wait
// for it before it registers the transport. Each function that uses `lib`
// or these values waits for `wasmReady` first.
let SERVICE_UUID;
let UPSTREAM_UUID;
let state;

// The protocol code of each firmware component, and its latest known version.
const FIRMWARE_COMPONENTS = { mcu: 1, dsp: 2, eq: 3 };
const LATEST_FIRMWARE = {};

const wasmReady = init().then(function () {
    SERVICE_UUID = lib.service_uuid();
    UPSTREAM_UUID = lib.upstream_char_uuid();
    state = new lib.WasmDeviceState();
    for (const key in FIRMWARE_COMPONENTS) {
        LATEST_FIRMWARE[key] = lib.firmware_latest(FIRMWARE_COMPONENTS[key]);
    }
});

wasmReady.catch(function (e) {
    ST.showError("Bluetooth control did not load: " + e.message);
});

// ---------- DOM references ----------

const connectBtn = $("#connect-btn");
const btSavedDevice = $("#bt-saved-device");
const btScanDivider = $("#bt-scan-divider");
const compatBanner = $("#compat-banner");
const connectionPanel = $("#connection-panel");
const connectingIndicator = $("#connecting-indicator");
const connectingText = $("#connecting-text");
const connectionControls = $("#connection-controls");
const statusDot = $("#status-dot");
const statusText = $("#status-text");

const BT_DEVICE_KEY = "stealthtech-last-bt-device";
const DEVICE_NAME_RE = /stealthtech|lovesac|sound.*charge|hk_lovesac|ee4034/i;

function getLastBtDevice() {
    var raw = localStorage.getItem(BT_DEVICE_KEY);
    if (!raw) return null;
    try {
        var obj = JSON.parse(raw);
        return typeof obj === "object" && obj !== null ? obj : { name: raw };
    } catch (e) {
        return { name: raw };
    }
}

// ---------- BLE state ----------

let bleDevice = null;
let bleServer = null;
let bleService = null;
let charCache = {};
let bleConnected = false;
let upstreamChar = null; // tracked for listener cleanup
let lastStoredFirmware = null;
let lastStoredSubwoofer = null;
let _intentionalDisconnect = false;

// ---------- Browser compat gate ----------

function checkBrowserCompat() {
    const ua = navigator.userAgent;
    const isChrome = /Chrome\/(\d+)/.test(ua) && !/Edg\//.test(ua);
    const isEdge = /Edg\/(\d+)/.test(ua);
    const isOpera = /OPR\//.test(ua);
    const isSamsung = /SamsungBrowser\//.test(ua);
    const isSafari = /Safari\//.test(ua) && !isChrome && !isEdge && !isOpera;
    const isFirefox = /Firefox\//.test(ua);
    const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const isAndroid = /Android/.test(ua);

    // Web Bluetooth available — no banner needed
    if (navigator.bluetooth) return;

    connectBtn.disabled = true;
    btSavedDevice.style.display = "none";

    var msg = "<p><strong>Web Bluetooth is not available</strong> in this browser.</p>";

    if (isIOS) {
        msg += "<p>Web Bluetooth is not supported on iOS. " +
            'Try <a href="https://apps.apple.com/app/bluefy-web-ble-browser/id1492822055" target="_blank" rel="noopener">Bluefy</a>, ' +
            "a browser with Web Bluetooth support, or use the Server BLE mode from a desktop.</p>";
    } else if (isFirefox) {
        msg += '<p>Firefox does not support Web Bluetooth. ' +
            '<a href="https://www.google.com/chrome/" target="_blank" rel="noopener">Download Chrome</a> ' +
            "or use a Chromium-based browser (Edge, Opera).</p>";
    } else if (isSafari) {
        msg += '<p>Safari does not support Web Bluetooth. ' +
            '<a href="https://www.google.com/chrome/" target="_blank" rel="noopener">Download Chrome</a> ' +
            "or use a Chromium-based browser (Edge, Opera).</p>";
    } else if (isChrome) {
        var match = ua.match(/Chrome\/(\d+)/);
        var version = match ? parseInt(match[1], 10) : 0;
        msg += "<p>Your Chrome version (" + version + ") may be too old. " +
            'Please <a href="chrome://settings/help" target="_blank" rel="noopener">update Chrome</a> to version 56 or later.</p>';
    } else if (isAndroid && isSamsung) {
        msg += '<p>Samsung Internet does not support Web Bluetooth. ' +
            '<a href="https://www.google.com/chrome/" target="_blank" rel="noopener">Open in Chrome</a> instead.</p>';
    } else {
        msg += '<p><a href="https://www.google.com/chrome/" target="_blank" rel="noopener">Download Chrome</a> ' +
            "or use a Chromium-based browser (Edge, Opera) that supports Web Bluetooth.</p>";
    }

    compatBanner.innerHTML = msg;
    compatBanner.style.display = "block";
}

checkBrowserCompat();

// ---------- Auto-reconnect previously paired devices ----------

function showSavedDevice(device) {
    if (typeof device === "string") device = { name: device };
    ST.renderSavedDevice(btSavedDevice, {
        name: device.name,
        firmware: device.firmware,
        subwoofer: device.subwoofer,
        orEl: btScanDivider,
        controlsEl: connectionControls,
        onReconnect: reconnect,
        onForget: function () {
            localStorage.removeItem(BT_DEVICE_KEY);
            bleDevice = null;
            btSavedDevice.style.display = "none";
            btSavedDevice.innerHTML = "";
            if (btScanDivider) btScanDivider.style.display = "none";
            if (connectionControls) connectionControls.classList.remove("slim");
        },
    });
}

async function checkPreviousDevices() {
    // Try the Web Bluetooth getDevices() API first
    if (navigator.bluetooth && navigator.bluetooth.getDevices) {
        try {
            const devices = await navigator.bluetooth.getDevices();
            const prev = devices.find((d) => d.name && DEVICE_NAME_RE.test(d.name));
            if (prev) {
                bleDevice = prev;
                bleDevice.addEventListener("gattserverdisconnected", onDisconnect);
                var stored = getLastBtDevice() || {};
                stored.name = prev.name;
                showSavedDevice(stored);
                return;
            }
        } catch (e) {
            // getDevices() not supported or no permissions -- ignore
        }
    }

    // Fall back to localStorage for browsers where getDevices() is unavailable
    const saved = getLastBtDevice();
    if (saved) {
        showSavedDevice(saved);
    }
}

// ---------- BLE GATT setup ----------

async function setupGatt() {
    await wasmReady;
    bleServer = await bleDevice.gatt.connect();
    bleService = await bleServer.getPrimaryService(SERVICE_UUID);
    charCache = {};

    if (upstreamChar) {
        upstreamChar.removeEventListener("characteristicvaluechanged", onNotification);
    }
    upstreamChar = await bleService.getCharacteristic(UPSTREAM_UUID);
    await upstreamChar.startNotifications();
    upstreamChar.addEventListener("characteristicvaluechanged", onNotification);
}

async function requestInitialState() {
    await write(lib.encode_state_request);
    await write(lib.encode_firmware_version_request);
}

// ---------- BLE write queue ----------

let writeQueue = Promise.resolve();

// Write one command. `encode` gives the command from the WASM module, which
// owns the action names, the target characteristic, and the bytes.
function write(encode) {
    const result = writeQueue.then(async () => {
        await wasmReady;
        const command = encode();
        const uuid = command.characteristic;
        const data = command.data;
        command.free();
        if (!charCache[uuid]) {
            charCache[uuid] = await bleService.getCharacteristic(uuid);
        }
        await charCache[uuid].writeValueWithoutResponse(data);
    });
    // Keep the queue going even if one command fails
    writeQueue = result.catch(() => {});
    return result;
}

function send(action, value) {
    return write(() => lib.encode_command(action, value));
}

// ---------- Card state helpers ----------

function setStatusDisconnected() {
    statusDot.className = "status-dot";
    statusText.textContent = "Disconnected";
}

function setCardConnecting(message) {
    if (connectionPanel) connectionPanel.dataset.state = "connecting";
    if (connectingIndicator) connectingIndicator.style.display = "";
    if (connectingText) connectingText.textContent = message || "Connecting...";
    if (connectionControls) connectionControls.style.display = "none";
    if (btSavedDevice) btSavedDevice.style.display = "none";
    if (btScanDivider) btScanDivider.style.display = "none";
}

function setCardDisconnected() {
    if (connectionPanel) connectionPanel.dataset.state = "disconnected";
    if (connectingIndicator) connectingIndicator.style.display = "none";
    if (connectionControls) connectionControls.style.display = "";
    var cd = document.querySelector("#connected-device");
    if (cd) cd.style.display = "none";
}

// ---------- Connect ----------

async function connect() {
    try {
        statusDot.className = "status-dot connecting";
        statusText.textContent = "Connecting...";
        setCardConnecting("Connecting...");

        await wasmReady;
        // The browser opens the device chooser only for a recent click. After
        // a slow load of the WASM module, the click is too old.
        if (navigator.userActivation && !navigator.userActivation.isActive) {
            throw new Error("Bluetooth control loaded slowly. Try to connect again.");
        }
        bleDevice = await navigator.bluetooth.requestDevice({
            filters: [
                { namePrefix: "StealthTech" },
                { namePrefix: "stealthtech" },
                { namePrefix: "Stealth Tech" },
                { namePrefix: "Lovesac" },
                { namePrefix: "lovesac" },
                { namePrefix: "Sound + Charge" },
                { namePrefix: "Sound+Charge" },
                { namePrefix: "HK_Lovesac" },
                { namePrefix: "hk_lovesac" },
                { namePrefix: "EE4034" },
                { namePrefix: "ee4034" },
            ],
            optionalServices: [SERVICE_UUID],
        });
        bleDevice.addEventListener("gattserverdisconnected", onDisconnect);

        await setupGatt();
        onConnected();
        await requestInitialState();
    } catch (e) {
        if (e.name === "NotFoundError") {
            setStatusDisconnected();
            setCardDisconnected();
            return;
        }
        ST.showError("Connection failed: " + e.message);
        setStatusDisconnected();
        setCardDisconnected();
    }
}

async function reconnect() {
    // Try to recover bleDevice via getDevices() if we only have localStorage
    if (!bleDevice || !bleDevice.gatt) {
        if (navigator.bluetooth && navigator.bluetooth.getDevices) {
            try {
                const devices = await navigator.bluetooth.getDevices();
                const prev = devices.find((d) => d.name && DEVICE_NAME_RE.test(d.name));
                if (prev) {
                    bleDevice = prev;
                    bleDevice.addEventListener("gattserverdisconnected", onDisconnect);
                }
            } catch (e) {
                // getDevices() unavailable — fall through
            }
        }
        if (!bleDevice || !bleDevice.gatt) {
            return connect();
        }
    }

    try {
        statusDot.className = "status-dot connecting";
        statusText.textContent = "Reconnecting...";
        setCardConnecting("Reconnecting to " + (bleDevice.name || "device") + "...");

        await setupGatt();
        onConnected();
        await requestInitialState();
    } catch (e) {
        ST.showError("Reconnect failed: " + e.message);
        setStatusDisconnected();
        setCardDisconnected();
        showSavedDevice(getLastBtDevice() || { name: bleDevice ? bleDevice.name || "device" : "device" });
    }
}

function onConnected() {
    bleConnected = true;

    // Persist device as JSON for reconnect across refresh
    var existing = getLastBtDevice() || {};
    existing.name = bleDevice.name || "";
    localStorage.setItem(BT_DEVICE_KEY, JSON.stringify(existing));

    if (ST.isActiveTransport("bluetooth")) {
        ST.updateUI({ connected: true, name: bleDevice.name || null });
    }
    ST.addLogEntry("Connected to " + (bleDevice.name || "device"));
}

function onDisconnect() {
    bleConnected = false;
    charCache = {};

    if (_intentionalDisconnect) {
        _intentionalDisconnect = false;
        if (ST.isActiveTransport("bluetooth")) {
            ST.updateUI({ connected: false });
        }
        var saved = getLastBtDevice();
        if (saved) showSavedDevice(saved);
        ST.addLogEntry("Device disconnected");
        return;
    }

    // Unexpected disconnect — auto-reconnect
    ST.addLogEntry("Connection lost, reconnecting...");
    setCardConnecting("Reconnecting...");
    statusDot.className = "status-dot connecting";
    statusText.textContent = "Reconnecting...";
    autoReconnect(0);
}

async function disconnect() {
    _intentionalDisconnect = true;
    if (bleDevice && bleDevice.gatt.connected) {
        bleDevice.gatt.disconnect();
        // onDisconnect handler will fire via gattserverdisconnected event
        return;
    }
    // Fallback cleanup (no gattserverdisconnected event will fire)
    bleConnected = false;
    charCache = {};
    _intentionalDisconnect = false;
    if (ST.isActiveTransport("bluetooth")) {
        ST.updateUI({ connected: false });
    }
    var saved = getLastBtDevice();
    if (saved) showSavedDevice(saved);
    ST.addLogEntry("Disconnected from device");
}

// ---------- Auto-reconnect on unexpected disconnect ----------

var MAX_AUTO_RECONNECT = 3;
var AUTO_RECONNECT_DELAYS = [1500, 3000, 5000];

function autoReconnect(attempt) {
    if (attempt >= MAX_AUTO_RECONNECT) {
        if (ST.isActiveTransport("bluetooth")) {
            ST.updateUI({ connected: false });
        }
        var saved = getLastBtDevice();
        if (saved) showSavedDevice(saved);
        ST.addLogEntry("Reconnect failed after " + MAX_AUTO_RECONNECT + " attempts");
        return;
    }

    var delay = AUTO_RECONNECT_DELAYS[attempt] || 5000;
    setTimeout(async function () {
        try {
            await setupGatt();
            onConnected();
            await requestInitialState();
        } catch (e) {
            ST.addLogEntry("Reconnect attempt " + (attempt + 1) + " failed");
            autoReconnect(attempt + 1);
        }
    }, delay);
}

connectBtn.addEventListener("click", connect);

// ---------- Notification handler ----------

// The firmware status in the shape that the server sends, or null until the
// device reports a version.
function firmwareStatus() {
    const updateAvailable = state.firmware_update_available();
    if (updateAvailable === undefined) return null;
    const status = { update_available: updateAvailable };
    for (const key in FIRMWARE_COMPONENTS) {
        const component = FIRMWARE_COMPONENTS[key];
        status[key] = {
            current: state.firmware_current(component) ?? null,
            latest: LATEST_FIRMWARE[key],
            up_to_date: state.firmware_up_to_date(component) ?? null,
        };
    }
    return status;
}

function onNotification(event) {
    const view = event.target.value;
    const value = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    try {
        const decoded = state.apply_notification(value);

        // Build a state object from the WASM state for the shared UI
        const uiState = {
            volume: state.volume(),
            bass: state.bass(),
            treble: state.treble(),
            center_volume: state.center_volume(),
            rear_channel_volume: state.rear_channel_volume(),
            balance: state.balance(),
            power: state.power(),
            mute: state.mute(),
            quiet_couch: state.quiet_couch(),
            input: state.input(),
            sound_mode: state.sound_mode(),
            config_shape: state.config_shape(),
            subwoofer_connected: state.subwoofer_connected(),
            firmware: firmwareStatus(),
        };
        if (ST.isActiveTransport("bluetooth")) {
            ST.queueUpdate(uiState);
        }

        // Update stored device details only when firmware/subwoofer actually change
        var fwStr = uiState.firmware ? ST.buildFirmwareString(uiState.firmware) : null;
        var subVal = uiState.subwoofer_connected;
        if ((fwStr && fwStr !== lastStoredFirmware) || (subVal != null && subVal !== lastStoredSubwoofer)) {
            var stored = getLastBtDevice();
            if (stored) {
                if (fwStr) { stored.firmware = fwStr; lastStoredFirmware = fwStr; }
                if (subVal != null) { stored.subwoofer = subVal; lastStoredSubwoofer = subVal; }
                localStorage.setItem(BT_DEVICE_KEY, JSON.stringify(stored));
            }
        }

        // The log belongs to the active transport, as the controls do
        if (ST.isActiveTransport("bluetooth")) ST.addLogEntry(decoded);
    } catch (e) {
        if (ST.isActiveTransport("bluetooth")) ST.addLogEntry("Decode error: " + e.message);
    }
}

// ---------- Init ----------

let btInitDone = false;

function btInit() {
    if (btInitDone) return;
    btInitDone = true;
    checkPreviousDevices();
}

// ---------- Register transport ----------

ST.registerTransport("bluetooth", {
    init: btInit,
    isConnected: function () { return bleConnected; },
    disconnect: disconnect,
    send: send,
});
