// ============================================================================
// StealthTech Remote -- Server Transport
// REST API + WebSocket connection through the server's btleplug BLE.
// Registers as the "server" transport with shared.js.
// ============================================================================

(function () {
    "use strict";

    var ST = window.StealthTech;
    var storage = ST.storage;
    var $ = ST.$;

    // ---------- DOM references ----------

    var scanBtn = $("#scan-btn");
    var serverSavedDevice = $("#server-saved-device");
    var serverScanDivider = $("#server-scan-divider");
    var deviceList = $("#device-list");
    var connectionPanel = $("#connection-panel");
    var serverConnectingIndicator = $("#server-connecting-indicator");
    var serverConnectingText = $("#server-connecting-text");
    var serverConnectionControls = $("#server-connection-controls");
    var connectedDevice = $("#connected-device");

    // ---------- State ----------

    var wsConnection = null;
    var reconnectAttempts = 0;
    var MAX_RECONNECT_DELAY = 30000;
    var MAX_RECONNECT_ATTEMPTS = 50;
    var LAST_DEVICE_KEY = ST.deviceKeys.server;

    // ---------- API helpers ----------

    async function apiGet(path) {
        var res = await fetch(path);
        if (!res.ok) {
            var body = await res.json().catch(function () { return {}; });
            throw new Error(body.error || "Request failed: " + res.status);
        }
        return res.json();
    }

    async function apiPost(path, body) {
        var res = await fetch(path, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
        });
        if (!res.ok) {
            var data = await res.json().catch(function () { return {}; });
            throw new Error(data.error || "Request failed: " + res.status);
        }
        return res.json();
    }

    // ---------- Action → endpoint map ----------

    var actionEndpoints = {
        "volume":          "/api/volume",
        "bass":            "/api/bass",
        "treble":          "/api/treble",
        "center-volume":   "/api/center-volume",
        "rear-volume":     "/api/rear-volume",
        "balance":         "/api/balance",
        "power":           "/api/power",
        "mute":            "/api/mute",
        "quietCouch":      "/api/quiet-couch",
        "input":           "/api/input",
        "mode":            "/api/mode",
        "config-shape":    "/api/config-shape",
        "play-pause":      "/api/play-pause",
        "skip":            "/api/skip",
    };

    function send(action, value) {
        var endpoint = actionEndpoints[action];
        if (!endpoint) return Promise.reject(new Error("Unknown action: " + action));
        return apiPost(endpoint, { value: value });
    }

    // One request for a list of [action, value] pairs. The server applies
    // them in order.
    function sendAll(actions) {
        return apiPost("/api/actions", {
            actions: actions.map(function (a) {
                return { action: a[0], value: a[1] };
            }),
        });
    }

    // Read the state that the server has and show it. The state of the
    // server follows each notification of the device, so this needs no
    // command to the device. The WebSocket owns a disconnect.
    function requestState() {
        return apiGet("/api/state").then(function (state) {
            if (state.connected && ST.isActiveTransport("server")) ST.updateUI(state);
        });
    }

    // ---------- Connection state ----------

    var connected = false;

    function isConnected() {
        return connected;
    }

    // ---------- Card state helpers ----------

    function setServerConnecting(message) {
        if (connectionPanel) connectionPanel.dataset.state = "connecting";
        if (serverConnectingIndicator) serverConnectingIndicator.style.display = "";
        if (serverConnectingText) serverConnectingText.textContent = message || "Connecting...";
        if (serverConnectionControls) serverConnectionControls.style.display = "none";
        if (serverSavedDevice) serverSavedDevice.style.display = "none";
        if (serverScanDivider) serverScanDivider.style.display = "none";
        deviceList.innerHTML = "";
    }

    // The end of a scan, or of a connect that gave no session. The card and
    // the device panel are common to the two modes, so they change only while
    // this mode is active.
    function setServerDisconnected() {
        if (serverConnectingIndicator) serverConnectingIndicator.style.display = "none";
        if (serverConnectionControls) serverConnectionControls.style.display = "";
        if (!ST.isActiveTransport("server")) return;
        if (connectionPanel) connectionPanel.dataset.state = "disconnected";
        if (connectedDevice) connectedDevice.style.display = "none";
    }

    // ---------- Load initial state ----------

    async function init() {
        try {
            var state = await apiGet("/api/state");
            connected = !!state.connected;
            if (ST.isActiveTransport("server")) {
                ST.updateUI(state);
            }

            if (state.connected && state.firmware) {
                var last = getLastDevice();
                if (last) {
                    last.firmware = ST.buildFirmwareString(state.firmware);
                    if (state.subwoofer_connected != null) last.subwoofer = state.subwoofer_connected;
                    storage.set(LAST_DEVICE_KEY, JSON.stringify(last));
                }
            }

            if (!state.connected) {
                showReconnectOption();
            }
        } catch (e) {
            showReconnectOption();
        }
    }

    function getLastDevice() {
        var saved = storage.get(LAST_DEVICE_KEY);
        if (!saved) return null;
        try {
            return JSON.parse(saved);
        } catch (e) {
            storage.remove(LAST_DEVICE_KEY);
            return null;
        }
    }

    function showReconnectOption() {
        var lastDevice = getLastDevice();
        if (!lastDevice) return;

        ST.renderSavedDevice(serverSavedDevice, {
            name: lastDevice.name || lastDevice.address,
            address: lastDevice.address,
            firmware: lastDevice.firmware,
            subwoofer: lastDevice.subwoofer,
            orEl: serverScanDivider,
            controlsEl: serverConnectionControls,
            onReconnect: autoReconnect,
            onForget: function () {
                storage.remove(LAST_DEVICE_KEY);
                serverSavedDevice.style.display = "none";
                serverSavedDevice.innerHTML = "";
                if (serverScanDivider) serverScanDivider.style.display = "none";
                if (serverConnectionControls) serverConnectionControls.classList.remove("slim");
            },
        });
    }

    async function autoReconnect() {
        var lastDevice = getLastDevice();
        if (!lastDevice) return;

        // The server finds the device by address, so no scan is necessary.
        await connectToDevice(lastDevice.address, "Reconnecting to " + (lastDevice.name || lastDevice.address) + "...");
    }

    // ---------- Scan ----------

    scanBtn.addEventListener("click", async function () {
        scanBtn.disabled = true;
        setServerConnecting("Scanning for devices...");

        try {
            var devices = await apiGet("/api/devices");

            // If we connected while scanning (e.g. via WS), don't overwrite connected UI
            if (connected) return;

            // Restore controls and show results
            setServerDisconnected();

            deviceList.innerHTML = "";

            if (devices.length === 0) {
                deviceList.innerHTML = '<div class="scanning-indicator">No devices found. Make sure your center channel is powered on.</div>';
            } else {
                devices.forEach(function (device) {
                    var item = document.createElement("div");
                    item.className = "device-item";
                    item.innerHTML =
                        '<div class="device-info">' +
                            '<span class="device-name">' + ST.escapeHtml(device.name || "Unknown Device") + '</span>' +
                            '<span class="device-address">' + ST.escapeHtml(device.address) + '</span>' +
                        '</div>' +
                        '<div style="display:flex;align-items:center;gap:10px">' +
                            '<span class="device-rssi">' + (device.rssi != null ? ST.escapeHtml(device.rssi + " dBm") : "") + '</span>' +
                            '<button class="btn btn-primary btn-connect">Connect</button>' +
                        '</div>';

                    item.querySelector(".btn-connect").addEventListener("click", function () {
                        connectToDevice(device.address);
                    });

                    deviceList.appendChild(item);
                });
            }
        } catch (e) {
            setServerDisconnected();
            // After a switch to the other mode, the page shows that mode
            if (ST.isActiveTransport("server")) {
                ST.showError("Scan failed: " + e.message);
            }
        } finally {
            scanBtn.disabled = false;
        }
    });

    // ---------- Connect / Disconnect ----------

    // Shows `message` during the connect, or "Connecting..." with no message.
    // An error shows here, so the returned promise does not reject.
    async function connectToDevice(address, message) {
        setServerConnecting(message);

        try {
            var state = await apiPost("/api/connect", { address: address });
            // The user selected the other mode during the connect. That mode
            // needs the device, so the session of the server must not stay.
            if (!ST.isActiveTransport("server")) {
                if (state.connected) await disconnect();
                return;
            }
            connected = !!state.connected;
            ST.updateUI(state);
            deviceList.innerHTML = "";
            if (state.connected) {
                storage.set(LAST_DEVICE_KEY, JSON.stringify({
                    address: state.address || address,
                    name: state.name || null,
                    firmware: state.firmware ? ST.buildFirmwareString(state.firmware) : null,
                    subwoofer: state.subwoofer_connected != null ? state.subwoofer_connected : null,
                }));
            }
            ST.addLogEntry("Connected to " + (state.name || address));
        } catch (e) {
            // After a switch to the other mode, the card shows that mode
            if (!ST.isActiveTransport("server")) return;
            ST.showError("Connection failed: " + e.message);
            setServerDisconnected();
            showReconnectOption();
        }
    }

    async function disconnect() {
        try {
            var state = await apiPost("/api/disconnect", {});
            // The WebSocket message for the end of the session can come
            // before this reply. Then the log has its line already.
            var wasConnected = connected;
            connected = false;
            if (ST.isActiveTransport("server")) {
                ST.updateUI(state);
                showReconnectOption();
            }
            if (wasConnected) ST.addLogEntry("Disconnected from device");
        } catch (e) {
            ST.showError("Disconnect failed: " + e.message);
        }
    }

    // ---------- WebSocket ----------

    function connectWebSocket() {
        var protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
        var url = protocol + "//" + window.location.host + "/ws";

        wsConnection = new WebSocket(url);

        wsConnection.onopen = function () {
            reconnectAttempts = 0;
            ST.addLogEntry("[WS] Connected");
        };

        wsConnection.onmessage = function (event) {
            // The log and the controls belong to the active transport
            if (!ST.isActiveTransport("server")) return;
            try {
                var data = JSON.parse(event.data);
                if (data.state) {
                    var wasConnected = connected;
                    connected = data.state.connected != null ? !!data.state.connected : connected;
                    // The end of a session that this page did not show: the
                    // page is disconnected already, or it starts a connection.
                    if (!wasConnected && !connected) return;
                    ST.queueUpdate(data.state);
                    if (wasConnected && !connected) {
                        showReconnectOption();
                    }
                }
                ST.addLogEntry(data.decoded || event.data);
            } catch (e) {
                ST.addLogEntry(event.data);
            }
        };

        wsConnection.onclose = function () {
            ST.addLogEntry("[WS] Disconnected");
            scheduleReconnect();
        };

        wsConnection.onerror = function () {
            // onclose will fire after this
        };
    }

    function scheduleReconnect() {
        reconnectAttempts++;
        if (reconnectAttempts > MAX_RECONNECT_ATTEMPTS) {
            ST.addLogEntry("[WS] Max reconnect attempts reached (" + MAX_RECONNECT_ATTEMPTS + "), giving up");
            return;
        }
        var base = 2000 * Math.pow(2, reconnectAttempts - 1);
        var jitter = Math.round(Math.random() * 1000);
        var delay = Math.min(base + jitter, MAX_RECONNECT_DELAY);
        setTimeout(connectWebSocket, delay);
    }

    connectWebSocket();

    // ---------- Register transport ----------

    ST.registerTransport("server", {
        init: init,
        isConnected: isConnected,
        disconnect: disconnect,
        send: send,
        sendAll: sendAll,
        requestState: requestState,
    });
})();
