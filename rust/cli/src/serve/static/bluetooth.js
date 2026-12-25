// ============================================================================
// StealthTech Remote -- Web Bluetooth Transport
// ES module using WASM protocol bindings + navigator.bluetooth.
// Registers as the "bluetooth" transport with shared.js.
// ============================================================================

import init, * as lib from "./pkg/libstealthtech_wasm.js";

const ST = window.StealthTech;
const storage = ST.storage;
const $ = ST.$;

// ---------- WASM module ----------

// The WASM module loads while the page starts, so this script does not wait
// for it before it registers the transport. Each function that uses `lib`
// or these values waits for `wasmReady` first.
let SERVICE_UUID;
let UPSTREAM_UUID;
let state;

// The protocol code of each firmware component, and its latest known version.
const FIRMWARE_COMPONENTS = { mcu: 1, dsp: 2, eq: 3, bt: 4 };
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
const scanByName = $("#bt-scan-by-name");
const scanByNameBtn = $("#bt-scan-by-name-btn");
const btSavedDevice = $("#bt-saved-device");
const btScanDivider = $("#bt-scan-divider");
const compatBanner = $("#compat-banner");
const connectionPanel = $("#connection-panel");
const connectingIndicator = $("#connecting-indicator");
const connectingText = $("#connecting-text");
const connectingHint = $("#connecting-hint");
const connectingCancelBtn = $("#connecting-cancel-btn");
const connectionControls = $("#connection-controls");
const statusDot = $("#status-dot");
const statusText = $("#status-text");

const BT_DEVICE_KEY = ST.deviceKeys.bluetooth;
const DEVICE_NAME_RE = /stealthtech|lovesac|sound.*charge|hk_lovesac|ee4034/i;

// The starts of the names that a couch can have in the chooser.
const NAME_PREFIXES = [
    "StealthTech",
    "stealthtech",
    "Stealth Tech",
    "Lovesac",
    "lovesac",
    "Sound + Charge",
    "Sound+Charge",
    "HK_Lovesac",
    "hk_lovesac",
    "EE4034",
    "ee4034",
];

// The filters of the chooser. The usual scan lists a device that has a couch
// name and advertises the control service. The audio entry of a couch has the
// name but not the service, so the list does not have it. One measured unit
// advertises the service (docs/reverse-engineering.md). A scan by name lists
// each device with a couch name, for a unit that does not advertise it.
function chooserFilters(byName) {
    return NAME_PREFIXES.map(function (prefix) {
        return byName ? { namePrefix: prefix } : { namePrefix: prefix, services: [SERVICE_UUID] };
    });
}

function getLastBtDevice() {
    var raw = storage.get(BT_DEVICE_KEY);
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

// The user asks for a link with a connect request and ends it with a
// disconnect request. A mode switch away from this transport is a disconnect
// request. An unexpected loss of the link starts a connect request for the
// automatic reconnect. Each request has a new number, and the connection work
// of an earlier request stops when it sees a different number.
let linkRequest = 0;
// True from a connect request until a disconnect request or the failure of
// the connection work.
let linkWanted = false;
// True while the attempts of an automatic reconnect are in progress.
let reconnecting = false;
let reconnectTimer = null;
// Stops the wait for an advertisement that is in progress.
let stopWatch = null;
// True during a call that closes a link with no reaction of the disconnect
// handler.
let silentClose = false;

function newLinkRequest(wanted) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    if (stopWatch) stopWatch();
    reconnecting = false;
    linkWanted = wanted;
    linkRequest += 1;
    return linkRequest;
}

// Connection work calls this function when it has a result. True means that
// a later request replaced the request of the work, so the work must stop.
// A link that the work opened stays only for a later connect request.
function replaced(request) {
    if (request === linkRequest) return false;
    if (!linkWanted && bleDevice && bleDevice.gatt && bleDevice.gatt.connected) {
        _intentionalDisconnect = true;
        bleDevice.gatt.disconnect();
    }
    return true;
}

