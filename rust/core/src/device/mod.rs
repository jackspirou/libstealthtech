use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use btleplug::api::{CharPropFlags, Characteristic, WriteType};
use tracing::{info, warn};

use crate::ble::connection::{Connection, ConnectionConfig};
use crate::ble::scanner::DiscoveredDevice;
use libstealthtech_protocol::DeviceState;
use libstealthtech_protocol::characteristics::CHAR_UPSTREAM;
use libstealthtech_protocol::commands::*;

/// The last known state of one device, shared by its writers and readers.
///
/// A [`StealthTechDevice`] writes to it after each command. A task that
/// reads the notification stream writes to the same state with
/// [`SharedDeviceState::apply_response`]. A reader takes a
/// [`SharedDeviceState::snapshot`]. No caller waits for a BLE operation.
#[derive(Debug, Clone, Default)]
pub struct SharedDeviceState(Arc<Mutex<DeviceState>>);

impl SharedDeviceState {
    /// A copy of the state at this time.
    pub fn snapshot(&self) -> DeviceState {
        self.lock().clone()
    }

    /// Update the state from one decoded notification.
    pub fn apply_response(&self, response: &Response) {
        self.lock().apply_response(response);
    }

    fn update(&self, change: impl FnOnce(&mut DeviceState)) {
        change(&mut self.lock());
    }

    fn lock(&self) -> MutexGuard<'_, DeviceState> {
        // Each writer sets full fields, so the state is valid after a panic.
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// High-level interface to a StealthTech Sound + Charge system.
///
/// This is the primary API for controlling a StealthTech center channel.
/// It wraps the BLE connection and protocol layers into a clean, ergonomic interface.
///
/// # Example
///
/// ```rust,no_run
/// use libstealthtech_core::{Scanner, StealthTechDevice, Input, SoundMode};
///
/// # async fn example() -> anyhow::Result<()> {
/// let scanner = Scanner::new().await?;
/// let devices = scanner.scan(std::time::Duration::from_secs(5)).await?;
///
/// let mut device = StealthTechDevice::connect(devices[0].clone()).await?;
///
/// // Control the system
/// device.set_volume(18).await?;       // 0-36 scale
/// device.set_input(Input::HdmiArc).await?;
/// device.set_sound_mode(SoundMode::Movies).await?;
/// device.set_bass(10).await?;         // 0-20 scale
/// # Ok(())
/// # }
/// ```
pub struct StealthTechDevice {
    connection: Connection,
    device_name: Option<String>,
    device_address: String,
    state: SharedDeviceState,
}

impl StealthTechDevice {
    /// Connect to a discovered StealthTech device with default configuration.
    pub async fn connect(device: DiscoveredDevice) -> anyhow::Result<Self> {
        Self::connect_with_config(device, ConnectionConfig::default()).await
    }

    /// Connect with custom connection configuration.
    pub async fn connect_with_config(
        device: DiscoveredDevice,
        config: ConnectionConfig,
    ) -> anyhow::Result<Self> {
        let mut connection = Connection::new(device.peripheral, config);
        connection.connect().await?;

        Ok(Self {
            connection,
            device_name: device.name,
            device_address: device.address,
            state: SharedDeviceState::default(),
        })
    }

    /// Get the device name.
    pub fn name(&self) -> Option<&str> {
        self.device_name.as_deref()
    }

    /// Get the device BLE address.
    pub fn address(&self) -> &str {
        &self.device_address
    }

    /// Get the current connection state.
    pub fn connection_state(
        &self,
    ) -> tokio::sync::watch::Receiver<crate::ble::connection::ConnectionState> {
        self.connection.state()
    }

    /// Whether the BLE link to the device is up.
    pub async fn is_connected(&self) -> bool {
        self.connection.is_connected().await
    }

    /// Get a snapshot of the last known device state.
    pub fn state(&self) -> DeviceState {
        self.state.snapshot()
    }

    /// Get the state that this device writes to.
    ///
    /// Apply each notification to it to keep it current. A holder can read
    /// it while a command of this device is in progress.
    pub fn shared_state(&self) -> SharedDeviceState {
        self.state.clone()
    }

