"""Config flow for the BiblioCommons Library integration."""

from __future__ import annotations

import logging
import re
from typing import Any

import aiohttp
import voluptuous as vol

from homeassistant.config_entries import (
    ConfigEntry,
    ConfigFlow,
    ConfigFlowResult,
    OptionsFlow,
)
from homeassistant.core import callback
from homeassistant.helpers import aiohttp_client
from homeassistant.helpers.selector import (
    TextSelector,
    TextSelectorConfig,
    TextSelectorType,
)

from .api import (
    BiblioCommonsApiClient,
    BiblioCommonsAuthError,
    BiblioCommonsConnectionError,
)
from .const import (
    CONF_ACCOUNT_NAME,
    CONF_DUE_SOON_DAYS,
    CONF_LIBRARY_SUBDOMAIN,
    CONF_PIN,
    CONF_SCAN_INTERVAL,
    CONF_USERNAME,
    DEFAULT_DUE_SOON_DAYS,
    DEFAULT_LIBRARY_SUBDOMAIN,
    DEFAULT_SCAN_INTERVAL_MINUTES,
    DOMAIN,
    MAX_SCAN_INTERVAL_MINUTES,
    MIN_SCAN_INTERVAL_MINUTES,
)

_LOGGER = logging.getLogger(__name__)


def normalize_subdomain(raw: str) -> str:
    """Normalize user input like 'wccls', 'wccls.org', or 'https://wccls.bibliocommons.com'."""
    val = raw.strip().lower()
    val = re.sub(r"^https?://", "", val)
    val = val.split("/")[0]
    if val.endswith(".bibliocommons.com"):
        val = val[: -len(".bibliocommons.com")]
    elif val.endswith(".org") or val.endswith(".com"):
        val = val.rsplit(".", 1)[0]
    val = re.sub(r"[^a-z0-9-]", "", val)
    return val


