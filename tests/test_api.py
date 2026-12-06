"""Unit tests for the BiblioCommons API client and payload parsers."""

from __future__ import annotations

import datetime as dt
import importlib.util
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import AsyncMock, MagicMock

# Provide a lightweight aiohttp stub when running unit tests outside Home Assistant
if "aiohttp" not in sys.modules:
    try:
        import aiohttp  # noqa: F401
    except ImportError:
        _aiohttp_stub = types.ModuleType("aiohttp")

        class _ClientError(Exception):
            pass

        class _ClientTimeout:
            def __init__(self, total=None) -> None:
                self.total = total

        class _ClientSession:
            pass

        _aiohttp_stub.ClientError = _ClientError  # type: ignore[attr-defined]
        _aiohttp_stub.ClientTimeout = _ClientTimeout  # type: ignore[attr-defined]
        _aiohttp_stub.ClientSession = _ClientSession  # type: ignore[attr-defined]
        sys.modules["aiohttp"] = _aiohttp_stub

# Load const.py and api.py directly without requiring homeassistant installed locally
_PKG_DIR = Path(__file__).resolve().parents[1] / "custom_components" / "bibliocommons"
_pkg = types.ModuleType("bibliocommons_test_pkg")
_pkg.__path__ = [str(_PKG_DIR)]
sys.modules["bibliocommons_test_pkg"] = _pkg

_const_spec = importlib.util.spec_from_file_location(
    "bibliocommons_test_pkg.const", _PKG_DIR / "const.py"
)
assert _const_spec and _const_spec.loader
_const_mod = importlib.util.module_from_spec(_const_spec)
sys.modules["bibliocommons_test_pkg.const"] = _const_mod
_const_spec.loader.exec_module(_const_mod)

_api_spec = importlib.util.spec_from_file_location(
    "bibliocommons_test_pkg.api", _PKG_DIR / "api.py"
)
assert _api_spec and _api_spec.loader
api = importlib.util.module_from_spec(_api_spec)
sys.modules["bibliocommons_test_pkg.api"] = api
_api_spec.loader.exec_module(api)

SAMPLE_CHECKOUTS_PAYLOAD = {
    "entities": {
        "checkouts": {
            "chk_2": {
                "checkoutId": "chk_2",
                "metadataId": "S143C200",
                "bibTitle": "Dune",
                "dueDate": "2026-12-07",
                "status": "OUT",
                "materialType": "PHYSICAL",
                "actions": ["renew"],
                "timesRenewed": 1,
                "branch": {"name": "Beaverton City Library"},
                "callNumber": "SCI-FI HERBERT",
            },
            "chk_1": {
                "checkoutId": "chk_1",
                "metadataId": "S143C100",
                "bibTitle": "Goodnight Moon",
                "dueDate": "2026-12-03",
                "status": "OVERDUE",
                "materialType": "PHYSICAL",
                "actions": [],
                "timesRenewed": 2,
                "branch": {"name": "Cedar Mill"},
            },
            "chk_3": {
                "checkoutId": "chk_3",
                "metadataId": "S143C300",
                "bibTitle": "Project Hail Mary",
                "dueDate": "2026-12-20",
                "status": "OUT",
                "materialType": "DIGITAL",
                "actions": ["checkIn"],
                "timesRenewed": 0,
            },
        },
        "bibs": {
            "S143C100": {
                "briefInfo": {
                    "authors": ["Brown, Margaret Wise"],
                    "format": "BOARD_BOOK",
                    "jacket": {"medium": "https://example.org/cover1.jpg"},
                }
            },
            "S143C200": {
                "briefInfo": {
                    "authors": ["Herbert, Frank"],
                    "format": "BK",
                    "jacket": {"localUrl": "https://example.org/cover2.jpg"},
                }
            },
            "S143C300": {
                "briefInfo": {
                    "authors": ["Weir, Andy"],
                    "format": "EBOOK",
                }
            },
        },
    }
}

SAMPLE_HOLDS_PAYLOAD = {
    "entities": {
        "holds": {
            "h_wait": {
                "holdId": "h_wait",
                "metadataId": "S143C500",
                "bibTitle": "The Anxious Generation",
                "status": "NOT_YET_AVAILABLE",
                "holdsPosition": 14,
                "pickupLocation": {"name": "Beaverton City Library"},
                "holdPlacedDate": "2026-11-10",
                "materialType": "PHYSICAL",
            },
            "h_ready": {
                "holdId": "h_ready",
                "metadataId": "S143C400",
                "bibTitle": "Atomic Habits",
                "status": "READY_FOR_PICKUP",
                "holdsPosition": 1,
                "pickupLocation": {"name": "Cedar Mill"},
                "expiryDate": "2026-12-10",
                "materialType": "PHYSICAL",
            },
        },
        "bibs": {
            "S143C400": {"briefInfo": {"authors": ["Clear, James"], "format": "BK"}},
            "S143C500": {"briefInfo": {"authors": ["Haidt, Jonathan"], "format": "BK"}},
        },
    }
}

