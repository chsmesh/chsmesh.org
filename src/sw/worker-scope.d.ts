// The worker files are classic scripts that use the global `self`, which runs
// as a ServiceWorkerGlobalScope. The WebWorker library types `self` as the
// plain WorkerGlobalScope, and a global's type cannot be redeclared, so this
// adds the service worker members the files use to WorkerGlobalScope instead.
// The types are the library's own: ServiceWorkerGlobalScope extends
// WorkerGlobalScope, so tsc fails if one of these ever stops matching it.
// Only src/sw/tsconfig.json includes this file.

interface WorkerGlobalScopeEventMap {
  activate: ExtendableEvent;
  fetch: FetchEvent;
  install: ExtendableEvent;
  message: ExtendableMessageEvent;
}

interface WorkerGlobalScope {
  readonly clients: Clients;
  readonly registration: ServiceWorkerRegistration;
  skipWaiting(): Promise<void>;
}
