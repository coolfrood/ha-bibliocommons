"""The BiblioCommons Library integration."""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

import aiohttp
import voluptuous as vol

from homeassistant.components.frontend import add_extra_js_url
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, ServiceCall
from homeassistant.helpers import aiohttp_client, config_validation as cv

from .api import BiblioCommonsApiClient
from .const import (
    ATTR_CHECKOUT_IDS,
    ATTR_CONFIG_ENTRY_ID,
    ATTR_DUE_SOON_ONLY,
    CONF_LIBRARY_SUBDOMAIN,
    CONF_PIN,
    CONF_USERNAME,
    DOMAIN,
    SERVICE_REFRESH,
    SERVICE_RENEW_ALL_ELIGIBLE,
    SERVICE_RENEW_LOAN,
)
from .coordinator import BiblioCommonsCoordinator

_LOGGER = logging.getLogger(__name__)

CARD_VERSION = "0.2.0"
CARD_STATIC_URL = f"/{DOMAIN}/bibliocommons-card.js"
CARD_RESOURCE_URL = f"{CARD_STATIC_URL}?v={CARD_VERSION}"
_FRONTEND_REGISTERED_KEY = f"{DOMAIN}_frontend_registered"

PLATFORMS: list[Platform] = [
    Platform.SENSOR,
    Platform.BINARY_SENSOR,
    Platform.CALENDAR,
]

type BiblioCommonsConfigEntry = ConfigEntry[BiblioCommonsCoordinator]

_RENEW_LOAN_SCHEMA = vol.Schema(
    {
        vol.Required(ATTR_CHECKOUT_IDS): vol.All(cv.ensure_list, [cv.string]),
        vol.Optional(ATTR_CONFIG_ENTRY_ID): cv.string,
    }
)

_RENEW_ALL_SCHEMA = vol.Schema(
    {
        vol.Optional(ATTR_DUE_SOON_ONLY, default=False): cv.boolean,
        vol.Optional(ATTR_CONFIG_ENTRY_ID): cv.string,
    }
)

_REFRESH_SCHEMA = vol.Schema(
    {
        vol.Optional(ATTR_CONFIG_ENTRY_ID): cv.string,
    }
)


def _target_coordinators(
    hass: HomeAssistant, entry_id: str | None
) -> list[BiblioCommonsCoordinator]:
    """Resolve target coordinators from an optional config_entry_id."""
    entries = hass.config_entries.async_entries(DOMAIN)
    coordinators: list[BiblioCommonsCoordinator] = []
    for entry in entries:
        coord = getattr(entry, "runtime_data", None)
        if not isinstance(coord, BiblioCommonsCoordinator):
            continue
        if entry_id is None or entry.entry_id == entry_id:
            coordinators.append(coord)
    return coordinators


def _async_register_services(hass: HomeAssistant) -> None:
    """Register domain-level actions once."""
    if hass.services.has_service(DOMAIN, SERVICE_RENEW_LOAN):
        return

    async def handle_renew_loan(call: ServiceCall) -> None:
        checkout_ids: list[str] = call.data[ATTR_CHECKOUT_IDS]
        entry_id: str | None = call.data.get(ATTR_CONFIG_ENTRY_ID)
        for coordinator in _target_coordinators(hass, entry_id):
            known_ids = {loan.checkout_id for loan in coordinator.data.loans}
            matching = [cid for cid in checkout_ids if cid in known_ids]
            if not matching and entry_id is not None:
                matching = checkout_ids
            if matching:
                result: dict[str, Any] = await coordinator.client.async_renew_checkouts(
                    matching
                )
                _LOGGER.info(
                    "BiblioCommons renew_loan (%s): failures=%s",
                    coordinator.client.library_subdomain,
                    result.get("failures"),
                )
                await coordinator.async_request_refresh()

    async def handle_renew_all_eligible(call: ServiceCall) -> None:
        due_soon_only: bool = call.data[ATTR_DUE_SOON_ONLY]
        entry_id: str | None = call.data.get(ATTR_CONFIG_ENTRY_ID)
        for coordinator in _target_coordinators(hass, entry_id):
            eligible = [
                loan.checkout_id
                for loan in coordinator.data.loans
                if loan.renewable
                and (not due_soon_only or loan.due_soon or loan.overdue)
            ]
            if eligible:
                result = await coordinator.client.async_renew_checkouts(eligible)
                _LOGGER.info(
                    "BiblioCommons renew_all_eligible (%s): count=%d failures=%s",
                    coordinator.client.library_subdomain,
                    len(eligible),
                    result.get("failures"),
                )
                await coordinator.async_request_refresh()

    async def handle_refresh(call: ServiceCall) -> None:
        entry_id: str | None = call.data.get(ATTR_CONFIG_ENTRY_ID)
        for coordinator in _target_coordinators(hass, entry_id):
            await coordinator.async_request_refresh()

    hass.services.async_register(
        DOMAIN, SERVICE_RENEW_LOAN, handle_renew_loan, schema=_RENEW_LOAN_SCHEMA
    )
    hass.services.async_register(
        DOMAIN,
        SERVICE_RENEW_ALL_ELIGIBLE,
        handle_renew_all_eligible,
        schema=_RENEW_ALL_SCHEMA,
    )
    hass.services.async_register(
        DOMAIN, SERVICE_REFRESH, handle_refresh, schema=_REFRESH_SCHEMA
    )


