//! REST API endpoint handlers for the StealthTech web server.

use std::future::Future;
use std::time::Duration;

use axum::extract::State;
use axum::extract::ws::Utf8Bytes;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use btleplug::api::ValueNotification;
use futures::{Stream, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;

use libstealthtech_core::ble::scanner::{DiscoveredDevice, SCAN_WINDOW, SEARCH_LIMIT};
use libstealthtech_core::device::StealthTechDevice;
use libstealthtech_core::protocol::characteristics::{
    LATEST_BT_VERSION, LATEST_DSP_VERSION, LATEST_EQ_VERSION, LATEST_MCU_VERSION,
};
use libstealthtech_core::protocol::commands::{
    ActionValue, Command, ConfigShape, Input, ProtocolError, Response, SoundMode,
};
use libstealthtech_core::{ConnectionConfig, DeviceState};
use uuid::Uuid;

use super::state::{AppState, DeviceView, SessionGuard};

// ============================================================================
// Response types
// ============================================================================

/// JSON representation of the current device state for API responses.
#[derive(Serialize)]
struct DeviceStateResponse {
    connected: bool,
    name: Option<String>,
    address: Option<String>,
    volume: Option<u8>,
    bass: Option<u8>,
    treble: Option<u8>,
    center_volume: Option<u8>,
    rear_channel_volume: Option<u8>,
    balance: Option<u8>,
    mute: Option<bool>,
    power: Option<bool>,
    quiet_couch: Option<bool>,
    subwoofer_connected: Option<bool>,
    config_shape: Option<String>,
    input: Option<String>,
    sound_mode: Option<String>,
    firmware: Option<FirmwareStatusResponse>,
}

/// Per-component firmware version info.
#[derive(Serialize)]
struct FirmwareComponentResponse {
    current: Option<String>,
    latest: String,
    up_to_date: Option<bool>,
}

/// Firmware version status for API responses.
#[derive(Serialize)]
struct FirmwareStatusResponse {
    mcu: FirmwareComponentResponse,
    dsp: FirmwareComponentResponse,
    eq: FirmwareComponentResponse,
    bt: FirmwareComponentResponse,
    update_available: bool,
}

impl DeviceStateResponse {
    fn from_device(device: &StealthTechDevice) -> Self {
        Self::connected(device.name(), device.address(), &device.state())
    }

    fn from_view(view: &DeviceView) -> Self {
        Self::connected(view.name.as_deref(), &view.address, &view.state.snapshot())
    }

    /// The response for a connected device with this name, address, and state.
    fn connected(name: Option<&str>, address: &str, state: &DeviceState) -> Self {
        let firmware = if state.mcu_version.is_some()
            || state.dsp_version.is_some()
            || state.eq_version.is_some()
            || state.bt_version.is_some()
        {
            Some(FirmwareStatusResponse {
                mcu: FirmwareComponentResponse {
                    current: state.mcu_version.map(|v| format!("{v}")),
                    latest: format!("{LATEST_MCU_VERSION}"),
                    up_to_date: state
                        .mcu_version
                        .map(|v| v.is_at_least(&LATEST_MCU_VERSION)),
                },
                dsp: FirmwareComponentResponse {
                    current: state.dsp_version.map(|v| format!("{v}")),
                    latest: format!("{LATEST_DSP_VERSION}"),
                    up_to_date: state
                        .dsp_version
                        .map(|v| v.is_at_least(&LATEST_DSP_VERSION)),
                },
                eq: FirmwareComponentResponse {
                    current: state.eq_version.map(|v| format!("{v}")),
                    latest: format!("{LATEST_EQ_VERSION}"),
                    up_to_date: state.eq_version.map(|v| v.is_at_least(&LATEST_EQ_VERSION)),
                },
                bt: FirmwareComponentResponse {
                    current: state.bt_version.map(|v| format!("{v}")),
                    latest: format!("{LATEST_BT_VERSION}"),
                    up_to_date: state.bt_version.map(|v| v.is_at_least(&LATEST_BT_VERSION)),
                },
                update_available: state.firmware_update_available().unwrap_or(false),
            })
        } else {
            None
        };

        Self {
            connected: true,
            name: name.map(String::from),
            address: Some(address.to_string()),
            volume: state.volume,
            bass: state.bass,
            treble: state.treble,
            center_volume: state.center_volume,
            rear_channel_volume: state.rear_channel_volume,
            balance: state.balance,
            mute: state.mute,
            power: state.power,
            quiet_couch: state.quiet_couch,
            subwoofer_connected: state.subwoofer_connected,
            config_shape: state.config_shape.map(|s| format!("{s}")),
            input: state.input.map(|i| format!("{}", i)),
            sound_mode: state.sound_mode.map(|m| format!("{}", m)),
            firmware,
        }
    }

    fn disconnected() -> Self {
        Self {
            connected: false,
            name: None,
            address: None,
            volume: None,
            bass: None,
            treble: None,
            center_volume: None,
            rear_channel_volume: None,
            balance: None,
            mute: None,
            power: None,
            quiet_couch: None,
            subwoofer_connected: None,
            config_shape: None,
            input: None,
            sound_mode: None,
            firmware: None,
        }
    }
}

/// The WebSocket message for one BLE notification.
#[derive(Serialize)]
struct NotificationMessage {
    #[serde(rename = "type")]
    kind: &'static str,
    uuid: Uuid,
    hex: String,
    decoded: String,
    state: DeviceStateResponse,
}

/// Build the WebSocket message for one BLE notification.
fn notification_message(
    uuid: Uuid,
    value: &[u8],
    response: &Response,
    state: DeviceStateResponse,
) -> serde_json::Result<String> {
    serde_json::to_string(&NotificationMessage {
        kind: "notification",
        uuid,
        hex: hex::encode(value),
        decoded: response.to_string(),
        state,
    })
}

/// The WebSocket message for the end of the device session.
#[derive(Serialize)]
struct SessionEndMessage<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    /// The text that the page shows in its log.
    decoded: &'a str,
    state: DeviceStateResponse,
}

