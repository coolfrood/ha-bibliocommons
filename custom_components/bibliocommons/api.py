"""Async API client for BiblioCommons-powered public libraries."""

from __future__ import annotations

from dataclasses import dataclass, field
import datetime as dt
import logging
import re
from typing import Any

import aiohttp

from .const import FORMAT_LABELS, GATEWAY_BASE_URL

_LOGGER = logging.getLogger(__name__)

_USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

_CSRF_PATTERNS = (
    re.compile(
        r'<input[^>]+name=["\']authenticity_token["\'][^>]+value=["\']([^"\']+)["\']',
        re.IGNORECASE,
    ),
    re.compile(
        r'<input[^>]+value=["\']([^"\']+)["\'][^>]+name=["\']authenticity_token["\']',
        re.IGNORECASE,
    ),
    re.compile(
        r'<meta[^>]+name=["\']csrf-token["\'][^>]+content=["\']([^"\']+)["\']',
        re.IGNORECASE,
    ),
)

_HOLD_STATUS_SORT_ORDER = {
    "READY_FOR_PICKUP": 0,
    "IN_TRANSIT": 1,
    "NOT_YET_AVAILABLE": 2,
    "SUSPENDED": 3,
}


class BiblioCommonsError(Exception):
    """Base error for BiblioCommons API operations."""


class BiblioCommonsAuthError(BiblioCommonsError):
    """Authentication failed (invalid credentials or expired session)."""


class BiblioCommonsConnectionError(BiblioCommonsError):
    """Network or unexpected server error talking to BiblioCommons."""


@dataclass(slots=True)
class LibraryLoan:
    """A single checked-out library item."""

    checkout_id: str
    metadata_id: str | None
    title: str
    author: str | None
    due_date: dt.date | None
    days_until_due: int | None
    status: str | None
    overdue: bool
    due_soon: bool
    material_type: str | None
    format_code: str | None
    format_label: str | None
    renewable: bool
    times_renewed: int
    branch: str | None
    call_number: str | None
    cover_url: str | None
    url: str | None

    def to_dict(self) -> dict[str, Any]:
        """Serialize for Home Assistant entity attributes."""
        return {
            "checkout_id": self.checkout_id,
            "metadata_id": self.metadata_id,
            "title": self.title,
            "author": self.author,
            "due_date": self.due_date.isoformat() if self.due_date else None,
            "days_until_due": self.days_until_due,
            "status": self.status,
            "overdue": self.overdue,
            "due_soon": self.due_soon,
            "material_type": self.material_type,
            "format": self.format_label or self.format_code,
            "renewable": self.renewable,
            "times_renewed": self.times_renewed,
            "branch": self.branch,
            "call_number": self.call_number,
            "cover_url": self.cover_url,
            "url": self.url,
        }


@dataclass(slots=True)
class LibraryHold:
    """A single library hold / reservation."""

    hold_id: str
    metadata_id: str | None
    title: str
    author: str | None
    status: str | None
    position: int | None
    pickup_branch: str | None
    placed_date: dt.date | None
    expiry_date: dt.date | None
    material_type: str | None
    format_code: str | None
    format_label: str | None
    cover_url: str | None
    url: str | None

    @property
    def ready_for_pickup(self) -> bool:
        """Return True if the hold is waiting on the pickup shelf."""
        return self.status == "READY_FOR_PICKUP"

    def to_dict(self) -> dict[str, Any]:
        """Serialize for Home Assistant entity attributes."""
        return {
            "hold_id": self.hold_id,
            "metadata_id": self.metadata_id,
            "title": self.title,
            "author": self.author,
            "status": self.status,
            "ready_for_pickup": self.ready_for_pickup,
            "position": self.position,
            "pickup_branch": self.pickup_branch,
            "placed_date": self.placed_date.isoformat() if self.placed_date else None,
            "expiry_date": self.expiry_date.isoformat() if self.expiry_date else None,
            "material_type": self.material_type,
            "format": self.format_label or self.format_code,
            "cover_url": self.cover_url,
            "url": self.url,
        }


