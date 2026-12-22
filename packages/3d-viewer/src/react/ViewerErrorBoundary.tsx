import { Component, type ErrorInfo, type ReactNode } from 'react';
import { reportViewerFailure } from './reportFailure';

export interface ViewerErrorBoundaryProps {
  children: ReactNode;
  /** Rendered instead of the scene after a render error; `reset` mounts the scene again. */
  fallback: (reset: () => void) => ReactNode;
  onError?: (error: unknown) => void;
}

/**
 * Keeps a crash of the scene inside the scene (#20 "ostatní obsah stránky běží dál"): the rest of the page – text of
 * the chapter, the quiz – keeps working and the user can try again.
 */
export class ViewerErrorBoundary extends Component<ViewerErrorBoundaryProps, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('3D viewer crashed:', error, info.componentStack);
    reportViewerFailure('render', error);
    this.props.onError?.(error);
  }

  private reset = () => this.setState({ failed: false });

  override render() {
    return this.state.failed ? this.props.fallback(this.reset) : this.props.children;
  }
}
