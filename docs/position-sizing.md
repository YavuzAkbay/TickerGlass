# Position sizing and trade plans

Work out how many shares a trade can have for the money you are willing to lose, then save the idea
as a plan in your journal. TickerGlass never places orders.

## Position size calculator

Open it in one of three ways:

- press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd>;
- run **Position size calculator** from the command palette;
- right-click a **Long position** or **Short position** drawing and choose **Size position…**.

If one position drawing is selected, the shortcut and the command start from it too: its entry, stop,
target and sizing inputs are filled in.

| Input             | Meaning                                                                              |
| ----------------- | ------------------------------------------------------------------------------------ |
| Source            | **Manual** account size, or the current total value of a **Portfolio**               |
| Risk              | What you accept to lose at the stop: a percentage of the account or a fixed amount   |
| Lot size          | Units per lot, 1 for shares. **Whole units** rounds the size down                    |
| Entry             | Empty = the live price                                                               |
| Stop              | Below the entry makes it a long, above it a short                                    |
| Target (optional) | Adds reward / risk and the profit at the target; ignored when it is on the loss side |

The result shows the size, the position value and its share of the account, the risk at the stop and
reward / risk. It warns when the position costs more than the account (it needs margin) and when the
risk is too small for one unit.

- **Portfolio value.** When a price or exchange rate is missing the total is not used, and the last
  known value is shown instead if there is one.
- **Currencies are not converted.** The symbol is assumed to trade in the account's currency; with a
  portfolio, the dialog warns when it does not.
- **Fees and slippage** are not included.

**Save as defaults** remembers the account and risk settings in this browser, and new position
drawings then start with them. **Apply to drawing** writes the settings into the drawing you opened
the calculator from; it does not move its entry, stop or target.

Position drawings round their quantity down to whole units by default, including drawings made before
this option existed. Turn off **Whole units** in the drawing's inputs for fractional sizes.

## Plan a trade

1. Draw a **Long position** or **Short position** on the chart.
2. Right-click it and choose **Plan trade…**, or use **Plan trade** in the calculator.
3. Check the portfolio, symbol, entry, stop, target and quantity taken from the drawing. Add a setup,
   tags and a note if you like. **Attach chart screenshot** is on by default.
4. **Add to journal**.

The plan is an entry in the portfolio's **Journal** tab with a **Planned** badge and a line with its
levels and R:R. Once there is a plan, chips filter the list by All, Planned, Filled and Cancelled.

Open the entry to finish it:

- **Mark filled…** on a long plan opens the buy form with the planned values. Saving the buy marks the
  plan as filled and links the two, so the [R-multiple](portfolio.md#7-journal) works. Closing the form
  leaves the plan as it was.
- **Mark filled…** on a short plan only changes its status: the portfolio ledger has no short positions,
  so no transaction is created. Type the R yourself if you want the trade in the journal statistics.
- **Cancel plan** keeps the entry, marked as cancelled.

## Code

`apps/web/src/sizing/` (calculation, defaults, commands), `dialogs/PositionSizeDialog.tsx`,
`dialogs/PlanTradeDialog.tsx`; the drawing's own maths is in
`packages/engine/src/drawings/tools/position-common.ts`.
