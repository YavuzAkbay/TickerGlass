# Economic data

Official statistics on the chart: prices, growth, jobs, confidence, public debt, bond yields and trade. Your own TickerGlass server downloads them from the agency that publishes them. The project
runs no server in between and ships no values.

No API key is needed.

## Turn on a country

**Settings → Data source → Economic data**. Nothing is on at first. Turning a country on makes its series
searchable and downloads nothing yet: a series is downloaded when you first open it. On a server with
accounts, only administrators can change the countries.

Then search for a series in plain words (`Turkey producer prices`), in short (`eu cpi`, `trppi`),
or type its symbol. A country that is off is listed too, marked "off", when you name both the country
and the series. Opening it offers to turn it on.

| Symbol part  | Meaning                                                             | Every   |
| ------------ | ------------------------------------------------------------------- | ------- |
| `CONSUMER`   | Consumer prices, index                                              | month   |
| `CORE`       | Consumer prices without energy, food, alcohol and tobacco, index    | month   |
| `FOOD`       | Food prices, including alcohol and tobacco, index                   | month   |
| `ENERGY`     | Energy prices for consumers, index                                  | month   |
| `PRODUCER`   | Producer prices in industry, domestic market, index                 | month   |
| `HOUSES`     | House prices, index                                                 | quarter |
| `GDP`        | Real GDP growth on the same quarter a year earlier, percent         | quarter |
| `GDPQTR`     | Real GDP growth on the quarter before, percent                      | quarter |
| `INDUSTRY`   | Industrial output, index                                            | month   |
| `RETAIL`     | Retail sales, volume index                                          | month   |
| `JOBLESS`    | Unemployment, percent of the labour force                           | month   |
| `YOUTH`      | Unemployment of people under 25, percent                            | month   |
| `SENTIMENT`  | Economic sentiment, index around a long-term average of 100         | month   |
| `CONFIDENCE` | Consumer confidence, balance of answers                             | month   |
| `BUSINESS`   | Industrial confidence, balance of answers                           | month   |
| `YIELD`      | Government bond yield, about 10 years, percent                      | month   |
| `PAYROLLS`   | Jobs outside farming (United States only), thousands                | month   |
| `DEBT`       | Government debt, percent of GDP                                     | quarter |
| `BUDGET`     | Government budget balance, percent of GDP (a deficit is below 0)    | quarter |
| `RATE`       | Central bank rate at the end of the month (euro area only), percent | month   |
| `TRADE`      | Exports minus imports, million euro, pounds or Canadian dollars     | month   |

A symbol is `STATS:<COUNTRY>.<SERIES>` with the two-letter country code: `STATS:TR.PRODUCER`,
`STATS:DE.JOBLESS`. `EU` and `EA` are the totals of the European Union and the euro area. Countries
that do not publish a series do not offer it: most countries outside the EU have no bond yield, debt,
budget or trade series. **Settings → Data source → Economic data** lists what each country has.

**Changes.** Add `.YOY` for the change on a year earlier, and `.MOM` (monthly series) or `.QOQ` (quarterly
series) for the change on the period before: `STATS:US.CONSUMER.YOY` is the yearly inflation rate. They exist for
`CONSUMER`, `CORE`, `FOOD`, `ENERGY`, `PRODUCER`, `HOUSES`, `INDUSTRY`, `RETAIL` and `PAYROLLS`, and are in percent,
except `PAYROLLS.MOM`: jobs added, in thousands. The card on the chart switches between them, and search finds
them (`us inflation`, `turkey producer prices yearly`). TickerGlass calculates them from the published values, so
they can differ slightly from the figure an agency announces, and monthly changes of series that are not
seasonally adjusted follow the seasons.

Available: the 27 EU countries, both totals, and Albania, Bosnia and Herzegovina, Georgia, Iceland,
Moldova, Montenegro, North Macedonia, Norway, Serbia, Switzerland, Türkiye and Ukraine; also Canada,
the United Kingdom and the United States. The United States has prices, producer
prices, unemployment and payrolls.

Definitions differ between agencies. Consumer prices are the harmonised index in Europe and the national
index in Canada, the United Kingdom and the United States; retail sales are volumes, but in Canada money; base years
differ. The source card names what each series measures.

