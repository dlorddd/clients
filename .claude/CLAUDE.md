# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Common Commands

### Install Dependencies

```bash
npm ci
```

### Linting

```bash
npm run lint           # Run ESLint and Prettier check
npm run lint:fix       # Fix ESLint issues
npm run prettier       # Format code with Prettier
```

### Testing

```bash
# Run all tests
npm test

# Run tests for a specific app/lib
cd apps/web && npm test
cd apps/browser && npm test
cd apps/desktop && npm test
cd apps/cli && npm test
cd libs/common && npm test

# Run a single test file
npx jest path/to/file.spec.ts

# Watch mode
npm run test:watch
```

### Build Commands

**Web Vault:**

```bash
cd apps/web
npm run build:bit:dev:watch   # Development with watch (Bitwarden-licensed)
npm run build:oss:watch       # OSS development with watch
```

**Browser Extension:**

```bash
cd apps/browser
npm run build:watch:chrome    # Chrome development with watch
npm run build:watch:firefox   # Firefox development with watch
npm run build:bit:watch:chrome  # Bitwarden-licensed Chrome
```

**Desktop:**

```bash
cd apps/desktop
npm run build:dev             # Build all (main, renderer, preload)
npm run electron              # Run the built app
```

**CLI:**

```bash
cd apps/cli
npm run build:oss:watch       # OSS development with watch
node ./build/bw.js            # Run the built CLI
```

**Storybook (Component Library):**

```bash
npm run storybook             # Run Storybook dev server
```

## Project Context Files

Read these files before making changes:

1. `README.md`
2. `CONTRIBUTING.md`
3. `.github/PULL_REQUEST_TEMPLATE.md`

## Critical Rules

- **NEVER** use code regions: If complexity suggests regions, refactor for better readability
- **CRITICAL**: New encryption logic should not be added to this repo
- **NEVER** send unencrypted vault data to API services
- **NEVER** commit secrets, credentials, or sensitive information
- **CRITICAL**: Tailwind CSS classes MUST use the `tw-` prefix (e.g., `tw-flex`, `tw-p-4`). Missing prefix breaks styling completely.
- **NEVER** log decrypted data, encryption keys, or PII. No vault data in error messages or console logs.
- **ALWAYS** respect configuration files at the root and within each app/library

## Mono-Repo Architecture

This monorepo uses **Nx** for build orchestration and dependency management.

### Directory Structure

- `apps/` – Client applications (browser, cli, desktop, web)
- `libs/` – Shared libraries organized by team/domain
- `bitwarden_license/` – Bitwarden-licensed (non-OSS) code

### Key Libraries

- `@bitwarden/common` – Core shared code (models, services, enums)
- `@bitwarden/angular` – Angular-specific utilities and base components
- `@bitwarden/components` – UI component library (uses Storybook)
- `@bitwarden/auth` – Authentication logic
- `@bitwarden/vault` – Vault management logic
- `@bitwarden/platform` – Platform abstractions
- `@bitwarden/key-management` – Key management (NOT encryption implementation)

### Import Boundaries

Strict dependency rules are enforced via ESLint:

- `libs/` cannot import from `apps/`
- `@bitwarden/common` cannot import from Angular, Node, or domain-specific libs
- `@bitwarden/shared` has no dependencies on other `@bitwarden/*` packages
- Each lib has specific allowed dependencies (see `eslint.config.mjs`)

## Angular Architecture Patterns

### Observable Data Services (ADR-0003)

Services expose RxJS Observable streams for state management. Components subscribe using `async` pipe:

```typescript
// Service
private _folders = new BehaviorSubject<Folder[]>([]);
readonly folders$ = this._folders.asObservable();

// Component
folders$ = this.folderService.folders$;
// Template: <div *ngFor="let folder of folders$ | async">
```

For explicit subscriptions, MUST use `takeUntilDestroyed()`:

```typescript
constructor() {
  this.observable$.pipe(takeUntilDestroyed()).subscribe(...);
}
```

### Angular Signals (ADR-0027)

Use Signals **only** in Angular components and presentational services. Use RxJS for services used across Angular and non-Angular clients, complex reactive workflows, and interop with existing Observable-based code.

### NO TypeScript Enums (ADR-0025)

Use const objects with type aliases instead. Legacy enums exist but don't add new ones:

```typescript
// ✅ DO
export const CipherType = Object.freeze({
  Login: 1,
  SecureNote: 2,
} as const);
export type CipherType = (typeof CipherType)[keyof typeof CipherType];

// ❌ DON'T
enum CipherType {
  Login = 1,
  SecureNote = 2,
}
```

## App-Specific Rules

### Browser Extension (`apps/browser`)

- **NEVER** use `chrome.*` or `browser.*` APIs directly in business logic. Use `BrowserApi` abstraction: `apps/browser/src/platform/browser/browser-api.ts`
- **ALWAYS** use `BrowserApi.addListener()` for event listeners in popup context (Safari memory leak prevention)
- Uses Manifest V3 with service workers (no persistent background page)
- Safari has tab query bugs - use `BrowserApi.tabsQueryFirstCurrentWindowForSafari()`

### Desktop (`apps/desktop`)

- **CRITICAL**: Separate main process vs renderer process contexts
  - Main process: Node.js + Electron APIs (`apps/desktop/src/main/`)
  - Renderer process: Browser-like environment (Angular app)
- **NEVER** import Node.js modules in renderer or Angular modules in main process
- Use IPC and preload scripts for cross-process communication

### Web Vault (`apps/web`)

- **NEVER** access browser extension APIs (no `chrome.*`/`browser.*`)
- Supports multi-tenant organizations with complex permissions
- All sensitive operations must work without relying on localStorage/sessionStorage

### CLI (`apps/cli`)

- **ALWAYS** output structured JSON when `BW_RESPONSE === "true"`. Use Response objects from `apps/cli/src/models/response/`
- **NEVER** use `console.log()` for output. Use `CliUtils.writeLn()` to respect `BW_QUIET` and `BW_RESPONSE`
- **ALWAYS** respect `BW_CLEANEXIT` environment variable for scripting environments

## References

- [Web Clients Architecture](https://contributing.bitwarden.com/architecture/clients)
- [Architectural Decision Records (ADRs)](https://contributing.bitwarden.com/architecture/adr/)
- [Contributing Guide](https://contributing.bitwarden.com/)
- [Web Clients Setup Guide](https://contributing.bitwarden.com/getting-started/clients/)
- [Code Style](https://contributing.bitwarden.com/contributing/code-style/)
- [Security Whitepaper](https://bitwarden.com/help/bitwarden-security-white-paper/)
- [Security Definitions](https://contributing.bitwarden.com/architecture/security/definitions)
