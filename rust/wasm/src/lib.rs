//! WebAssembly bindings for the StealthTech BLE protocol.
//!
//! This crate gives the web page the protocol of [`libstealthtech_protocol`]
//! through `wasm-bindgen`. Each value that crosses the boundary has a type,
//! so the page builds no JSON and parses none:
//!
//! - The limit of each level
//! - The UUIDs of the service and of the notification characteristic
//! - Command encoding: an action and a value in, the target characteristic
//!   and the bytes out
//! - Device state through [`WasmDeviceState`]: notification bytes in, typed
//!   getters out

use wasm_bindgen::prelude::*;

use libstealthtech_protocol::characteristics::{
    CHAR_UPSTREAM, FirmwareComponentVersion, LATEST_BT_VERSION, LATEST_DSP_VERSION,
    LATEST_EQ_VERSION, LATEST_MCU_VERSION, MAX_BALANCE, MAX_BASS, MAX_CENTER_VOLUME,
    MAX_REAR_VOLUME, MAX_TREBLE, MAX_VOLUME, SERVICE_STEALTHTECH,
};
use libstealthtech_protocol::{
    ActionValue, Command, DeviceState, Input, Packet, ProtocolError, Response, SoundMode,
};

// ============================================================================
// Protocol constants
// ============================================================================

/// Maximum volume level (0-36).
#[wasm_bindgen]
pub fn max_volume() -> u8 {
    MAX_VOLUME
}

/// Maximum bass level (0-20).
#[wasm_bindgen]
pub fn max_bass() -> u8 {
    MAX_BASS
}

/// Maximum treble level (0-20).
#[wasm_bindgen]
pub fn max_treble() -> u8 {
    MAX_TREBLE
}

/// Maximum center channel volume (0-30).
#[wasm_bindgen]
pub fn max_center_volume() -> u8 {
    MAX_CENTER_VOLUME
}

/// Maximum rear channel volume (0-30).
#[wasm_bindgen]
pub fn max_rear_volume() -> u8 {
    MAX_REAR_VOLUME
}

/// Maximum balance value (0-100, 50=center).
#[wasm_bindgen]
pub fn max_balance() -> u8 {
    MAX_BALANCE
}

// ============================================================================
// Characteristic UUID exports
// ============================================================================

/// Get the StealthTech service UUID as a string.
#[wasm_bindgen]
pub fn service_uuid() -> String {
    SERVICE_STEALTHTECH.to_string()
}

/// Get the UpStream (notification) characteristic UUID as a string.
#[wasm_bindgen]
pub fn upstream_char_uuid() -> String {
    CHAR_UPSTREAM.to_string()
}

// ============================================================================
// Command encoding
// ============================================================================

/// One encoded command: the characteristic that takes the write, and the
/// bytes to write.
#[wasm_bindgen]
pub struct EncodedCommand {
    characteristic: uuid::Uuid,
    packet: Packet,
}

#[wasm_bindgen]
impl EncodedCommand {
    /// The UUID of the characteristic that takes the write.
    #[wasm_bindgen(getter)]
    pub fn characteristic(&self) -> String {
        self.characteristic.to_string()
    }

    /// The bytes to write.
    #[wasm_bindgen(getter)]
    pub fn data(&self) -> Vec<u8> {
        self.packet.to_vec()
    }
}

impl EncodedCommand {
    fn of(command: &Command) -> Result<Self, ProtocolError> {
        let (characteristic, packet) = command.encode_packet()?;
        Ok(Self {
            characteristic,
            packet,
        })
    }
}

/// Encode the command of a control action of the page.
///
/// `action` is a name from [`Command::from_action`], for example `volume`
/// or `input`. `value` is a number for a level, a boolean for a switch, or
/// a string for a name.
#[wasm_bindgen]
pub fn encode_command(action: &str, value: JsValue) -> Result<EncodedCommand, JsError> {
    let name;
    let value = if let Some(on) = value.as_bool() {
        ActionValue::Switch(on)
    } else if let Some(number) = value.as_f64() {
        ActionValue::Level(level(action, number)?)
    } else if let Some(text) = value.as_string() {
        name = text;
        ActionValue::Name(&name)
    } else {
        return Err(ProtocolError::WrongValueType(action.to_string()).into());
    };
    Ok(encode_action(action, value)?)
}

