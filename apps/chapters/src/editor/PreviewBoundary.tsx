import { Component, type ReactNode } from 'react';

/**
 * An error of the student preview stays in it (#994): without this it would take the editor, and the unsaved text in it,
 * down with the page. Code that did not load is LazySection's, inside.
 */
export class PreviewBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
