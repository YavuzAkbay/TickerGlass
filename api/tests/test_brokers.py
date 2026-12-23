# ruff: noqa: E501
"""Read-only broker sync (docs/design/roadmap-v4.md D5c): secret box, Alpaca and IBKR Flex
mapping, routes, sync and the scheduled job. All HTTP is stubbed: nothing here uses the network."""

import base64
import json
import logging
import stat
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from multiuser import Multi
from sqlalchemy import select
from test_portfolio import mk_portfolio

from tickerglass_api import models as m
from tickerglass_api.ownership import engine_system_session
from tickerglass_api.services.brokers import alpaca, ibkr_flex
from tickerglass_api.services.brokers.base import BrokerError, IdMaker, Skip, hash_cells
from tickerglass_api.services.brokers.job import BrokerSyncJob
from tickerglass_api.services.brokers.secretbox import SecretBox, SecretUnavailable, make_box
from tickerglass_api.services.brokers.sync import BrokerService
from tickerglass_api.settings import Settings

KEY = "AKTESTKEYID1234"
SECRET = "SECRETKEYVALUE9876"
TOKEN = "FLEXTOKENVALUE5555"
SECRETS = (KEY, SECRET, TOKEN)

Reply = tuple[int, Mapping[str, str], bytes]


def jreply(body: Any, status: int = 200) -> Reply:
    return status, {}, json.dumps(body).encode()


def xreply(body: str, status: int = 200) -> Reply:
    return status, {}, body.encode()


# -------------------------------------------------------------------------- secret box


def test_secretbox_round_trip_and_wrong_key() -> None:
    box = SecretBox(bytes(range(32)))
    sealed = box.seal({"token": "abc"}, "c1")
    assert "abc" not in sealed
    assert box.open(sealed, "c1") == {"token": "abc"}
    assert box.seal({"token": "abc"}, "c1") != sealed  # random nonce
    with pytest.raises(SecretUnavailable):
        SecretBox(bytes(32)).open(sealed, "c1")
    with pytest.raises(SecretUnavailable):
        box.open(sealed[:-4] + "AAAA", "c1")
    with pytest.raises(SecretUnavailable):
        box.open("not base64 !!", "c1")
    assert repr(box) == "SecretBox()"


def test_secretbox_key_resolution(tmp_path: Path) -> None:
    db = f"sqlite:///{tmp_path}/t.db"
    explicit = base64.b64encode(bytes(range(32))).decode()
    a = Settings(database_url=db, broker_secret_key=explicit)  # type: ignore[arg-type]
    assert make_box(a).open(SecretBox(bytes(range(32))).seal({"x": "1"}, "i"), "i") == {"x": "1"}
    assert "broker_secret_key" not in repr(a)
    with pytest.raises(ValueError):
        Settings(database_url=db, broker_secret_key="c2hvcnQ=")  # type: ignore[arg-type]
    # docker-compose passes an unset variable as an empty string.
    assert Settings(database_url=db, broker_secret_key="").broker_secret_key is None  # type: ignore[arg-type]
    # Derived from AUTH_SECRET: stable.
    b1 = make_box(Settings(database_url=db, auth_secret="s3cret"))
    b2 = make_box(Settings(database_url=db, auth_secret="s3cret"))
    assert b2.open(b1.seal({"k": "v"}, "i"), "i") == {"k": "v"}
    with pytest.raises(SecretUnavailable):
        make_box(Settings(database_url=db, auth_secret="other")).open(b1.seal({"k": "v"}, "i"), "i")
    # Key file: created 0600, reused.
    c1 = make_box(Settings(database_url=db))
    file = tmp_path / ".broker_key"
    assert file.exists() and stat.S_IMODE(file.stat().st_mode) == 0o600
    c2 = make_box(Settings(database_url=db))
    assert c2.open(c1.seal({"k": "v"}, "i"), "i") == {"k": "v"}


# -------------------------------------------------------------------------- Alpaca


def fill(id_: str, side: str = "buy", qty: str = "2", price: str = "10.5", **kw: Any) -> dict:
    return {
        "activity_type": "FILL",
        "id": id_,
        "transaction_time": "2026-03-02T15:30:00.123Z",
        "type": "partial_fill",
        "price": price,
        "qty": qty,
        "side": side,
        "symbol": "AAPL",
        **kw,
    }


def cash(kind: str, id_: str, net: str, **kw: Any) -> dict:
    return {
        "activity_type": kind,
        "id": id_,
        "date": "2026-03-03",
        "net_amount": net,
        "symbol": kw.pop("symbol", ""),
        **kw,
    }


def test_alpaca_fills_and_partial_fills() -> None:
    a = alpaca.map_activity(fill("20260302153000::a"), "USD")
    b = alpaca.map_activity(fill("20260302153000::b", qty="3"), "USD")
    assert isinstance(a, dict) and isinstance(b, dict)
    assert a["kind"] == "buy" and a["symbol"] == "AAPL" and a["quantity"] == 2.0
    assert a["price"] == 10.5 and a["currency"] == "USD" and a["fee"] == 0
    assert a["time"] == "2026-03-02T15:30:00.000Z"
    assert a["externalId"] == "alpaca:20260302153000::a" != b["externalId"]
    sell = alpaca.map_activity(fill("x1", side="sell"), "USD")
    assert isinstance(sell, dict) and sell["kind"] == "sell"
    assert alpaca.map_activity(fill("x2", side="sell_short"), "USD") == Skip("short")
    assert alpaca.map_activity(fill("x3", symbol="AAPL260116C00200000"), "USD") == Skip("option")


