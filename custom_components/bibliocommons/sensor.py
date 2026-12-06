"""Sensor platform for the BiblioCommons Library integration."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
import datetime as dt
from typing import Any

from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorEntityDescription,
    SensorStateClass,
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
class BiblioCommonsSensorDescription(SensorEntityDescription):
    """Describe a BiblioCommons sensor."""

    value_fn: Callable[[LibraryAccountData], Any]
    attrs_fn: Callable[[LibraryAccountData, BiblioCommonsCoordinator], dict[str, Any]]


def _loans_attrs(
    data: LibraryAccountData, coordinator: BiblioCommonsCoordinator
) -> dict[str, Any]:
    nxt = data.next_due_loan
    return {
        "items": [loan.to_dict() for loan in data.loans],
        "physical_count": sum(
            1 for loan in data.loans if loan.material_type == "PHYSICAL"
        ),
        "digital_count": sum(
            1 for loan in data.loans if loan.material_type == "DIGITAL"
        ),
        "renewable_count": sum(1 for loan in data.loans if loan.renewable),
        "next_due_date": nxt.due_date.isoformat() if nxt and nxt.due_date else None,
        "next_due_title": nxt.title if nxt else None,
        "library_url": f"https://{data.library_subdomain}.bibliocommons.com/v2/checkedout",
        "last_synced": data.fetched_at.isoformat(),
    }


def _overdue_attrs(
    data: LibraryAccountData, coordinator: BiblioCommonsCoordinator
) -> dict[str, Any]:
    return {
        "items": [loan.to_dict() for loan in data.overdue_loans],
        "last_synced": data.fetched_at.isoformat(),
    }


def _due_soon_attrs(
    data: LibraryAccountData, coordinator: BiblioCommonsCoordinator
) -> dict[str, Any]:
    return {
        "items": [loan.to_dict() for loan in data.due_soon_loans],
        "due_soon_days": coordinator.due_soon_days,
        "last_synced": data.fetched_at.isoformat(),
    }


def _next_due_value(data: LibraryAccountData) -> dt.date | None:
    nxt = data.next_due_loan
    return nxt.due_date if nxt else None


def _next_due_attrs(
    data: LibraryAccountData, coordinator: BiblioCommonsCoordinator
) -> dict[str, Any]:
    nxt = data.next_due_loan
    if not nxt or not nxt.due_date:
        return {"title": None, "titles_due_that_day": []}
    same_day = [
        loan.title for loan in data.loans if loan.due_date == nxt.due_date
    ]
    return {
        "title": nxt.title,
        "author": nxt.author,
        "days_until_due": nxt.days_until_due,
        "overdue": nxt.overdue,
        "count_due_that_day": len(same_day),
        "titles_due_that_day": same_day,
    }


def _holds_attrs(
    data: LibraryAccountData, coordinator: BiblioCommonsCoordinator
) -> dict[str, Any]:
    return {
        "items": [hold.to_dict() for hold in data.holds],
        "ready_count": len(data.ready_holds),
        "in_transit_count": sum(
            1 for hold in data.holds if hold.status == "IN_TRANSIT"
        ),
        "waiting_count": sum(
            1 for hold in data.holds if hold.status == "NOT_YET_AVAILABLE"
        ),
        "suspended_count": sum(
            1 for hold in data.holds if hold.status == "SUSPENDED"
        ),
        "library_url": f"https://{data.library_subdomain}.bibliocommons.com/v2/holds",
        "last_synced": data.fetched_at.isoformat(),
    }


def _ready_holds_attrs(
    data: LibraryAccountData, coordinator: BiblioCommonsCoordinator
) -> dict[str, Any]:
    return {
        "items": [hold.to_dict() for hold in data.ready_holds],
        "last_synced": data.fetched_at.isoformat(),
    }


def _fines_attrs(
    data: LibraryAccountData, coordinator: BiblioCommonsCoordinator
) -> dict[str, Any]:
    return {
        "items": [fine.to_dict() for fine in data.fines],
        "last_synced": data.fetched_at.isoformat(),
    }


SENSOR_DESCRIPTIONS: tuple[BiblioCommonsSensorDescription, ...] = (
    BiblioCommonsSensorDescription(
        key="loans",
        name="Loans",
        icon="mdi:book-open-variant",
        native_unit_of_measurement="items",
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=lambda data: len(data.loans),
        attrs_fn=_loans_attrs,
    ),
    BiblioCommonsSensorDescription(
        key="overdue_loans",
        name="Overdue Loans",
        icon="mdi:book-alert",
        native_unit_of_measurement="items",
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=lambda data: len(data.overdue_loans),
        attrs_fn=_overdue_attrs,
    ),
    BiblioCommonsSensorDescription(
        key="due_soon_loans",
        name="Due Soon Loans",
        icon="mdi:book-clock",
        native_unit_of_measurement="items",
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=lambda data: len(data.due_soon_loans),
        attrs_fn=_due_soon_attrs,
    ),
    BiblioCommonsSensorDescription(
        key="next_due",
        name="Next Due Date",
        icon="mdi:calendar-clock",
        device_class=SensorDeviceClass.DATE,
        value_fn=_next_due_value,
        attrs_fn=_next_due_attrs,
    ),
    BiblioCommonsSensorDescription(
        key="holds",
        name="Holds",
        icon="mdi:bookshelf",
        native_unit_of_measurement="items",
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=lambda data: len(data.holds),
        attrs_fn=_holds_attrs,
    ),
    BiblioCommonsSensorDescription(
        key="holds_ready",
        name="Holds Ready for Pickup",
        icon="mdi:book-check",
        native_unit_of_measurement="items",
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=lambda data: len(data.ready_holds),
        attrs_fn=_ready_holds_attrs,
    ),
    BiblioCommonsSensorDescription(
        key="fines",
        name="Fines",
        icon="mdi:cash-multiple",
        device_class=SensorDeviceClass.MONETARY,
        native_unit_of_measurement="USD",
        suggested_display_precision=2,
        value_fn=lambda data: data.fines_total,
        attrs_fn=_fines_attrs,
    ),
)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BiblioCommonsConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up BiblioCommons sensor entities from a config entry."""
    coordinator = entry.runtime_data
    async_add_entities(
        BiblioCommonsSensor(coordinator, entry, description)
        for description in SENSOR_DESCRIPTIONS
    )


class BiblioCommonsSensor(
    CoordinatorEntity[BiblioCommonsCoordinator], SensorEntity
):
    """Representation of a BiblioCommons account sensor."""

    entity_description: BiblioCommonsSensorDescription
    _attr_has_entity_name = True

    def __init__(
        self,
        coordinator: BiblioCommonsCoordinator,
        entry: BiblioCommonsConfigEntry,
        description: BiblioCommonsSensorDescription,
    ) -> None:
        """Initialize the sensor."""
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
    def native_value(self) -> Any:
        """Return the sensor value."""
        return self.entity_description.value_fn(self.coordinator.data)

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return detailed structured attributes for dashboards and ESPHome."""
        return self.entity_description.attrs_fn(
            self.coordinator.data, self.coordinator
        )