/// End the session, if there is one, and tell each WebSocket client.
///
/// Without this message, a second page continues to show a connected device
/// after a different page ends the session. `reason` is the text for the log
/// of the page.
async fn end_session(state: &AppState, session: &mut SessionGuard<'_>, reason: &str) {
    let Some(address) = session.end().await else {
        return;
    };
    // A scan during the session kept a handle of its device. On macOS, that
    // handle cannot connect after the link goes down. Without the handle,
    // the next connect searches for the device.
    state
        .scanned_devices
        .lock()
        .await
        .retain(|device| !device.address.eq_ignore_ascii_case(&address));

    let message = SessionEndMessage {
        kind: "disconnected",
        decoded: reason,
        state: DeviceStateResponse::disconnected(),
    };
    match serde_json::to_string(&message) {
        // An error means that there is no client.
        Ok(text) => drop(state.notifications_tx.send(text.into())),
        Err(e) => tracing::warn!(error = %e, "Failed to build the session end message"),
    }
}

/// The log text of the page for a session that a request ended.
const DISCONNECTED: &str = "Disconnected from device";

/// The log text of the page for a session that ended with its BLE link.
const LINK_LOST: &str = "Connection to the device lost";

/// The time between two checks of the BLE link of the session.
const LINK_CHECK_INTERVAL: Duration = Duration::from_secs(2);

/// End the session when the BLE link of its device goes down.
///
/// The device can go out of range or lose its power. Without this check, the
/// server and each page continue to show a connected device, and each command
/// fails. The page then shows its Reconnect row, and a connect makes a new
/// session with new subscriptions.
///
/// The task runs for the life of the server. No session owns it, so the end
/// of a session does not stop it.
pub(super) async fn watch_link(state: AppState) {
    let mut checks = tokio::time::interval(LINK_CHECK_INTERVAL);
    checks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        checks.tick().await;
        // With no session, do not wait for a connect sequence.
        if state.view().is_none() {
            continue;
        }
        let mut session = state.session().await;
        let link_is_down = match session.device() {
            Some(device) => !device.is_connected().await,
            None => false,
        };
        if link_is_down {
            tracing::warn!("The BLE link of the session is down");
            end_session(&state, &mut session, LINK_LOST).await;
        }
    }
}

/// Apply one BLE notification to the device state, and build its message
/// for the WebSocket clients.
///
/// With no client, the message is not built, but the state stays current.
/// Each client gets the same buffer, so the message is serialized one time.
fn apply_notification(
    tx: &broadcast::Sender<Utf8Bytes>,
    view: &DeviceView,
    notification: &ValueNotification,
) -> Option<Utf8Bytes> {
    let response = Response::decode(notification.uuid, &notification.value);
    view.state.apply_response(&response);

    if tx.receiver_count() == 0 {
        return None;
    }
    let state = DeviceStateResponse::from_view(view);
    match notification_message(notification.uuid, &notification.value, &response, state) {
        Ok(text) => Some(text.into()),
        Err(e) => {
            tracing::warn!(error = %e, "Failed to build the notification message");
            None
        }
    }
}