@dataclass(slots=True)
class LibraryFine:
    """A single fee or fine item if reported by the library."""

    fine_id: str
    title: str | None
    reason: str | None
    amount: float
    date: str | None

    def to_dict(self) -> dict[str, Any]:
        """Serialize for Home Assistant entity attributes."""
        return {
            "fine_id": self.fine_id,
            "title": self.title,
            "reason": self.reason,
            "amount": round(self.amount, 2),
            "date": self.date,
        }


@dataclass(slots=True)
class LibraryAccountData:
    """Full snapshot of a BiblioCommons patron account."""

    library_subdomain: str
    account_id: int
    loans: list[LibraryLoan] = field(default_factory=list)
    holds: list[LibraryHold] = field(default_factory=list)
    fines: list[LibraryFine] = field(default_factory=list)
    fines_total: float = 0.0
    fetched_at: dt.datetime = field(
        default_factory=lambda: dt.datetime.now(dt.timezone.utc)
    )

    @property
    def overdue_loans(self) -> list[LibraryLoan]:
        """Return currently overdue loans."""
        return [loan for loan in self.loans if loan.overdue]

    @property
    def due_soon_loans(self) -> list[LibraryLoan]:
        """Return non-overdue loans due within the configured window."""
        return [loan for loan in self.loans if loan.due_soon]

    @property
    def ready_holds(self) -> list[LibraryHold]:
        """Return holds ready for pickup."""
        return [hold for hold in self.holds if hold.ready_for_pickup]

    @property
    def next_due_loan(self) -> LibraryLoan | None:
        """Return the loan with the earliest due date."""
        for loan in self.loans:
            if loan.due_date is not None:
                return loan
        return None


def _parse_iso_date(value: Any) -> dt.date | None:
    """Parse an ISO YYYY-MM-DD or full ISO datetime string into a date."""
    if not value or not isinstance(value, str):
        return None
    try:
        return dt.date.fromisoformat(value[:10])
    except ValueError:
        return None


def _extract_csrf_token(html: str) -> str | None:
    """Extract Rails authenticity_token from a BiblioCommons login page."""
    for pattern in _CSRF_PATTERNS:
        match = pattern.search(html)
        if match:
            return match.group(1)
    return None


def _brief_info(payload: dict[str, Any], metadata_id: str | None) -> dict[str, Any]:
    """Return joined briefInfo dict from entities.bibs[metadata_id]."""
    if not metadata_id:
        return {}
    bib = payload.get("entities", {}).get("bibs", {}).get(metadata_id)
    if not isinstance(bib, dict):
        return {}
    brief = bib.get("briefInfo")
    return brief if isinstance(brief, dict) else {}


def _extract_cover_url(brief: dict[str, Any]) -> str | None:
    """Pick the best available cover image URL from briefInfo.jacket."""
    jacket = brief.get("jacket")
    if not isinstance(jacket, dict):
        return None
    for key in ("localUrl", "medium", "small", "large"):
        val = jacket.get(key)
        if isinstance(val, str) and val.startswith(("http://", "https://")):
            return val
    return None


def _extract_author(brief: dict[str, Any]) -> str | None:
    """Return the first author name from briefInfo."""
    authors = brief.get("authors")
    if isinstance(authors, list) and authors:
        first = authors[0]
        if isinstance(first, str) and first.strip():
            return first.strip()
    return None


def _format_label(format_code: str | None) -> str | None:
    """Convert a BiblioCommons format code into a clean human-readable label."""
    if not format_code:
        return None
    if format_code in FORMAT_LABELS:
        return FORMAT_LABELS[format_code]
    return format_code.replace("_", " ").title()


def _clean_branch_name(branch_obj: Any) -> str | None:
    """Extract a readable branch name or code."""
    if not isinstance(branch_obj, dict):
        return None
    name = branch_obj.get("name")
    if isinstance(name, str) and name.strip():
        return name.strip()
    code = branch_obj.get("code")
    if isinstance(code, str) and code.strip():
        return code.strip()
    return None