// Close the link of `device`, or stop its connection attempt, with no
// reaction of the disconnect handler. The browser sends the disconnect event
// of an open link before disconnect() returns.
function closeLinkQuietly(device) {
    if (!device || !device.gatt) return;
    silentClose = true;
    try {
        device.gatt.disconnect();
    } catch (e) {
        // The browser has no Bluetooth service for the page, so no link is open
    } finally {
        silentClose = false;
    }
}

// End a request that failed. No link stays open, because the page shows
// "Disconnected" then, and only one Bluetooth client can hold the couch.
function endFailedRequest() {
    newLinkRequest(false);
    bleConnected = false;
    charCache = {};
    closeLinkQuietly(bleDevice);
}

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
        onForget: forgetCouch,
    });
}

// Forget the couch: end its link, remove the saved device, and remove the
// permission of the browser. The Forget button of the card and the resets of
// the settings use this function.
function forgetCouch() {
    const held = bleDevice;
    // The browser closes the link of a device that loses its permission. A
    // disconnect request comes first, so that no automatic reconnect starts.
    if (bleConnected || linkWanted) disconnect();
    storage.remove(BT_DEVICE_KEY);
    // With no saved device, the name selects the permitted devices.
    forgetPermitted();
    if (held) {
        held.removeEventListener("gattserverdisconnected", onDisconnect);
        // getDevices() does not give a device that the browser does not
        // know, so the held device has its own call.
        if (typeof held.forget === "function") held.forget().catch(function () {});
    }
    bleDevice = null;
    btSavedDevice.style.display = "none";
    btSavedDevice.innerHTML = "";
    if (btScanDivider) btScanDivider.style.display = "none";
    if (connectionControls) connectionControls.classList.remove("slim");
}

// A couch that also has an audio pairing with the computer has two entries
// in Chrome with the same name. Only the Low Energy entry has the control
// service. A connection to the Classic entry fails with this error.
function isUnsupportedDevice(e) {
    return e.name === "NetworkError" && /unsupported device/i.test(e.message || "");
}

// The browser does not know a device that has no open link and that sent no
// advertisement for 3 minutes. The time of a link counts, because the browser
// receives no advertisement during a link. A connection to the device then
// fails with this error until the browser receives an advertisement again.
function isUnknownToBrowser(e) {
    return e.name === "NetworkError" && /no longer in range/i.test(e.message || "");
}

// The ids of the devices that failed with that error since the page loaded.
const unsupportedIds = new Set();

// Stop the use of a device that the browser cannot control. Without the
// permission, getDevices() does not give the device after a later load of
// the page. A browser without forget() keeps the permission.
function releaseUnsupported(device) {
    device.removeEventListener("gattserverdisconnected", onDisconnect);
    unsupportedIds.add(device.id);
    if (bleDevice === device) bleDevice = null;
    if (typeof device.forget === "function") device.forget().catch(function () {});
}

// The devices that the page can connect to without the chooser. A saved id
// selects only its device, because a different device with the same name can
// be the Classic entry. With no saved id, the name selects the devices.
async function permittedDevices() {
    if (!navigator.bluetooth || !navigator.bluetooth.getDevices) return [];
    // The saved device at the time of the call selects the devices.
    var stored = getLastBtDevice() || {};
    var devices;
    try {
        devices = await navigator.bluetooth.getDevices();
    } catch (e) {
        return [];
    }
    return devices.filter(function (d) {
        if (unsupportedIds.has(d.id)) return false;
        if (stored.id) return d.id === stored.id;
        return d.name && DEVICE_NAME_RE.test(d.name);
    });
}

// Remove the permission of each device that the page can connect to without
// the chooser. With the permission, a later load of the page shows a device
// that the user removed. A browser without forget() keeps the permission.
async function forgetPermitted() {
    for (const device of await permittedDevices()) {
        if (typeof device.forget === "function") device.forget().catch(function () {});
    }
}

