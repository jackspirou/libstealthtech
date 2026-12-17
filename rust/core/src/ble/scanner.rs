//! BLE scanner for discovering StealthTech center channel devices.
//!
//! The StealthTech center channel advertises as "StealthTech Sound + Charge"
//! or similar via BLE. This module handles platform-agnostic device discovery.

use std::pin::Pin;
use std::time::Duration;

use btleplug::api::{Central, CentralEvent, Manager as _, Peripheral as _, ScanFilter};
use btleplug::platform::{Adapter, Manager, Peripheral, PeripheralId};
use futures::{Stream, StreamExt};
use tokio::time::Instant;
use tracing::{info, warn};

use crate::protocol::characteristics::is_stealthtech_name;

/// The time that a scan for a list of devices listens.
pub const SCAN_WINDOW: Duration = Duration::from_secs(5);

/// The time limit of a search that stops when the device shows.
///
/// A measured center channel took from 2.4 s to 18.8 s to show. It showed in
/// 16 of 16 searches with a 20 s limit, in 13 of them in less than 10 s, and
/// in 10 of them in less than 5 s. The limit costs time only when the device
/// is absent.
pub const SEARCH_LIMIT: Duration = Duration::from_secs(20);

/// BLE scanner that discovers StealthTech devices.
pub struct Scanner {
    adapter: Adapter,
}

/// A discovered StealthTech device, not yet connected.
#[derive(Debug, Clone)]
pub struct DiscoveredDevice {
    /// The underlying BLE peripheral handle.
    pub peripheral: Peripheral,
    /// The advertised device name, if available.
    pub name: Option<String>,
    /// The BLE MAC address or platform identifier.
    pub address: String,
    /// RSSI signal strength at discovery time.
    pub rssi: Option<i16>,
}

/// Return a usable identifier for a peripheral.
///
/// On macOS, CoreBluetooth does not expose real MAC addresses — btleplug
/// returns `00:00:00:00:00:00` for every device. In that case we fall back
/// to `Peripheral::id()` which gives the stable CoreBluetooth UUID.
fn peripheral_address(
    peripheral: &Peripheral,
    properties: &btleplug::api::PeripheralProperties,
) -> String {
    let addr = properties.address.to_string();
    if addr == "00:00:00:00:00:00" {
        peripheral.id().to_string()
    } else {
        addr
    }
}

/// Read the properties of a peripheral into a [`DiscoveredDevice`].
///
/// Returns `None` when the adapter has no properties for the peripheral.
async fn discovered(peripheral: Peripheral) -> Option<DiscoveredDevice> {
    let properties = peripheral.properties().await.ok()??;
    Some(DiscoveredDevice {
        address: peripheral_address(&peripheral, &properties),
        rssi: properties.rssi,
        name: properties.local_name,
        peripheral,
    })
}

/// The device that an early-exit scan looks for.
#[derive(Debug, Clone, Copy)]
enum ScanTarget<'a> {
    /// The first device with a StealthTech name.
    StealthTech,
    /// The device with this address or platform identifier, with any name.
    Address(&'a str),
    /// The device with this address, when it also has a StealthTech name.
    StealthTechAddress(&'a str),
}

impl ScanTarget<'_> {
    fn matches(self, device: &DiscoveredDevice) -> bool {
        let has_stealthtech_name = || device.name.as_deref().is_some_and(is_stealthtech_name);
        let has_address = |wanted: &str| device.address.eq_ignore_ascii_case(wanted);
        match self {
            ScanTarget::StealthTech => has_stealthtech_name(),
            ScanTarget::Address(wanted) => has_address(wanted),
            ScanTarget::StealthTechAddress(wanted) => has_address(wanted) && has_stealthtech_name(),
        }
    }
}

/// Return the peripheral that an event is about, when the event shows that
/// the peripheral advertises now.
fn advertising_peripheral(event: CentralEvent) -> Option<PeripheralId> {
    match event {
        CentralEvent::DeviceDiscovered(id) | CentralEvent::DeviceUpdated(id) => Some(id),
        CentralEvent::ManufacturerDataAdvertisement { id, .. }
        | CentralEvent::ServiceDataAdvertisement { id, .. }
        | CentralEvent::ServicesAdvertisement { id, .. }
        | CentralEvent::RssiUpdate { id, .. } => Some(id),
        _ => None,
    }
}