/// Encode the request for the full state of the device.
///
/// The answer arrives as notifications.
#[wasm_bindgen]
pub fn encode_state_request() -> Result<EncodedCommand, JsError> {
    Ok(EncodedCommand::of(&Command::GetState)?)
}

/// Encode the request for the firmware versions of the device.
///
/// The answer arrives as notifications.
#[wasm_bindgen]
pub fn encode_firmware_version_request() -> Result<EncodedCommand, JsError> {
    Ok(EncodedCommand::of(&Command::GetFirmwareVersion)?)
}

/// Encode the command of a control action.
fn encode_action(action: &str, value: ActionValue<'_>) -> Result<EncodedCommand, ProtocolError> {
    EncodedCommand::of(&Command::from_action(action, value)?)
}

/// The level that a JavaScript number gives for `action`.
///
/// A level is a whole number from 0 to 255. The encoding checks the range
/// of each control.
fn level(action: &str, number: f64) -> Result<u8, ProtocolError> {
    if number.fract() != 0.0 {
        return Err(ProtocolError::WrongValueType(action.to_string()));
    }
    if !(0.0..=255.0).contains(&number) {
        return Err(ProtocolError::OutOfRange {
            value: number as i32,
            min: 0,
            max: 255,
        });
    }
    Ok(number as u8)
}

// ============================================================================
// Firmware components
// ============================================================================

/// The latest known version of a firmware component, for example `v1.71`.
///
/// `component` is the protocol code of the component: 1 is MCU, 2 is DSP,
/// 3 is EQ, and 4 is BT (QCC3008).
#[wasm_bindgen]
pub fn firmware_latest(component: u8) -> Option<String> {
    latest_version(component).map(|version| version.to_string())
}

fn latest_version(component: u8) -> Option<FirmwareComponentVersion> {
    match component {
        1 => Some(LATEST_MCU_VERSION),
        2 => Some(LATEST_DSP_VERSION),
        3 => Some(LATEST_EQ_VERSION),
        4 => Some(LATEST_BT_VERSION),
        _ => None,
    }
}

// ============================================================================
// DeviceState wrapper
// ============================================================================

/// Tracked device state, updated from the notifications of the device.
///
/// Create a new instance, then call `apply_notification()` with the bytes of
/// each notification to keep it in sync with the physical device.
#[wasm_bindgen]
pub struct WasmDeviceState {
    inner: DeviceState,
}