def test_alpaca_cash_dividends_and_withholding() -> None:
    div = alpaca.map_activity(cash("DIV", "d1", "4.25", symbol="KO"), "USD")
    assert isinstance(div, dict) and div["kind"] == "dividend" and div["amount"] == 4.25
    assert div["symbol"] == "KO" and div["time"] == "2026-03-03T12:00:00.000Z"
    # Same treatment as the IBKR CSV mapper: a fee tagged with the symbol, its own row.
    tax = alpaca.map_activity(cash("DIVNRA", "t1", "-0.64", symbol="KO"), "USD")
    assert isinstance(tax, dict) and tax["kind"] == "fee" and tax["amount"] == 0.64
    assert (
        tax["symbol"] == "KO"
        and tax["note"] == "Withholding tax"
        and tax["externalId"] == "alpaca:t1"
    )
    refund = alpaca.map_activity(cash("DIVNRA", "t2", "0.64", symbol="KO"), "USD")
    assert isinstance(refund, dict) and refund["kind"] == "interest"
    assert refund["note"] == "Withholding tax refund"
    csd = alpaca.map_activity(cash("CSD", "c1", "1000"), "USD")
    csw = alpaca.map_activity(cash("CSW", "c2", "-250"), "USD")
    assert isinstance(csd, dict) and csd["kind"] == "cashIn" and csd["amount"] == 1000
    assert isinstance(csw, dict) and csw["kind"] == "cashOut" and csw["amount"] == 250
    fee = alpaca.map_activity(cash("FEE", "f1", "-3"), "USD")
    assert isinstance(fee, dict) and fee["kind"] == "fee" and fee["amount"] == 3
    assert alpaca.map_activity(cash("FEE", "f2", "3"), "USD") == Skip("FEE credit")
    intr = alpaca.map_activity(cash("INT", "i1", "0.12"), "USD")
    assert isinstance(intr, dict) and intr["kind"] == "interest"


def test_alpaca_unknown_types_are_skipped_by_type() -> None:
    assert alpaca.map_activity({"activity_type": "SPLIT", "id": "s1"}, "USD") == Skip("SPLIT")
    assert alpaca.map_activity(cash("JNLC", "j1", "5"), "USD") == Skip("JNLC")
    assert alpaca.map_activity(cash("REORG", "j2", "5"), "USD") == Skip("REORG")
    assert alpaca.map_activity({"id": "z"}, "USD") == Skip("no activity type")


class AlpacaFake:
    """Stands in for api.alpaca.markets / paper-api.alpaca.markets."""

    def __init__(self, activities: list[dict[str, Any]] | None = None) -> None:
        self.activities = activities or []
        self.calls: list[tuple[str, Mapping[str, str]]] = []
        self.account: Reply = jreply({"currency": "USD", "status": "ACTIVE"})
        self.down = False

    def __call__(self, url: str, headers: Mapping[str, str], timeout: float) -> Reply:
        from urllib.parse import parse_qsl, urlsplit

        if self.down:
            raise OSError("connection refused")
        parts = urlsplit(url)
        assert parts.scheme == "https"
        assert parts.hostname in ("api.alpaca.markets", "paper-api.alpaca.markets")
        query = dict(parse_qsl(parts.query))
        self.calls.append((url, headers))
        assert headers["APCA-API-KEY-ID"] == KEY and headers["APCA-API-SECRET-KEY"] == SECRET
        if parts.path == "/v2/account":
            return self.account
        assert parts.path == "/v2/account/activities"
        rows = self.activities
        token = query.get("page_token")
        if token is not None:
            ids = [r["id"] for r in rows]
            rows = rows[ids.index(token) + 1 :]
        return jreply(rows[: int(query["page_size"])])


CREDS = {"keyId": KEY, "secretKey": SECRET}


def test_alpaca_pagination_cursor_and_hosts() -> None:
    rows = [fill(f"a{i:03d}") for i in range(230)]
    fake = AlpacaFake(rows)
    client = alpaca.AlpacaClient(KEY, SECRET, paper=True, send=fake)
    assert client.check() == "USD"
    got = client.fetch(None)
    assert [r["id"] for r in got] == [r["id"] for r in rows]
    pages = [c for c in fake.calls if "activities" in c[0]]
    assert len(pages) == 3 and "page_token=a099" in pages[1][0] and "page_token=a199" in pages[2][0]
    assert "direction=asc" in pages[0][0] and "after" not in pages[0][0]
    assert all(u.startswith("https://paper-api.alpaca.markets/") for u, _ in fake.calls)
    from datetime import date

    client.fetch(date(2026, 3, 10))
    assert "after=2026-03-03" in fake.calls[-1][0]  # 7 days behind the cursor
    assert alpaca.activity_date(rows[0]) == date(2026, 3, 2)
    live = alpaca.AlpacaClient(KEY, SECRET, paper=False, send=fake)
    live.check()
    assert fake.calls[-1][0].startswith("https://api.alpaca.markets/v2/account")


def test_alpaca_client_errors() -> None:
    fake = AlpacaFake()
    client = alpaca.AlpacaClient(KEY, SECRET, paper=False, send=fake)
    fake.account = jreply({"message": "forbidden"}, 403)
    with pytest.raises(alpaca.BadCredentials):
        client.check()
    fake.account = jreply({}, 500)
    with pytest.raises(BrokerError, match="Could not reach Alpaca"):
        client.check()
    fake.down = True
    with pytest.raises(BrokerError, match="Could not reach Alpaca") as exc:
        client.check()
    assert SECRET not in str(exc.value) and KEY not in str(exc.value)


# -------------------------------------------------------------------------- IBKR Flex

