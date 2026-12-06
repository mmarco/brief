/**
 * Main's compile-time OAuth clients (src/main/builtInConfig.ts): an object only
 * in a `npm run package:mac` build (BRIEF_PACKAGE_OAUTH=1), else null.
 */
declare const __BRIEF_BUILT_IN_OAUTH__: import('./builtInConfig').BuiltInOAuth | null;
