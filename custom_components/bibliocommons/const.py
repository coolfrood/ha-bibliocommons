"""Constants for the BiblioCommons Library integration."""

from __future__ import annotations

DOMAIN = "bibliocommons"

CONF_LIBRARY_SUBDOMAIN = "library_subdomain"
CONF_ACCOUNT_NAME = "account_name"
CONF_USERNAME = "username"
CONF_PIN = "pin"
CONF_SCAN_INTERVAL = "scan_interval"
CONF_DUE_SOON_DAYS = "due_soon_days"

DEFAULT_LIBRARY_SUBDOMAIN = "wccls"
DEFAULT_SCAN_INTERVAL_MINUTES = 60
DEFAULT_DUE_SOON_DAYS = 3

MIN_SCAN_INTERVAL_MINUTES = 15
MAX_SCAN_INTERVAL_MINUTES = 1440

GATEWAY_BASE_URL = "https://gateway.bibliocommons.com"

SERVICE_RENEW_LOAN = "renew_loan"
SERVICE_RENEW_ALL_ELIGIBLE = "renew_all_eligible"
SERVICE_REFRESH = "refresh"

ATTR_CHECKOUT_IDS = "checkout_ids"
ATTR_CONFIG_ENTRY_ID = "config_entry_id"
ATTR_DUE_SOON_ONLY = "due_soon_only"

FORMAT_LABELS: dict[str, str] = {
    "BK": "Book",
    "EBOOK": "eBook",
    "EAUDIOBOOK": "eAudiobook",
    "GRAPHIC_NOVEL": "Graphic Novel",
    "PICTURE_BOOK": "Picture Book",
    "BOARD_BOOK": "Board Book",
    "BOARD_GAME": "Board Game",
    "LPRINT": "Large Print",
    "DVD": "DVD",
    "BLURAY": "Blu-ray",
    "MUSIC_CD": "Music CD",
    "AB": "Audiobook CD",
    "BOOK_CD": "Book & CD",
    "PLAYAWAY": "Playaway",
    "PLAYAWAY_AUDIOBOOK": "Playaway",
    "MAGAZINE": "Magazine",
    "MAG_ONLINE": "Digital Magazine",
    "VIDEO_GAME": "Video Game",
    "READALONG": "Readalong",
    "KIT": "Kit",
}
