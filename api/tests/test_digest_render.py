"""The digest layouts per channel (docs/digest.md): escaping, size limits, delivery."""

import asyncio
import json
from datetime import UTC, date, datetime
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import Engine
from sqlalchemy.orm import Session
from test_notifications import FakeNet, FakeSMTP, http_error, net, smtp  # noqa: F401

from tickerglass_api import models as m
from tickerglass_api.db import make_engine, run_migrations
from tickerglass_api.notifications.dispatcher import Dispatcher, digest_envelope
from tickerglass_api.ownership import scope_to_owner
from tickerglass_api.services.digest.build import (
    BreadthLine,
    DigestData,
    Move,
    SymbolInfo,
    build_digest,
)
from tickerglass_api.services.digest.gather import symbol_info
from tickerglass_api.services.digest.prefs import Sections
from tickerglass_api.services.digest.render import (
    render_email,
    render_facts,
    render_gotify,
    render_mattermost,
    render_push,
    render_slack,
    render_telegram,
)
from tickerglass_api.services.digest.render.common import _width, dot, price
from tickerglass_api.services.digest.summary import speakable

DAY = date(2026, 12, 21)
NOW = datetime(2026, 12, 21, 22, 30, tzinfo=UTC)
ALL = Sections(holdings=True)


def sample() -> DigestData:
    return DigestData(
        edition="close",
        day=DAY,
        breadth=BreadthLine(DAY, 41, 50, 217, 135, 6, 4, 21.1),
        indexes=[Move("SPY", 0.56, 681.2), Move("QQQ", 0.01, 612.4), Move("IWM", 0.29, 241.0)],
        up=[Move("GOOGL", 2.72, 312.4), Move("ZS=F", 1.89, 1088.25), Move("NEW", 1.0)],
        down=[Move("ADA-USD", -4.79, 0.4123), Move("BTC-USD", -3.06, 88123.4)],
        highs=["GOOGL"],
        earnings=["NKE"],
        earnings_day=date(2026, 12, 22),
        macro=["08:30 ET GDP, Q3"],
        macro_day=date(2026, 12, 22),
        alert_total=1,
        alert_lines=["GOOGL high: crossed 312"],
        info={
            "GOOGL": SymbolInfo("Alphabet", "stocks"),
            "ZS=F": SymbolInfo("Soybeans", "commodities"),
            "ADA-USD": SymbolInfo("Cardano", "crypto"),
            "BTC-USD": SymbolInfo("Bitcoin", "crypto"),
        },
    )


def huge() -> dict[str, Any]:
    data = sample()
    many = [Move(f"SYM{i:03d}<&", 9 - i / 100, 100000.0) for i in range(400)]
    data.up, data.holdings, data.gaps = many, many, many
    data.highs = data.lows = data.earnings = [mv.symbol for mv in many]
    data.info = {mv.symbol: SymbolInfo("A&B <Holdings> " * 2, "stocks") for mv in many}
    data.macro = [f"08:30 ET {'<&>' * 60}" for _ in range(30)]
    data.alert_lines, data.alert_total = ["&<é🟢" * 40 for _ in range(10)], 300
    data.summary = "é" * 700
    return build_digest(data, ALL).content


class Checker(HTMLParser):
    """Every opened tag is closed, in order."""

    VOID = ("meta", "br")

    def __init__(self) -> None:
        super().__init__()
        self.open: list[str] = []
        self.seen: set[str] = set()

    def handle_starttag(self, tag: str, attrs: Any) -> None:
        self.seen.add(tag)
        if tag not in self.VOID:
            self.open.append(tag)

    def handle_endtag(self, tag: str) -> None:
        assert self.open.pop() == tag


def balanced(html: str) -> set[str]:
    checker = Checker()
    checker.feed(html)
    checker.close()
    assert checker.open == []
    return checker.seen


def all_text(content: dict[str, Any]) -> list[str]:
    title, push = render_push(content)
    _, gotify = render_gotify(content)
    return [
        title + push,
        gotify,
        render_mattermost(content),
        render_telegram(content),
        json.dumps(render_slack(content)[1], ensure_ascii=False),
        render_email(content),
    ]


def test_movers_are_grouped_by_asset_class() -> None:
    movers = next(s for s in build_digest(sample()).content["sections"] if s["key"] == "movers")
    assert [(g["label"], [r["symbol"] for r in g["rows"]]) for g in movers["groups"]] == [
        ("Stocks and ETFs", ["GOOGL", "NEW"]),
        ("Crypto", ["ADA-USD", "BTC-USD"]),
        ("Commodities", ["ZS=F"]),
    ]


def test_every_layout_has_the_content_once() -> None:
    for text in all_text(build_digest(sample()).content):
        for part in ("Alphabet" if "<table" in text else "GOOGL", "Bitcoin", "Soybeans", "+0.56%"):
            assert part in text
        assert text.count("Market close · Mon 21 Dec 2026") <= 2  # the email also has <title>


