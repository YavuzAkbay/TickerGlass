"""Matching what someone types with a series: `turkey producer prices`, `cpi eu`, or the two
written together (`eucpi`, `germanyppi`). Pure; the words come from the catalogue."""

import unicodedata
from dataclasses import dataclass
from functools import lru_cache

from .catalogue import Series

#: Words that say nothing about which series is meant ("inflation rate in turkey").
FILLER = frozenset({"rate", "index", "data", "in", "of", "the", "for"})
#: Shortest unfinished word after an area written together with it (`trpro`): two letters
#: would match many stock tickers.
MIN_GLUED = 3


@dataclass(frozen=True)
class Match:
    #: Whole words that matched; the higher, the better.
    score: int
    #: A whole word names the kind of series, or the area.
    kind: bool
    area: bool
    #: A word that means nothing but this kind of series (`SeriesDef.terms`).
    term: bool


def match(query: str, series: Series) -> Match | None:
    """How `query` names `series`; None unless every word of it does. A word may be unfinished."""
    tokens = _words(query)
    tokens = [t for t in tokens if t not in FILLER] or tokens
    if not tokens:
        return None
    kinds, areas = _series_words(series)
    score, kind, area, term = 0, False, False, False
    for token in tokens:
        if token in kinds:
            score, kind, term = score + 1, True, term or token in series.kind.terms
        elif token in areas:
            score, area = score + 1, True
        elif any(w.startswith(token) for w in (*kinds, *areas)):
            pass
        else:
            whole = _glued(token, kinds, areas)
            if whole is None:
                return None
            if whole:
                score, kind, area = score + 2, True, True
    return Match(score, kind, area, term)


def _glued(token: str, kinds: frozenset[str], areas: frozenset[str]) -> bool | None:
    """Whether `token` is an area and a kind in one word, in either order: True when both are
    whole, False when the kind is unfinished, None when it is not."""
    unfinished = False
    for a in areas:
        if token.startswith(a):
            tail = token[len(a) :]
            if tail in kinds:
                return True
            unfinished |= len(tail) >= MIN_GLUED and any(k.startswith(tail) for k in kinds)
        if token.endswith(a) and token[: -len(a)] in kinds:
            return True
    return False if unfinished else None


@lru_cache(maxsize=512)
def _series_words(series: Series) -> tuple[frozenset[str], frozenset[str]]:
    kind, area = series.kind, series.area
    names = (area.code, area.name, *area.aliases)
    return (
        frozenset(_words(" ".join((kind.code, kind.name, *kind.words, *kind.terms)))),
        # "euroarea" as well as "euro" and "area".
        frozenset((*_words(" ".join(names)), *("".join(_words(n)) for n in names))),
    )


def _words(text: str) -> list[str]:
    """Lower-case words without accents or punctuation."""
    plain = unicodedata.normalize("NFKD", text)
    plain = "".join(c for c in plain if not unicodedata.combining(c)).casefold()
    return "".join(c if c.isalnum() else " " for c in plain).split()
