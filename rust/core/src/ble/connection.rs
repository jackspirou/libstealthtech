//! BLE connection management.
//!
//! The #1 complaint about StealthTech is BLE disconnection. After a read or a
//! write that fails, this module makes reconnection attempts on the same
//! peripheral with exponential backoff.
//!
//! On macOS these attempts cannot succeed. At a disconnection, btleplug 0.13.6
//! removes the peripheral from its internal map, and a later connect on that
//! peripheral gets the error "Peripheral no longer available". With the
//! default 10 attempts, the error of the read or the write comes after about
//! 2 minutes. On macOS, set `max_reconnect_attempts` to 0, then search again
//! and make a new connection after a failure. On Linux and Windows, a
//! reconnection is not verified.

use std::collections::BTreeSet;
use std::fmt;
use std::sync::Arc;
use std::time::Duration;

use btleplug::api::{Characteristic, Peripheral as _, WriteType};
use btleplug::platform::Peripheral;
use tokio::sync::watch;
use tracing::{debug, error, info, warn};
use uuid::Uuid;

/// Connection state observable by consumers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConnectionState {
    Disconnected,
    Connecting,
    Connected,
    Reconnecting { attempt: u32 },
}

impl fmt::Display for ConnectionState {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ConnectionState::Disconnected => write!(f, "Disconnected"),
            ConnectionState::Connecting => write!(f, "Connecting"),
            ConnectionState::Connected => write!(f, "Connected"),
            ConnectionState::Reconnecting { attempt } => {
                write!(f, "Reconnecting (attempt {})", attempt)
            }
        }
    }
}

/// Configuration for connection behavior.
#[derive(Debug, Clone)]
pub struct ConnectionConfig {
    /// Maximum number of reconnection attempts before giving up.
    ///
    /// With 0, a read or a write that fails returns its error at once, and
    /// the caller owns the recovery.
    pub max_reconnect_attempts: u32,
    /// Base delay between reconnection attempts (exponential backoff applied).
    pub reconnect_base_delay: Duration,
    /// Maximum delay between reconnection attempts.
    pub reconnect_max_delay: Duration,
    /// Timeout for initial connection.
    ///
    /// The default is 30 s. A measured center channel took from 1.6 s to
    /// 28.7 s to connect. In 20 attempts with a 30 s limit, it connected in
    /// 14 in less than 15 s and in 16 in less than 30 s. No longer limit was
    /// measured. The limit costs time only when the connection fails.
    pub connect_timeout: Duration,
    /// Timeout for GATT service discovery after connection.
    pub discovery_timeout: Duration,
}

impl ConnectionConfig {
    /// The wait before reconnection attempt `attempt`, counted from 1.
    ///
    /// The first attempt has no wait. Each later attempt doubles the wait,
    /// from `reconnect_base_delay` up to `reconnect_max_delay`.
    pub fn reconnect_delay(&self, attempt: u32) -> Duration {
        // Attempt 2 is the first with a wait, so it has the base delay.
        let Some(doublings) = attempt.checked_sub(2) else {
            return Duration::ZERO;
        };
        std::cmp::min(
            self.reconnect_base_delay
                .saturating_mul(2u32.saturating_pow(doublings)),
            self.reconnect_max_delay,
        )
    }
}

impl Default for ConnectionConfig {
    fn default() -> Self {
        Self {
            max_reconnect_attempts: 10,
            reconnect_base_delay: Duration::from_millis(500),
            reconnect_max_delay: Duration::from_secs(30),
            connect_timeout: Duration::from_secs(30),
            discovery_timeout: Duration::from_secs(10),
        }
    }
}

/// The time limit for the cancel of a connection attempt that failed.
const CANCEL_TIMEOUT: Duration = Duration::from_secs(5);

/// Managed BLE connection to a StealthTech center channel.
///
/// Provides read and write operations, reconnection attempts with
/// exponential backoff after a failure, and connection state observability.
/// The module documentation gives the limits of a reconnection.
pub struct Connection {
    peripheral: Peripheral,
    config: ConnectionConfig,
    /// The characteristics from the last service discovery. The peripheral
    /// makes a new set for each request, so a write uses this one.
    characteristics: Arc<BTreeSet<Characteristic>>,
    /// The characteristics with a subscription. A new link has no
    /// subscription, so a reconnection subscribes to each of them again.
    subscribed: Vec<Characteristic>,
    state_tx: watch::Sender<ConnectionState>,
    state_rx: watch::Receiver<ConnectionState>,
}

