import { commands, type Command } from '../commands/registry';
import { findDrawing } from '../drawings/actions';
import { useDrawingRuntime } from '../drawings/store';
import { useUiStore } from '../store/ui';

export const POSITION_TYPES: readonly string[] = ['long-position', 'short-position'];

/** Open the calculator; with a position drawing it prefills from it and can write back. */
export function openPositionSize(drawingId?: string): void {
  useUiStore.getState().openDialog('positionSize', drawingId ? { drawingId } : undefined);
}

/** Open the plan-trade dialog on a position drawing. */
export function openPlanTrade(drawingId: string): void {
  useUiStore.getState().openDialog('planTrade', { drawingId });
}

/** Palette/shortcut entry point of the position-size calculator. */
export function registerSizingCommands(): () => void {
  const list: Command[] = [
    {
      id: 'trade.positionSize',
      title: 'Position size calculator',
      category: 'Trade',
      shortcut: 'Alt+Shift+P',
      run: () => {
        const sel = useDrawingRuntime.getState().selection;
        const id = sel.length === 1 ? sel[0] : undefined;
        const d = id ? findDrawing(id) : undefined;
        openPositionSize(d && POSITION_TYPES.includes(d.type) ? d.id : undefined);
      },
    },
  ];
  return commands.register(list);
}