def test_limits_hold_and_markup_stays_whole() -> None:
    content = huge()
    before = json.dumps(content)
    tg = render_telegram(content)
    assert len(tg) <= 4096 and " more" in tg
    balanced(tg)
    assert len(render_push(content)[1].encode()) <= 3900
    assert len(render_mattermost(content)) <= 4000
    assert len(render_gotify(content)[1]) <= 4000
    blocks = render_slack(content)[1]
    assert len(blocks) <= 50
    assert all(len(b["text"]["text"]) <= 3000 for b in blocks if "text" in b)
    assert all(b["text"]["text"].count("```") % 2 == 0 for b in blocks if "text" in b)
    mail = render_email(content)
    balanced(mail)
    assert len(mail.encode()) < 100_000  # Gmail clips at 102 KB
    assert json.dumps(content) == before  # rendering never changes what is stored


def test_telegram_columns_fit_a_phone() -> None:
    for content in (build_digest(sample()).content, huge()):
        tg = render_telegram(content)
        for block in tg.split("<pre>")[1:]:
            text = block.split("</pre>")[0]
            text = text.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
            for line in text.split("\n"):
                assert _width(line) <= 32, line


def test_user_text_is_escaped() -> None:
    data = DigestData(
        edition="close",
        day=DAY,
        alert_total=1,
        alert_lines=["<b>x</b> & *y* | @all <!channel>"],
        summary="<script>1</script>",
    )
    content = build_digest(data).content
    for html in (render_telegram(content), render_email(content)):
        assert "script" not in balanced(html)
        assert "&lt;b&gt;x&lt;/b&gt; &amp; *y*" in html
    assert "<!channel>" not in json.dumps(render_slack(content)[1])
    md = render_mattermost(content)
    assert "\\*y\\* \\|" in md and "@all" not in md and "<b>" not in md.replace("\\<", "")


def test_empty_digest_and_missing_values() -> None:
    for text in all_text(build_digest(DigestData(edition="close", day=DAY)).content):
        assert "Nothing to report." in text
    assert [price(v) for v in (None, 0.4123, 312.4, 1088.25, 88123.4)] == [
        "",
        "0.4123",
        "312.40",
        "1,088.25",
        "88,123",
    ]
    assert [dot(v) for v in (0.004, -0.004, 0.01, -0.01)] == ["⚪", "⚪", "🟢", "🔴"]


def test_headline_uses_market_data_only() -> None:
    data = sample()
    data.holdings = [Move("SECRET", 9.0)]
    built = build_digest(data, Sections(market=False, holdings=True))
    assert built.content["headline"] is None and built.subject == "Market close · Mon 21 Dec"
    assert "SECRET" not in build_digest(data, ALL).subject
    data.edition = "preopen"
    assert build_digest(data).content["headline"].startswith("Last session: S&P 500 +0.56%")


# ---------------------------------------------------------------- delivery


@pytest.fixture
def engine(tmp_path: Path) -> Any:
    url = f"sqlite:///{tmp_path}/r.db"
    run_migrations(url)
    eng = make_engine(url)
    yield eng
    eng.dispose()


def queue(engine: Engine, channel: str, *, content: bool = True) -> None:
    from test_digest import owner_id

    built = build_digest(sample())
    owner = owner_id(engine)
    with Session(engine) as s:
        scope_to_owner(s, owner)
        row = m.Digest(
            owner_id=owner,
            edition="close",
            day=DAY,
            created_at=NOW,
            subject=built.subject,
            body=built.body,
            content=built.content if content else None,
            sections=built.sections,
            status="queued",
        )
        s.add(row)
        s.flush()
        s.add(
            m.AlertDelivery(
                digest_id=row.id, channel=channel, status="pending", attempts=0, next_attempt_at=NOW
            )
        )
        s.commit()


def deliver(engine: Engine, **cfg: Any) -> str:
    from sqlalchemy import select
    from test_digest import settings, system_maker

    assert asyncio.run(Dispatcher(system_maker(engine), settings(**cfg)).process_due(NOW)) == 1
    with system_maker(engine)() as s:
        return s.execute(select(m.AlertDelivery.status)).scalar_one()


TELEGRAM = {"telegram_bot_token": "1:t", "telegram_chat_id": "1"}
MAIL = {"smtp_host": "h", "smtp_from": "a@b.c", "smtp_to": "d@e.f"}


def test_email_has_html_and_text(engine: Engine, smtp: type[FakeSMTP]) -> None:  # noqa: F811
    queue(engine, "email")
    assert deliver(engine, **MAIL, public_url="https://tg.example") == "sent"
    msg = smtp.instances[0].sent[0]
    assert msg["From"] == "TickerGlass <a@b.c>"
    assert msg["Subject"].startswith("Market close · Mon 21 Dec: S&P 500 +0.56%")
    assert msg.get_content_type() == "multipart/alternative"
    text, html = msg.iter_parts()
    assert "Alphabet (GOOGL) +2.72% · 312.40" in text.get_content()
    assert 'href="https://tg.example"' in html.get_content()
    msg.as_bytes()


