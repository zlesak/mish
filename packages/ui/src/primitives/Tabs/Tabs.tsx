// Composition (FE-08): <Tabs><TabList aria-label=…><Tab id=…/></TabList><TabPanel id=…/></Tabs>.
import {
  Tab as AriaTab,
  TabList as AriaTabList,
  TabPanel as AriaTabPanel,
  Tabs as AriaTabs,
  type TabListProps,
  type TabPanelProps,
  type TabProps,
  type TabsProps,
} from 'react-aria-components';
import styles from './Tabs.module.css';

type Unstyled<T> = Omit<T, 'className' | 'style'>;

/** Tabs over React Aria (arrow keys, Home/End, automatic activation). Keep the selected tab in the URL (DS-02). */
export function Tabs(props: Unstyled<TabsProps>) {
  return <AriaTabs {...props} className={styles.tabs} />;
}

export function TabList<T extends object>(props: Unstyled<TabListProps<T>>) {
  return <AriaTabList {...props} className={styles.list} />;
}

export function Tab(props: Unstyled<TabProps>) {
  return <AriaTab {...props} className={styles.tab} />;
}

export function TabPanel(props: Unstyled<TabPanelProps>) {
  return <AriaTabPanel {...props} className={styles.panel} />;
}
