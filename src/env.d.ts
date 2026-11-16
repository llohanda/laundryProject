/// <reference types="vite/client" />

/** package.json version, injected by Vite `define`. */
declare const __APP_VERSION__: string;

/** Supabase upload (GDD 16.2); either one missing disables uploading. */
interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
}