    /// Discover and dump the full GATT profile (for reverse engineering).
    pub async fn discover_gatt(&mut self) -> anyhow::Result<crate::ble::gatt::GattProfile> {
        crate::ble::gatt::discover_gatt_profile(
            &mut self.connection,
            self.device_name.clone(),
            self.device_address.clone(),
        )
        .await
    }

    // ========================================================================
    // Audio Controls (EqControl characteristic)
    // ========================================================================

    /// Set the master volume (0-36).
    pub async fn set_volume(&mut self, volume: u8) -> anyhow::Result<()> {
        self.send(Command::SetVolume(volume)).await
    }

    /// Mute or unmute the system.
    pub async fn set_mute(&mut self, muted: bool) -> anyhow::Result<()> {
        self.send(Command::SetMute(muted)).await
    }

    /// Set the audio input source.
    pub async fn set_input(&mut self, input: Input) -> anyhow::Result<()> {
        self.send(Command::SetInput(input)).await
    }

    /// Set the sound preset/mode.
    pub async fn set_sound_mode(&mut self, mode: SoundMode) -> anyhow::Result<()> {
        self.send(Command::SetSoundMode(mode)).await
    }

    // ========================================================================
    // EQ / Balance
    // ========================================================================

    /// Set bass level (0-20).
    pub async fn set_bass(&mut self, level: u8) -> anyhow::Result<()> {
        self.send(Command::SetBass(level)).await
    }

    /// Set treble level (0-20).
    pub async fn set_treble(&mut self, level: u8) -> anyhow::Result<()> {
        self.send(Command::SetTreble(level)).await
    }

    /// Set center channel volume offset (0-30).
    pub async fn set_center_volume(&mut self, level: u8) -> anyhow::Result<()> {
        self.send(Command::SetCenterVolume(level)).await
    }

    /// Set L/R speaker balance (0-100, 50=center).
    pub async fn set_balance(&mut self, balance: u8) -> anyhow::Result<()> {
        self.send(Command::SetBalance(balance)).await
    }

    /// Set rear channel volume (0-30).
    pub async fn set_rear_channel_volume(&mut self, level: u8) -> anyhow::Result<()> {
        self.send(Command::SetRearChannelVolume(level)).await
    }

    // ========================================================================
    // Speaker Configuration
    // ========================================================================

    /// Toggle Quiet Couch Mode.
    pub async fn set_quiet_couch(&mut self, enabled: bool) -> anyhow::Result<()> {
        self.send(Command::SetQuietCouch(enabled)).await
    }

    // ========================================================================
    // Tuning
    // ========================================================================

    /// Set the fabric covering type for acoustic tuning (byte ID).
    pub async fn set_fabric(&mut self, fabric_id: u8) -> anyhow::Result<()> {
        self.send(Command::SetFabric(fabric_id)).await
    }

    /// Set the Sactionals configuration shape for surround calibration.
    pub async fn set_config_shape(&mut self, shape: ConfigShape) -> anyhow::Result<()> {
        self.send(Command::SetConfigShape(shape)).await
    }

    /// Set the arm type.
    pub async fn set_arm_type(&mut self, arm_type: u8) -> anyhow::Result<()> {
        self.send(Command::SetArmType(arm_type)).await
    }

    // ========================================================================
    // System
    // ========================================================================

    /// Power on or enter standby.
    pub async fn set_power(&mut self, on: bool) -> anyhow::Result<()> {
        self.send(Command::SetPower(on)).await
    }

    /// Send a play/pause command via Bluetooth media control.
    pub async fn set_play_pause(&mut self, value: u8) -> anyhow::Result<()> {
        self.send(Command::SetPlayPause(value)).await
    }

    /// Send a skip track command via Bluetooth media control (0=forward, 1=back).
    pub async fn set_skip(&mut self, value: u8) -> anyhow::Result<()> {
        self.send(Command::SetSkip(value)).await
    }

    /// Request a full device state refresh (responses arrive via notifications).
    pub async fn request_state(&mut self) -> anyhow::Result<()> {
        self.send(Command::GetState).await
    }

    /// Request firmware version info (response arrives via notification).
    pub async fn request_firmware_version(&mut self) -> anyhow::Result<()> {
        self.send(Command::GetFirmwareVersion).await
    }

