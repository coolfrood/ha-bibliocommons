"""DataUpdateCoordinator for the BiblioCommons Library integration."""

from __future__ import annotations

from datetime import timedelta
import logging

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryAuthFailed
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .api import (
    BiblioCommonsApiClient,
    BiblioCommonsAuthError,
    BiblioCommonsConnectionError,
    LibraryAccountData,
)
from .const import (
    CONF_DUE_SOON_DAYS,
    CONF_SCAN_INTERVAL,
    DEFAULT_DUE_SOON_DAYS,
    DEFAULT_SCAN_INTERVAL_MINUTES,
    DOMAIN,
)

_LOGGER = logging.getLogger(__name__)


class BiblioCommonsCoordinator(DataUpdateCoordinator[LibraryAccountData]):
    """Coordinator managing periodic polling of a BiblioCommons account."""

    config_entry: ConfigEntry

    def __init__(
        self,
        hass: HomeAssistant,
        entry: ConfigEntry,
        client: BiblioCommonsApiClient,
    ) -> None:
        """Initialize the coordinator."""
        self.client = client
        scan_minutes = entry.options.get(
            CONF_SCAN_INTERVAL,
            entry.data.get(CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL_MINUTES),
        )
        self.due_soon_days: int = int(
            entry.options.get(
                CONF_DUE_SOON_DAYS,
                entry.data.get(CONF_DUE_SOON_DAYS, DEFAULT_DUE_SOON_DAYS),
            )
        )
        super().__init__(
            hass,
            _LOGGER,
            config_entry=entry,
            name=f"{DOMAIN}_{entry.entry_id}",
            update_interval=timedelta(minutes=int(scan_minutes)),
        )

    async def _async_update_data(self) -> LibraryAccountData:
        """Fetch latest loans, holds, and fines from BiblioCommons."""
        try:
            return await self.client.async_fetch_account_data(
                due_soon_days=self.due_soon_days
            )
        except BiblioCommonsAuthError as err:
            raise ConfigEntryAuthFailed(str(err)) from err
        except BiblioCommonsConnectionError as err:
            raise UpdateFailed(str(err)) from err