def parse_checkouts_payload(
    payload: dict[str, Any],
    library_subdomain: str,
    *,
    due_soon_days: int = 3,
    today: dt.date | None = None,
) -> list[LibraryLoan]:
    """Parse a BiblioCommons /checkouts gateway payload into LibraryLoan items."""
    ref_today = today or dt.date.today()
    origin = f"https://{library_subdomain}.bibliocommons.com"
    checkouts = payload.get("entities", {}).get("checkouts", {})
    if not isinstance(checkouts, dict):
        return []

    loans: list[LibraryLoan] = []
    for checkout_id, item in checkouts.items():
        if not isinstance(item, dict):
            continue
        mid = item.get("metadataId")
        brief = _brief_info(payload, mid)
        title = (
            item.get("bibTitle")
            or item.get("title")
            or brief.get("title")
            or "Unknown Title"
        )
        due_date = _parse_iso_date(item.get("dueDate"))
        days_until_due = (due_date - ref_today).days if due_date else None
        status = item.get("status")
        overdue = status == "OVERDUE" or (
            days_until_due is not None and days_until_due < 0
        )
        due_soon = (
            not overdue
            and days_until_due is not None
            and 0 <= days_until_due <= due_soon_days
        )
        actions = item.get("actions") or []
        format_code = brief.get("format") or item.get("format")
        format_label = _format_label(format_code)

        loans.append(
            LibraryLoan(
                checkout_id=str(item.get("checkoutId") or checkout_id),
                metadata_id=mid,
                title=str(title).strip(),
                author=_extract_author(brief),
                due_date=due_date,
                days_until_due=days_until_due,
                status=status,
                overdue=overdue,
                due_soon=due_soon,
                material_type=item.get("materialType"),
                format_code=format_code,
                format_label=format_label,
                renewable="renew" in actions,
                times_renewed=int(item.get("timesRenewed") or 0),
                branch=_clean_branch_name(item.get("branch")),
                call_number=item.get("callNumber"),
                cover_url=_extract_cover_url(brief),
                url=f"{origin}/v2/record/{mid}" if mid else None,
            )
        )

    loans.sort(
        key=lambda loan: (
            loan.due_date is None,
            loan.due_date or dt.date.max,
            loan.title.lower(),
        )
    )
    return loans


def parse_holds_payload(
    payload: dict[str, Any],
    library_subdomain: str,
) -> list[LibraryHold]:
    """Parse a BiblioCommons /holds gateway payload into LibraryHold items."""
    origin = f"https://{library_subdomain}.bibliocommons.com"
    holds_map = payload.get("entities", {}).get("holds", {})
    if not isinstance(holds_map, dict):
        return []

    holds: list[LibraryHold] = []
    for hold_id, item in holds_map.items():
        if not isinstance(item, dict):
            continue
        mid = item.get("metadataId")
        brief = _brief_info(payload, mid)
        title = (
            item.get("bibTitle")
            or item.get("title")
            or brief.get("title")
            or "Unknown Title"
        )
        format_code = brief.get("format") or item.get("format")
        format_label = _format_label(format_code)
        pos_raw = item.get("holdsPosition")
        position = int(pos_raw) if isinstance(pos_raw, int) else None

        holds.append(
            LibraryHold(
                hold_id=str(item.get("holdId") or hold_id),
                metadata_id=mid,
                title=str(title).strip(),
                author=_extract_author(brief),
                status=item.get("status"),
                position=position,
                pickup_branch=_clean_branch_name(item.get("pickupLocation")),
                placed_date=_parse_iso_date(item.get("holdPlacedDate")),
                expiry_date=_parse_iso_date(item.get("expiryDate")),
                material_type=item.get("materialType"),
                format_code=format_code,
                format_label=format_label,
                cover_url=_extract_cover_url(brief),
                url=f"{origin}/v2/record/{mid}" if mid else None,
            )
        )

    holds.sort(
        key=lambda hold: (
            _HOLD_STATUS_SORT_ORDER.get(hold.status or "", 99),
            hold.position is None,
            hold.position or 999999,
            hold.title.lower(),
        )
    )
    return holds


