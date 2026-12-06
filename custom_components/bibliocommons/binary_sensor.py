"""Binary sensor platform for the BiblioCommons Library integration."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from homeassistant.components.binary_sensor import (
    BinarySensorDeviceClass,
    BinarySensorEntity,
    BinarySensorEntityDescription,
)
from homeassistant.core import HomeAssistant
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from . import BiblioCommonsConfigEntry
from .api import LibraryAccountData
from .const import CONF_LIBRARY_SUBDOMAIN, DOMAIN
from .coordinator import BiblioCommonsCoordinator


@dataclass(frozen=True, kw_only=True)
class BiblioCommonsBinarySensorDescription(BinarySensorEntityDescription):
    """Describe a BiblioCommons binary sensor."""

    value_fn: Callable[[LibraryAccountData], bool]


BINARY_SENSOR_DESCRIPTIONS: tuple[BiblioCommonsBinarySensorDescription, ...] = (
    BiblioCommonsBinarySensorDescription(
        key="has_overdue",
        name="Has Overdue Loans",
        device_class=BinarySensorDeviceClass.PROBLEM,
        icon="mdi:book-alert-outline",
        value_fn=lambda data: len(data.overdue_loans) > 0,
    ),
    BiblioCommonsBinarySensorDescription(
        key="has_holds_ready",
        name="Holds Ready",
        icon="mdi:book-check-outline",
        value_fn=lambda data: len(data.ready_holds) > 0,
    ),
)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BiblioCommonsConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up BiblioCommons binary sensors from a config entry."""
    coordinator = entry.runtime_data
    async_add_entities(
        BiblioCommonsBinarySensor(coordinator, entry, description)
        for description in BINARY_SENSOR_DESCRIPTIONS
    )


class BiblioCommonsBinarySensor(
    CoordinatorEntity[BiblioCommonsCoordinator], BinarySensorEntity
):
    """Representation of a BiblioCommons alert binary sensor."""

    entity_description: BiblioCommonsBinarySensorDescription
    _attr_has_entity_name = True

    def __init__(
        self,
        coordinator: BiblioCommonsCoordinator,
        entry: BiblioCommonsConfigEntry,
        description: BiblioCommonsBinarySensorDescription,
    ) -> None:
        """Initialize the binary sensor."""
        super().__init__(coordinator)
        self.entity_description = description
        self._attr_unique_id = f"{entry.entry_id}_{description.key}"
        subdomain = entry.data[CONF_LIBRARY_SUBDOMAIN]
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, entry.entry_id)},
            name=entry.title,
            manufacturer="BiblioCommons",
            model=subdomain.upper(),
            entry_type=DeviceEntryType.SERVICE,
            configuration_url=f"https://{subdomain}.bibliocommons.com/user_dashboard",
        )

    @property
    def is_on(self) -> bool:
        """Return True if the alert condition is active."""
        return self.entity_description.value_fn(self.coordinator.data)
