"""Email: one 600px column of tables with inline styles, which is what mail apps agree on.

The `<style>` block only adds the dark palette and phone padding; an app that drops it still
shows the light design. Nothing remote is loaded.
"""

from html import escape

from .common import EMPTY, Content, Group, Row, heading, more, price, short, signed

FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"
TEXT, MUTED, LINE = "#1b1e26", "#646b7a", "#e6e8ee"
ACCENT, GREEN, RED = "#5257c9", "#15803d", "#c02626"
#: Up to this many symbols are listed one per row with their names; more become one paragraph.
MAX_NAME_ROWS = 8

_STYLE = """
:root{color-scheme:light dark;supported-color-schemes:light dark}
@media (max-width:480px){.wrap{padding:0!important}.card{border-radius:0!important;
border-left:0!important;border-right:0!important}.pad{padding-left:18px!important;
padding-right:18px!important}}
@media (prefers-color-scheme:dark){.bg{background:#0e1014!important}
.card{background:#181b21!important;border-color:#2b2f38!important}
.t{color:#eceef3!important}.m{color:#9aa1b0!important}.l{border-color:#2b2f38!important}
.a{color:#a5a9ff!important}.up{color:#4ade80!important}.dn{color:#f98080!important}
.sum{background:#22252e!important}.btn{background:#a5a9ff!important;color:#14161b!important}}
"""


def _color(pct: float) -> tuple[str, str]:
    shown = round(pct, 2)
    if shown > 0:
        return "up", GREEN
    return ("dn", RED) if shown < 0 else ("m", MUTED)


def _cell(html: str, *, right: bool = False, cls: str = "t", style: str = "") -> str:
    align = "right" if right else "left"
    nowrap = "white-space:nowrap;padding-left:12px;" if right else ""
    return (
        f'<td class="{cls} l" align="{align}" style="padding:9px 0;border-top:1px solid {LINE};'
        f"font-size:15px;line-height:20px;color:{TEXT};font-variant-numeric:tabular-nums;"
        f'{nowrap}{style}">{html}</td>'
    )


def _symbol(row: Row) -> str:
    name, symbol = row.get("name"), escape(row["symbol"])
    if not name:
        return f"<strong>{symbol}</strong>"
    return (
        f"<strong>{escape(name)}</strong> "
        f'<span class="m" style="color:{MUTED};font-size:13px">{symbol}</span>'
    )


def _move(row: Row) -> str:
    cls, color = _color(row["pct"])
    return (
        "<tr>"
        + _cell(_symbol(row))
        + _cell(price(row.get("price")), right=True, cls="m", style=f"color:{MUTED};")
        + _cell(
            signed(row["pct"]),
            right=True,
            cls=cls,
            style=f"color:{color};font-weight:600;width:76px;",
        )
        + "</tr>"
    )


def _paragraph(html: str, cls: str = "m", color: str = MUTED, size: int = 13) -> str:
    return (
        f'<p class="{cls}" style="margin:8px 0 0;font-size:{size}px;line-height:{size + 7}px;'
        f'color:{color}">{html}</p>'
    )


def _table(rows: list[str]) -> str:
    return (
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" '
        f'style="border-collapse:collapse;margin-top:6px">{"".join(rows)}</table>'
    )


def _group(group: Group) -> str:
    rows, kind, rest = group["rows"], group["kind"], more(group)
    out = ""
    if group.get("label"):
        out += (
            f'<p class="m" style="margin:14px 0 0;font-size:13px;line-height:18px;'
            f'font-weight:600;color:{MUTED}">{escape(group["label"])}</p>'
        )
    if kind == "names" and (len(rows) > MAX_NAME_ROWS or rest):
        names = ", ".join([escape(short(r)) for r in rows] + ([rest] if rest else []))
        return out + _paragraph(names, "t", TEXT, 15)
    if kind == "moves":
        cells = [_move(r) for r in rows]
    elif kind == "stats":
        cells = [
            "<tr>"
            + _cell(escape(r["label"]))
            + _cell(escape(r["value"]), right=True, style="font-weight:600;")
            + "</tr>"
            for r in rows
        ]
    elif kind == "names":
        cells = [f"<tr>{_cell(_symbol(r))}</tr>" for r in rows]
    else:
        cells = []
        for r in rows:
            lead = f"<strong>{escape(r['lead'])}</strong><br>" if r.get("lead") else ""
            style = "word-break:break-word;"
            cells.append(f"<tr>{_cell(lead + escape(r['text']), style=style)}</tr>")
    if cells:
        out += _table(cells)
    return out + (_paragraph(rest) if rest else "")