impl Default for WasmDeviceState {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen]
impl WasmDeviceState {
    /// Create a new empty device state.
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            inner: DeviceState::default(),
        }
    }

    /// Update the state from the bytes of one notification of the UpStream
    /// characteristic.
    ///
    /// Returns the text of the notification for the log, for example
    /// `Volume: 18/36`. This is the text that the server sends for the same
    /// notification.
    pub fn apply_notification(&mut self, data: &[u8]) -> String {
        let response = Response::decode(CHAR_UPSTREAM, data);
        self.inner.apply_response(&response);
        response.to_string()
    }

    /// Get the current volume level, if known.
    pub fn volume(&self) -> Option<u8> {
        self.inner.volume
    }

    /// Get the current bass level, if known.
    pub fn bass(&self) -> Option<u8> {
        self.inner.bass
    }

    /// Get the current treble level, if known.
    pub fn treble(&self) -> Option<u8> {
        self.inner.treble
    }

    /// Get the current center channel volume, if known.
    pub fn center_volume(&self) -> Option<u8> {
        self.inner.center_volume
    }

    /// Get the current rear channel volume, if known.
    pub fn rear_channel_volume(&self) -> Option<u8> {
        self.inner.rear_channel_volume
    }

    /// Get the current balance value, if known.
    pub fn balance(&self) -> Option<u8> {
        self.inner.balance
    }

    /// Get whether the device is muted, if known.
    pub fn mute(&self) -> Option<bool> {
        self.inner.mute
    }

    /// Get whether the device is powered on, if known.
    pub fn power(&self) -> Option<bool> {
        self.inner.power
    }

    /// Get whether quiet couch mode is active, if known.
    pub fn quiet_couch(&self) -> Option<bool> {
        self.inner.quiet_couch
    }

    /// Get whether the subwoofer is connected, if known.
    pub fn subwoofer_connected(&self) -> Option<bool> {
        self.inner.subwoofer_connected
    }

    /// Get the fabric covering type ID, if known.
    pub fn fabric(&self) -> Option<u8> {
        self.inner.fabric
    }

    /// Get the arm type ID, if known.
    pub fn arm_type(&self) -> Option<u8> {
        self.inner.arm_type
    }

    /// Get the raw system layout ID (0-14), if known.
    pub fn layout(&self) -> Option<u8> {
        self.inner.layout
    }

    /// Get the current couch configuration shape as a display string, if known.
    pub fn config_shape(&self) -> Option<String> {
        self.inner.config_shape.map(|s| format!("{s}"))
    }

    /// Get the current input source as a string, if known.
    pub fn input(&self) -> Option<String> {
        self.inner.input.map(|i| match i {
            Input::HdmiArc => "HdmiArc".to_string(),
            Input::Bluetooth => "Bluetooth".to_string(),
            Input::Aux => "Aux".to_string(),
            Input::Optical => "Optical".to_string(),
        })
    }

    /// Get the current sound mode as a string, if known.
    pub fn sound_mode(&self) -> Option<String> {
        self.inner.sound_mode.map(|m| match m {
            SoundMode::Movies => "Movies".to_string(),
            SoundMode::Music => "Music".to_string(),
            SoundMode::Tv => "Tv".to_string(),
            SoundMode::News => "News".to_string(),
        })
    }

    /// Get the firmware version string, if known.
    pub fn firmware_version(&self) -> Option<String> {
        self.inner.firmware_version.clone()
    }

    /// Get the version that the device reported for a firmware component,
    /// for example `v1.71`.
    ///
    /// `component` is the protocol code of the component: 1 is MCU, 2 is DSP,
    /// 3 is EQ, and 4 is BT (QCC3008).
    pub fn firmware_current(&self, component: u8) -> Option<String> {
        self.component_version(component)
            .map(|version| version.to_string())
    }

    /// Get whether a firmware component is at its latest known version, if
    /// the device reported its version.
    pub fn firmware_up_to_date(&self, component: u8) -> Option<bool> {
        let current = self.component_version(component)?;
        Some(current.is_at_least(&latest_version(component)?))
    }

    /// Get whether a firmware component is older than its latest known
    /// version. This is `None` until the device reports a version.
    pub fn firmware_update_available(&self) -> Option<bool> {
        self.inner.firmware_update_available()
    }
}

impl WasmDeviceState {
    fn component_version(&self, component: u8) -> Option<FirmwareComponentVersion> {
        match component {
            1 => self.inner.mcu_version,
            2 => self.inner.dsp_version,
            3 => self.inner.eq_version,
            4 => self.inner.bt_version,
            _ => None,
        }
    }
}

