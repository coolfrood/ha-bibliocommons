"""Calendar platform for BiblioCommons loan due dates and hold pickups."""

from __future__ import annotations

import datetime as dt

from homeassistant.components.calendar import CalendarEntity, CalendarEvent
from homeassistant.core import HomeAssistant
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from . import BiblioCommonsConfigEntry
from .const import CONF_LIBRARY_SUBDOMAIN, DOMAIN
from .coordinator import BiblioCommonsCoordinator


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BiblioCommonsConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up the BiblioCommons calendar entity."""
    async_add_entities([BiblioCommonsCalendar(entry.runtime_data, entry)])


class BiblioCommonsCalendar(
    CoordinatorEntity[BiblioCommonsCoordinator], CalendarEntity
):
    """Calendar exposing loan due dates and ready-for-pickup hold expiry dates."""

    _attr_has_entity_name = True
    _attr_name = "Due Dates"
    _attr_icon = "mdi:calendar-book"

    def __init__(
        self,
        coordinator: BiblioCommonsCoordinator,
        entry: BiblioCommonsConfigEntry,
    ) -> None:
        """Initialize the calendar."""
        super().__init__(coordinator)
        self._attr_unique_id = f"{entry.entry_id}_calendar"
        subdomain = entry.data[CONF_LIBRARY_SUBDOMAIN]
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, entry.entry_id)},
            name=entry.title,
            manufacturer="BiblioCommons",
            model=subdomain.upper(),
            entry_type=DeviceEntryType.SERVICE,
            configuration_url=f"https://{subdomain}.bibliocommons.com/user_dashboard",
        )

    def _build_events(self) -> list[CalendarEvent]:
        """Build all-day CalendarEvents from current loans and ready holds."""
        data = self.coordinator.data
        events: list[CalendarEvent] = []

        for loan in data.loans:
            if loan.due_date is None:
                continue
            prefix = "OVERDUE" if loan.overdue else "Due"
            desc_parts = []
            if loan.author:
                desc_parts.append(f"Author: {loan.author}")
            if loan.format_label:
                desc_parts.append(f"Format: {loan.format_label}")
            desc_parts.append(
                f"Renewable: {'Yes' if loan.renewable else 'No'}"
            )
            events.append(
                CalendarEvent(
                    summary=f"[{prefix}] {loan.title}",
                    start=loan.due_date,
                    end=loan.due_date + dt.timedelta(days=1),
                    description=" | ".join(desc_parts),
                    location=loan.branch,
                )
            )

        for hold in data.ready_holds:
            if hold.expiry_date is None:
                continue
            events.append(
                CalendarEvent(
                    summary=f"[Pickup by] {hold.title}",
                    start=hold.expiry_date,
                    end=hold.expiry_date + dt.timedelta(days=1),
                    description="Hold ready for pickup",
                    location=hold.pickup_branch,
                )
            )

        events.sort(key=lambda ev: (ev.start, ev.summary))
        return events

    @property
    def event(self) -> CalendarEvent | None:
        """Return the next upcoming or currently overdue event."""
        today = dt.date.today()
        events = self._build_events()
        for ev in events:
            if isinstance(ev.end, dt.date) and ev.end >= today:
                return ev
        return events[0] if events else None

    async def async_get_events(
        self,
        hass: HomeAssistant,
        start_date: dt.datetime,
        end_date: dt.datetime,
    ) -> list[CalendarEvent]:
        """Return calendar events within the requested date range."""
        start_d = start_date.date()
        end_d = end_date.date()
        return [
            ev
            for ev in self._build_events()
            if isinstance(ev.start, dt.date)
            and isinstance(ev.end, dt.date)
            and ev.start <= end_d
            and ev.end >= start_d
        ]