impl Connection {
    /// Create a new connection manager for the given peripheral.
    pub fn new(peripheral: Peripheral, config: ConnectionConfig) -> Self {
        let (state_tx, state_rx) = watch::channel(ConnectionState::Disconnected);
        Self {
            peripheral,
            config,
            characteristics: Arc::default(),
            subscribed: Vec::new(),
            state_tx,
            state_rx,
        }
    }

    /// Get a receiver for connection state changes.
    pub fn state(&self) -> watch::Receiver<ConnectionState> {
        self.state_rx.clone()
    }

    /// Establish the initial BLE connection and discover GATT services.
    ///
    /// A connection that fails leaves no link, and the state is
    /// `Disconnected`.
    pub async fn connect(&mut self) -> anyhow::Result<()> {
        self.state_tx.send_replace(ConnectionState::Connecting);

        info!("Connecting to StealthTech center channel...");

        if let Err(e) = self.attempt().await {
            self.state_tx.send_replace(ConnectionState::Disconnected);
            return Err(e);
        }

        self.state_tx.send_replace(ConnectionState::Connected);
        info!("Connected and services discovered");

        Ok(())
    }

    /// One connection attempt: the link, then the GATT services.
    ///
    /// An attempt that fails leaves no link and no pending connection. The
    /// system continues a connection after its time limit here, and the link
    /// comes up later with no owner. The device does not advertise while it
    /// has a link, so the next search does not find it.
    async fn attempt(&mut self) -> anyhow::Result<()> {
        match tokio::time::timeout(self.config.connect_timeout, self.peripheral.connect()).await {
            Ok(Ok(())) => {}
            // The system gave the error, so it has no pending connection.
            Ok(Err(e)) => return Err(e.into()),
            Err(_) => {
                self.cancel().await;
                anyhow::bail!("Connection timed out");
            }
        }

        let discovery = tokio::time::timeout(
            self.config.discovery_timeout,
            self.peripheral.discover_services(),
        )
        .await;
        match discovery {
            Ok(Ok(())) => {}
            Ok(Err(e)) => {
                self.cancel().await;
                return Err(e.into());
            }
            Err(_) => {
                self.cancel().await;
                anyhow::bail!("Service discovery timed out");
            }
        }
        self.characteristics = Arc::new(self.peripheral.characteristics());

        Ok(())
    }

    /// Close the link of an attempt that failed, or stop the connection that
    /// the system continues.
    ///
    /// The cancel has a time limit, because the system can give no answer
    /// for a peripheral that has no link and no pending connection.
    async fn cancel(&self) {
        match tokio::time::timeout(CANCEL_TIMEOUT, self.peripheral.disconnect()).await {
            Ok(Ok(())) => {}
            Ok(Err(e)) => warn!(error = %e, "Cancel of the connection attempt failed"),
            Err(_) => warn!("Cancel of the connection attempt timed out"),
        }
    }

    /// Disconnect from the device.
    pub async fn disconnect(&mut self) -> anyhow::Result<()> {
        self.peripheral.disconnect().await?;
        self.state_tx.send_replace(ConnectionState::Disconnected);
        info!("Disconnected from StealthTech");
        Ok(())
    }

    /// Check if the peripheral reports as connected.
    pub async fn is_connected(&self) -> bool {
        self.peripheral.is_connected().await.unwrap_or(false)
    }

    /// Get all discovered GATT characteristics.
    pub fn characteristics(&self) -> BTreeSet<Characteristic> {
        BTreeSet::clone(&self.characteristics)
    }

    /// Read a characteristic value, with automatic reconnection on failure.
    pub async fn read(&mut self, characteristic: &Characteristic) -> anyhow::Result<Vec<u8>> {
        match self.peripheral.read(characteristic).await {
            Ok(data) => {
                debug!(
                    uuid = %characteristic.uuid,
                    len = data.len(),
                    data = %hex::encode(&data),
                    "BLE read success"
                );
                Ok(data)
            }
            Err(e) => {
                warn!(error = %e, uuid = %characteristic.uuid, "BLE read failed");
                self.reconnect("read", &e).await?;
                let data = self.peripheral.read(characteristic).await?;
                Ok(data)
            }
        }
    }

    /// Write to a characteristic, with automatic reconnection on failure.
    pub async fn write(
        &mut self,
        characteristic: &Characteristic,
        data: &[u8],
        write_type: WriteType,
    ) -> anyhow::Result<()> {
        debug!(
            uuid = %characteristic.uuid,
            data = %hex::encode(data),
            write_type = ?write_type,
            "BLE write"
        );

        match self
            .peripheral
            .write(characteristic, data, write_type)
            .await
        {
            Ok(()) => Ok(()),
            Err(e) => {
                warn!(error = %e, uuid = %characteristic.uuid, "BLE write failed");
                self.reconnect("write", &e).await?;
                self.peripheral
                    .write(characteristic, data, write_type)
                    .await?;
                Ok(())
            }
        }
    }