impl Scanner {
    /// Create a new scanner using the first available Bluetooth adapter.
    pub async fn new() -> anyhow::Result<Self> {
        let manager = Manager::new().await?;
        let adapters = manager.adapters().await?;
        let adapter = adapters
            .into_iter()
            .next()
            .ok_or_else(|| anyhow::anyhow!("No Bluetooth adapters found"))?;

        let adapter_info = adapter.adapter_info().await?;
        info!(adapter = ?adapter_info, "Using Bluetooth adapter");
        Ok(Self { adapter })
    }

    /// Create a scanner with a specific adapter.
    pub fn with_adapter(adapter: Adapter) -> Self {
        Self { adapter }
    }

    /// Scan for StealthTech devices for the given duration.
    ///
    /// Returns all peripherals whose advertised name matches known StealthTech
    /// device name patterns (case-insensitive partial match).
    pub async fn scan(&self, duration: Duration) -> anyhow::Result<Vec<DiscoveredDevice>> {
        self.scan_until_found(duration, duration).await
    }

    /// Scan for StealthTech devices for `window`. When no device shows in
    /// that time, continue until the first device shows or until `limit`.
    ///
    /// The two times start with the scan. The longer scan costs time only
    /// when the window gives no device. A `limit` that is not longer than
    /// `window` gives the scan of [`Scanner::scan`].
    pub async fn scan_until_found(
        &self,
        window: Duration,
        limit: Duration,
    ) -> anyhow::Result<Vec<DiscoveredDevice>> {
        info!(?window, ?limit, "Starting BLE scan for StealthTech devices");

        self.adapter.start_scan(ScanFilter::default()).await?;
        let devices = self.stealthtech_devices_after(window, limit).await;

        // Stop the scan on each path, also after an error.
        let stopped = self.adapter.stop_scan().await;
        let devices = devices?;
        stopped?;

        for device in &devices {
            info!(
                name = ?device.name,
                address = %device.address,
                rssi = ?device.rssi,
                "Found StealthTech device"
            );
        }
        if devices.is_empty() {
            warn!("No StealthTech devices found during scan");
        }

        Ok(devices)
    }

    /// Let an active scan continue for `window`, then give the StealthTech
    /// devices. With none, give the first one that shows before `limit`.
    async fn stealthtech_devices_after(
        &self,
        window: Duration,
        limit: Duration,
    ) -> anyhow::Result<Vec<DiscoveredDevice>> {
        let deadline = Instant::now() + limit;
        tokio::time::sleep(window).await;
        if limit <= window {
            return self.known_stealthtech_devices().await;
        }

        // Subscribe before the list read, so that a device that shows between
        // the two steps is in the list or in the events.
        let mut events = self.adapter.events().await?;
        let devices = self.known_stealthtech_devices().await?;
        if !devices.is_empty() {
            return Ok(devices);
        }
        let first = self
            .await_target(ScanTarget::StealthTech, &mut events, deadline)
            .await?;
        Ok(first.into_iter().collect())
    }

    /// The StealthTech devices that the adapter knows.
    async fn known_stealthtech_devices(&self) -> anyhow::Result<Vec<DiscoveredDevice>> {
        let mut devices = Vec::new();
        for peripheral in self.adapter.peripherals().await? {
            if let Some(device) = discovered(peripheral).await
                && ScanTarget::StealthTech.matches(&device)
            {
                devices.push(device);
            }
        }
        Ok(devices)
    }

    /// Scan for ALL BLE peripherals (useful for reverse engineering / debugging).
    /// Returns every peripheral found during the scan window.
    pub async fn scan_all(&self, duration: Duration) -> anyhow::Result<Vec<DiscoveredDevice>> {
        info!(?duration, "Starting full BLE scan (all devices)");

        self.adapter.start_scan(ScanFilter::default()).await?;
        tokio::time::sleep(duration).await;
        self.adapter.stop_scan().await?;

        let mut devices = Vec::new();

        for peripheral in self.adapter.peripherals().await? {
            if let Some(device) = discovered(peripheral).await {
                devices.push(device);
            }
        }

        info!(count = devices.len(), "Full scan complete");
        Ok(devices)
    }

