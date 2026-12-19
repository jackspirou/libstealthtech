//! StealthTech device state tracking.
//!
//! Fields map to MCU state variables confirmed by firmware analysis and
//! the homebridge-lovesac-stealthtech protocol implementation.

use serde::{Deserialize, Serialize};

use crate::characteristics::{
    FirmwareComponentVersion, LATEST_BT_VERSION, LATEST_DSP_VERSION, LATEST_EQ_VERSION,
    LATEST_MCU_VERSION,
};
use crate::commands::{ConfigShape, Input, Response, SoundMode};

/// Last known state of the StealthTech system.
///
/// Updated locally when commands are sent and when notifications are received.
/// Fields are `Option` because we may not know the state until we read it
/// from the device (request via `Command::GetState`).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DeviceState {
    // === Audio Controls ===
    /// Current volume level (0-36). MCU: `gSys.VolLevel`.
    pub volume: Option<u8>,
    /// Current input source. MCU: `gSys.Source_State`.
    pub input: Option<Input>,
    /// Current sound preset. MCU: `gSys.SystemMode`.
    pub sound_mode: Option<SoundMode>,
    /// Whether the system is muted. MCU: `gSys.MuteState`.
    pub mute: Option<bool>,

    // === EQ / Balance ===
    /// Bass level (0-20). MCU: `AppDate.BassVal`.
    pub bass: Option<u8>,
    /// Treble level (0-20). MCU: `AppDate.TrebleVal`.
    pub treble: Option<u8>,
    /// Center channel volume offset (0-30). MCU: `AppDate.Center_vol`.
    pub center_volume: Option<u8>,
    /// L/R balance (0-100, 50=center). MCU: `AppDate.BlanceVal`.
    pub balance: Option<u8>,
    /// Rear channel volume (0-30). MCU: `AppDate.RearChannelVol`.
    pub rear_channel_volume: Option<u8>,

    // === Speaker Configuration ===
    /// Whether Quiet Couch Mode is active. MCU: `AppDate.QuiteMode`.
    pub quiet_couch: Option<bool>,
    /// Whether the subwoofer is connected.
    pub subwoofer_connected: Option<bool>,

    // === Tuning ===
    /// Fabric covering type ID (0-5). MCU: `AppDate.CovingVal`.
    pub fabric: Option<u8>,
    /// Raw system layout ID (0-14). MCU: `AppDate.SystemLayoutVal`.
    pub layout: Option<u8>,
    /// Configuration shape for surround calibration (named subset 0-3 of `layout`).
    pub config_shape: Option<ConfigShape>,
    /// Arm type. MCU: `AppDate.ArmType`.
    pub arm_type: Option<u8>,

    // === System ===
    /// Whether the device is powered on. MCU: `gSys.Power_status`.
    /// Note: in the BLE protocol, power is inverted (0=ON, 1=OFF).
    pub power: Option<bool>,
    /// MCU firmware version (fw_type=1).
    pub mcu_version: Option<FirmwareComponentVersion>,
    /// DSP firmware version (fw_type=2).
    pub dsp_version: Option<FirmwareComponentVersion>,
    /// EQ firmware version (fw_type=3).
    pub eq_version: Option<FirmwareComponentVersion>,
    /// Bluetooth chipset (QCC3008) firmware version (fw_type=4).
    pub bt_version: Option<FirmwareComponentVersion>,
    /// Combined firmware version summary across all reported components
    /// (for example `"MCU v1.71 / DSP v1.68 / EQ v1.23 / BT v3.0"`).
    pub firmware_version: Option<String>,
    /// Model number from Device Information Service.
    pub model_number: Option<String>,
    /// Manufacturer name from Device Information Service.
    pub manufacturer: Option<String>,
}

