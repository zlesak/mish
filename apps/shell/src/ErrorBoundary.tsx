import { Component, type ErrorInfo, type ReactNode } from 'react';
import { reportBoundaryError } from './observability/rum';

interface Props {
  /** What failed, for the console. */
  name: string;
  /** Rendered instead of the children after a render error; a function gets the error (correlation id, #64). */
  fallback: ReactNode | ((error: unknown) => ReactNode);
  children: ReactNode;
  /** A change of it takes the failed view away and tries the children again. */
  resetOn?: string;
}
interface State {
  failed: boolean;
  error?: unknown;
  /** `resetOn` as it was when the failed view came. */
  at?: string | undefined;
}

/**
 * Error boundary of the shell. Used around each remote (MF-06; mounted with `key={name}` so the failure of one remote
 * does not stick to the next, prototype finding 5), around lazily loaded shell parts (account menu) and once around
 * the whole app, so no failure can leave a blank page. Every caught error goes to RUM as `boundary` (VO-03, FE-07).
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { failed: false };

  static getDerivedStateFromError(error: unknown): State {
    return { failed: true, error };
  }

  // In the render of the change itself: what takes the view's place gets the focus of that step.
  static getDerivedStateFromProps({ resetOn }: Props, { failed, at }: State): Partial<State> | null {
    return failed && at !== undefined && at !== resetOn ? { failed: false, at: undefined } : null;
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`${this.props.name} failed`, error, info.componentStack);
    reportBoundaryError(error);
    this.setState({ at: this.props.resetOn });
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    const { fallback } = this.props;
    return typeof fallback === 'function' ? fallback(this.state.error) : fallback;
  }
}
