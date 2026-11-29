/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SERVICE_ORIGIN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
