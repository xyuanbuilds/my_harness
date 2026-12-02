/** DI tokens. Everything is injected explicitly by token, so nothing depends on decorator metadata. */
export const CONFIG = Symbol("CONFIG");
export const DB = Symbol("DB");
export const RUNTIME = Symbol("RUNTIME");