async function checkPreviousDevices() {
    const stored = getLastBtDevice();
    const prev = (await permittedDevices())[0];
    if (prev) {
        bleDevice = prev;
        bleDevice.addEventListener("gattserverdisconnected", onDisconnect);
        const shown = stored || {};
        if (prev.id) shown.id = prev.id;
        shown.name = prev.name;
        showSavedDevice(shown);
        return;
    }

    // No permitted device: show the device that storage has. Its Reconnect
    // button opens the chooser.
    if (stored) showSavedDevice(stored);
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
    if (state) state.free();
    state = new lib.WasmDeviceState();
    lastStoredFirmware = null;
    lastStoredSubwoofer = null;

    upstreamChar = await bleService.getCharacteristic(UPSTREAM_UUID);
    await upstreamChar.startNotifications();
    upstreamChar.addEventListener("characteristicvaluechanged", onNotification);
}

// The time limit of the setup of a link. The card shows this time.
const SETUP_TIMEOUT_MS = 30000;

// Set up the link of the held device for `request`, with a time limit. A
// setup that fails leaves no open link.
async function openLink(request) {
    const device = bleDevice;
    const setup = setupGatt();
    let timer;
    let late = false;
    const limit = new Promise(function (resolve, reject) {
        timer = setTimeout(function () {
            late = true;
            reject(new Error("The couch did not answer in " + SETUP_TIMEOUT_MS / 1000 + " seconds."));
        }, SETUP_TIMEOUT_MS);
    });
    try {
        await Promise.race([setup, limit]);
    } catch (e) {
        // A later request can use the same device, so its link stays.
        if (request === linkRequest) closeLinkQuietly(device);
        if (late) {
            // A browser that cannot stop a connection attempt can open the
            // link after the time limit.
            setup.catch(function () {}).then(function () {
                if (device !== bleDevice || (!bleConnected && !linkWanted)) closeLinkQuietly(device);
            });
        }
        throw e;
    } finally {
        clearTimeout(timer);
    }
}

// The time limit of the wait for an advertisement. A couch can take a minute
// or two to advertise after the end of a link.
const WATCH_TIMEOUT_MS = 120000;

// Wait until the browser receives an advertisement of `device`. The browser
// then knows the device again, and a connection can start. The result is
// true for an advertisement, false for none in the time limit or for a later
// request, and null when the browser refuses the watch.
function waitForAdvertisement(device) {
    return new Promise(function (resolve) {
        let watch = null;
        let done = false;
        function finish(result) {
            if (done) return;
            done = true;
            clearTimeout(timer);
            stopWatch = null;
            device.removeEventListener("advertisementreceived", onAdvertisement);
            window.removeEventListener("focus", resume);
            document.removeEventListener("visibilitychange", resume);
            watch.abort();
            resolve(result);
        }
        function onAdvertisement() {
            finish(true);
        }
        // The browser ends a watch with no event when the tab goes into the
        // background, and the device then does not start a new watch until
        // the page aborts the old one.
        function start() {
            if (watch) watch.abort();
            const current = new AbortController();
            watch = current;
            // The browser can refuse the watch in the call or in its result.
            new Promise(function (started) {
                started(device.watchAdvertisements({ signal: current.signal }));
            }).catch(function () {
                if (watch === current) finish(null);
            });
        }
        function resume() {
            if (document.visibilityState === "visible") start();
        }
        const timer = setTimeout(function () {
            finish(false);
        }, WATCH_TIMEOUT_MS);
        stopWatch = function () {
            finish(false);
        };
        device.addEventListener("advertisementreceived", onAdvertisement);
        window.addEventListener("focus", resume);
        document.addEventListener("visibilitychange", resume);
        start();
    });
}

// The error of a wait that received no advertisement of the couch.
const COUCH_NOT_FOUND = "CouchNotFoundError";