def parse_fines_payload(payload: dict[str, Any]) -> tuple[float, list[LibraryFine]]:
    """Parse a BiblioCommons /fines payload (best-effort across library formats)."""
    fines_map = payload.get("entities", {}).get("fines", {})
    fines: list[LibraryFine] = []
    total = 0.0

    if isinstance(fines_map, dict):
        for fine_id, item in fines_map.items():
            if not isinstance(item, dict):
                continue
            amount_raw = item.get("amount") or item.get("balance") or 0
            if isinstance(amount_raw, dict):
                amount_raw = amount_raw.get("value") or amount_raw.get("amount") or 0
            try:
                amount = float(amount_raw)
            except (TypeError, ValueError):
                amount = 0.0
            total += amount
            fines.append(
                LibraryFine(
                    fine_id=str(fine_id),
                    title=item.get("bibTitle") or item.get("title"),
                    reason=item.get("reason") or item.get("type"),
                    amount=amount,
                    date=item.get("date"),
                )
            )

    summary_total = (
        payload.get("borrowing", {})
        .get("summaries", {})
        .get("fines", {})
        .get("total")
    )
    if isinstance(summary_total, (int, float)):
        total = float(summary_total)
    elif isinstance(summary_total, dict) and isinstance(
        summary_total.get("value"), (int, float)
    ):
        total = float(summary_total["value"])

    return round(total, 2), fines