SAMPLE_FINES_PAYLOAD = {
    "entities": {
        "fines": {
            "f1": {"bibTitle": "Lost Bookmark", "reason": "Damaged", "amount": 2.5},
        }
    },
    "borrowing": {"summaries": {"fines": {"total": {"value": 2.5}}}},
}


class FakeCookie:
    def __init__(self, key: str, value: str) -> None:
        self.key = key
        self.value = value


class FakeCookieJar:
    def __init__(self, cookies: list[FakeCookie] | None = None) -> None:
        self._cookies = list(cookies or [])

    def clear(self) -> None:
        self._cookies.clear()

    def __iter__(self):
        return iter(self._cookies)


class FakeResponse:
    def __init__(self, status: int = 200, text_data: str = "", json_data=None) -> None:
        self.status = status
        self._text = text_data
        self._json = json_data

    async def text(self) -> str:
        return self._text

    async def json(self, content_type=None):
        return self._json

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False


class TestBiblioCommonsParsers(unittest.TestCase):
    """Test payload parsing, sorting, and date calculations."""

    def test_extract_csrf_token_variants(self) -> None:
        html_a = '<input name="authenticity_token" type="hidden" value="tok123==" />'
        html_b = '<input value="tok456==" name="authenticity_token" />'
        html_c = '<meta name="csrf-token" content="tok789==" />'
        self.assertEqual(api._extract_csrf_token(html_a), "tok123==")
        self.assertEqual(api._extract_csrf_token(html_b), "tok456==")
        self.assertEqual(api._extract_csrf_token(html_c), "tok789==")
        self.assertIsNone(api._extract_csrf_token("<html><body>No token</body></html>"))

    def test_parse_checkouts_sorting_and_flags(self) -> None:
        today = dt.date(2026, 12, 5)
        loans = api.parse_checkouts_payload(
            SAMPLE_CHECKOUTS_PAYLOAD, "wccls", due_soon_days=3, today=today
        )
        self.assertEqual(len(loans), 3)

        # Sorted soonest due first: overdue -> due soon -> later
        self.assertEqual(loans[0].title, "Goodnight Moon")
        self.assertTrue(loans[0].overdue)
        self.assertFalse(loans[0].due_soon)
        self.assertEqual(loans[0].days_until_due, -2)
        self.assertEqual(loans[0].format_label, "Board Book")
        self.assertEqual(loans[0].cover_url, "https://example.org/cover1.jpg")

        self.assertEqual(loans[1].title, "Dune")
        self.assertFalse(loans[1].overdue)
        self.assertTrue(loans[1].due_soon)
        self.assertTrue(loans[1].renewable)
        self.assertEqual(loans[1].days_until_due, 2)
        self.assertEqual(loans[1].cover_url, "https://example.org/cover2.jpg")
        self.assertEqual(loans[1].url, "https://wccls.bibliocommons.com/v2/record/S143C200")

        self.assertEqual(loans[2].title, "Project Hail Mary")
        self.assertFalse(loans[2].overdue)
        self.assertFalse(loans[2].due_soon)
        self.assertFalse(loans[2].renewable)
        self.assertEqual(loans[2].format_label, "eBook")

    def test_parse_holds_ready_first(self) -> None:
        holds = api.parse_holds_payload(SAMPLE_HOLDS_PAYLOAD, "wccls")
        self.assertEqual(len(holds), 2)
        self.assertEqual(holds[0].title, "Atomic Habits")
        self.assertTrue(holds[0].ready_for_pickup)
        self.assertEqual(holds[0].pickup_branch, "Cedar Mill")
        self.assertEqual(holds[0].expiry_date, dt.date(2026, 12, 10))

        self.assertEqual(holds[1].title, "The Anxious Generation")
        self.assertFalse(holds[1].ready_for_pickup)
        self.assertEqual(holds[1].position, 14)

    def test_parse_fines(self) -> None:
        total, fines = api.parse_fines_payload(SAMPLE_FINES_PAYLOAD)
        self.assertEqual(total, 2.5)
        self.assertEqual(len(fines), 1)
        self.assertEqual(fines[0].title, "Lost Bookmark")


