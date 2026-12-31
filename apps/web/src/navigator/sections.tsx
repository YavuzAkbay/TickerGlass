import {
  AlarmClock,
  ArrowUpDown,
  BookOpen,
  Briefcase,
  CalendarDays,
  FlaskConical,
  Landmark,
  History,
  ListTree,
  Newspaper,
  NotebookPen,
  Sparkles,
  Rows3,
  Sigma,
  TableProperties,
} from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';
import { AiPanel } from '../ai/AiPanel';
import { StrategyPanel } from '../backtest/StrategyPanel';
import { CalendarPanel } from '../calendar/CalendarPanel';
import { DigestPanel } from '../digest/DigestPanel';
import { FundamentalsPanel } from '../fundamentals/FundamentalsPanel';
import type { MessageKey } from '../i18n';
import { OptionsPanel } from '../options/OptionsPanel';
import { OrderFlowPanel } from '../orderflow/OrderFlowPanel';
import { PortfolioPanel } from '../portfolio/PortfolioPanel';
import { ReplayTrading } from '../replay/ReplayTrading';
import { Alerts } from '../sidebar/panels/Alerts';
import { DataWindow } from '../sidebar/panels/DataWindow';
import { Notes } from '../sidebar/panels/Notes';
import { ObjectTree } from '../sidebar/panels/ObjectTree';
import { Watchlist } from '../sidebar/panels/Watchlist';
import type { NavSection } from '../store/ui';
import { Timeline } from './Timeline';

/** Rail groups, in rail order. */
export type SectionGroup = 'markets' | 'symbol' | 'chart' | 'tools';

export interface SectionDef {
  id: NavSection;
  group: SectionGroup;
  title: MessageKey;
  /** One line under the name in the expanded rail. */
  description: MessageKey;
  icon: ComponentType<{ size?: number; strokeWidth?: number }>;
  /** Panel width in px until the user resizes it. */
  defaultWidth: number;
  render: () => ReactNode;
}

const LIST_WIDTH = 280;
/** Watchlist: symbol, price and two more columns side by side. */
const QUOTE_LIST_WIDTH = 320;
const TOOL_WIDTH = 340;
const TABLE_WIDTH = 420;

/** Navigator sections in rail order (matches NAV_SECTIONS), each group contiguous. */
export const SECTIONS: SectionDef[] = [
  {
    id: 'watchlist',
    group: 'markets',
    description: 'nav.desc.watchlist',
    defaultWidth: QUOTE_LIST_WIDTH,
    title: 'nav.watchlist',
    icon: Rows3,
    render: () => <Watchlist />,
  },
  {
    id: 'alerts',
    group: 'markets',
    description: 'nav.desc.alerts',
    defaultWidth: LIST_WIDTH,
    title: 'nav.alerts',
    icon: AlarmClock,
    render: () => <Alerts />,
  },
  {
    id: 'digest',
    group: 'markets',
    description: 'nav.desc.digest',
    defaultWidth: TOOL_WIDTH,
    title: 'nav.digest',
    icon: Newspaper,
    render: () => <DigestPanel />,
  },
  {
    id: 'calendar',
    group: 'markets',
    description: 'nav.desc.calendar',
    defaultWidth: LIST_WIDTH,
    title: 'nav.calendar',
    icon: CalendarDays,
    render: () => <CalendarPanel />,
  },
  {
    id: 'timeline',
    group: 'symbol',
    description: 'nav.desc.timeline',
    defaultWidth: LIST_WIDTH,
    title: 'nav.timeline',
    icon: History,
    render: () => <Timeline />,
  },
  {
    id: 'fundamentals',
    group: 'symbol',
    description: 'nav.desc.fundamentals',
    defaultWidth: TABLE_WIDTH,
    title: 'nav.fundamentals',
    icon: Landmark,
    render: () => <FundamentalsPanel />,
  },
  {
    id: 'options',
    group: 'symbol',
    description: 'nav.desc.options',
    defaultWidth: TABLE_WIDTH,
    title: 'nav.options',
    icon: Sigma,
    render: () => <OptionsPanel />,
  },
  {
    id: 'orderFlow',
    group: 'symbol',
    description: 'nav.desc.orderFlow',
    defaultWidth: TOOL_WIDTH,
    title: 'nav.orderFlow',
    icon: BookOpen,
    render: () => <OrderFlowPanel />,
  },
  {
    id: 'notes',
    group: 'symbol',
    description: 'nav.desc.notes',
    defaultWidth: LIST_WIDTH,
    title: 'nav.notes',
    icon: NotebookPen,
    render: () => <Notes />,
  },
  {
    id: 'objectTree',
    group: 'chart',
    description: 'nav.desc.objectTree',
    defaultWidth: LIST_WIDTH,
    title: 'nav.objectTree',
    icon: ListTree,
    render: () => <ObjectTree />,
  },
  {
    id: 'dataWindow',
    group: 'chart',
    description: 'nav.desc.dataWindow',
    defaultWidth: LIST_WIDTH,
    title: 'nav.dataWindow',
    icon: TableProperties,
    render: () => <DataWindow />,
  },
  {
    id: 'strategy',
    group: 'tools',
    description: 'nav.desc.strategy',
    defaultWidth: TOOL_WIDTH,
    title: 'nav.strategy',
    icon: FlaskConical,
    render: () => <StrategyPanel />,
  },
  {
    id: 'portfolio',
    group: 'tools',
    description: 'nav.desc.portfolio',
    defaultWidth: TABLE_WIDTH,
    title: 'nav.portfolio',
    icon: Briefcase,
    render: () => <PortfolioPanel />,
  },
  {
    id: 'ai',
    group: 'tools',
    description: 'nav.desc.ai',
    defaultWidth: TOOL_WIDTH,
    title: 'nav.ai',
    icon: Sparkles,
    render: () => <AiPanel />,
  },
  {
    id: 'replayTrading',
    group: 'tools',
    description: 'nav.desc.replayTrading',
    defaultWidth: LIST_WIDTH,
    title: 'nav.replayTrading',
    icon: ArrowUpDown,
    render: () => <ReplayTrading />,
  },
];