class BiblioCommonsApiClient:
    """Async BiblioCommons client backed by aiohttp."""

    def __init__(
        self,
        session: aiohttp.ClientSession,
        library_subdomain: str,
        username: str,
        pin: str,
    ) -> None:
        """Initialize the client."""
        self._session = session
        self.library_subdomain = library_subdomain.strip().lower()
        self._username = username.strip()
        self._pin = pin
        self._access_token: str | None = None
        self._session_id: str | None = None
        self._account_id: int | None = None

    @property
    def catalog_origin(self) -> str:
        """Return the library's BiblioCommons web origin."""
        return f"https://{self.library_subdomain}.bibliocommons.com"

    @property
    def gateway_base(self) -> str:
        """Return the BiblioCommons gateway v2 base URL for this library."""
        return f"{GATEWAY_BASE_URL}/v2/libraries/{self.library_subdomain}"

    @property
    def account_id(self) -> int | None:
        """Return the authenticated account ID."""
        return self._account_id

    def _clear_auth(self) -> None:
        """Clear cached tokens and cookies so the next call re-authenticates."""
        self._access_token = None
        self._session_id = None
        self._account_id = None
        self._session.cookie_jar.clear()

    def _extract_auth_cookies(self) -> tuple[str | None, str | None]:
        """Extract bc_access_token and session_id from the cookie jar safely."""
        access_token: str | None = None
        session_id: str | None = None
        for cookie in self._session.cookie_jar:
            if cookie.key == "bc_access_token" and cookie.value:
                access_token = cookie.value
            elif cookie.key == "session_id" and cookie.value:
                session_id = cookie.value
        return access_token, session_id

    def _gateway_headers(self) -> dict[str, str]:
        """Build authenticated headers for gateway v2 requests."""
        headers = {
            "Accept": "application/json",
            "Origin": self.catalog_origin,
            "Referer": f"{self.catalog_origin}/",
            "User-Agent": _USER_AGENT,
        }
        if self._access_token:
            headers["X-Access-Token"] = self._access_token
        if self._session_id:
            headers["X-Session-Id"] = self._session_id
        return headers

    async def async_authenticate(self) -> int:
        """Authenticate against {subdomain}.bibliocommons.com and return account_id."""
        self._clear_auth()
        login_url = f"{self.catalog_origin}/user/login"
        params = {"destination": "/user_dashboard"}
        web_headers = {
            "User-Agent": _USER_AGENT,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        }

        try:
            async with self._session.get(
                login_url,
                params=params,
                headers=web_headers,
                allow_redirects=True,
                timeout=aiohttp.ClientTimeout(total=30),
            ) as resp:
                if resp.status >= 400:
                    raise BiblioCommonsConnectionError(
                        f"Library login page returned HTTP {resp.status}"
                    )
                html = await resp.text()
        except aiohttp.ClientError as err:
            raise BiblioCommonsConnectionError(
                f"Failed to reach {self.catalog_origin}: {err}"
            ) from err

        csrf_token = _extract_csrf_token(html)
        if not csrf_token:
            raise BiblioCommonsConnectionError(
                f"Could not find login form CSRF token at {self.catalog_origin}"
            )

        form_data = {
            "utf8": "\u2713",
            "authenticity_token": csrf_token,
            "name": self._username,
            "user_pin": self._pin,
            "local": "false",
            "remember_me": "true",
        }
        post_headers = {
            **web_headers,
            "Origin": self.catalog_origin,
            "Referer": f"{login_url}?destination=%2Fuser_dashboard",
        }

        try:
            async with self._session.post(
                login_url,
                params=params,
                data=form_data,
                headers=post_headers,
                allow_redirects=True,
                timeout=aiohttp.ClientTimeout(total=30),
            ) as resp:
                if resp.status >= 500:
                    raise BiblioCommonsConnectionError(
                        f"Library login failed with server HTTP {resp.status}"
                    )
                await resp.text()
        except aiohttp.ClientError as err:
            raise BiblioCommonsConnectionError(
                f"Network error during login to {self.catalog_origin}: {err}"
            ) from err

        access_token, session_id = self._extract_auth_cookies()
        if not access_token or not session_id:
            raise BiblioCommonsAuthError(
                "Invalid library card/username or PIN (session cookies not issued)"
            )

        self._access_token = access_token
        self._session_id = session_id

        account_id: int | None = None
        tail = session_id.rsplit("-", 1)[-1]
        if tail.isdigit():
            account_id = int(tail) + 1
        else:
            account_id = await self._fallback_lookup_account_id()

        if account_id is None:
            raise BiblioCommonsAuthError(
                "Authenticated but could not determine BiblioCommons account ID"
            )

        self._account_id = account_id
        _LOGGER.debug(
            "Authenticated to BiblioCommons library '%s' (account_id=%s)",
            self.library_subdomain,
            account_id,
        )
        return account_id

    async def _fallback_lookup_account_id(self) -> int | None:
        """Fallback: parse currentUserId from /v2/holds HTML if session_id format differs."""
        try:
            async with self._session.get(
                f"{self.catalog_origin}/v2/holds",
                headers={"User-Agent": _USER_AGENT},
                timeout=aiohttp.ClientTimeout(total=20),
            ) as resp:
                if resp.status >= 400:
                    return None
                text = await resp.text()
        except aiohttp.ClientError:
            return None

        match = re.search(r'"accountId"\s*:\s*(\d+)', text) or re.search(
            r'"currentUserId"\s*:\s*(\d+)', text
        )
        return int(match.group(1)) if match else None

    async def _request_json(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
        retry_auth: bool = True,
    ) -> dict[str, Any]:
        """Make an authenticated gateway v2 JSON request with single auto-reauth."""
        if not self._access_token or not self._account_id:
            await self.async_authenticate()

        url = f"{self.gateway_base}{path}"
        req_params = dict(params or {})
        if "accountId" not in req_params and method == "GET":
            req_params["accountId"] = self._account_id

        try:
            async with self._session.request(
                method,
                url,
                params=req_params,
                json=json_body,
                headers=self._gateway_headers(),
                timeout=aiohttp.ClientTimeout(total=30),
            ) as resp:
                if resp.status in (401, 403) and retry_auth:
                    _LOGGER.debug(
                        "Gateway returned %s for %s; re-authenticating",
                        resp.status,
                        path,
                    )
                    await self.async_authenticate()
                    if "accountId" in req_params:
                        req_params["accountId"] = self._account_id
                    if json_body and "accountId" in json_body:
                        json_body = {**json_body, "accountId": self._account_id}
                    return await self._request_json(
                        method,
                        path,
                        params=req_params,
                        json_body=json_body,
                        retry_auth=False,
                    )
                if resp.status in (401, 403):
                    raise BiblioCommonsAuthError(
                        f"Unauthorized ({resp.status}) calling {path}"
                    )
                if resp.status >= 400:
                    body = await resp.text()
                    raise BiblioCommonsConnectionError(
                        f"Gateway HTTP {resp.status} for {path}: {body[:200]}"
                    )
                data = await resp.json(content_type=None)
                return data if isinstance(data, dict) else {}
        except aiohttp.ClientError as err:
            raise BiblioCommonsConnectionError(
                f"Gateway request error for {path}: {err}"
            ) from err

    async def _fetch_paginated(
        self,
        path: str,
        entity_key: str,
        *,
        size: int = 100,
    ) -> dict[str, Any]:
        """Fetch all pages of a gateway collection and merge entities."""
        first = await self._request_json("GET", path, params={"size": size, "page": 1})
        merged_entities = dict(first.get("entities") or {})
        merged_items = dict(merged_entities.get(entity_key) or {})
        merged_bibs = dict(merged_entities.get("bibs") or {})

        pagination = (
            first.get("borrowing", {})
            .get(entity_key, {})
            .get("pagination", {})
        )
        total_pages = int(pagination.get("pages") or 1)
        for page in range(2, min(total_pages, 10) + 1):
            nxt = await self._request_json(
                "GET", path, params={"size": size, "page": page}
            )
            nxt_ent = nxt.get("entities") or {}
            merged_items.update(nxt_ent.get(entity_key) or {})
            merged_bibs.update(nxt_ent.get("bibs") or {})

        merged_entities[entity_key] = merged_items
        merged_entities["bibs"] = merged_bibs
        result = dict(first)
        result["entities"] = merged_entities
        return result

    async def async_fetch_account_data(
        self, *, due_soon_days: int = 3
    ) -> LibraryAccountData:
        """Fetch loans, holds, and fines for the authenticated account."""
        if not self._access_token or not self._account_id:
            await self.async_authenticate()

        checkouts_raw = await self._fetch_paginated("/checkouts", "checkouts")
        holds_raw = await self._fetch_paginated("/holds", "holds")

        fines_total = 0.0
        fines: list[LibraryFine] = []
        try:
            fines_raw = await self._request_json("GET", "/fines")
            fines_total, fines = parse_fines_payload(fines_raw)
        except BiblioCommonsError as err:
            _LOGGER.debug("Skipping optional /fines endpoint: %s", err)

        loans = parse_checkouts_payload(
            checkouts_raw,
            self.library_subdomain,
            due_soon_days=due_soon_days,
        )
        holds = parse_holds_payload(holds_raw, self.library_subdomain)

        return LibraryAccountData(
            library_subdomain=self.library_subdomain,
            account_id=self._account_id or 0,
            loans=loans,
            holds=holds,
            fines=fines,
            fines_total=fines_total,
        )

    async def async_renew_checkouts(self, checkout_ids: list[str]) -> dict[str, Any]:
        """Renew one or more checkouts via gateway PATCH /checkouts."""
        if not checkout_ids:
            return {"renewed": [], "failures": {}}
        if not self._access_token or not self._account_id:
            await self.async_authenticate()

        body = {
            "accountId": self._account_id,
            "checkoutIds": list(checkout_ids),
            "renew": True,
        }
        return await self._request_json(
            "PATCH",
            "/checkouts",
            params={"locale": "en-US"},
            json_body=body,
        )