/// Send the messages of the connect burst, then the message of each later
/// notification of the connected device, until its session ends.
///
/// The session starts this task. Thus the WebSocket clients get no message
/// about a device before its session exists.
async fn forward_notifications(
    burst: Vec<Utf8Bytes>,
    mut stream: impl Stream<Item = ValueNotification> + Unpin,
    tx: broadcast::Sender<Utf8Bytes>,
    view: DeviceView,
) {
    // An error means that each client went away after the message was built.
    let send = |text| drop(tx.send(text));

    burst.into_iter().for_each(send);
    while let Some(notification) = stream.next().await {
        if let Some(text) = apply_notification(&tx, &view, &notification) {
            send(text);
        }
    }
}

/// Collect notifications into `burst` until `done` is true or `timeout` elapses.
async fn collect_until<S>(
    stream: &mut S,
    timeout: Duration,
    tx: &broadcast::Sender<Utf8Bytes>,
    view: &DeviceView,
    burst: &mut Vec<Utf8Bytes>,
    done: impl Fn(&DeviceState) -> bool,
) where
    S: Stream<Item = ValueNotification> + Unpin,
{
    let deadline = tokio::time::Instant::now() + timeout;
    while !done(&view.state.snapshot())
        && let Ok(Some(notification)) = tokio::time::timeout_at(deadline, stream.next()).await
    {
        burst.extend(apply_notification(tx, view, &notification));
    }
}

/// Whether the device has answered the state request in full.
fn state_burst_complete(state: &DeviceState) -> bool {
    state.volume.is_some()
        && state.bass.is_some()
        && state.treble.is_some()
        && state.center_volume.is_some()
        && state.rear_channel_volume.is_some()
        && state.balance.is_some()
        && state.mute.is_some()
        && state.power.is_some()
        && state.quiet_couch.is_some()
        && state.subwoofer_connected.is_some()
        && state.layout.is_some()
        && state.input.is_some()
        && state.sound_mode.is_some()
}

/// Whether the device has reported all four firmware component versions.
fn firmware_burst_complete(state: &DeviceState) -> bool {
    state.mcu_version.is_some()
        && state.dsp_version.is_some()
        && state.eq_version.is_some()
        && state.bt_version.is_some()
}

/// JSON payload for discovered BLE devices.
#[derive(Serialize)]
struct DiscoveredDeviceResponse {
    name: Option<String>,
    address: String,
    rssi: Option<i16>,
}

// ============================================================================
// Request payloads
// ============================================================================

#[derive(Deserialize)]
struct ConnectRequest {
    address: String,
}

#[derive(Deserialize)]
struct ValueU8Request {
    value: u8,
}

#[derive(Deserialize)]
struct ValueBoolRequest {
    value: bool,
}

#[derive(Deserialize)]
struct InputRequest {
    value: String,
}

#[derive(Deserialize)]
struct ModeRequest {
    value: String,
}

#[derive(Deserialize)]
struct ShapeRequest {
    value: String,
}

/// A list of control actions for one request.
#[derive(Deserialize)]
struct ActionsRequest {
    actions: Vec<ActionRequest>,
}

/// One control action: an action name of [`Command::from_action`] and its
/// value.
#[derive(Deserialize)]
struct ActionRequest {
    action: String,
    value: ActionValueRequest,
}

/// The JSON value of an action: a number, `true` or `false`, or a name.
#[derive(Deserialize)]
#[serde(untagged)]
enum ActionValueRequest {
    Level(u8),
    Switch(bool),
    Name(String),
}

impl ActionValueRequest {
    fn as_action_value(&self) -> ActionValue<'_> {
        match self {
            Self::Level(level) => ActionValue::Level(*level),
            Self::Switch(on) => ActionValue::Switch(*on),
            Self::Name(name) => ActionValue::Name(name),
        }
    }
}

// ============================================================================
// Routes
// ============================================================================

/// Build the API router with all REST endpoints.
pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/state", get(get_state))
        .route("/devices", get(scan_devices))
        .route("/connect", post(connect_device))
        .route("/disconnect", post(disconnect_device))
        .route("/volume", post(set_volume))
        .route("/bass", post(set_bass))
        .route("/treble", post(set_treble))
        .route("/mute", post(set_mute))
        .route("/input", post(set_input))
        .route("/mode", post(set_mode))
        .route("/power", post(set_power))
        .route("/quiet-couch", post(set_quiet_couch))
        .route("/center-volume", post(set_center_volume))
        .route("/rear-volume", post(set_rear_volume))
        .route("/balance", post(set_balance))
        .route("/config-shape", post(set_config_shape))
        .route("/play-pause", post(set_play_pause))
        .route("/skip", post(set_skip))
        .route("/actions", post(apply_actions))
}