STATEMENT = """<FlexQueryResponse queryName="q" type="AF">
<FlexStatements count="1"><FlexStatement accountId="U123" fromDate="20240101" toDate="20240131">
<Trades>
<Trade assetCategory="STK" symbol="AAPL" currency="USD" dateTime="20240102;093000" buySell="BUY" quantity="10" tradePrice="185.5" ibCommission="-1.0" tradeID="555123" levelOfDetail="EXECUTION"/>
<Trade assetCategory="STK" symbol="MSFT" currency="USD" dateTime="20240103;100000" buySell="SELL" quantity="-5" tradePrice="400" ibCommission="-0.5" tradeID="" levelOfDetail="EXECUTION"/>
<Trade assetCategory="STK" symbol="NVDA" currency="USD" tradeDate="01/04/2024" buySell="BUY" quantity="1" tradePrice="50" ibCommission="0" tradeID="555125"/>
<Trade assetCategory="OPT" symbol="AAPL 240119C00190000" currency="USD" dateTime="20240102;093000" buySell="BUY" quantity="1" tradePrice="2" ibCommission="-1" tradeID="555126" levelOfDetail="EXECUTION"/>
<Trade assetCategory="STK" symbol="AAPL" currency="USD" dateTime="20240102;093000" buySell="BUY" quantity="10" tradePrice="185.5" ibCommission="-1.0" tradeID="555127" levelOfDetail="CLOSED_LOT"/>
<Trade assetCategory="STK" symbol="" currency="USD" dateTime="20240102;093000" buySell="BUY" quantity="1" tradePrice="1" tradeID="555128"/>
</Trades>
<CashTransactions>
<CashTransaction type="Dividends" symbol="KO" currency="USD" dateTime="20240115" amount="4.25" description="KO CASH DIVIDEND" transactionID="9001"/>
<CashTransaction type="Withholding Tax" symbol="KO" currency="USD" dateTime="20240115" amount="-0.64" description="KO TAX" transactionID="9002"/>
<CashTransaction type="Deposits/Withdrawals" currency="USD" dateTime="20240116" amount="-250" description="WD" transactionID="9003"/>
<CashTransaction type="Deposits/Withdrawals" currency="USD" dateTime="20240117" amount="1000" description="DEP" transactionID="9004"/>
<CashTransaction type="Broker Interest Received" currency="USD" dateTime="20240131" amount="1.5" transactionID="9005"/>
<CashTransaction type="Other Fees" currency="USD" dateTime="20240131" amount="-10" description="DATA" transactionID="9006"/>
<CashTransaction type="Bond Coupon Received" currency="USD" dateTime="20240131" amount="3" transactionID="9007"/>
</CashTransactions>
</FlexStatement></FlexStatements></FlexQueryResponse>"""


def test_flex_trades_mapping_and_external_ids() -> None:
    root = ibkr_flex.parse_xml(STATEMENT)
    mapped = ibkr_flex.map_statement(root)
    rows = [r for r in mapped if isinstance(r, dict)]
    skips = [r.reason for r in mapped if isinstance(r, Skip)]
    trades = [r for r in rows if r["kind"] in ("buy", "sell")]
    assert [t["symbol"] for t in trades] == ["AAPL", "MSFT", "NVDA"]  # CLOSED_LOT ignored
    aapl, msft, nvda = trades
    # The same execution through the CSV mapper (ibkr.ts) gives exactly these ids.
    assert aapl["externalId"] == "ibkr:t:555123"
    assert msft["externalId"] == "ibkr:t:h58e603ec917a06ec"  # no TradeID: hashed cells
    assert aapl["time"] == "2024-01-02T09:30:00.000Z" and aapl["fee"] == 1.0
    assert (aapl["kind"], aapl["quantity"], aapl["price"]) == ("buy", 10.0, 185.5)
    assert msft["time"] == "2024-01-03T10:00:00.000Z"
    assert (msft["kind"], msft["quantity"], msft["fee"]) == ("sell", 5.0, 0.5)
    assert nvda["time"] == "2024-01-04T12:00:00.000Z"  # date only, mm/dd/yyyy
    assert sorted(skips) == [
        "OPT trade",
        "cash type Bond Coupon Received",
        "trade missing symbol, currency, date, quantity or price",
    ]
    cash_rows = [r for r in rows if r["kind"] not in ("buy", "sell")]
    by_id = {r["externalId"]: r for r in cash_rows}
    assert by_id["ibkr:c:9001"]["kind"] == "dividend" and by_id["ibkr:c:9001"]["amount"] == 4.25
    tax = by_id["ibkr:c:9002"]
    assert tax["kind"] == "fee" and tax["symbol"] == "KO" and tax["note"] == "Withholding tax"
    assert by_id["ibkr:c:9003"]["kind"] == "cashOut" and by_id["ibkr:c:9003"]["amount"] == 250
    assert by_id["ibkr:c:9004"]["kind"] == "cashIn"
    assert by_id["ibkr:c:9005"]["kind"] == "interest"
    assert by_id["ibkr:c:9006"]["kind"] == "fee" and by_id["ibkr:c:9006"]["amount"] == 10


def test_flex_date_formats() -> None:
    from tickerglass_api.services.brokers.base import parse_date

    assert parse_date("20240102;093000") == "2024-01-02T09:30:00.000Z"
    assert parse_date("2024-01-02;09:30:00") == "2024-01-02T09:30:00.000Z"
    assert parse_date("2024-01-02 09:30") == "2024-01-02T09:30:00.000Z"
    assert parse_date("01/02/2024, 15:04:05") == "2024-01-02T15:04:05.000Z"
    assert parse_date("2024-01-02T10:00:00+02:00") == "2024-01-02T08:00:00.000Z"
    assert parse_date("20240102") == "2024-01-02T12:00:00.000Z"
    assert parse_date("13/45/2024") is None and parse_date("") is None


def test_flex_repeated_ids_get_a_suffix_like_the_csv_mapper() -> None:
    ids = IdMaker("ibkr:t")
    assert [ids.exec("1", []), ids.exec("1", []), ids.exec("2", [])] == [
        "ibkr:t:1",
        "ibkr:t:1#2",
        "ibkr:t:2",
    ]
    assert hash_cells(["SELL", "20240103;100000", "", "MSFT", "USD", "-5", "400", "-0.5"]) == (
        "58e603ec917a06ec"
    )


def test_flex_refuses_dtd_and_bad_xml() -> None:
    with pytest.raises(BrokerError):
        ibkr_flex.parse_xml('<!DOCTYPE x [<!ENTITY a "b">]><x>&a;</x>')
    with pytest.raises(BrokerError):
        ibkr_flex.parse_xml("<x>")