class TestBiblioCommonsClientAsync(unittest.IsolatedAsyncioTestCase):
    """Test async authentication, duplicate cookies, and gateway requests."""

    async def test_authenticate_and_fetch_account(self) -> None:
        session = MagicMock()
        jar = FakeCookieJar()
        session.cookie_jar = jar

        login_html = (
            '<form><input name="authenticity_token" value="csrf_abc" /></form>'
        )

        def fake_get(*args, **kwargs):
            return FakeResponse(200, text_data=login_html)

        def fake_post(*args, **kwargs):
            # Simulate duplicate cookies across domains (common BiblioCommons SSO quirk)
            jar._cookies.extend(
                [
                    FakeCookie("bc_access_token", "tok_live"),
                    FakeCookie("bc_access_token", "tok_live"),
                    FakeCookie("session_id", "abc-def-12345"),
                ]
            )
            return FakeResponse(200, text_data="<html>Dashboard</html>")

        def fake_request(method, url, **kwargs):
            if url.endswith("/checkouts"):
                return FakeResponse(200, json_data=SAMPLE_CHECKOUTS_PAYLOAD)
            if url.endswith("/holds"):
                return FakeResponse(200, json_data=SAMPLE_HOLDS_PAYLOAD)
            if url.endswith("/fines"):
                return FakeResponse(404, text_data="Not Found")
            return FakeResponse(404)

        session.get = MagicMock(side_effect=fake_get)
        session.post = MagicMock(side_effect=fake_post)
        session.request = MagicMock(side_effect=fake_request)

        client = api.BiblioCommonsApiClient(session, "wccls", "123456", "9999")
        account_id = await client.async_authenticate()
        self.assertEqual(account_id, 12346)

        data = await client.async_fetch_account_data(due_soon_days=3)
        self.assertEqual(data.library_subdomain, "wccls")
        self.assertEqual(len(data.loans), 3)
        self.assertEqual(len(data.holds), 2)
        self.assertEqual(len(data.ready_holds), 1)
        self.assertEqual(data.fines_total, 0.0)

    async def test_invalid_credentials_raises_auth_error(self) -> None:
        session = MagicMock()
        session.cookie_jar = FakeCookieJar()
        session.get = MagicMock(
            return_value=FakeResponse(
                200, text_data='<input name="authenticity_token" value="tok" />'
            )
        )
        session.post = MagicMock(return_value=FakeResponse(200, text_data="Login failed"))

        client = api.BiblioCommonsApiClient(session, "wccls", "bad", "bad")
        with self.assertRaises(api.BiblioCommonsAuthError):
            await client.async_authenticate()

    async def test_reauthenticates_on_401_and_renews_checkout(self) -> None:
        session = MagicMock()
        jar = FakeCookieJar()
        session.cookie_jar = jar
        auth_calls = 0

        def fake_get(*args, **kwargs):
            return FakeResponse(
                200, text_data='<input name="authenticity_token" value="csrf_1" />'
            )

        def fake_post(*args, **kwargs):
            nonlocal auth_calls
            auth_calls += 1
            jar.clear()
            jar._cookies.extend(
                [
                    FakeCookie("bc_access_token", f"tok_{auth_calls}"),
                    FakeCookie("session_id", "sess-555"),
                ]
            )
            return FakeResponse(200, text_data="ok")

        patch_attempts = 0

        def fake_request(method, url, **kwargs):
            nonlocal patch_attempts
            if method == "PATCH" and url.endswith("/checkouts"):
                patch_attempts += 1
                if patch_attempts == 1:
                    return FakeResponse(401, text_data="expired")
                self.assertEqual(kwargs["json"]["accountId"], 556)
                self.assertEqual(kwargs["json"]["checkoutIds"], ["chk_2"])
                self.assertTrue(kwargs["json"]["renew"])
                return FakeResponse(200, json_data={"failures": {}})
            return FakeResponse(200, json_data={})

        session.get = MagicMock(side_effect=fake_get)
        session.post = MagicMock(side_effect=fake_post)
        session.request = MagicMock(side_effect=fake_request)

        client = api.BiblioCommonsApiClient(session, "wccls", "card", "pin")
        await client.async_authenticate()
        res = await client.async_renew_checkouts(["chk_2"])
        self.assertEqual(res, {"failures": {}})
        self.assertEqual(auth_calls, 2)
        self.assertEqual(patch_attempts, 2)


if __name__ == "__main__":
    unittest.main()