// ============================================================================
// Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use ActionValue::{Level, Name, Switch};

    /// The bytes of one status notification: `CC 05 AA 00 <code> <value>`,
    /// with the response codes of `docs/protocol-mapping.md`.
    fn status(code: u8, value: u8) -> [u8; 6] {
        [0xCC, 0x05, 0xAA, 0x00, code, value]
    }

    // --- Constant exports ---

    #[test]
    fn constants_match_protocol() {
        assert_eq!(max_volume(), 36);
        assert_eq!(max_bass(), 20);
        assert_eq!(max_treble(), 20);
        assert_eq!(max_center_volume(), 30);
        assert_eq!(max_rear_volume(), 30);
        assert_eq!(max_balance(), 100);
    }

    // --- UUID exports ---

    #[test]
    fn service_uuid_is_valid() {
        let uuid_str = service_uuid();
        assert!(uuid::Uuid::parse_str(&uuid_str).is_ok());
        assert!(uuid_str.contains("65786365"));
    }

    #[test]
    fn upstream_uuid_is_valid() {
        let uuid_str = upstream_char_uuid();
        assert!(uuid::Uuid::parse_str(&uuid_str).is_ok());
    }

    // --- Command encoding ---

    #[test]
    fn encode_set_volume_command() {
        let command = encode_action("volume", Level(18)).unwrap();
        assert_eq!(
            command.characteristic(),
            "65786365-6c70-6f69-6e74-2e636f6d0003"
        );
        let data = command.data();
        assert_eq!(data[0], 0xAA);
        assert_eq!(data[4], 18);
    }

    #[test]
    fn encode_set_input_command() {
        let data = encode_action("input", Name("hdmi")).unwrap().data();
        assert_eq!(data[0], 0xAA);
        assert_eq!(data[1], 0x07); // Source cmd_id
        assert_eq!(data[2], 0); // HdmiArc = 0
    }

    #[test]
    fn encode_set_sound_mode_command() {
        let data = encode_action("mode", Name("movies")).unwrap().data();
        assert_eq!(data[0], 0xAA);
        assert_eq!(data[2], 7); // Movies write byte = 7
    }

    #[test]
    fn encode_get_state_command() {
        let data = encode_state_request().ok().unwrap().data();
        assert_eq!(data[0], 0xAA);
        assert_eq!(data[1], 0x01);
        assert_eq!(data[2], 0x01);
        assert_eq!(data[3], 0x00);
    }

    #[test]
    fn encode_get_firmware_version_command() {
        let data = encode_firmware_version_request().ok().unwrap().data();
        assert_eq!(data[0], 0xAA);
        assert_eq!(data[1], 0x01);
        assert_eq!(data[2], 0x01);
        assert_eq!(data[3], 0x01);
    }

    #[test]
    fn encode_set_mute_command() {
        let data = encode_action("mute", Switch(true)).unwrap().data();
        assert_eq!(data[4], 1);
    }

    #[test]
    fn encode_set_power_command() {
        let data = encode_action("power", Switch(false)).unwrap().data();
        assert_eq!(data[4], 0);
    }

    #[test]
    fn encode_set_config_shape_command() {
        let data = encode_action("config-shape", Name("ushape"))
            .unwrap()
            .data();
        assert_eq!(data[2], 2); // UShape = 2
    }

    #[test]
    fn encode_media_commands_and_reject_invalid_values() {
        assert_eq!(
            encode_action("play-pause", Level(0)).unwrap().data(),
            [0xAA, 0x05, 0x00, 0x01, 0]
        );
        assert_eq!(
            encode_action("play-pause", Level(1)).unwrap().data(),
            [0xAA, 0x05, 0x00, 0x01, 1]
        );
        assert_eq!(
            encode_action("skip", Level(2)).unwrap().data(),
            [0xAA, 0x05, 0x01, 0x01, 2]
        );
        assert_eq!(
            encode_action("skip", Level(3)).unwrap().data(),
            [0xAA, 0x05, 0x01, 0x01, 3]
        );
        assert!(encode_action("skip", Level(0)).is_err());
        assert!(encode_action("skip", Level(1)).is_err());
        assert!(encode_action("mode", Name("manual")).is_err());
    }

    #[test]
    fn encode_unknown_command_returns_error() {
        let error = encode_action("warp", Level(1)).err().unwrap();
        assert_eq!(error.to_string(), "Unknown action: warp");
    }

    #[test]
    fn encode_volume_out_of_range_returns_error() {
        let error = encode_action("volume", Level(255)).err().unwrap();
        assert_eq!(error.to_string(), "Value out of range: 255 not in [0, 36]");
    }

    #[test]
    fn encode_wrong_value_type_returns_error() {
        let error = encode_action("volume", Name("loud")).err().unwrap();
        assert_eq!(
            error.to_string(),
            "The value of action volume has the wrong type"
        );
    }

    #[test]
    fn a_level_is_a_whole_number_from_0_to_255() {
        assert_eq!(level("volume", 18.0).unwrap(), 18);
        assert_eq!(level("volume", 255.0).unwrap(), 255);
        assert_eq!(
            level("volume", 300.0).unwrap_err().to_string(),
            "Value out of range: 300 not in [0, 255]"
        );
        assert_eq!(
            level("volume", -1.0).unwrap_err().to_string(),
            "Value out of range: -1 not in [0, 255]"
        );
        assert_eq!(
            level("volume", 1.5).unwrap_err().to_string(),
            "The value of action volume has the wrong type"
        );
        assert_eq!(
            level("volume", f64::NAN).unwrap_err().to_string(),
            "The value of action volume has the wrong type"
        );
    }

    // --- Notifications ---

    #[test]
    fn decode_volume_response() {
        let mut state = WasmDeviceState::new();
        let data: Vec<u8> = vec![0xCC, 0x05, 0xAA, 0x00, 0x01, 18];
        let text = state.apply_notification(&data);
        assert_eq!(state.volume(), Some(18));
        assert_eq!(text, "Volume: 18/36");
    }

    #[test]
    fn decode_input_response() {
        let mut state = WasmDeviceState::new();
        let data: Vec<u8> = vec![0xCC, 0x05, 0xAA, 0x00, 0x09, 0]; // Source=HdmiArc
        state.apply_notification(&data);
        assert_eq!(state.input(), Some("HdmiArc".to_string()));
    }

    #[test]
    fn decode_power_response() {
        let mut state = WasmDeviceState::new();
        // Power: 0 = ON (inverted)
        let data: Vec<u8> = vec![0xCC, 0x05, 0xAA, 0x00, 0x0A, 0];
        state.apply_notification(&data);
        assert_eq!(state.power(), Some(true));
    }

    #[test]
    fn decode_firmware_version_response() {
        let mut state = WasmDeviceState::new();
        let data: Vec<u8> = vec![0xCC, 0x06, 0xAA, 0x01, 0x03, 0x01, 0x01, 0x47];
        let text = state.apply_notification(&data);
        assert_eq!(state.firmware_version(), Some("MCU v1.71".to_string()));
        assert_eq!(state.firmware_current(1), Some("v1.71".to_string()));
        assert_eq!(text, "Firmware MCU: v1.71");
    }

    #[test]
    fn decode_unknown_response() {
        let mut state = WasmDeviceState::new();
        let data: Vec<u8> = vec![0xCC, 0x05, 0xAA];
        let text = state.apply_notification(&data);
        assert_eq!(
            text,
            "Unknown [65786365-6c70-6f69-6e74-2e636f6d0001]: cc05aa"
        );
        // No fields should be set
        assert_eq!(state.volume(), None);
    }

    // --- WasmDeviceState ---

    #[test]
    fn device_state_new_is_empty() {
        let state = WasmDeviceState::new();
        assert_eq!(state.volume(), None);
        assert_eq!(state.bass(), None);
        assert_eq!(state.treble(), None);
        assert_eq!(state.mute(), None);
        assert_eq!(state.power(), None);
        assert_eq!(state.input(), None);
        assert_eq!(state.sound_mode(), None);
        assert_eq!(state.firmware_update_available(), None);
    }

    #[test]
    fn device_state_apply_multiple_responses() {
        let mut state = WasmDeviceState::new();
        state.apply_notification(&status(0x01, 18)); // Volume
        state.apply_notification(&status(0x04, 10)); // Bass
        state.apply_notification(&status(0x0A, 0)); // Power: 0 = ON
        state.apply_notification(&status(0x09, 1)); // Source: 1 = Bluetooth
        state.apply_notification(&status(0x0B, 0)); // Preset: 0 = Movies

        assert_eq!(state.volume(), Some(18));
        assert_eq!(state.bass(), Some(10));
        assert_eq!(state.power(), Some(true));
        assert_eq!(state.input(), Some("Bluetooth".to_string()));
        assert_eq!(state.sound_mode(), Some("Movies".to_string()));
    }

    #[test]
    fn device_state_apply_mute_and_quiet() {
        let mut state = WasmDeviceState::new();
        state.apply_notification(&status(0x05, 1)); // Mute on
        state.apply_notification(&status(0x06, 0)); // Quiet mode off

        assert_eq!(state.mute(), Some(true));
        assert_eq!(state.quiet_couch(), Some(false));
    }

    #[test]
    fn device_state_apply_subwoofer() {
        let mut state = WasmDeviceState::new();
        state.apply_notification(&status(0x0E, 1));
        assert_eq!(state.subwoofer_connected(), Some(true));
    }

    #[test]
    fn device_state_apply_rear_volume() {
        let mut state = WasmDeviceState::new();
        state.apply_notification(&status(0x0F, 20));
        assert_eq!(state.rear_channel_volume(), Some(20));
    }

    #[test]
    fn device_state_apply_covering_and_arm() {
        let mut state = WasmDeviceState::new();
        state.apply_notification(&status(0x0C, 3));
        state.apply_notification(&status(0x0D, 1));
        assert_eq!(state.fabric(), Some(3));
        assert_eq!(state.arm_type(), Some(1));
    }

    #[test]
    fn device_state_apply_layout() {
        let mut state = WasmDeviceState::new();
        state.apply_notification(&status(0x08, 2));
        assert_eq!(state.layout(), Some(2));
        assert_eq!(state.config_shape(), Some("U-Shape".to_string()));

        state.apply_notification(&status(0x08, 5));
        assert_eq!(state.layout(), Some(5));
        assert_eq!(state.config_shape(), None);
    }

    #[test]
    fn firmware_status_compares_each_component_with_its_latest_version() {
        let mut state = WasmDeviceState::new();
        // MCU v1.70, which is older than the latest known v1.71.
        state.apply_notification(&[0xCC, 0x06, 0xAA, 0x01, 0x03, 0x01, 0x01, 70]);
        // DSP v1.68, which is the latest known version.
        state.apply_notification(&[0xCC, 0x06, 0xAA, 0x01, 0x03, 0x02, 0x01, 68]);
        // BT v3.0, which is the latest known QCC3008 version.
        let bt_text = state.apply_notification(&[0xCC, 0x06, 0xAA, 0x01, 0x03, 0x04, 0x03, 0x00]);
        assert_eq!(bt_text, "Firmware BT: v3.0");

        assert_eq!(state.firmware_current(1), Some("v1.70".to_string()));
        assert_eq!(state.firmware_up_to_date(1), Some(false));
        assert_eq!(state.firmware_current(2), Some("v1.68".to_string()));
        assert_eq!(state.firmware_up_to_date(2), Some(true));
        // The device did not report the EQ version.
        assert_eq!(state.firmware_current(3), None);
        assert_eq!(state.firmware_up_to_date(3), None);
        assert_eq!(state.firmware_current(4), Some("v3.0".to_string()));
        assert_eq!(state.firmware_up_to_date(4), Some(true));
        assert_eq!(state.firmware_update_available(), Some(true));

        assert_eq!(firmware_latest(1), Some("v1.71".to_string()));
        assert_eq!(firmware_latest(2), Some("v1.68".to_string()));
        assert_eq!(firmware_latest(3), Some("v1.23".to_string()));
        assert_eq!(firmware_latest(4), Some("v3.0".to_string()));
        assert_eq!(firmware_latest(5), None);
    }

    // --- Integration: encode, then a notification ---

    #[test]
    fn roundtrip_encode_decode_state_update() {
        // Encode a SetVolume command
        let command = encode_action("volume", Level(20)).unwrap();
        assert_eq!(command.data(), [0xAA, 0x03, 0x02, 0x01, 20]);

        // Simulate receiving a volume notification
        let notification_data: Vec<u8> = vec![0xCC, 0x05, 0xAA, 0x00, 0x01, 20];

        // Apply to state
        let mut state = WasmDeviceState::new();
        state.apply_notification(&notification_data);
        assert_eq!(state.volume(), Some(20));
    }
}