SEND_OK = (
    "<FlexStatementResponse><Status>Success</Status><ReferenceCode>REF1</ReferenceCode>"
    "<Url>https://gdcdyn.interactivebrokers.com/Universal/servlet/"
    "FlexStatementService.GetStatement</Url></FlexStatementResponse>"
)


def fail(code: str, message: str = "msg") -> str:
    return (
        "<FlexStatementResponse><Status>Fail</Status>"
        f"<ErrorCode>{code}</ErrorCode><ErrorMessage>{message}</ErrorMessage>"
        "</FlexStatementResponse>"
    )


class FlexFake:
    def __init__(self, *get_replies: str, send: str = SEND_OK) -> None:
        self.send_reply = send
        self.gets = list(get_replies)
        self.calls: list[str] = []

    def __call__(self, url: str, headers: Mapping[str, str], timeout: float) -> Reply:
        self.calls.append(url)
        assert url.startswith("https://") and "interactivebrokers.com" in url
        assert headers["User-Agent"].startswith("TickerGlass/")
        if "SendRequest" in url:
            return xreply(self.send_reply)
        return xreply(self.gets.pop(0) if len(self.gets) > 1 else self.gets[0])


def flex(fake: FlexFake, sleeps: list[float] | None = None) -> ibkr_flex.FlexClient:
    log = sleeps if sleeps is not None else []
    return ibkr_flex.FlexClient(TOKEN, "123456", send=fake, sleep=log.append)


def test_flex_fetch_retries_1019_then_succeeds() -> None:
    fake = FlexFake(fail("1019", "in progress"), fail("1019"), STATEMENT)
    sleeps: list[float] = []
    root = flex(fake, sleeps).fetch()
    assert root.tag == "FlexQueryResponse" and sleeps == [10.0, 10.0]
    send, get1, *_ = fake.calls
    assert "SendRequest" in send and "q=123456" in send and "v=3" in send
    assert get1.startswith("https://gdcdyn.interactivebrokers.com/Universal/servlet/")
    assert "q=REF1" in get1


def test_flex_fetch_gives_up_and_maps_errors() -> None:
    sleeps: list[float] = []
    with pytest.raises(BrokerError, match="msg"):
        flex(FlexFake(fail("1019", "msg")), sleeps).fetch()
    assert sum(sleeps) == 120.0
    with pytest.raises(BrokerError, match="rate limiting"):
        flex(FlexFake(send=fail("1018"))).fetch()
    with pytest.raises(BrokerError, match="Invalid token") as exc:
        flex(FlexFake(send=fail("1015", "Invalid token"))).fetch()
    assert TOKEN not in str(exc.value)


def test_flex_foreign_statement_host_falls_back_to_default() -> None:
    assert ibkr_flex.statement_url("https://evil.example/x")[0] == ibkr_flex.DEFAULT_BASE
    assert ibkr_flex.statement_url("http://gdcdyn.interactivebrokers.com/x")[0] == (
        ibkr_flex.DEFAULT_BASE
    )
    assert ibkr_flex.statement_url("https://notinteractivebrokers.com/x")[0] == (
        ibkr_flex.DEFAULT_BASE
    )
    assert ibkr_flex.statement_url("https://gdcdyn.interactivebrokers.com/a/b") == (
        "https://gdcdyn.interactivebrokers.com",
        "/a/b",
    )


# -------------------------------------------------------------------------- routes


@pytest.fixture
def pid(client: TestClient) -> str:
    return str(mk_portfolio(client)["id"])


def service(client: TestClient) -> BrokerService:
    svc: BrokerService = client.app.state.brokers  # type: ignore[attr-defined]
    return svc


def url(pid: str, tail: str = "") -> str:
    return f"/api/portfolios/{pid}/brokers{tail}"


def alpaca_body(**kw: Any) -> dict[str, Any]:
    return {
        "broker": "alpaca",
        "label": "Paper",
        "config": {"paper": True},
        "credentials": CREDS,
        **kw,
    }


def ibkr_body(**kw: Any) -> dict[str, Any]:
    return {
        "broker": "ibkr",
        "label": "IB",
        "config": {"queryId": "123456"},
        "credentials": {"token": TOKEN},
        **kw,
    }


def assert_no_secrets(*texts: str) -> None:
    for text in texts:
        for secret in SECRETS:
            assert secret not in text


def reset_gap(client: TestClient) -> None:
    with engine_system_session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        for row in session.scalars(select(m.BrokerConnection)):
            row.last_manual_at = None
            row.last_dry_at = None
        session.commit()