class BiblioCommonsConfigFlow(ConfigFlow, domain=DOMAIN):
    """Handle a config flow for BiblioCommons Library."""

    VERSION = 1

    def __init__(self) -> None:
        """Initialize the config flow."""
        self._reauth_entry: ConfigEntry | None = None

    @staticmethod
    @callback
    def async_get_options_flow(
        config_entry: ConfigEntry,
    ) -> BiblioCommonsOptionsFlow:
        """Return the options flow."""
        return BiblioCommonsOptionsFlow()

    async def _async_validate_credentials(
        self, subdomain: str, username: str, pin: str
    ) -> int:
        """Validate credentials against BiblioCommons and return account_id."""
        session = aiohttp_client.async_create_clientsession(
            self.hass, cookie_jar=aiohttp.CookieJar()
        )
        client = BiblioCommonsApiClient(
            session=session,
            library_subdomain=subdomain,
            username=username,
            pin=pin,
        )
        return await client.async_authenticate()

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Handle the initial step."""
        errors: dict[str, str] = {}

        if user_input is not None:
            subdomain = normalize_subdomain(user_input[CONF_LIBRARY_SUBDOMAIN])
            username = user_input[CONF_USERNAME].strip()
            pin = user_input[CONF_PIN]
            account_name = (user_input.get(CONF_ACCOUNT_NAME) or "").strip()

            if not subdomain:
                errors[CONF_LIBRARY_SUBDOMAIN] = "invalid_subdomain"
            else:
                try:
                    account_id = await self._async_validate_credentials(
                        subdomain, username, pin
                    )
                except BiblioCommonsAuthError:
                    errors["base"] = "invalid_auth"
                except BiblioCommonsConnectionError:
                    errors["base"] = "cannot_connect"
                except Exception:  # noqa: BLE001
                    _LOGGER.exception("Unexpected error authenticating to BiblioCommons")
                    errors["base"] = "unknown"
                else:
                    unique_id = f"{subdomain}_{account_id}"
                    await self.async_set_unique_id(unique_id)
                    self._abort_if_unique_id_configured()

                    title = account_name or f"{subdomain.upper()} Library"
                    return self.async_create_entry(
                        title=title,
                        data={
                            CONF_LIBRARY_SUBDOMAIN: subdomain,
                            CONF_ACCOUNT_NAME: title,
                            CONF_USERNAME: username,
                            CONF_PIN: pin,
                            CONF_SCAN_INTERVAL: int(
                                user_input.get(
                                    CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL_MINUTES
                                )
                            ),
                            CONF_DUE_SOON_DAYS: int(
                                user_input.get(
                                    CONF_DUE_SOON_DAYS, DEFAULT_DUE_SOON_DAYS
                                )
                            ),
                        },
                    )

        defaults = user_input or {}
        schema = vol.Schema(
            {
                vol.Required(
                    CONF_LIBRARY_SUBDOMAIN,
                    default=defaults.get(
                        CONF_LIBRARY_SUBDOMAIN, DEFAULT_LIBRARY_SUBDOMAIN
                    ),
                ): str,
                vol.Optional(
                    CONF_ACCOUNT_NAME,
                    default=defaults.get(CONF_ACCOUNT_NAME, ""),
                ): str,
                vol.Required(
                    CONF_USERNAME,
                    default=defaults.get(CONF_USERNAME, ""),
                ): str,
                vol.Required(CONF_PIN): TextSelector(
                    TextSelectorConfig(type=TextSelectorType.PASSWORD)
                ),
                vol.Optional(
                    CONF_SCAN_INTERVAL,
                    default=defaults.get(
                        CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL_MINUTES
                    ),
                ): vol.All(
                    vol.Coerce(int),
                    vol.Range(
                        min=MIN_SCAN_INTERVAL_MINUTES, max=MAX_SCAN_INTERVAL_MINUTES
                    ),
                ),
                vol.Optional(
                    CONF_DUE_SOON_DAYS,
                    default=defaults.get(CONF_DUE_SOON_DAYS, DEFAULT_DUE_SOON_DAYS),
                ): vol.All(vol.Coerce(int), vol.Range(min=1, max=14)),
            }
        )

        return self.async_show_form(
            step_id="user",
            data_schema=schema,
            errors=errors,
        )

    async def async_step_reauth(
        self, entry_data: dict[str, Any]
    ) -> ConfigFlowResult:
        """Handle reauthentication when credentials expire or change."""
        self._reauth_entry = self.hass.config_entries.async_get_entry(
            self.context["entry_id"]
        )
        return await self.async_step_reauth_confirm()

    async def async_step_reauth_confirm(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Prompt user for updated library card/PIN."""
        assert self._reauth_entry is not None
        errors: dict[str, str] = {}
        subdomain = self._reauth_entry.data[CONF_LIBRARY_SUBDOMAIN]

        if user_input is not None:
            username = user_input[CONF_USERNAME].strip()
            pin = user_input[CONF_PIN]
            try:
                await self._async_validate_credentials(subdomain, username, pin)
            except BiblioCommonsAuthError:
                errors["base"] = "invalid_auth"
            except BiblioCommonsConnectionError:
                errors["base"] = "cannot_connect"
            except Exception:  # noqa: BLE001
                _LOGGER.exception("Unexpected error during reauth")
                errors["base"] = "unknown"
            else:
                return self.async_update_reload_and_abort(
                    self._reauth_entry,
                    data={
                        **self._reauth_entry.data,
                        CONF_USERNAME: username,
                        CONF_PIN: pin,
                    },
                )

        schema = vol.Schema(
            {
                vol.Required(
                    CONF_USERNAME,
                    default=self._reauth_entry.data.get(CONF_USERNAME, ""),
                ): str,
                vol.Required(CONF_PIN): TextSelector(
                    TextSelectorConfig(type=TextSelectorType.PASSWORD)
                ),
            }
        )
        return self.async_show_form(
            step_id="reauth_confirm",
            data_schema=schema,
            errors=errors,
            description_placeholders={"library": subdomain.upper()},
        )


class BiblioCommonsOptionsFlow(OptionsFlow):
    """Handle options flow for BiblioCommons Library."""

    async def async_step_init(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Manage polling interval and due-soon threshold."""
        if user_input is not None:
            return self.async_create_entry(title="", data=user_input)

        current_scan = self.config_entry.options.get(
            CONF_SCAN_INTERVAL,
            self.config_entry.data.get(
                CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL_MINUTES
            ),
        )
        current_due_soon = self.config_entry.options.get(
            CONF_DUE_SOON_DAYS,
            self.config_entry.data.get(CONF_DUE_SOON_DAYS, DEFAULT_DUE_SOON_DAYS),
        )

        schema = vol.Schema(
            {
                vol.Required(
                    CONF_SCAN_INTERVAL, default=int(current_scan)
                ): vol.All(
                    vol.Coerce(int),
                    vol.Range(
                        min=MIN_SCAN_INTERVAL_MINUTES, max=MAX_SCAN_INTERVAL_MINUTES
                    ),
                ),
                vol.Required(
                    CONF_DUE_SOON_DAYS, default=int(current_due_soon)
                ): vol.All(vol.Coerce(int), vol.Range(min=1, max=14)),
            }
        )
        return self.async_show_form(step_id="init", data_schema=schema)
