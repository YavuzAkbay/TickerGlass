"""The exchanges, in the order totals name them."""

from ....providers.http import Send
from .base import Venue
from .binance import BinanceVenue
from .bitstamp import BitstampVenue
from .bybit import BybitVenue
from .coinbase import CoinbaseVenue
from .kraken import KrakenVenue
from .okx import OkxVenue

VENUE_CLASSES: tuple[type[Venue], ...] = (
    BinanceVenue,
    CoinbaseVenue,
    KrakenVenue,
    OkxVenue,
    BybitVenue,
    BitstampVenue,
)
VENUE_IDS = tuple(c.id for c in VENUE_CLASSES)


def make_venues(send: Send | None = None) -> dict[str, Venue]:
    return {c.id: c(send) for c in VENUE_CLASSES}