    /// Scan until the first StealthTech device shows, or until `timeout`.
    ///
    /// Unlike [`Scanner::scan`], this returns when the first match shows and
    /// does not wait for the full window. Use it to connect to one device.
    pub async fn find_first(&self, timeout: Duration) -> anyhow::Result<Option<DiscoveredDevice>> {
        info!(?timeout, "Scanning for the first StealthTech device");
        self.find(ScanTarget::StealthTech, timeout).await
    }

    /// Scan until the device with `address` shows, or until `timeout`.
    ///
    /// The address is a BLE MAC address, or the platform identifier on macOS.
    /// The comparison ignores case, and the device can have any name.
    pub async fn find_by_address(
        &self,
        address: &str,
        timeout: Duration,
    ) -> anyhow::Result<Option<DiscoveredDevice>> {
        info!(?timeout, address, "Scanning for one device by address");
        self.find(ScanTarget::Address(address), timeout).await
    }

    /// Scan until the StealthTech device with `address` shows, or until
    /// `timeout`.
    ///
    /// Unlike [`Scanner::find_by_address`], the device must also have a
    /// StealthTech name, as each result of [`Scanner::scan`] has. Use it to
    /// connect again to a device from an earlier scan. An address from an
    /// external caller cannot select a different type of device.
    pub async fn find_stealthtech_by_address(
        &self,
        address: &str,
        timeout: Duration,
    ) -> anyhow::Result<Option<DiscoveredDevice>> {
        info!(?timeout, address, "Scanning for one StealthTech device");
        self.find(ScanTarget::StealthTechAddress(address), timeout)
            .await
    }

    /// Scan until `target` shows or `timeout` ends, then stop the scan.
    async fn find(
        &self,
        target: ScanTarget<'_>,
        timeout: Duration,
    ) -> anyhow::Result<Option<DiscoveredDevice>> {
        // Subscribe before the scan starts, so that no discovery event is lost.
        let mut events = self.adapter.events().await?;
        self.adapter.start_scan(ScanFilter::default()).await?;

        let found = self
            .await_target(target, &mut events, Instant::now() + timeout)
            .await;

        // Stop the scan on each path, also after an error.
        let stopped = self.adapter.stop_scan().await;
        let found = found?;
        stopped?;

        if let Some(ref device) = found {
            info!(
                name = ?device.name,
                address = %device.address,
                rssi = ?device.rssi,
                "Found device"
            );
        }
        Ok(found)
    }

    /// Follow the adapter events until `target` advertises or `deadline` comes.
    async fn await_target(
        &self,
        target: ScanTarget<'_>,
        events: &mut Pin<Box<dyn Stream<Item = CentralEvent> + Send>>,
        deadline: Instant,
    ) -> anyhow::Result<Option<DiscoveredDevice>> {
        loop {
            match tokio::time::timeout_at(deadline, events.next()).await {
                Ok(Some(event)) => {
                    let Some(id) = advertising_peripheral(event) else {
                        continue;
                    };
                    let Ok(peripheral) = self.adapter.peripheral(&id).await else {
                        continue;
                    };
                    if let Some(device) = discovered(peripheral).await
                        && target.matches(&device)
                    {
                        return Ok(Some(device));
                    }
                }
                // The event stream ended. Wait for the deadline, then read the list.
                Ok(None) => {
                    tokio::time::sleep_until(deadline).await;
                    break;
                }
                Err(_) => break,
            }
        }

        // The event channel drops events when it is full. Read the full list
        // one time, as a fixed-time scan does, so that a lost event cannot
        // hide the device.
        for peripheral in self.adapter.peripherals().await? {
            if let Some(device) = discovered(peripheral).await
                && target.matches(&device)
            {
                return Ok(Some(device));
            }
        }
        Ok(None)
    }

    /// Stop an active scan.
    pub async fn stop(&self) -> anyhow::Result<()> {
        self.adapter.stop_scan().await?;
        Ok(())
    }
}