def test_email_of_an_old_digest_is_plain(engine: Engine, smtp: type[FakeSMTP]) -> None:  # noqa: F811
    queue(engine, "email", content=False)
    assert deliver(engine, **{**MAIL, "smtp_from": "Desk <a@b.c>"}) == "sent"
    msg = smtp.instances[0].sent[0]
    assert msg.get_content_type() == "text/plain" and msg["From"] == "Desk <a@b.c>"


def test_telegram_html_and_plain_fallback(engine: Engine, net: FakeNet) -> None:  # noqa: F811
    net.script = [http_error(400, {"description": "Bad Request: can't parse entities: x"})]
    queue(engine, "telegram")
    assert deliver(engine, **TELEGRAM) == "sent"
    first, second = (json.loads(r.data or b"") for r in net.requests)  # type: ignore[arg-type]
    assert first["parse_mode"] == "HTML" and "<pre>" in first["text"]
    assert "parse_mode" not in second and "<pre>" not in second["text"]


def test_telegram_other_400_is_not_resent(engine: Engine, net: FakeNet) -> None:  # noqa: F811
    net.script = [http_error(400, {"description": "Bad Request: chat not found"})]
    queue(engine, "telegram")
    assert deliver(engine, **TELEGRAM) == "failed" and len(net.requests) == 1


@pytest.mark.parametrize(
    ("channel", "cfg"),
    [
        ("slack", {"slack_webhook_url": "https://hooks.slack.com/services/a"}),
        ("mattermost", {"mattermost_webhook_url": "http://mm/hooks/a", "mattermost_channel": "x"}),
        ("gotify", {"gotify_url": "http://g", "gotify_token": "t"}),
        ("ntfy", {"ntfy_url": "http://n/topic"}),
        ("apprise", {"apprise_url": "http://a/notify"}),
        ("webhook", {"alerts_webhook_url": "http://w/x"}),
    ],
)
@pytest.mark.parametrize("content", [True, False])
def test_other_channels(
    engine: Engine,
    net: FakeNet,  # noqa: F811
    channel: str,
    cfg: dict[str, str],
    content: bool,
) -> None:
    queue(engine, channel, content=content)
    assert deliver(engine, **cfg) == "sent"
    sent = net.body()
    assert "+2.72%" in json.dumps(sent)
    if channel == "slack":
        assert ("blocks" in sent) == content
    if channel == "mattermost":
        assert sent["channel"] == "x" and ("|:--|" in sent["text"]) == content
    if channel == "gotify":
        assert ("extras" in sent) == content
    if channel == "webhook":
        assert (sent["content"] is not None) == content
        assert {"digest", "subject", "message", "createdAt"} <= sent.keys()


def test_symbol_info_names_and_classes(engine: Engine) -> None:
    with Session(engine) as s:
        for symbol, cls, name in (
            ("GOOGL", "stocks", "Alphabet"),
            ("FOO-USD", "crypto", "FOO-USD"),
        ):
            s.add(
                m.ScreenerSymbol(
                    symbol=symbol,
                    cls=cls,
                    name=name,
                    grp="x",
                    rank=1,
                    source="custom",
                    updated_at=NOW,
                )
            )
        s.commit()
        info = symbol_info(s, ["GOOGL", "FOO-USD", "HG=F"])
    assert info["GOOGL"] == SymbolInfo("Alphabet", "stocks")
    assert info["FOO-USD"] == SymbolInfo(None, "crypto")
    assert info["HG=F"] == SymbolInfo(None, "commodities")


def test_envelope_keeps_its_keys() -> None:
    row = m.Digest(edition="close", day=DAY, subject="s", body="b", content=None, created_at=NOW)
    assert digest_envelope(row)["message"] == "b" and digest_envelope(row)["headline"] is None


def test_facts_for_the_summary_are_words_not_tables() -> None:
    facts = render_facts(build_digest(sample()).content)
    assert "S&P 500: up 0.6 percent" in facts and "Nasdaq 100: little changed" in facts
    assert "217 of its stocks rose, 135 fell" in facts and "Cardano: down 4.8 percent" in facts
    for noise in ("GOOGL:", "BTC-USD", "312.4", "%", "McClellan", "average"):
        assert noise not in facts


def test_summary_is_cleaned_for_a_voice() -> None:
    assert speakable("**Stocks** rose +1.3%,\n led by `Visa`.") == (
        "Stocks rose 1.3 percent, led by Visa."
    )
    assert speakable("The S and P 500 rose.") == "The S&P 500 rose."
    long = speakable("A calm day with 1.5 percent moves. " * 40)
    assert len(long) <= 700 and long.endswith("moves.")