async def _async_register_frontend(hass: HomeAssistant) -> None:
    """Serve and auto-register the bundled custom Lovelace card."""
    if hass.data.get(_FRONTEND_REGISTERED_KEY):
        return
    hass.data[_FRONTEND_REGISTERED_KEY] = True

    card_path = Path(__file__).parent / "frontend" / "bibliocommons-card.js"
    if not card_path.is_file():
        _LOGGER.warning("Bundled Lovelace card not found at %s", card_path)
        return

    try:
        await hass.http.async_register_static_paths(
            [StaticPathConfig(CARD_STATIC_URL, str(card_path), cache_headers=False)]
        )
    except RuntimeError:
        _LOGGER.debug("Static path %s already registered", CARD_STATIC_URL)

    add_extra_js_url(hass, CARD_RESOURCE_URL)

    # Also register in Lovelace storage resources so cold loads await the module cleanly
    lovelace = hass.data.get("lovelace")
    resources = getattr(lovelace, "resources", None) if lovelace else None
    if resources is not None and getattr(lovelace, "mode", None) == "storage":
        try:
            if not resources.loaded:
                await resources.async_load()
            existing = None
            for item in resources.async_items():
                url = item.get("url", "")
                if url == CARD_RESOURCE_URL:
                    return
                if url.startswith(CARD_STATIC_URL):
                    existing = item
            if existing and existing.get("id"):
                await resources.async_update_item(
                    existing["id"], {"res_type": "module", "url": CARD_RESOURCE_URL}
                )
            else:
                await resources.async_create_item(
                    {"res_type": "module", "url": CARD_RESOURCE_URL}
                )
        except Exception as err:  # noqa: BLE001
            _LOGGER.debug("Skipping Lovelace storage resource registration: %s", err)


async def async_setup_entry(
    hass: HomeAssistant, entry: BiblioCommonsConfigEntry
) -> bool:
    """Set up BiblioCommons Library from a config entry."""
    await _async_register_frontend(hass)

    session = aiohttp_client.async_create_clientsession(
        hass, cookie_jar=aiohttp.CookieJar()
    )
    client = BiblioCommonsApiClient(
        session=session,
        library_subdomain=entry.data[CONF_LIBRARY_SUBDOMAIN],
        username=entry.data[CONF_USERNAME],
        pin=entry.data[CONF_PIN],
    )
    coordinator = BiblioCommonsCoordinator(hass, entry, client)
    await coordinator.async_config_entry_first_refresh()

    entry.runtime_data = coordinator
    entry.async_on_unload(entry.add_update_listener(_async_reload_entry))

    _async_register_services(hass)
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


async def _async_reload_entry(
    hass: HomeAssistant, entry: BiblioCommonsConfigEntry
) -> None:
    """Reload config entry when options change."""
    await hass.config_entries.async_reload(entry.entry_id)


async def async_unload_entry(
    hass: HomeAssistant, entry: BiblioCommonsConfigEntry
) -> bool:
    """Unload a config entry."""
    unload_ok = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if unload_ok and not [
        e
        for e in hass.config_entries.async_entries(DOMAIN)
        if e.entry_id != entry.entry_id and getattr(e, "runtime_data", None) is not None
    ]:
        hass.services.async_remove(DOMAIN, SERVICE_RENEW_LOAN)
        hass.services.async_remove(DOMAIN, SERVICE_RENEW_ALL_ELIGIBLE)
        hass.services.async_remove(DOMAIN, SERVICE_REFRESH)
    return unload_ok