    /// Write to the characteristic with `uuid`, with automatic reconnection
    /// on failure.
    ///
    /// The characteristic comes from the last service discovery, so a caller
    /// with only the UUID makes no copy of the characteristic set.
    pub async fn write_to(
        &mut self,
        uuid: Uuid,
        data: &[u8],
        write_type: WriteType,
    ) -> anyhow::Result<()> {
        let characteristics = Arc::clone(&self.characteristics);
        let characteristic = characteristics
            .iter()
            .find(|c| c.uuid == uuid)
            .ok_or_else(|| anyhow::anyhow!("Characteristic {} not found on device", uuid))?;
        self.write(characteristic, data, write_type).await
    }

    /// Subscribe to notifications on a characteristic.
    ///
    /// The subscription stays through a reconnection.
    pub async fn subscribe(&mut self, characteristic: &Characteristic) -> anyhow::Result<()> {
        self.peripheral.subscribe(characteristic).await?;
        if !self.subscribed.contains(characteristic) {
            self.subscribed.push(characteristic.clone());
        }
        debug!(uuid = %characteristic.uuid, "Subscribed to notifications");
        Ok(())
    }

    /// Get the notification stream from the peripheral.
    pub async fn notifications(
        &self,
    ) -> anyhow::Result<
        std::pin::Pin<Box<dyn futures::Stream<Item = btleplug::api::ValueNotification> + Send>>,
    > {
        Ok(self.peripheral.notifications().await?)
    }

    /// Get a reference to the underlying peripheral (for advanced use).
    pub fn peripheral(&self) -> &Peripheral {
        &self.peripheral
    }

    /// Attempt to reconnect with exponential backoff, after the error
    /// `cause` of the read or write `operation`.
    async fn reconnect(&mut self, operation: &str, cause: &btleplug::Error) -> anyhow::Result<()> {
        for attempt in 1..=self.config.max_reconnect_attempts {
            self.state_tx
                .send_replace(ConnectionState::Reconnecting { attempt });

            let delay = self.config.reconnect_delay(attempt);

            warn!(
                attempt,
                max = self.config.max_reconnect_attempts,
                ?delay,
                "Reconnecting..."
            );

            tokio::time::sleep(delay).await;

            // Try to disconnect cleanly first (ignore errors)
            let _ = self.peripheral.disconnect().await;
            tokio::time::sleep(Duration::from_millis(200)).await;

            match self.attempt().await {
                Ok(()) => {
                    self.subscribe_again().await;
                    self.state_tx.send_replace(ConnectionState::Connected);
                    info!(attempt, "Reconnected successfully");
                    return Ok(());
                }
                Err(e) => error!(attempt, error = %e, "Reconnection attempt failed"),
            }
        }

        self.state_tx.send_replace(ConnectionState::Disconnected);
        Err(match self.config.max_reconnect_attempts {
            // There was no attempt, so the cause is the full report.
            0 => anyhow::anyhow!("BLE {operation} failed: {cause}"),
            attempts => anyhow::anyhow!("Failed to reconnect after {attempts} attempts"),
        })
    }

    /// Subscribe to each characteristic that had a subscription on the link
    /// before the reconnection.
    ///
    /// A subscription that fails is a warning, and the others continue.
    async fn subscribe_again(&self) {
        for characteristic in &self.subscribed {
            match self.peripheral.subscribe(characteristic).await {
                Ok(()) => debug!(uuid = %characteristic.uuid, "Subscribed to notifications again"),
                Err(e) => {
                    warn!(uuid = %characteristic.uuid, error = %e, "Failed to subscribe again")
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_reconnect_attempt_has_no_wait_and_later_waits_double_to_the_limit() {
        let config = ConnectionConfig::default();
        let waits: Vec<Duration> = (1..=9).map(|n| config.reconnect_delay(n)).collect();
        assert_eq!(
            waits,
            [
                Duration::ZERO,
                Duration::from_millis(500),
                Duration::from_secs(1),
                Duration::from_secs(2),
                Duration::from_secs(4),
                Duration::from_secs(8),
                Duration::from_secs(16),
                Duration::from_secs(30),
                Duration::from_secs(30),
            ]
        );
    }
}
