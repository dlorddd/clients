# Firefox Container Account Switching

## Overview

Automatically switch Bitwarden accounts when focusing tabs in different Firefox Multi-Account Containers.

**Target:** Firefox desktop only (not Chrome, Safari, Edge, or Firefox Android)

## User Experience

1. User opens Bitwarden settings → "Container Account Switching"
2. User maps containers to accounts (e.g., "Work" → work@company.com)
3. When user focuses a tab in a mapped container, Bitwarden switches to the associated account
4. If the target account is locked, user sees the unlock prompt in the popup

## Behavior Rules

| Scenario                                           | Behavior                           |
| -------------------------------------------------- | ---------------------------------- |
| Focus tab in mapped container                      | Switch to mapped account           |
| Focus tab in unmapped container                    | No switch                          |
| Focus tab in default container (`firefox-default`) | No switch                          |
| Focus tab in `about:*` or `moz-extension:*`        | No switch                          |
| Target account is locked                           | Switch anyway, show lock screen    |
| Target account same as current                     | No-op                              |
| Rapid tab switching                                | Debounce 250ms                     |
| Switch between windows                             | Check active tab in focused window |

## Architecture

### New Background Service

**File:** `apps/browser/src/background/container-account-switcher.background.ts`

```typescript
class ContainerAccountSwitcherBackground {
  private enabled: boolean = false;
  private mapping: Record<string, UserId> = {}; // cookieStoreId → UserId
  private debounceTimeout: number | null = null;
  private currentAccountId: UserId | null = null;

  constructor(
    private main: MainBackground,
    private accountService: AccountService,
    private storageService: StorageService,
  ) {}

  async init(): Promise<void> {
    // Skip on non-Firefox browsers
    if (!BrowserApi.isFirefox || BrowserApi.isFirefoxOnAndroid) {
      return;
    }

    // Load enabled state and mapping from storage
    await this.loadSettings();

    // Track current account
    this.accountService.activeAccount$.pipe(takeUntil(this.destroy$)).subscribe((account) => {
      this.currentAccountId = account?.id ?? null;
    });

    // Register listeners if enabled
    if (this.enabled) {
      this.registerListeners();
    }
  }

  private registerListeners(): void {
    browser.tabs.onActivated.addListener(this.handleTabActivated);
    browser.windows.onFocusChanged.addListener(this.handleWindowFocusChanged);
  }

  private removeListeners(): void {
    browser.tabs.onActivated.removeListener(this.handleTabActivated);
    browser.windows.onFocusChanged.removeListener(this.handleWindowFocusChanged);
  }

  private handleTabActivated = (activeInfo: browser.tabs._OnActivatedActiveInfo) => {
    this.scheduleContainerCheck(activeInfo.tabId);
  };

  private handleWindowFocusChanged = async (windowId: number) => {
    if (windowId === browser.windows.WINDOW_ID_NONE) return;
    const tabs = await browser.tabs.query({ active: true, windowId });
    if (tabs[0]?.id) {
      this.scheduleContainerCheck(tabs[0].id);
    }
  };

  private scheduleContainerCheck(tabId: number): void {
    if (this.debounceTimeout) {
      clearTimeout(this.debounceTimeout);
    }
    this.debounceTimeout = setTimeout(() => this.checkAndSwitch(tabId), 250);
  }

  private async checkAndSwitch(tabId: number): Promise<void> {
    const tab = await browser.tabs.get(tabId);

    // Ignore internal pages
    if (tab.url?.startsWith("about:") || tab.url?.startsWith("moz-extension:")) {
      return;
    }

    // Ignore default container
    if (!tab.cookieStoreId || tab.cookieStoreId === "firefox-default") {
      return;
    }

    const targetUserId = this.mapping[tab.cookieStoreId];
    if (!targetUserId) {
      return; // Unmapped container
    }

    if (targetUserId === this.currentAccountId) {
      return; // Already active
    }

    // Verify account still exists
    const accounts = await firstValueFrom(this.accountService.accounts$);
    if (!accounts[targetUserId]) {
      // Stale mapping, remove it
      delete this.mapping[tab.cookieStoreId];
      await this.saveMapping();
      return;
    }

    await this.main.switchAccount(targetUserId);
  }

  // Called from settings UI
  async setEnabled(enabled: boolean): Promise<void> {
    this.enabled = enabled;
    await this.storageService.save("containerSwitchingEnabled", enabled);

    if (enabled) {
      this.registerListeners();
    } else {
      this.removeListeners();
    }
  }

  // Called from settings UI
  async setMapping(cookieStoreId: string, userId: UserId | null): Promise<void> {
    if (userId) {
      this.mapping[cookieStoreId] = userId;
    } else {
      delete this.mapping[cookieStoreId];
    }
    await this.saveMapping();
  }

  async getMapping(): Promise<Record<string, UserId>> {
    return { ...this.mapping };
  }

  async isEnabled(): Promise<boolean> {
    return this.enabled;
  }

  private async loadSettings(): Promise<void> {
    this.enabled = (await this.storageService.get("containerSwitchingEnabled")) ?? false;
    this.mapping = (await this.storageService.get("containerAccountMapping")) ?? {};
  }

  private async saveMapping(): Promise<void> {
    await this.storageService.save("containerAccountMapping", this.mapping);
  }
}
```