impl DeviceState {
    /// Update a single field from a decoded BLE notification response.
    ///
    /// Call this for each `Response` decoded from the notification stream
    /// to keep the local state in sync with the device.
    pub fn apply_response(&mut self, response: &Response) {
        // When the device is powered off, it emits a burst of stale
        // audio-state notifications. Suppress these so consumers never
        // see phantom values.
        if self.power == Some(false) && response.is_audio_state() {
            return;
        }

        match response {
            Response::Volume(v) => self.volume = Some(*v),
            Response::CenterVolume(v) => self.center_volume = Some(*v),
            Response::Treble(v) => self.treble = Some(*v),
            Response::Bass(v) => self.bass = Some(*v),
            Response::MuteState(v) => self.mute = Some(*v),
            Response::QuietMode(v) => self.quiet_couch = Some(*v),
            Response::Balance(v) => self.balance = Some(*v),
            Response::Layout(v) => {
                self.layout = Some(*v);
                self.config_shape = ConfigShape::from_byte(*v).ok();
            }
            Response::CurrentInput(v) => self.input = Some(*v),
            Response::Power(v) => self.power = Some(*v),
            Response::CurrentSoundMode(v) => self.sound_mode = Some(*v),
            Response::Covering(v) => self.fabric = Some(*v),
            Response::ArmType(v) => self.arm_type = Some(*v),
            Response::SubwooferConnected(v) => self.subwoofer_connected = Some(*v),
            Response::RearVolume(v) => self.rear_channel_volume = Some(*v),
            Response::FirmwareVersion {
                fw_type,
                major,
                minor,
            } => {
                let ver = FirmwareComponentVersion::new(*major, *minor);
                match fw_type {
                    1 => self.mcu_version = Some(ver),
                    2 => self.dsp_version = Some(ver),
                    3 => self.eq_version = Some(ver),
                    4 => self.bt_version = Some(ver),
                    _ => {}
                }
                let mut parts = Vec::with_capacity(4);
                if let Some(v) = self.mcu_version {
                    parts.push(format!("MCU {v}"));
                }
                if let Some(v) = self.dsp_version {
                    parts.push(format!("DSP {v}"));
                }
                if let Some(v) = self.eq_version {
                    parts.push(format!("EQ {v}"));
                }
                if let Some(v) = self.bt_version {
                    parts.push(format!("BT {v}"));
                }
                self.firmware_version = if parts.is_empty() {
                    Some(format!("Unknown {ver}"))
                } else {
                    Some(parts.join(" / "))
                };
            }
            Response::Unknown { .. } => {}
        }
    }

    /// Returns true if any firmware component is older than the latest known version.
    ///
    /// Returns `None` if no firmware version info has been received yet.
    pub fn firmware_update_available(&self) -> Option<bool> {
        // Need at least one component to make a determination
        if self.mcu_version.is_none()
            && self.dsp_version.is_none()
            && self.eq_version.is_none()
            && self.bt_version.is_none()
        {
            return None;
        }

        let outdated = self
            .mcu_version
            .is_some_and(|v| !v.is_at_least(&LATEST_MCU_VERSION))
            || self
                .dsp_version
                .is_some_and(|v| !v.is_at_least(&LATEST_DSP_VERSION))
            || self
                .eq_version
                .is_some_and(|v| !v.is_at_least(&LATEST_EQ_VERSION))
            || self
                .bt_version
                .is_some_and(|v| !v.is_at_least(&LATEST_BT_VERSION));

        Some(outdated)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn apply_response_skips_volume_when_powered_off() {
        let mut state = DeviceState {
            volume: Some(20),
            power: Some(false),
            ..Default::default()
        };
        state.apply_response(&Response::Volume(0));
        assert_eq!(state.volume, Some(20)); // unchanged
    }

    #[test]
    fn apply_response_always_applies_power() {
        let mut state = DeviceState {
            power: Some(false),
            ..Default::default()
        };
        state.apply_response(&Response::Power(true));
        assert_eq!(state.power, Some(true));
    }

    #[test]
    fn apply_response_applies_volume_when_powered_on() {
        let mut state = DeviceState {
            power: Some(true),
            ..Default::default()
        };
        state.apply_response(&Response::Volume(25));
        assert_eq!(state.volume, Some(25));
    }

    #[test]
    fn apply_response_applies_subwoofer_when_powered_off() {
        let mut state = DeviceState {
            power: Some(false),
            ..Default::default()
        };
        state.apply_response(&Response::SubwooferConnected(true));
        assert_eq!(state.subwoofer_connected, Some(true));
    }

    #[test]
    fn apply_response_stores_raw_layout_beyond_named_shapes() {
        let mut state = DeviceState::default();
        state.apply_response(&Response::Layout(5));
        assert_eq!(state.layout, Some(5));
        assert_eq!(state.config_shape, None);

        state.apply_response(&Response::Layout(2));
        assert_eq!(state.layout, Some(2));
        assert_eq!(state.config_shape, Some(ConfigShape::UShape));
    }

    #[test]
    fn apply_response_combines_all_four_firmware_versions_and_checks_bt_updates() {
        let mut state = DeviceState::default();
        state.apply_response(&Response::FirmwareVersion {
            fw_type: 1,
            major: 1,
            minor: 71,
        });
        assert_eq!(state.firmware_version.as_deref(), Some("MCU v1.71"));

        state.apply_response(&Response::FirmwareVersion {
            fw_type: 2,
            major: 1,
            minor: 68,
        });
        state.apply_response(&Response::FirmwareVersion {
            fw_type: 3,
            major: 1,
            minor: 23,
        });
        state.apply_response(&Response::FirmwareVersion {
            fw_type: 4,
            major: 3,
            minor: 0,
        });
        assert_eq!(
            state.firmware_version.as_deref(),
            Some("MCU v1.71 / DSP v1.68 / EQ v1.23 / BT v3.0")
        );
        assert_eq!(state.firmware_update_available(), Some(false));

        // Older BT firmware v2.8 triggers update available
        state.apply_response(&Response::FirmwareVersion {
            fw_type: 4,
            major: 2,
            minor: 8,
        });
        assert_eq!(state.firmware_update_available(), Some(true));
    }
}
