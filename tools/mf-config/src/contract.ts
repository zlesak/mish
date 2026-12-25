// MF-03: the whole contract between the shell and a remote, in one place both sides import (types only; the shell
// must not import a remote and a remote must not import the shell, MF-02). With one release (MF-04) the compiler
// checks it; after v1 it can become a versioned contract without a rewrite.
import type { ComponentType, ReactNode } from 'react';

/** Props of the page template the shell hands to a remote: the shell's header, footer, landmarks and title. */
export interface RemotePageProps {
  /**
   * The one `h1` of the route and the start of the document title (`MISH – Modely`). Must not be empty. The `h1` carries
   * `PAGE_TITLE_ID` (@mish/ui/page) and `tabIndex={-1}`: after a successful retry of the whole page the remote puts the
   * keyboard there (`usePageRetryFocus` of @mish/ui/notification, #443).
   */
  title: string;
  /** Page actions next to the h1. */
  actions?: ReactNode;
  /** Content; headings inside start at h2. */
  children?: ReactNode;
  /**
   * A screen with a scene: the content runs from edge to edge (no width limit, no side spacing) and the header stays at
   * the top from 64rem. The h1 keeps the page's spacing.
   */
  scene?: boolean;
  /** The h1 centred, for a page whose content is one column in the middle. */
  centered?: boolean;
  /**
   * A screen with a scene whose content places the `h1` itself (the chapter reader): it is rendered instead of the
   * template's heading row and `actions`, and implies `scene`.
   */
  sceneContent?: (heading: ReactNode) => ReactNode;
}

/**
 * Events remotes may announce to each other through the shell (MF-02: no imports between remotes, no shared store).
 * Keep it small: data goes through the URL and the one QueryClient; the bus is only for "something happened".
 */
export interface ShellEvents {
  /** Content was created, changed or deleted; another remote showing it may refresh or invalidate its queries. */
  'content:changed': { kind: 'model' | 'chapter' | 'quiz'; id: string };
}

export type ShellEventName = keyof ShellEvents;
export type ShellEventListener<E extends ShellEventName> = (payload: ShellEvents[E]) => void;

/** The typed event bus of the shell. */
export interface ShellEventBus {
  emit<E extends ShellEventName>(event: E, payload: ShellEvents[E]): void;
  /** Subscribes; returns the unsubscribe function (call it in the effect's cleanup). */
  on<E extends ShellEventName>(event: E, listener: ShellEventListener<E>): () => void;
}

/** Props of the shell's role guard; roles as in docs/security/permissions.yaml (D1, D2). */
export interface RequireRoleProps {
  /** Without it any signed-in user. */
  role?: 'student' | 'teacher' | 'admin';
  children: ReactNode;
}

/**
 * One route of a remote, relative to its base path (W14): each remote lists its routes in `src/routes.ts` and renders
 * them from that list, and the e2e route sweep visits every listed route (e2e/lib/route-list.ts). `example` is the
 * value a parameter segment is visited with; `role` is the role guard the page sits behind.
 */
export interface RemoteRoute {
  path: string;
  example?: string;
  role?: RequireRoleProps['role'];
}

/** Props the shell passes to every remote's `./App`. */
export interface RemoteAppProps {
  /** Route prefix the shell mounted the remote under, e.g. "/models". The remote's routes are relative to it. */
  basePath: string;
  /** Page template of the shell: every remote page renders inside it (one h1, unique title, landmarks). */
  Page: ComponentType<RemotePageProps>;
  /**
   * The shell's 404 page (header, footer, one h1, title). A remote renders it for every path under its base path it
   * does not know (`<Route path="*" element={<NotFound />} />`), so a mistyped or stale deep link is never blank.
   */
  NotFound: ComponentType;
  /**
   * The shell's role guard (@mish/auth, #21): wraps a page only some roles may open. Anonymous → sign-in and back;
   * signed in without the role → the shell's 403 page. Hiding is not protection: the API checks every request.
   */
  RequireRole: ComponentType<RequireRoleProps>;
  /** Event bus between remotes. */
  events: ShellEventBus;
  /**
   * The content of a page of the remote whose code is on its way, inside `Page` (#756): a skeleton, and once it takes
   * long a said reason and a reload. `label` says what is loading. Without it the remote shows a plain skeleton.
   */
  Waiting?: ComponentType<{ label: string }>;
}

/** Module shape of a remote's single expose `./App`. */
export interface RemoteModule {
  default: ComponentType<RemoteAppProps>;
}
