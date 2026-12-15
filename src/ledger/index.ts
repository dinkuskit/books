// Public entrypoint for the platform-neutral double-entry core.
// Outer workflows consume the kernel only through this module.

export * from "./money.ts";
export * from "./journal.ts";
export * from "./reconcile.ts";