def test_crud_and_secrets_never_returned(
    client: TestClient, pid: str, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    service(client).send = AlpacaFake()
    res = client.post(url(pid), json=alpaca_body(autoSync=True))
    assert res.status_code == 201, res.text
    a = res.json()
    assert a["broker"] == "alpaca" and a["portfolioId"] == pid and a["autoSync"] is True
    assert a["config"] == {"paper": True} and a["secretHint"] == "1234"
    assert a["needsCredentials"] is False and a["lastSyncAt"] is None
    assert a["lastStatus"] is None and a["lastResult"] is None
    res = client.post(url(pid), json=ibkr_body())
    assert res.status_code == 201, res.text
    i = res.json()
    assert i["config"] == {"queryId": "123456"} and i["secretHint"] == "5555"
    listed = client.get(url(pid))
    assert [c["id"] for c in listed.json()["connections"]] == [a["id"], i["id"]]
    assert_no_secrets(res.text, listed.text, caplog.text)

    patched = client.patch(url(pid, f"/{a['id']}"), json={"label": "Renamed", "autoSync": False})
    assert patched.status_code == 200 and patched.json()["label"] == "Renamed"
    assert patched.json()["autoSync"] is False
    assert client.patch(url(pid, f"/{i['id']}"), json={"config": {"queryId": "999"}}).json()[
        "config"
    ] == {"queryId": "999"}
    assert (
        client.patch(url(pid, f"/{i['id']}"), json={"config": {"queryId": "x"}}).status_code == 422
    )
    renewed = client.patch(url(pid, f"/{i['id']}"), json={"credentials": {"token": "NEWTOKEN7777"}})
    assert renewed.json()["secretHint"] == "7777"
    assert client.delete(url(pid, f"/{a['id']}")).status_code == 204
    assert client.delete(url(pid, f"/{a['id']}")).status_code == 404
    assert [c["id"] for c in client.get(url(pid)).json()["connections"]] == [i["id"]]


def test_create_validation(client: TestClient, pid: str) -> None:
    service(client).send = AlpacaFake()
    bad: list[dict[str, Any]] = [
        alpaca_body(label=""),
        alpaca_body(label="x" * 81),
        alpaca_body(broker="schwab"),
        alpaca_body(credentials=None),
        alpaca_body(credentials={"token": TOKEN}),
        alpaca_body(credentials={"keyId": KEY}),
        alpaca_body(credentials=SECRET),
        ibkr_body(config={}),
        ibkr_body(config={"queryId": "12a"}),
        ibkr_body(credentials={"keyId": KEY, "secretKey": SECRET}),
        ibkr_body(credentials={"token": ""}),
        alpaca_body(extra=1),
    ]
    for body in bad:
        res = client.post(url(pid), json=body)
        assert res.status_code == 422, body
        assert_no_secrets(res.text)
    assert client.post(url("nope"), json=alpaca_body()).status_code == 404
    assert client.get(url("nope")).status_code == 404


def test_alpaca_credentials_are_checked_on_create_and_patch(client: TestClient, pid: str) -> None:
    fake = AlpacaFake()
    service(client).send = fake
    fake.account = jreply({"message": "forbidden"}, 401)
    res = client.post(url(pid), json=alpaca_body())
    assert res.status_code == 422 and res.json()["detail"] == "Alpaca rejected the credentials"
    fake.down = True
    res = client.post(url(pid), json=alpaca_body())
    assert res.status_code == 502 and "Alpaca" in res.json()["detail"]
    assert_no_secrets(res.text)
    assert client.get(url(pid)).json()["connections"] == []
    fake.down = False
    fake.account = jreply({"currency": "USD"})
    cid = client.post(url(pid), json=alpaca_body()).json()["id"]
    fake.account = jreply({}, 403)
    res = client.patch(url(pid, f"/{cid}"), json={"credentials": CREDS})
    assert res.status_code == 422
    fake.account = jreply({"currency": "USD"})
    assert client.patch(url(pid, f"/{cid}"), json={"credentials": CREDS}).status_code == 200


def test_ownership(multi: Multi) -> None:
    alice, bob = multi.alice, multi.bob
    pid = str(mk_portfolio(alice)["id"])
    for c in (alice, bob):
        c.app.state.brokers.send = AlpacaFake()  # type: ignore[attr-defined]
    cid = alice.post(url(pid), json=ibkr_body()).json()["id"]
    assert bob.get(url(pid)).status_code == 404
    assert bob.post(url(pid), json=ibkr_body()).status_code == 404
    assert bob.patch(url(pid, f"/{cid}"), json={"label": "x"}).status_code == 404
    assert bob.delete(url(pid, f"/{cid}")).status_code == 404
    assert bob.post(url(pid, f"/{cid}/sync"), json={}).status_code == 404
    # Another of bob's own portfolios does not reach alice's connection either.
    other = str(mk_portfolio(bob)["id"])
    assert bob.patch(url(other, f"/{cid}"), json={"label": "x"}).status_code == 404
    assert len(alice.get(url(pid)).json()["connections"]) == 1


# -------------------------------------------------------------------------- sync

ACTIVITIES = [
    fill("a1"),
    fill("a2", qty="3"),
    cash("DIV", "a3", "4.25", symbol="KO"),
    {"activity_type": "SPLIT", "id": "a4"},
]


def txs(client: TestClient, pid: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = client.get(f"/api/portfolios/{pid}/transactions").json()
    return out


def test_sync_alpaca_idempotent_dry_run_and_undo(client: TestClient, pid: str) -> None:
    fake = AlpacaFake(ACTIVITIES)
    service(client).send = fake
    cid = client.post(url(pid), json=alpaca_body()).json()["id"]
    sync = url(pid, f"/{cid}/sync")

    dry = client.post(sync, json={"dryRun": True})
    assert dry.status_code == 200, dry.text
    assert dry.json() == {
        "batch": None,
        "created": 3,
        "skipped": 0,
        "unsupported": {"SPLIT": 1},
        "fetched": 4,
        "dryRun": True,
        "truncated": False,
    }
    assert txs(client, pid) == []
    assert client.get(url(pid)).json()["connections"][0]["lastSyncAt"] is None

    first = client.post(sync, json={})
    assert first.status_code == 200, first.text
    res = first.json()
    assert (res["created"], res["skipped"], res["fetched"], res["dryRun"]) == (3, 0, 4, False)
    assert res["unsupported"] == {"SPLIT": 1} and res["batch"]
    rows = txs(client, pid)
    assert len(rows) == 3 and {r["source"] for r in rows} == {"sync:alpaca"}
    conn = client.get(url(pid)).json()["connections"][0]
    assert conn["lastStatus"] == "ok" and conn["lastError"] is None and conn["lastSyncAt"]
    assert conn["lastResult"]["created"] == 3
    # The cursor is the newest activity day: the second call asks from 3 days before it.
    reset_gap(client)
    second = client.post(sync, json={}).json()
    assert (second["created"], second["skipped"], second["batch"]) == (0, 3, None)
    assert "after=2026-02-24" in [u for u, _ in fake.calls if "activities" in u][-1]
    assert len(txs(client, pid)) == 3
    undo = client.delete(f"/api/portfolios/{pid}/imports/{res['batch']}")
    assert undo.json() == {"deleted": 3} and txs(client, pid) == []


def test_sync_ibkr_flex(client: TestClient, pid: str) -> None:
    fake = FlexFake(fail("1019"), STATEMENT)
    svc = service(client)
    svc.send, svc.sleep = fake, lambda _s: None
    cid = client.post(url(pid), json=ibkr_body()).json()["id"]
    res = client.post(url(pid, f"/{cid}/sync"), json={})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["created"] == 9 and body["skipped"] == 0
    assert sum(body["unsupported"].values()) == 3
    assert {r["source"] for r in txs(client, pid)} == {"sync:ibkr"}
    assert_no_secrets(res.text, json.dumps(client.get(url(pid)).json()))
    reset_gap(client)
    fake.gets = [STATEMENT]
    again = client.post(url(pid, f"/{cid}/sync"), json={}).json()
    assert (again["created"], again["skipped"]) == (0, 9)


def test_sync_manual_rate_limit_and_busy(client: TestClient, pid: str) -> None:
    svc = service(client)
    svc.send = AlpacaFake(ACTIVITIES)
    cid = client.post(url(pid), json=alpaca_body()).json()["id"]
    sync = url(pid, f"/{cid}/sync")
    assert client.post(sync, json={}).status_code == 200
    res = client.post(sync, json={})
    assert res.status_code == 429 and "wait" in res.json()["detail"]
    assert int(res.headers["retry-after"]) >= 1
    assert client.post(sync, json={"dryRun": True}).status_code == 200  # its own, shorter gap
    reset_gap(client)
    lock = svc._lock(cid)
    assert lock.acquire(blocking=False)
    try:
        busy = client.post(sync, json={})
        assert busy.status_code == 409 and busy.json()["detail"] == "Sync already running"
    finally:
        lock.release()


def test_sync_errors_are_recorded_and_readable(client: TestClient, pid: str) -> None:
    fake = AlpacaFake(ACTIVITIES)
    svc = service(client)
    svc.send = fake
    cid = client.post(url(pid), json=alpaca_body()).json()["id"]
    sync = url(pid, f"/{cid}/sync")
    fake.down = True
    res = client.post(sync, json={})
    assert (
        res.status_code == 502 and res.json()["detail"] == "Could not reach Alpaca; try again later"
    )
    conn = client.get(url(pid)).json()["connections"][0]
    assert conn["lastStatus"] == "error" and conn["lastError"] == res.json()["detail"]
    assert_no_secrets(json.dumps(conn))
    # A good run clears it.
    fake.down = False
    reset_gap(client)
    assert client.post(sync, json={}).status_code == 200
    conn = client.get(url(pid)).json()["connections"][0]
    assert conn["lastStatus"] == "ok" and conn["lastError"] is None


def test_undecryptable_secret_needs_credentials(client: TestClient, pid: str) -> None:
    svc = service(client)
    svc.send = AlpacaFake(ACTIVITIES)
    cid = client.post(url(pid), json=alpaca_body()).json()["id"]
    svc.box = SecretBox(bytes(32))  # as if the key changed
    conn = client.get(url(pid)).json()["connections"][0]
    assert conn["needsCredentials"] is True
    res = client.post(url(pid, f"/{cid}/sync"), json={})
    assert res.status_code == 409 and res.json()["detail"] == "Re-enter credentials"
    assert client.get(url(pid)).json()["connections"][0]["lastError"] == "Re-enter credentials"
    renewed = client.patch(url(pid, f"/{cid}"), json={"credentials": CREDS})
    assert renewed.status_code == 200 and renewed.json()["needsCredentials"] is False


def test_sync_poison_rows_are_counted_and_the_rest_imported(client: TestClient, pid: str) -> None:
    svc = service(client)
    svc.send = AlpacaFake([fill("b1"), fill("b2", symbol="X" * 40), fill("b3", qty="4")])
    cid = client.post(url(pid), json=alpaca_body()).json()["id"]
    res = client.post(url(pid, f"/{cid}/sync"), json={})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["created"] == 2 and body["unsupported"] == {"invalid row": 1}
    assert len(txs(client, pid)) == 2


def test_import_route_accepts_sync_sources_only_for_valid_names(
    client: TestClient, pid: str
) -> None:
    row = {"kind": "cashIn", "time": "2026-01-05T15:00:00Z", "amount": 5, "currency": "USD"}
    ok = client.post(
        f"/api/portfolios/{pid}/transactions/import",
        json={"transactions": [row], "source": "sync:alpaca"},
    )
    assert ok.status_code == 200 and ok.json()["created"] == 1
    bad = client.post(
        f"/api/portfolios/{pid}/transactions/import",
        json={"transactions": [row], "source": "sync:"},
    )
    assert bad.status_code == 422


def test_portfolio_delete_cascades_connections(client: TestClient, pid: str) -> None:
    service(client).send = AlpacaFake()
    client.post(url(pid), json=ibkr_body())
    assert client.delete(f"/api/portfolios/{pid}").status_code == 204
    with engine_system_session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        assert session.scalars(select(m.BrokerConnection)).all() == []


# -------------------------------------------------------------------------- job


class FakeService:
    def __init__(self) -> None:
        self.synced: list[str] = []

    def sync_connection(
        self, session: Any, conn: Any, *, dry_run: bool = False, heartbeat: Any = None
    ) -> None:
        assert heartbeat is not None
        heartbeat()  # renews the lease: must not raise while we hold it
        self.synced.append(conn.id)
        conn.last_sync_at = datetime.now(UTC)
        session.commit()
        if conn.label == "boom":
            raise BrokerError("boom")


def test_job_syncs_only_auto_sync_connections_that_are_due(client: TestClient, pid: str) -> None:
    service(client).send = AlpacaFake()
    ids = {
        name: client.post(url(pid), json=ibkr_body(label=label, autoSync=auto)).json()["id"]
        for name, label, auto in (
            ("off", "off", False),
            ("due", "due", True),
            ("recent", "recent", True),
            ("bad", "boom", True),
        )
    }
    engine = client.app.state.engine  # type: ignore[attr-defined]
    with engine_system_session(engine) as session:
        recent = session.get(m.BrokerConnection, ids["recent"])
        assert recent is not None
        recent.last_sync_at = datetime.now(UTC) - timedelta(hours=1)
        old = session.get(m.BrokerConnection, ids["due"])
        assert old is not None
        old.last_sync_at = datetime.now(UTC) - timedelta(hours=13)
        session.commit()
    fake = FakeService()
    settings = Settings(broker_sync_interval_hours=12)
    job = BrokerSyncJob(engine, settings, lambda: fake)  # type: ignore[arg-type, return-value]
    assert job.tick() == 1  # the failing one does not count, nor stop the rest
    assert sorted(fake.synced) == sorted([ids["due"], ids["bad"]])
    assert job.due() == []  # both moved on
    off = BrokerSyncJob(engine, Settings(broker_sync_interval_hours=0), lambda: fake)  # type: ignore[arg-type, return-value]
    assert off.tick() == 0 and off.due() == []


def test_job_is_blocked_by_another_lease_holder(client: TestClient, pid: str) -> None:
    from tickerglass_api.services.screener.lease import Lease

    service(client).send = AlpacaFake()
    client.post(url(pid), json=ibkr_body(autoSync=True))
    engine = client.app.state.engine  # type: ignore[attr-defined]
    assert Lease(engine, "broker-sync", owner="other").acquire()
    fake = FakeService()
    job = BrokerSyncJob(engine, Settings(), lambda: fake)  # type: ignore[arg-type, return-value]
    assert job.tick() == 0 and fake.synced == []


# ------------------------------------------------------------ review fixes


def test_new_alpaca_credentials_and_undo_reset_the_cursor(client: TestClient, pid: str) -> None:
    fake = AlpacaFake(ACTIVITIES)
    service(client).send = fake
    cid = client.post(url(pid), json=alpaca_body()).json()["id"]
    sync = url(pid, f"/{cid}/sync")
    first = client.post(sync, json={}).json()
    assert cursor_of(client) == "2026-03-03"
    client.patch(url(pid, f"/{cid}"), json={"credentials": CREDS})
    assert cursor_of(client) is None
    # Undo the batch, sync again: the rows come back.
    reset_gap(client)
    client.post(sync, json={})
    assert cursor_of(client) == "2026-03-03"
    batch = client.get(url(pid)).json()["connections"][0]["lastResult"]["batch"]
    assert batch is None  # nothing new: a pure repeat
    undone = client.delete(f"/api/portfolios/{pid}/imports/{first['batch']}")
    assert undone.json() == {"deleted": 3} and cursor_of(client) is None
    reset_gap(client)
    again = client.post(sync, json={}).json()
    assert again["created"] == 3 and len(txs(client, pid)) == 3
    assert "after" not in [u for u, _ in fake.calls if "activities" in u][-1]


def cursor_of(client: TestClient) -> str | None:
    with engine_system_session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        row = session.scalars(select(m.BrokerConnection)).one()
        return row.cursor


def test_unexpected_errors_are_recorded_and_reported(
    client: TestClient, pid: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    svc = service(client)
    svc.send = AlpacaFake(ACTIVITIES)
    cid = client.post(url(pid), json=alpaca_body()).json()["id"]

    def boom(*_a: Any, **_k: Any) -> Any:
        raise RuntimeError(f"leaked {SECRET}")

    monkeypatch.setattr(svc, "_fetch", boom)
    res = client.post(url(pid, f"/{cid}/sync"), json={})
    assert res.status_code == 502 and res.json()["detail"] == "Sync failed unexpectedly"
    conn = client.get(url(pid)).json()["connections"][0]
    assert conn["lastStatus"] == "error" and conn["lastSyncAt"]
    assert conn["lastError"] == "Sync failed unexpectedly"


def test_flex_malformed_statement_url_falls_back() -> None:
    assert ibkr_flex.statement_url("https://gdcdyn.interactivebrokers.com:abc/x") == (
        ibkr_flex.DEFAULT_BASE,
        ibkr_flex.GET_PATH,
    )
    assert ibkr_flex.statement_url("https://[::1/x")[0] == ibkr_flex.DEFAULT_BASE


def test_flex_only_stk_trades_and_control_chars_stripped() -> None:
    etf = '<Trade assetCategory="ETF" symbol="SPY" currency="USD" dateTime="20240102" buySell="BUY" quantity="1" tradePrice="1" tradeID="1"/>'
    mapped = ibkr_flex.map_statement(ibkr_flex.parse_xml(f"<R>{etf}</R>"))
    assert mapped == [Skip("ETF trade")]
    sleeps: list[float] = []
    nasty = "bad\x1b[31m token\n\r\tline" + "x" * 400
    with pytest.raises(BrokerError) as exc:
        flex(FlexFake(send=fail("1012", nasty)), sleeps).fetch()
    text = str(exc.value)
    assert "\x1b" not in text and "\n" not in text and "\t" not in text and len(text) < 260


def test_ephemeral_key_refuses_to_store_credentials(client: TestClient, pid: str) -> None:
    svc = service(client)
    svc.send = AlpacaFake()
    svc.box = SecretBox(bytes(range(32)), ephemeral=True)
    res = client.post(url(pid), json=ibkr_body())
    assert res.status_code == 503 and "BROKER_SECRET_KEY" in res.json()["detail"]
    svc.box = SecretBox(bytes(range(32)))
    cid = client.post(url(pid), json=ibkr_body()).json()["id"]
    svc.box = SecretBox(bytes(range(32)), ephemeral=True)
    res = client.patch(url(pid, f"/{cid}"), json={"credentials": {"token": "ZZZZZZZZ"}})
    assert res.status_code == 503
    assert client.patch(url(pid, f"/{cid}"), json={"label": "ok"}).status_code == 200


def test_secret_is_bound_to_its_connection() -> None:
    box = SecretBox(bytes(range(32)))
    sealed = box.seal({"token": "abc"}, "conn-1")
    with pytest.raises(SecretUnavailable):
        box.open(sealed, "conn-2")


def test_key_file_problems(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    db = f"sqlite:///{tmp_path}/t.db"
    file = tmp_path / ".broker_key"
    file.write_text("short")
    with caplog.at_level(logging.ERROR):
        box = make_box(Settings(database_url=db))
    assert box.ephemeral and "is invalid" in caplog.text
    assert "short" not in caplog.text
    # An empty file (another worker mid-creation) is re-read until the key shows up.
    file.write_text("")
    key = base64.b64encode(bytes(range(32))).decode()
    from tickerglass_api.services.brokers import secretbox

    reads = {"n": 0}
    real_sleep = secretbox.time.sleep

    def fill_in(_s: float) -> None:
        reads["n"] += 1
        file.write_text(key)

    secretbox.time.sleep = fill_in  # type: ignore[assignment]
    try:
        box = make_box(Settings(database_url=db))
    finally:
        secretbox.time.sleep = real_sleep  # type: ignore[assignment]
    assert not box.ephemeral and reads["n"] == 1
    assert box.open(SecretBox(bytes(range(32))).seal({"a": "b"}, "i"), "i") == {"a": "b"}


def test_heartbeat_runs_between_pages_and_retries() -> None:
    fake = AlpacaFake([fill(f"a{i:03d}") for i in range(230)])
    beats: list[int] = []
    alpaca.AlpacaClient(KEY, SECRET, paper=False, send=fake).fetch(None, lambda: beats.append(1))
    assert len(beats) == 2  # between 3 pages
    beats.clear()
    fake_flex = FlexFake(fail("1019"), fail("1019"), STATEMENT)
    sleeps: list[float] = []
    client = ibkr_flex.FlexClient(
        TOKEN, "1", send=fake_flex, sleep=lambda s: (sleeps.append(s), beats.append(1))
    )
    client.fetch()
    assert len(beats) == 2


def test_service_passes_the_heartbeat_down(client: TestClient, pid: str) -> None:
    svc = service(client)
    svc.send = AlpacaFake([fill(f"a{i:03d}") for i in range(150)])
    client.post(url(pid), json=alpaca_body())
    with engine_system_session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        conn = session.scalars(select(m.BrokerConnection)).one()
        beats: list[int] = []
        svc.sync_connection(session, conn, dry_run=True, heartbeat=lambda: beats.append(1))
    assert beats == [1]


def test_dry_run_has_its_own_shorter_gap(client: TestClient, pid: str) -> None:
    svc = service(client)
    svc.send = AlpacaFake(ACTIVITIES)
    cid = client.post(url(pid), json=alpaca_body()).json()["id"]
    sync = url(pid, f"/{cid}/sync")
    assert client.post(sync, json={"dryRun": True}).status_code == 200
    res = client.post(sync, json={"dryRun": True})
    assert res.status_code == 429 and 1 <= int(res.headers["retry-after"]) <= 30
    assert client.post(sync, json={}).status_code == 200  # a real sync is a different window


def test_typo_in_body_does_not_echo_credentials(client: TestClient, pid: str) -> None:
    body = alpaca_body()
    body["credentails"] = body.pop("credentials")
    res = client.post(url(pid), json=body)
    assert res.status_code == 422
    assert_no_secrets(res.text)
    cid = client.post(url(pid), json=ibkr_body()).json()["id"]
    res = client.patch(url(pid, f"/{cid}"), json={"credentails": {"token": TOKEN}})
    assert res.status_code == 422
    assert_no_secrets(res.text)


def test_truncated_feed_is_flagged(
    client: TestClient, pid: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(alpaca, "MAX_PAGES", 2)
    svc = service(client)
    svc.send = AlpacaFake([fill(f"a{i:03d}") for i in range(250)])
    cid = client.post(url(pid), json=alpaca_body()).json()["id"]
    res = client.post(url(pid, f"/{cid}/sync"), json={}).json()
    assert res["truncated"] is True and res["fetched"] == 200
    reset_gap(client)
    svc.send = AlpacaFake([fill(f"a{i:03d}") for i in range(150)])
    assert client.post(url(pid, f"/{cid}/sync"), json={}).json()["truncated"] is False


def test_failed_requests_do_not_use_up_the_manual_window(client: TestClient, pid: str) -> None:
    svc = service(client)
    fake = AlpacaFake(ACTIVITIES)
    svc.send = fake
    cid = client.post(url(pid), json=alpaca_body()).json()["id"]
    sync = url(pid, f"/{cid}/sync")
    lock = svc._lock(cid)
    assert lock.acquire(blocking=False)
    try:
        assert client.post(sync, json={}).status_code == 409
    finally:
        lock.release()
    fake.account = jreply({}, 401)
    assert client.post(sync, json={}).status_code == 502
    fake.account = jreply({"currency": "USD"})
    assert client.post(sync, json={}).status_code == 200  # no 429 in between
    assert client.post(sync, json={}).status_code == 429  # a real run does use it up


def test_list_reports_the_auto_sync_interval(client: TestClient, pid: str) -> None:
    body = client.get(url(pid)).json()
    assert body["autoSyncHours"] == 12 and body["connections"] == []


def test_a_rate_limited_connection_pauses(client: TestClient, pid: str) -> None:
    calls: list[str] = []

    def limited(url: str, _headers: Any, _timeout: float) -> tuple[int, dict[str, str], bytes]:
        calls.append(url)
        return 429, {}, b""

    svc = service(client)
    svc.send, svc.sleep = limited, lambda _s: None
    cid = client.post(url(pid), json=ibkr_body()).json()["id"]
    sync = url(pid, f"/{cid}/sync")
    assert "rate limiting" in client.post(sync, json={}).json()["detail"]
    reset_gap(client)
    assert "fewer requests" in client.post(sync, json={}).json()["detail"]
    assert len(calls) == 1