// Open the link of the held device for `request`. For a device that the
// browser does not know, wait for an advertisement, then open the link. The
// error of the first attempt comes back from a browser that cannot watch.
async function openHeldLink(request) {
    let unknown;
    try {
        await openLink(request);
        return;
    } catch (e) {
        if (request !== linkRequest || !isUnknownToBrowser(e)) throw e;
        if (typeof bleDevice.watchAdvertisements !== "function") throw e;
        unknown = e;
    }
    const name = bleDevice.name || "the couch";
    ST.addLogEntry("The browser looks for the saved device");
    setCardConnecting("Looking for " + name + "...", "This can take up to 2 minutes. Keep this tab in front.");
    const found = await waitForAdvertisement(bleDevice);
    if (request !== linkRequest || found === null) throw unknown;
    if (!found) {
        const e = new Error("The browser did not find the couch. Make sure that the couch has power, then try again.");
        e.name = COUCH_NOT_FOUND;
        throw e;
    }
    setCardConnecting("Reconnecting to " + name + "...");
    await openLink(request);
}

const INITIAL_FIRMWARE_DELAY_MS = 500;

async function requestInitialState(request) {
    await write(lib.encode_state_request);
    // Let the GetState notification burst drain before requesting the four
    // firmware version notifications; back-to-back writes drop trailing
    // version packets on the MCU/QCC3008 queue.
    await new Promise((resolve) => setTimeout(resolve, INITIAL_FIRMWARE_DELAY_MS));
    if (replaced(request) || !bleConnected) return;
    await write(lib.encode_firmware_version_request);
}

// ---------- BLE write queue ----------

let writeQueue = Promise.resolve();

// The least time between two writes of the same setting. A measured center
// channel did not confirm each write of one setting with 50 ms or less
// between the writes, and it confirmed each write with 100 ms or more. After
// a write with no confirmation, the page can show the older value, while the
// unit has the newer value. `WRITE_GAP` in `rust/core/src/device/mod.rs` is
// the same gap, and its comment has the measured numbers.
const WRITE_GAP_MS = 150;

// The time of the last write of each setting, by action name.
const lastWrite = new Map();

// Write one command. `encode` gives the command from the WASM module, which
// owns the action names, the target characteristic, and the bytes. `setting`
// is the action name of a command that sets a value. A request has none, and
// it has no gap.
function write(encode, setting) {
    const result = writeQueue.then(async () => {
        await wasmReady;
        const command = encode();
        const uuid = command.characteristic;
        const data = command.data;
        command.free();
        const last = lastWrite.get(setting);
        if (last !== undefined) {
            const wait = last + WRITE_GAP_MS - performance.now();
            if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        }
        if (!charCache[uuid]) {
            charCache[uuid] = await bleService.getCharacteristic(uuid);
        }
        await charCache[uuid].writeValueWithoutResponse(data);
        if (setting !== undefined) lastWrite.set(setting, performance.now());
    });
    // Keep the queue going even if one command fails
    writeQueue = result.catch(() => {});
    return result;
}

function send(action, value) {
    return write(() => lib.encode_command(action, value), action);
}

// Ask the device for its state. The answer arrives as notifications. The
// request goes after each write that is in the queue.
function requestState() {
    if (!bleConnected) return Promise.resolve();
    return write(lib.encode_state_request);
}

// ---------- Card state helpers ----------

function setStatusDisconnected() {
    statusDot.className = "status-dot";
    statusText.textContent = "Disconnected";
}