// ============================================================================
// Handlers
// ============================================================================

/// GET /api/state -- return the current device state as JSON.
///
/// The reply does not wait for a BLE operation or for a connect.
async fn get_state(State(state): State<AppState>) -> impl IntoResponse {
    Json(match state.view() {
        Some(view) => DeviceStateResponse::from_view(&view),
        None => DeviceStateResponse::disconnected(),
    })
}

/// GET /api/devices -- scan for nearby StealthTech devices.
async fn scan_devices(State(state): State<AppState>) -> impl IntoResponse {
    run_to_end(scan(state)).await
}

/// Scan for StealthTech devices, and keep the results for a later connect.
///
/// The scan continues after its window only when it found no device, and
/// then it stops when the first device shows.
async fn scan(state: AppState) -> axum::response::Response {
    let scanner = state.scanner.lock().await;
    match scanner.scan_until_found(SCAN_WINDOW, SEARCH_LIMIT).await {
        Ok(devices) => {
            let response: Vec<DiscoveredDeviceResponse> = devices
                .iter()
                .map(|d| DiscoveredDeviceResponse {
                    name: d.name.clone(),
                    address: d.address.clone(),
                    rssi: d.rssi,
                })
                .collect();

            // Cache scan results so connect can reuse the same peripheral handles
            let mut cached = state.scanned_devices.lock().await;
            *cached = devices;

            Json(response).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("{}", e) })),
        )
            .into_response(),
    }
}

/// Take the device with `address` for a connect.
///
/// The scan results have the device when the page scanned first. They do not
/// have it for a reconnect, because a connect removes its entry. In that case
/// a search on the same adapter finds the device and stops when the device
/// shows, so the page does not need a full scan first.
async fn take_discovered(
    state: &AppState,
    address: &str,
) -> anyhow::Result<Option<DiscoveredDevice>> {
    {
        let mut cached = state.scanned_devices.lock().await;
        if let Some(index) = cached
            .iter()
            .position(|d| d.address.eq_ignore_ascii_case(address))
        {
            return Ok(Some(cached.remove(index)));
        }
        // `scan_devices` locks the scanner before the scan results. Release
        // the scan results here before the scanner lock, so that the two
        // handlers cannot wait for each other.
    }

    let scanner = state.scanner.lock().await;
    scanner
        .find_stealthtech_by_address(address, SEARCH_LIMIT)
        .await
}

/// POST /api/connect -- connect to a device by BLE address.
///
/// A connect to the device of the current session replies with that session.
/// Each other connect ends the current session first, so a connect that
/// fails leaves no device connected.
async fn connect_device(
    State(state): State<AppState>,
    Json(payload): Json<ConnectRequest>,
) -> impl IntoResponse {
    run_to_end(connect(state, payload.address)).await
}

/// Make the device with `address` the device of the session.
async fn connect(state: AppState, address: String) -> axum::response::Response {
    // One connect or disconnect sequence at a time. A disconnect or a second
    // connect waits for this sequence, which includes the search of at most
    // `SEARCH_LIMIT`.
    let mut session = state.session().await;

    if let Some(device) = session.device()
        && device.address().eq_ignore_ascii_case(&address)
        && device.is_connected().await
    {
        return Json(DeviceStateResponse::from_device(device)).into_response();
    }

    // End the session before the search. The handles of one device share
    // its link, so a later disconnect of the old handle would also end the
    // new session.
    end_session(&state, &mut session, DISCONNECTED).await;

    let discovered = match take_discovered(&state, &address).await {
        Ok(Some(discovered)) => discovered,
        Ok(None) => {
            return (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": "Device not found. Make sure that it is on and in range, then try again." })),
            )
                .into_response();
        }
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("{}", e) })),
            )
                .into_response();
        }
    };

    // The link check ends a session with no link, and a connect makes the new
    // session. An attempt to connect again during a command would hold the
    // session for minutes, and it cannot work on macOS.
    let config = ConnectionConfig {
        max_reconnect_attempts: 0,
        ..ConnectionConfig::default()
    };
    let mut device = match StealthTechDevice::connect_with_config(discovered, config).await {
        Ok(d) => d,
        Err(e) => {
            let msg = format!("{}", e);
            let status = if msg.contains("timed out") {
                StatusCode::GATEWAY_TIMEOUT
            } else {
                StatusCode::BAD_GATEWAY
            };
            // The cause only. The page adds "Connection failed: " to each
            // connect error.
            return (status, Json(serde_json::json!({ "error": msg }))).into_response();
        }
    };

    // Start notifications, request the device state, and collect the first
    // answers. The session then keeps the state current and forwards each
    // notification to the WebSocket clients.
    let view = DeviceView::of(&device);
    let forwarder = match device.start_notifications().await {
        Ok(mut stream) => {
            let tx = state.notifications_tx.clone();

            // Request state first and let its burst drain before requesting
            // firmware versions; sending both back-to-back drops trailing
            // version notifications on the MCU/QCC3008 queue.
            let mut burst = Vec::new();
            if let Err(e) = device.request_state().await {
                tracing::warn!(error = %e, "Failed to request initial state");
            }
            collect_until(
                &mut stream,
                Duration::from_millis(800),
                &tx,
                &view,
                &mut burst,
                state_burst_complete,
            )
            .await;

            if let Err(e) = device.request_firmware_version().await {
                tracing::warn!(error = %e, "Failed to request firmware version");
            }
            collect_until(
                &mut stream,
                Duration::from_millis(600),
                &tx,
                &view,
                &mut burst,
                firmware_burst_complete,
            )
            .await;

            Some(forward_notifications(burst, stream, tx, view.clone()))
        }
        Err(e) => {
            tracing::warn!(error = %e, "Failed to start notifications");
            None
        }
    };

    let response = DeviceStateResponse::from_view(&view);
    session.start(device, forwarder).await;

    Json(response).into_response()
}