## On the chart

- The card shows the published value, its month, the change since the previous one and over a year
  (calculated by TickerGlass). Move the crosshair to read an older month.
- One point per month or quarter, drawn as a line at first. Pick another chart type and economic charts keep it;
  other symbols keep theirs. Shorter intervals show the same points; `3mo` shows the last month of each quarter.
- Compare, formulas (`STATS:TR.PRODUCER/STATS:DE.PRODUCER`), indicators, drawings, watchlists and
  price alerts work as for other symbols.
- The values are the agency's own. Exceptions are Canada's GDP growth, which
  TickerGlass calculates from the published level. Eurostat's consumer prices are the EU's harmonised index, which differs from
  the national figure that news reports often quote.

**The source** is in the bottom-left corner of every chart that shows one of these series. Click it
for the data set, unit, licence and time of the download. It cannot be hidden, because naming the
source is a condition of using the data. Screenshots carry it in the footer and CSV and Excel exports
in the last row.

AI features and MCP tools get the name of the source with the values. The Volume indicator is hidden, because these
series have no volume.

TickerGlass is not affiliated with or endorsed by the agencies whose data it shows.

## Storage and request limits

- Downloaded values stay in the server's database, a few hundred rows per series. The settings tab
  shows the total.
- A series is checked again at most once a day, and only while something uses it. British series wait for their
  next release date, for up to a week, and an agency that can say "not changed" is asked for newer data only. Stored values are
  shown at once and refreshed in the background.
- About 10 requests a minute, and at most 200 a day, go to an agency. The count survives a restart.
- When an agency asks for a pause, the server waits as long as it says. When it refuses, the server
  waits a day. Stored values stay available meanwhile.
- After a failed first download of a series, price lists wait before asking for it again (an hour,
  doubling up to a day; forgotten on restart). Opening its chart tries at once.
- The US agency allows few requests, so opening one US series downloads all of them together.
- **Delete downloads** removes every value and keeps the countries. Turning a country off removes its
  values.

## Sources

| Agency                                                                          | Licence                                                                                                                                                      |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Eurostat                                                                        | Reuse is allowed, also commercially, when the source is named ([terms](https://ec.europa.eu/eurostat/help/copyright-notice))                                 |
| European Commission, DG ECFIN (sentiment and confidence, delivered by Eurostat) | [CC BY 4.0](https://commission.europa.eu/legal-notice_en)                                                                                                    |
| Statistics Canada                                                               | [Statistics Canada Open Licence](https://www.statcan.gc.ca/en/terms-conditions/open-licence)                                                                 |
| Office for National Statistics (United Kingdom)                                 | [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/)                                                   |
| European Central Bank                                                           | Reuse is allowed when the source is named ([terms](https://www.ecb.europa.eu/services/using-our-site/disclaimer/html/index.en.html))                         |
| US Bureau of Labor Statistics                                                   | Public domain, to be cited as the source ([copyright](https://www.bls.gov/bls/linksite.htm), [API terms](https://www.bls.gov/developers/termsOfService.htm)) |

If you publish charts or exports, the agency's terms apply to you as well.

The BLS terms include an indemnification clause that applies to whoever runs the installation, see
[Economic data and agency terms](../README.md#economic-data-and-agency-terms).

## Notices

- Adapted from Statistics Canada, various products and dates. This does not constitute an endorsement by
  Statistics Canada of this product. The source card names the product and the period of each series.
- Contains public sector information licensed under the Open Government Licence v3.0.
- BLS.gov cannot vouch for the data or analyses derived from these data after the data have been retrieved
  from BLS.gov. The source card shows the day of the download.
- Information of the ECB can be obtained free of charge from its website.

## API

| Request                        | Answer                                                            |
| ------------------------------ | ----------------------------------------------------------------- |
| `GET /api/statistics`          | Countries, their series, the agencies' state and the storage used |
| `PUT /api/statistics/areas`    | Sets the countries: `{"areas": ["TR", "DE"]}` (administrators)    |
| `DELETE /api/statistics/cache` | Deletes the downloaded values (administrators)                    |

`GET /api/bars` and the other market routes answer 409 with `"code": "area_not_selected"` for a
country that is off.

Design note: [design/official-statistics.md](design/official-statistics.md).