### Integration in MainBackground

**File:** `apps/browser/src/background/main.background.ts`

```typescript
// Add property (~line 300 area with other background services)
containerAccountSwitcher: ContainerAccountSwitcherBackground;

// Instantiate (~line 1330 area after account service is ready)
this.containerAccountSwitcher = new ContainerAccountSwitcherBackground(
  this,
  this.accountService,
  this.storageService,
);

// Initialize (~line 1593 area in bootstrap)
await this.containerAccountSwitcher.init();
```

### Settings UI Component

**File:** `apps/browser/src/popup/settings/container-mapping.component.ts`

```typescript
@Component({
  selector: "app-container-mapping",
  templateUrl: "container-mapping.component.html",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ContainerMappingComponent implements OnInit {
  enabled = false;
  containers: ContextualIdentity[] = [];
  accounts: Account[] = [];
  mappings: { container: ContextualIdentity; account: Account | null }[] = [];

  constructor(
    private messagingService: MessagingService,
    private accountSwitcherService: AccountSwitcherService,
  ) {}

  async ngOnInit() {
    // Load containers from Firefox API
    this.containers = await browser.contextualIdentities.query({});

    // Load accounts from Bitwarden
    this.accounts = await firstValueFrom(this.accountSwitcherService.availableAccounts$);

    // Load current mappings and enabled state via messaging
    await this.loadSettings();
  }

  async onToggleEnabled(enabled: boolean) {
    this.enabled = enabled;
    // Send message to background to update
    this.messagingService.send("containerSwitching.setEnabled", { enabled });
  }

  async onMappingChanged(cookieStoreId: string, userId: string | null) {
    this.messagingService.send("containerSwitching.setMapping", { cookieStoreId, userId });
  }

  async onRemoveMapping(cookieStoreId: string) {
    this.messagingService.send("containerSwitching.setMapping", { cookieStoreId, userId: null });
  }
}
```

**File:** `apps/browser/src/popup/settings/container-mapping.component.html`

```html
<div class="tw-p-4">
  <div class="tw-flex tw-justify-between tw-items-center tw-mb-4">
    <h2 class="tw-text-lg tw-font-semibold">Container Account Switching</h2>
    <bit-toggle [(ngModel)]="enabled" (change)="onToggleEnabled($event)"></bit-toggle>
  </div>

  <p class="tw-text-sm tw-text-muted tw-mb-4">
    Automatically switch accounts when focusing tabs in Firefox containers.
  </p>

  <div *ngIf="enabled">
    <div *ngFor="let mapping of mappings" class="tw-flex tw-items-center tw-gap-2 tw-mb-2">
      <span class="tw-flex-1">{{ mapping.container.name }}</span>
      <span>→</span>
      <select
        class="tw-flex-1"
        [value]="mapping.account?.id"
        (change)="onMappingChanged(mapping.container.cookieStoreId, $event.target.value)"
      >
        <option value="">Not mapped</option>
        <option *ngFor="let account of accounts" [value]="account.id">{{ account.email }}</option>
      </select>
      <button bitIconButton (click)="onRemoveMapping(mapping.container.cookieStoreId)">
        <i class="bwi bwi-close"></i>
      </button>
    </div>

    <button bitButton *ngIf="unmappedContainers.length > 0" (click)="showAddDialog()">
      + Add Container Mapping
    </button>
  </div>
</div>
```