/// POST /api/disconnect -- disconnect from the current device.
async fn disconnect_device(State(state): State<AppState>) -> impl IntoResponse {
    run_to_end(async move {
        end_session(&state, &mut state.session().await, DISCONNECTED).await;
        Json(DeviceStateResponse::disconnected()).into_response()
    })
    .await
}

/// POST /api/volume -- set volume level (0-36).
async fn set_volume(
    State(state): State<AppState>,
    Json(payload): Json<ValueU8Request>,
) -> impl IntoResponse {
    with_device(&state, async |device| {
        device.set_volume(payload.value).await
    })
    .await
}

/// POST /api/bass -- set bass level (0-20).
async fn set_bass(
    State(state): State<AppState>,
    Json(payload): Json<ValueU8Request>,
) -> impl IntoResponse {
    with_device(&state, async |device| device.set_bass(payload.value).await).await
}

/// POST /api/treble -- set treble level (0-20).
async fn set_treble(
    State(state): State<AppState>,
    Json(payload): Json<ValueU8Request>,
) -> impl IntoResponse {
    with_device(&state, async |device| {
        device.set_treble(payload.value).await
    })
    .await
}

/// POST /api/mute -- mute or unmute.
async fn set_mute(
    State(state): State<AppState>,
    Json(payload): Json<ValueBoolRequest>,
) -> impl IntoResponse {
    with_device(&state, async |device| device.set_mute(payload.value).await).await
}

/// POST /api/input -- set input source (hdmi/bluetooth/aux/optical).
async fn set_input(
    State(state): State<AppState>,
    Json(payload): Json<InputRequest>,
) -> impl IntoResponse {
    let Ok(input) = payload.value.parse::<Input>() else {
        return unknown_name("input", &payload.value);
    };

    with_device(&state, async |device| device.set_input(input).await).await
}

/// POST /api/mode -- set sound mode (movies/music/tv/news).
async fn set_mode(
    State(state): State<AppState>,
    Json(payload): Json<ModeRequest>,
) -> impl IntoResponse {
    let Ok(mode) = payload.value.parse::<SoundMode>() else {
        return unknown_name("mode", &payload.value);
    };

    with_device(&state, async |device| device.set_sound_mode(mode).await).await
}

/// POST /api/power -- power on or standby.
async fn set_power(
    State(state): State<AppState>,
    Json(payload): Json<ValueBoolRequest>,
) -> impl IntoResponse {
    with_device(&state, async |device| device.set_power(payload.value).await).await
}

/// POST /api/quiet-couch -- toggle Quiet Couch Mode.
async fn set_quiet_couch(
    State(state): State<AppState>,
    Json(payload): Json<ValueBoolRequest>,
) -> impl IntoResponse {
    with_device(&state, async |device| {
        device.set_quiet_couch(payload.value).await
    })
    .await
}

/// POST /api/center-volume -- set center channel volume (0-30).
async fn set_center_volume(
    State(state): State<AppState>,
    Json(payload): Json<ValueU8Request>,
) -> impl IntoResponse {
    with_device(&state, async |device| {
        device.set_center_volume(payload.value).await
    })
    .await
}

/// POST /api/rear-volume -- set rear channel volume (0-30).
async fn set_rear_volume(
    State(state): State<AppState>,
    Json(payload): Json<ValueU8Request>,
) -> impl IntoResponse {
    with_device(&state, async |device| {
        device.set_rear_channel_volume(payload.value).await
    })
    .await
}