// Show the progress of connection work. With no `hint`, the card shows the
// time limit of the setup of a link.
function setCardConnecting(message, hint) {
    if (connectionPanel) connectionPanel.dataset.state = "connecting";
    if (connectingIndicator) connectingIndicator.style.display = "";
    if (connectingText) connectingText.textContent = message || "Connecting...";
    if (connectingHint) connectingHint.textContent = hint || "This may take up to 30 seconds";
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

// Let the user select a device in the chooser, then connect to it. `byName`
// selects the filters of the chooser. `lost` is true when the chooser opens
// for a saved device that the browser must find again.
async function connect(byName, lost) {
    const request = newLinkRequest(true);
    try {
        statusDot.className = "status-dot connecting";
        statusText.textContent = "Connecting...";
        setCardConnecting(
            "Select the couch in the list of the browser",
            lost
                ? "The browser lost track of the saved couch, so it must scan again."
                : "The browser scans for the couch.",
        );

        await wasmReady;
        // The browser opens the device chooser only for a recent click. After
        // a slow load of the WASM module, or after a slow failure of a
        // reconnect, the click is too old.
        if (navigator.userActivation && !navigator.userActivation.isActive) {
            throw new Error("The browser needs a new click to show the devices. Try to connect again.");
        }
        bleDevice = await navigator.bluetooth.requestDevice({
            filters: chooserFilters(byName),
            optionalServices: [SERVICE_UUID],
        });
        bleDevice.addEventListener("gattserverdisconnected", onDisconnect);
        if (replaced(request)) return;
        setCardConnecting("Connecting to " + (bleDevice.name || "device") + "...");

        await openLink(request);
        if (replaced(request)) return;
        onConnected();
        await requestInitialState(request);
    } catch (e) {
        if (replaced(request)) return;
        endFailedRequest();
        setStatusDisconnected();
        setCardDisconnected();
        var saved = getLastBtDevice();
        if (saved) showSavedDevice(saved);
        if (e.name === "NotFoundError") {
            // The user closed the chooser. The list of the usual scan stays
            // empty for a unit that does not advertise the control service.
            if (!byName) scanByName.style.display = "";
            return;
        }
        if (isUnsupportedDevice(e)) {
            releaseUnsupported(bleDevice);
            ST.showError(
                "Connection failed: the browser cannot control this entry. It can be the audio entry of the couch. " +
                    "Scan again and select the other entry with the same name.",
            );
            return;
        }
        ST.showError("Connection failed: " + e.message);
    }
}

async function reconnect() {
    // After a load of the page, or after the release of a device, the page
    // holds no device. With no permitted device, the user selects one.
    if (!bleDevice || !bleDevice.gatt) {
        const prev = (await permittedDevices())[0];
        if (!prev) return connect(false, true);
        bleDevice = prev;
        bleDevice.addEventListener("gattserverdisconnected", onDisconnect);
    }

    const request = newLinkRequest(true);
    try {
        statusDot.className = "status-dot connecting";
        statusText.textContent = "Reconnecting...";
        setCardConnecting("Reconnecting to " + (bleDevice.name || "device") + "...");

        await openHeldLink(request);
        if (replaced(request)) return;
        onConnected();
        await requestInitialState(request);
    } catch (e) {
        if (replaced(request)) return;
        if (isUnsupportedDevice(e)) {
            // Each attempt releases its device, so the attempts end at the
            // chooser when no permitted device connects.
            releaseUnsupported(bleDevice);
            ST.addLogEntry("The browser cannot control the saved entry");
            return reconnect();
        }
        if (isUnknownToBrowser(e)) {
            // The browser cannot watch for the device, so the user finds it
            // in the chooser. The page keeps the device. A selection in the
            // chooser replaces it.
            ST.addLogEntry("The browser needs a scan to find the saved device");
            return connect(false, true);
        }
        endFailedRequest();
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
    var nextId = bleDevice.id || "";
    var nextName = bleDevice.name || "";
    var differentDevice =
        (existing.id && nextId && existing.id !== nextId) ||
        (!existing.id && existing.name && existing.name !== nextName);
    if (differentDevice) {
        delete existing.firmware;
        delete existing.subwoofer;
    }
    if (nextId) existing.id = nextId;
    existing.name = nextName;
    storage.set(BT_DEVICE_KEY, JSON.stringify(existing));

    if (ST.isActiveTransport("bluetooth")) {
        ST.updateUI({ connected: true, name: bleDevice.name || null });
    }
    ST.addLogEntry("Connected to " + (bleDevice.name || "device"));
}

function onDisconnect() {
    if (silentClose) return;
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

    // A link that drops during an attempt of the automatic reconnect is a
    // failure of that attempt. The reconnect then makes its next attempt.
    if (reconnecting) return;

    // Unexpected disconnect — auto-reconnect
    ST.addLogEntry("Connection lost, reconnecting...");
    setCardConnecting("Reconnecting...");
    statusDot.className = "status-dot connecting";
    statusText.textContent = "Reconnecting...";
    autoReconnect(0, newLinkRequest(true));
}

// The disconnect request of the user or of a mode switch. It also stops
// connection work that is in progress.
async function disconnect() {
    var wasConnected = bleConnected;
    newLinkRequest(false);
    _intentionalDisconnect = true;
    if (bleDevice && bleDevice.gatt.connected) {
        bleDevice.gatt.disconnect();
        // onDisconnect handler will fire via gattserverdisconnected event
        return;
    }
    // No link is open, so no gattserverdisconnected event follows. This call
    // stops a connection attempt that is in progress.
    closeLinkQuietly(bleDevice);
    bleConnected = false;
    charCache = {};
    _intentionalDisconnect = false;
    if (ST.isActiveTransport("bluetooth")) {
        ST.updateUI({ connected: false });
    }
    var saved = getLastBtDevice();
    if (saved) showSavedDevice(saved);
    ST.addLogEntry(wasConnected ? "Disconnected from device" : "Connection attempt stopped");
}

// ---------- Auto-reconnect on unexpected disconnect ----------

var MAX_AUTO_RECONNECT = 3;
var AUTO_RECONNECT_DELAYS = [1500, 3000, 5000];

// End the automatic reconnect with no link. The card shows the saved device.
function endAutoReconnect(message) {
    endFailedRequest();
    if (ST.isActiveTransport("bluetooth")) {
        ST.updateUI({ connected: false });
    }
    var saved = getLastBtDevice();
    if (saved) showSavedDevice(saved);
    ST.addLogEntry(message);
}

// Make attempt number `attempt` of the automatic reconnect of `request`.
function autoReconnect(attempt, request) {
    if (attempt >= MAX_AUTO_RECONNECT) {
        endAutoReconnect("Reconnect failed after " + MAX_AUTO_RECONNECT + " attempts");
        return;
    }

    reconnecting = true;
    var delay = AUTO_RECONNECT_DELAYS[attempt] || 5000;
    reconnectTimer = setTimeout(async function () {
        reconnectTimer = null;
        try {
            await openHeldLink(request);
            if (replaced(request)) return;
            reconnecting = false;
            onConnected();
            await requestInitialState(request);
        } catch (e) {
            if (replaced(request)) return;
            // A later attempt cannot connect to a device that the browser
            // does not know, and the chooser needs a click.
            if (isUnknownToBrowser(e)) {
                endAutoReconnect("Reconnect stopped: the browser needs a scan to find the couch. Select Reconnect.");
                return;
            }
            if (e.name === COUCH_NOT_FOUND) {
                endAutoReconnect("Reconnect stopped: " + e.message);
                return;
            }
            ST.addLogEntry("Reconnect attempt " + (attempt + 1) + " failed");
            autoReconnect(attempt + 1, request);
        }
    }, delay);
}

connectBtn.addEventListener("click", function () {
    connect(false);
});
scanByNameBtn.addEventListener("click", function () {
    connect(true);
});
// A page that the browser kept from an earlier version has no Cancel button.
if (connectingCancelBtn) connectingCancelBtn.addEventListener("click", disconnect);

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
                storage.set(BT_DEVICE_KEY, JSON.stringify(stored));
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
    // The mode switch sends a disconnect request to a transport that gives
    // true here. Connection work in progress counts, because it opens a link
    // later.
    isConnected: function () { return bleConnected || linkWanted; },
    disconnect: disconnect,
    forget: forgetCouch,
    send: send,
    requestState: requestState,
});