### Manifest Changes

**File:** `apps/browser/src/manifest.json` (or Firefox-specific manifest overlay)

Add to permissions array:

```json
{
  "permissions": ["contextualIdentities", "cookies"]
}
```

## Storage Schema

**Key:** `containerSwitchingEnabled`
**Type:** `boolean`
**Default:** `false`

**Key:** `containerAccountMapping`
**Type:** `Record<string, UserId>` (cookieStoreId → UserId)
**Default:** `{}`

Example:

```json
{
  "firefox-container-1": "abc-123-user-id",
  "firefox-container-2": "def-456-user-id"
}
```

## Message Protocol

Messages between popup and background:

| Message                               | Payload                                                 | Description              |
| ------------------------------------- | ------------------------------------------------------- | ------------------------ |
| `containerSwitching.setEnabled`       | `{ enabled: boolean }`                                  | Enable/disable feature   |
| `containerSwitching.setMapping`       | `{ cookieStoreId: string, userId: string \| null }`     | Set or remove mapping    |
| `containerSwitching.getSettings`      | none                                                    | Request current settings |
| `containerSwitching.settingsResponse` | `{ enabled: boolean, mapping: Record<string, UserId> }` | Settings response        |

## Error Handling

| Error Case                             | Handling                                              |
| -------------------------------------- | ----------------------------------------------------- |
| Account no longer exists               | Remove stale mapping, skip switch                     |
| Container deleted                      | Stale mapping ignored (never matches), filtered in UI |
| `contextualIdentities` API unavailable | Feature disabled, settings hidden                     |
| Switch fails                           | Log error, no user notification                       |

## Files Summary

### New Files

| File                                                                   | Purpose                     |
| ---------------------------------------------------------------------- | --------------------------- |
| `apps/browser/src/background/container-account-switcher.background.ts` | Background listener service |
| `apps/browser/src/popup/settings/container-mapping.component.ts`       | Settings UI component       |
| `apps/browser/src/popup/settings/container-mapping.component.html`     | Settings UI template        |

### Modified Files

| File                                                      | Change                                                  |
| --------------------------------------------------------- | ------------------------------------------------------- |
| `apps/browser/src/manifest.json`                          | Add `contextualIdentities`, `cookies` permissions       |
| `apps/browser/src/manifest.v3.json`                       | Same permission additions                               |
| `apps/browser/src/background/main.background.ts`          | Instantiate and init ContainerAccountSwitcherBackground |
| `apps/browser/src/background/runtime.background.ts`       | Handle containerSwitching.\* messages                   |
| `apps/browser/src/popup/settings/settings.component.html` | Add link to container mapping section                   |
| `apps/browser/src/popup/settings/settings.module.ts`      | Register ContainerMappingComponent                      |

## Testing

### Manual Testing

1. Create 2+ Firefox containers
2. Log into 2+ Bitwarden accounts
3. Map containers to accounts in settings
4. Open tabs in different containers
5. Verify account switches when focusing tabs
6. Verify debounce works (rapid Ctrl+Tab)
7. Verify locked account shows lock screen
8. Verify unmapped/default containers don't trigger switch

### Unit Tests

- `ContainerAccountSwitcherBackground.checkAndSwitch()` - Mock tab, verify switch called
- `ContainerAccountSwitcherBackground.scheduleContainerCheck()` - Verify debounce
- Mapping persistence - Save/load from storage
- Stale account cleanup - Remove mapping when account deleted

## Future Considerations

Not in scope for initial implementation:

- Per-window account state (significant architectural change)
- Auto-detect container by domain credentials
- Sync container mappings across devices
- Firefox Android support