/// POST /api/balance -- set L/R balance (0-100, 50=center).
async fn set_balance(
    State(state): State<AppState>,
    Json(payload): Json<ValueU8Request>,
) -> impl IntoResponse {
    with_device(&state, async |device| {
        device.set_balance(payload.value).await
    })
    .await
}

/// POST /api/config-shape -- set couch configuration shape.
async fn set_config_shape(
    State(state): State<AppState>,
    Json(payload): Json<ShapeRequest>,
) -> impl IntoResponse {
    let Ok(shape) = payload.value.parse::<ConfigShape>() else {
        return unknown_name("shape", &payload.value);
    };

    with_device(&state, async |device| device.set_config_shape(shape).await).await
}

/// POST /api/play-pause -- send play/pause media command (0=play, 1=pause).
async fn set_play_pause(
    State(state): State<AppState>,
    Json(payload): Json<ValueU8Request>,
) -> impl IntoResponse {
    with_device(&state, async |device| {
        device.set_play_pause(payload.value).await
    })
    .await
}

/// POST /api/skip -- send skip track media command (2=previous, 3=next).
async fn set_skip(
    State(state): State<AppState>,
    Json(payload): Json<ValueU8Request>,
) -> impl IntoResponse {
    with_device(&state, async |device| device.set_skip(payload.value).await).await
}

/// The largest list of actions for one request. A sound profile has 8.
///
/// The limit keeps one request from a long hold of the device session.
const MAX_ACTIONS: usize = 16;

/// The commands for a list of actions, in the order of the list.
///
/// One action that is not valid makes the full list not valid, so the
/// device gets each write of a list or no write.
fn commands_for(actions: &[ActionRequest]) -> anyhow::Result<Vec<Command>> {
    if actions.len() > MAX_ACTIONS {
        anyhow::bail!(
            "Too many actions: {}. The limit is {MAX_ACTIONS}.",
            actions.len()
        );
    }
    actions
        .iter()
        .map(|request| {
            let command = Command::from_action(&request.action, request.value.as_action_value())?;
            // The encoding checks the range of a level.
            command.encode_packet()?;
            Ok(command)
        })
        .collect()
}

/// POST /api/actions -- apply a list of control actions in order.
///
/// The page sends a sound profile as one list, not as one request for each
/// control. The list is checked in full before the first write. The writes
/// use one device session, so no other request comes between them, and they
/// stop at the first write that fails.
async fn apply_actions(
    State(state): State<AppState>,
    Json(payload): Json<ActionsRequest>,
) -> impl IntoResponse {
    let commands = match commands_for(&payload.actions) {
        Ok(commands) => commands,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": format!("{e}") })),
            )
                .into_response();
        }
    };

    with_device(&state, async |device| {
        for command in commands {
            device.send(command).await?;
        }
        Ok(())
    })
    .await
}

// ============================================================================
// Helper
// ============================================================================

/// The 400 reply for a `value` that is not a name of an input, a mode, or a
/// shape.
fn unknown_name(kind: &str, value: &str) -> axum::response::Response {
    (
        StatusCode::BAD_REQUEST,
        Json(serde_json::json!({
            "error": format!("Unknown {kind}: {}", value.to_lowercase())
        })),
    )
        .into_response()
}

/// Run a scan, a connect, or a disconnect sequence to its end, then reply
/// with its result.
///
/// The server drops the future of a handler when its client goes away. A
/// sequence that stops at an await in this way can leave a BLE link with no
/// session, or an adapter scan that stays on. A task has no such stop, so
/// the sequence continues with no client.
async fn run_to_end<F>(sequence: F) -> axum::response::Response
where
    F: Future<Output = axum::response::Response> + Send + 'static,
{
    match tokio::spawn(sequence).await {
        Ok(response) => response,
        // The task of the sequence panicked.
        Err(e) => {
            tracing::error!(error = %e, "A BLE sequence stopped before its end");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "Internal error" })),
            )
                .into_response()
        }
    }
}

fn device_error_status(err: &anyhow::Error) -> StatusCode {
    if err.downcast_ref::<ProtocolError>().is_some() {
        StatusCode::BAD_REQUEST
    } else {
        StatusCode::INTERNAL_SERVER_ERROR
    }
}

