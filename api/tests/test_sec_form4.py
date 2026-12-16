"""The Form 4 parser (docs/sec.md) on realistic ownershipDocument fixtures."""

from datetime import date
from pathlib import Path

import pytest

from tickerglass_api.services.sec.form4 import Form4Error, parse_form4

FIX = Path(__file__).parent / "fixtures" / "sec"


def load(name: str) -> bytes:
    return (FIX / name).read_bytes()


def test_open_market_buy() -> None:
    form = parse_form4(load("form4_buy.xml"))
    assert (form.issuer_cik, form.issuer_name, form.issuer_symbol) == (320193, "Apple Inc.", "AAPL")
    assert form.owners == ("Doe Jane",)
    assert form.roles == ("Chief Financial Officer",)
    assert not form.amendment
    (trade,) = form.trades
    assert trade.date == date(2026, 12, 8)
    assert (trade.code, trade.acquired, trade.derivative) == ("P", True, False)
    assert (trade.shares, trade.price, trade.owned_after) == (1000.0, 150.25, 5000.0)


def test_sale_with_two_lines_and_a_footnoted_price_that_still_has_a_value() -> None:
    form = parse_form4(load("form4_sale.xml"))
    assert [(t.code, t.acquired, t.shares, t.price) for t in form.trades] == [
        ("S", False, 400.0, 160.0),
        ("S", False, 100.0, 161.5),
    ]


def test_several_owners_and_roles() -> None:
    form = parse_form4(load("form4_multi_owner.xml"))
    assert form.owners == ("Roe Richard", "Example Capital LP")
    assert form.roles == ("Director", "10% owner", "Fund")
    assert form.issuer_symbol == "AAPL"


def test_derivative_only_with_a_footnote_price() -> None:
    form = parse_form4(load("form4_derivative.xml"))
    (trade,) = form.trades
    assert trade.derivative
    assert trade.price is None
    assert (trade.code, trade.acquired, trade.shares, trade.owned_after) == (
        "M",
        False,
        3000.0,
        7000.0,
    )


def test_amendment_flag() -> None:
    assert parse_form4(load("form4_amendment.xml")).amendment


@pytest.mark.parametrize(
    "xml",
    [
        load("form4_doctype.xml"),
        b'<?xml version="1.0"?><!doctype x><ownershipDocument/>',
        b"<!ENTITY a 'b'><ownershipDocument/>",
    ],
)
def test_doctype_and_entity_are_refused(xml: bytes) -> None:
    with pytest.raises(Form4Error, match="DOCTYPE"):
        parse_form4(xml)


@pytest.mark.parametrize(
    "xml",
    [
        '<?xml version="1.0"?><!DOCTYPE a><ownershipDocument/>'.encode("utf-16"),
        '<?xml version="1.0"?><ownershipDocument/>'.encode("utf-16-le"),
        '<?xml version="1.0"?><!DOCTYPE a><ownershipDocument/>'.encode("utf-32"),
        b'<?xml version="1.0" encoding="UTF-16"?><ownershipDocument/>',
        b'<?xml version="1.0" encoding="windows-1252"?><ownershipDocument/>',
        b"<ownershipDocument>\xff\xfe</ownershipDocument>",
    ],
)
def test_other_encodings_are_refused(xml: bytes) -> None:
    with pytest.raises(Form4Error, match="UTF-8"):
        parse_form4(xml)


def test_utf8_declarations_and_a_bom_are_fine() -> None:
    for head in (b'<?xml version="1.0" encoding="UTF-8"?>', b"\xef\xbb\xbf<?xml version='1.0'?>"):
        assert parse_form4(head + b"<ownershipDocument/>").trades == ()


@pytest.mark.parametrize("xml", [b"<ownershipDocument>", b"<html/>", b""])
def test_garbage_is_refused(xml: bytes) -> None:
    with pytest.raises(Form4Error):
        parse_form4(xml)


def test_lines_without_a_date_code_or_shares_are_skipped() -> None:
    xml = b"""<ownershipDocument><issuer><issuerCik>1</issuerCik></issuer>
    <nonDerivativeTable>
      <nonDerivativeTransaction><transactionCoding><transactionCode>P</transactionCode></transactionCoding></nonDerivativeTransaction>
      <nonDerivativeTransaction><transactionDate><value>2026-01-02</value></transactionDate>
        <transactionCoding><transactionCode>P</transactionCode></transactionCoding>
        <transactionAmounts>
          <transactionShares><footnoteId id="F1"/></transactionShares>
        </transactionAmounts>
      </nonDerivativeTransaction>
    </nonDerivativeTable></ownershipDocument>"""
    assert parse_form4(xml).trades == ()