def _section(section: Row) -> str:
    body = "".join(_group(g) for g in section["groups"])
    note = _paragraph(escape(section["note"])) if section.get("note") else ""
    return (
        '<tr><td class="pad" style="padding:26px 28px 0">'
        f'<h2 class="t" style="margin:0;font-size:17px;line-height:24px;color:{TEXT}">'
        f"{escape(section['title'])}</h2>{body}{note}</td></tr>"
    )


def render_email(content: Content, app_url: str | None = None) -> str:
    title = escape(heading(content))
    headline = content.get("headline") or content["title"]
    # Without a headline the title is the big line, so the small one is only the date.
    eyebrow = title if content.get("headline") else escape(content["date"])
    parts = [
        '<tr><td class="pad" style="padding:28px 28px 0">'
        f'<p class="a" style="margin:0;font-size:13px;line-height:18px;font-weight:600;'
        f'color:{ACCENT}">{eyebrow}</p>'
        f'<h1 class="t" style="margin:6px 0 0;font-size:23px;line-height:30px;color:{TEXT}">'
        f"{escape(headline)}</h1></td></tr>"
    ]
    if content.get("summary"):
        parts.append(
            '<tr><td class="pad" style="padding:18px 28px 0">'
            f'<div class="sum t" style="padding:14px 16px;border-radius:10px;background:#f1f2fb;'
            f'font-size:15px;line-height:23px;color:{TEXT}">{escape(content["summary"])}</div>'
            "</td></tr>"
        )
    parts += [_section(s) for s in content["sections"]]
    if not content["sections"] and not content.get("summary"):
        parts.append(
            f'<tr><td class="pad" style="padding:8px 28px 0">{_paragraph(EMPTY)}</td></tr>'
        )
    if app_url:
        parts.append(
            '<tr><td class="pad" style="padding:28px 28px 0">'
            f'<a class="btn" href="{escape(app_url)}" style="display:inline-block;'
            "padding:11px 20px;"
            f"border-radius:9px;background:{ACCENT};color:#ffffff;font-size:15px;font-weight:600;"
            'text-decoration:none">Open TickerGlass</a></td></tr>'
        )
    parts.append(
        '<tr><td class="pad" style="padding:26px 28px 26px">'
        + _paragraph("You can change this digest in TickerGlass under Settings, Digest.")
        + "</td></tr>"
    )
    first = [
        f"{short(r)} {signed(r['pct'])}"
        for s in content["sections"]
        if s["key"] == "movers"
        for g in s["groups"]
        for r in g["rows"]
    ][:4]
    preheader = escape(content.get("summary") or ", ".join(first) or headline)
    return (
        '<!doctype html><html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        '<meta name="color-scheme" content="light dark">'
        '<meta name="supported-color-schemes" content="light dark">'
        f"<title>{title}</title><style>{_STYLE}</style></head>"
        f'<body class="bg" style="margin:0;padding:0;background:#f3f4f8;font-family:{FONT}">'
        '<div style="display:none;max-height:0;overflow:hidden;font-size:1px;line-height:1px;'
        f'opacity:0">{preheader}</div>'
        '<table role="presentation" class="bg" width="100%" cellpadding="0" cellspacing="0" '
        'border="0" style="background:#f3f4f8"><tr><td class="wrap" align="center" '
        'style="padding:24px 12px"><table role="presentation" class="card" width="100%" '
        'cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#ffffff;'
        f"border:1px solid {LINE};border-radius:14px;border-collapse:separate;font-family:{FONT};"
        f'text-align:left">{"".join(parts)}</table></td></tr></table></body></html>'
    )