/// Take the device session, run an async operation, and return the updated state.
///
/// Returns 400 if no device is connected or validation fails, 500 on BLE
/// operation failure, or 200 with the updated device state JSON on success.
async fn with_device<F>(state: &AppState, op: F) -> axum::response::Response
where
    F: AsyncFnOnce(&mut StealthTechDevice) -> anyhow::Result<()>,
{
    let no_device = || {
        (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "No device connected" })),
        )
            .into_response()
    };

    // With no device, reply at once. A connect can hold the session for the
    // time of a device search.
    if state.view().is_none() {
        return no_device();
    }
    let mut session = state.session().await;
    let Some(device) = session.device() else {
        return no_device();
    };
    match op(device).await {
        Ok(()) => Json(DeviceStateResponse::from_device(device)).into_response(),
        Err(e) => (
            device_error_status(&e),
            Json(serde_json::json!({ "error": format!("{}", e) })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use libstealthtech_core::protocol::characteristics::{CHAR_UPSTREAM, SERVICE_STEALTHTECH};

    /// The answer to the state request, in the order of the response codes
    /// in `docs/protocol-mapping.md`.
    fn state_answer(power_on: bool, sound_mode: Option<SoundMode>) -> Vec<Response> {
        let mut answer = vec![
            Response::Volume(18),
            Response::CenterVolume(15),
            Response::Treble(10),
            Response::Bass(10),
            Response::MuteState(false),
            Response::QuietMode(false),
            Response::Balance(50),
            Response::Layout(0),
            Response::CurrentInput(Input::HdmiArc),
            Response::Power(power_on),
        ];
        answer.extend(sound_mode.map(Response::CurrentSoundMode));
        answer.extend([
            Response::Covering(1),
            Response::ArmType(1),
            Response::SubwooferConnected(true),
            Response::RearVolume(20),
        ]);
        answer
    }

    /// The answer to the version request for `components` firmware components.
    fn version_answer(components: u8) -> Vec<Response> {
        (1..=components)
            .map(|fw_type| Response::FirmwareVersion {
                fw_type,
                major: 1,
                minor: 71,
            })
            .collect()
    }

    fn state_after(answers: &[Vec<Response>]) -> DeviceState {
        let mut state = DeviceState::default();
        for response in answers.iter().flatten() {
            state.apply_response(response);
        }
        state
    }

    #[test]
    fn notification_message_has_the_bytes_the_decoded_text_and_the_device_state() {
        let value = [0xCC, 0x05, 0xAA, 0x01, 0x12];
        let response = Response::decode(CHAR_UPSTREAM, &value);
        let state = state_after(&[vec![
            Response::Power(true),
            response.clone(),
            Response::CurrentInput(Input::Bluetooth),
            Response::Layout(1),
        ]]);
        let state =
            DeviceStateResponse::connected(Some("StealthTech Sound + Charge"), "AA:BB", &state);

        let text = notification_message(CHAR_UPSTREAM, &value, &response, state).unwrap();

        let message: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(
            message,
            serde_json::json!({
                "type": "notification",
                "uuid": "65786365-6c70-6f69-6e74-2e636f6d0001",
                "hex": "cc05aa0112",
                "decoded": "Volume: 18/36",
                "state": {
                    "connected": true,
                    "name": "StealthTech Sound + Charge",
                    "address": "AA:BB",
                    "volume": 18,
                    "bass": null,
                    "treble": null,
                    "center_volume": null,
                    "rear_channel_volume": null,
                    "balance": null,
                    "mute": null,
                    "power": true,
                    "quiet_couch": null,
                    "subwoofer_connected": null,
                    "config_shape": "L-Shape",
                    "input": "Bluetooth",
                    "sound_mode": null,
                    "firmware": null,
                },
            })
        );
    }

    #[tokio::test]
    async fn the_forwarder_sends_the_connect_burst_before_each_later_notification() {
        let (tx, mut rx) = broadcast::channel(8);
        let view = DeviceView {
            name: None,
            address: "AA:BB".to_string(),
            state: Default::default(),
        };
        let volume = |level: u8| ValueNotification {
            uuid: CHAR_UPSTREAM,
            service_uuid: SERVICE_STEALTHTECH,
            value: vec![0xCC, 0x05, 0xAA, 0x01, level],
        };
        let burst = [volume(18), volume(19)]
            .iter()
            .filter_map(|notification| apply_notification(&tx, &view, notification))
            .collect();
        let later = futures::stream::iter([volume(20)]);

        forward_notifications(burst, later, tx, view).await;

        let mut decoded = Vec::new();
        while let Ok(text) = rx.try_recv() {
            let message: serde_json::Value = serde_json::from_str(&text).unwrap();
            decoded.push(message["decoded"].as_str().unwrap().to_string());
        }
        assert_eq!(decoded, ["Volume: 18/36", "Volume: 19/36", "Volume: 20/36"]);
    }

    #[test]
    fn a_list_of_actions_gives_each_command_in_order_or_no_command() {
        let commands = |actions: serde_json::Value| {
            let request: ActionsRequest =
                serde_json::from_value(serde_json::json!({ "actions": actions })).unwrap();
            commands_for(&request.actions).map_err(|e| e.to_string())
        };
        let volume = serde_json::json!({ "action": "volume", "value": 20 });

        assert_eq!(
            commands(serde_json::json!([
                { "action": "input", "value": "aux" },
                { "action": "mode", "value": "music" },
                volume,
                { "action": "mute", "value": true },
            ])),
            Ok(vec![
                Command::SetInput(Input::Aux),
                Command::SetSoundMode(SoundMode::Music),
                Command::SetVolume(20),
                Command::SetMute(true),
            ])
        );
        assert_eq!(
            commands(serde_json::json!([volume, { "action": "warp", "value": 1 }])),
            Err("Unknown action: warp".to_string())
        );
        assert_eq!(
            commands(serde_json::json!([volume, { "action": "bass", "value": 21 }])),
            Err("Value out of range: 21 not in [0, 20]".to_string())
        );
        assert_eq!(
            commands(serde_json::Value::Array(vec![volume; 17])),
            Err("Too many actions: 17. The limit is 16.".to_string())
        );
    }

    #[test]
    fn device_error_status_maps_protocol_validation_errors_to_bad_request() {
        let validation: anyhow::Error = ProtocolError::OutOfRange {
            value: 0,
            min: 2,
            max: 3,
        }
        .into();
        assert_eq!(device_error_status(&validation), StatusCode::BAD_REQUEST);
        assert_eq!(
            device_error_status(&anyhow::anyhow!("BLE disconnected")),
            StatusCode::INTERNAL_SERVER_ERROR
        );
    }

    #[test]
    fn state_and_firmware_burst_predicates_check_their_respective_fields() {
        let movies = Some(SoundMode::Movies);
        assert!(state_burst_complete(&state_after(&[state_answer(
            true, movies
        )])));
        assert!(!state_burst_complete(&state_after(&[])));
        assert!(!state_burst_complete(&state_after(&[state_answer(
            true, None
        )])));
        // After the power report, audio reports of a device in standby are discarded.
        assert!(!state_burst_complete(&state_after(&[state_answer(
            false, movies
        )])));
        // Real units report layout IDs up to 14 (for example 5 for L-Shape),
        // which are outside the 0-3 ConfigShape enum.
        assert!(state_burst_complete(&state_after(&[vec![
            Response::Volume(18),
            Response::Bass(10),
            Response::Treble(10),
            Response::CenterVolume(15),
            Response::RearVolume(15),
            Response::Balance(50),
            Response::MuteState(false),
            Response::Power(true),
            Response::QuietMode(false),
            Response::SubwooferConnected(true),
            Response::Layout(5),
            Response::CurrentInput(Input::HdmiArc),
            Response::CurrentSoundMode(SoundMode::Movies),
        ]])));

        assert!(!firmware_burst_complete(&state_after(&[version_answer(3)])));
        assert!(firmware_burst_complete(&state_after(&[version_answer(4)])));
    }

    #[tokio::test]
    async fn collect_until_stops_at_phase_boundary_and_leaves_later_packets_for_next_phase() {
        let (tx, _rx) = broadcast::channel(32);
        let view = DeviceView {
            name: None,
            address: "AA:BB".to_string(),
            state: Default::default(),
        };
        let fw_packet = |fw_type: u8, major: u8, minor: u8| ValueNotification {
            uuid: CHAR_UPSTREAM,
            service_uuid: SERVICE_STEALTHTECH,
            value: vec![0xCC, 0x06, 0xAA, 0x01, 0x03, fw_type, major, minor],
        };
        let mut stream = futures::stream::iter([
            fw_packet(1, 1, 71),
            fw_packet(2, 1, 68),
            fw_packet(3, 1, 23),
            fw_packet(4, 3, 0),
            ValueNotification {
                uuid: CHAR_UPSTREAM,
                service_uuid: SERVICE_STEALTHTECH,
                value: vec![0xCC, 0x05, 0xAA, 0x01, 20],
            },
        ]);
        let mut burst = Vec::new();
        collect_until(
            &mut stream,
            Duration::from_millis(200),
            &tx,
            &view,
            &mut burst,
            firmware_burst_complete,
        )
        .await;

        assert!(firmware_burst_complete(&view.state.snapshot()));
        // The trailing volume packet stays in the stream after the 4th version completes the phase.
        assert!(view.state.snapshot().volume.is_none());
        assert!(stream.next().await.is_some());
    }
}
