// The worker files are classic scripts that use the global `self`, which runs
// as a ServiceWorkerGlobalScope. The WebWorker library types `self` as the
// plain WorkerGlobalScope, and a global's type cannot be redeclared, so this
// adds the service worker members the files use to WorkerGlobalScope instead:
// the event listener overload for the service worker events, and three
// properties. The types are the library's own. src/sw/tsconfig.json turns
// skipLibCheck off, so if one of these ever stops matching, tsc reports that
// ServiceWorkerGlobalScope (or another worker scope) no longer extends
// WorkerGlobalScope. Only src/sw/tsconfig.json includes this file.

interface WorkerGlobalScope {
  addEventListener<K extends keyof ServiceWorkerGlobalScopeEventMap>(
    type: K,
    listener: (this: ServiceWorkerGlobalScope, ev: ServiceWorkerGlobalScopeEventMap[K]) => any,
    options?: boolean | AddEventListenerOptions,
  ): void;
  readonly clients: Clients;
  readonly registration: ServiceWorkerRegistration;
  skipWaiting(): Promise<void>;
}