    /// Disconnect from the device.
    pub async fn disconnect(&mut self) -> anyhow::Result<()> {
        self.connection.disconnect().await
    }

    /// Subscribe to the UpStream characteristic and return the notification stream.
    ///
    /// The device sends each status and version notification on UpStream, so
    /// a control session needs no other subscription. Unlike
    /// `monitor_notifications()`, this returns the stream for external
    /// consumption (e.g., by the web server's WebSocket handler).
    pub async fn start_notifications(
        &mut self,
    ) -> anyhow::Result<
        std::pin::Pin<Box<dyn futures::Stream<Item = btleplug::api::ValueNotification> + Send>>,
    > {
        self.subscribe(|c| c.uuid == CHAR_UPSTREAM).await;
        self.connection.notifications().await
    }

    /// Subscribe to all notifiable characteristics and log traffic.
    ///
    /// This logs all incoming notifications, decoding them into typed
    /// responses where possible.
    pub async fn monitor_notifications(&mut self) -> anyhow::Result<()> {
        use futures::StreamExt;

        self.subscribe(|_| true).await;

        let mut stream = self.connection.notifications().await?;

        info!("Monitoring notifications. Use the official app or remote to generate traffic...");

        while let Some(notification) = stream.next().await {
            let response = Response::decode(notification.uuid, &notification.value);

            match response {
                Response::Unknown {
                    characteristic_uuid,
                    data,
                } => {
                    println!(
                        "[NOTIFY] UUID: {} | Len: {} | Hex: {}",
                        characteristic_uuid,
                        data.len(),
                        hex::encode(&data),
                    );
                }
                other => {
                    println!("[NOTIFY] {}", other);
                }
            }
        }

        Ok(())
    }

    /// Subscribe to each characteristic that can notify or indicate and that
    /// `wanted` accepts.
    ///
    /// A subscription that fails is a warning, and the others continue.
    async fn subscribe(&mut self, wanted: impl Fn(&Characteristic) -> bool) {
        let chars = self.connection.characteristics();
        let notifiable: Vec<_> = chars
            .iter()
            .filter(|c| {
                c.properties
                    .intersects(CharPropFlags::NOTIFY | CharPropFlags::INDICATE)
                    && wanted(c)
            })
            .collect();

        info!(
            count = notifiable.len(),
            "Subscribing to notifiable characteristics"
        );

        for char in notifiable {
            if let Err(e) = self.connection.subscribe(char).await {
                warn!(uuid = %char.uuid, error = %e, "Failed to subscribe");
            }
        }
    }

    /// Send one command, then record its value in the state.
    ///
    /// Each `set_` method is this call for one command. Writes are sent
    /// **without response** as confirmed by the protocol.
    pub async fn send(&mut self, command: Command) -> anyhow::Result<()> {
        let (uuid, packet) = command.encode_packet()?;
        self.connection
            .write_to(uuid, &packet, WriteType::WithoutResponse)
            .await?;

        self.state.update(|s| match command {
            Command::SetVolume(level) => s.volume = Some(level),
            Command::SetBass(level) => s.bass = Some(level),
            Command::SetTreble(level) => s.treble = Some(level),
            Command::SetCenterVolume(level) => s.center_volume = Some(level),
            Command::SetRearChannelVolume(level) => s.rear_channel_volume = Some(level),
            Command::SetBalance(balance) => s.balance = Some(balance),
            Command::SetMute(muted) => s.mute = Some(muted),
            Command::SetQuietCouch(enabled) => s.quiet_couch = Some(enabled),
            Command::SetInput(input) => s.input = Some(input),
            Command::SetSoundMode(mode) => s.sound_mode = Some(mode),
            Command::SetPower(on) => s.power = Some(on),
            Command::SetFabric(fabric_id) => s.fabric = Some(fabric_id),
            Command::SetConfigShape(shape) => s.config_shape = Some(shape),
            Command::SetArmType(arm_type) => s.arm_type = Some(arm_type),
            // A media command and a request change no state value.
            Command::SetPlayPause(_)
            | Command::SetSkip(_)
            | Command::GetState
            | Command::GetFirmwareVersion => {}
        });
        Ok(())
    }
}
