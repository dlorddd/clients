# Firefox Container Account Switching - Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Automatically switch Bitwarden accounts when focusing tabs in Firefox Multi-Account Containers.

**Architecture:** A background service listens to tab/window focus events, checks the container ID, looks up the mapped account, and triggers Bitwarden's existing account switching. Settings UI allows users to configure container-to-account mappings.

**Tech Stack:** TypeScript, Angular (standalone components), RxJS, Firefox WebExtensions API (contextualIdentities, tabs, windows)

---

## Task 1: Add Firefox Permissions to Manifest

**Files:**

- Modify: `apps/browser/src/manifest.json`

**Step 1: Add contextualIdentities and cookies permissions for Firefox**

In `apps/browser/src/manifest.json`, add Firefox-specific permissions. The manifest uses `__firefox__` prefix for Firefox-only properties.

Add after line 79 (`"__firefox__optional_permissions": ["nativeMessaging"],`):

```json
"__firefox__permissions": [
  "<all_urls>",
  "*://*/*",
  "alarms",
  "clipboardRead",
  "clipboardWrite",
  "contextMenus",
  "contextualIdentities",
  "cookies",
  "idle",
  "storage",
  "tabs",
  "unlimitedStorage",
  "webNavigation",
  "webRequest",
  "webRequestBlocking",
  "notifications"
],
```

**Step 2: Verify the change**

Run: `cat apps/browser/src/manifest.json | grep -A 20 "__firefox__permissions"`

Expected: See the new permissions array with `contextualIdentities` and `cookies`.

**Step 3: Commit**

```bash
git add apps/browser/src/manifest.json
git commit -m "feat(browser): add Firefox contextualIdentities permission for container switching"
```

---

## Task 2: Create Container Account Switcher Background Service (Core Logic)

**Files:**

- Create: `apps/browser/src/background/container-account-switcher.background.ts`
- Test: `apps/browser/src/background/container-account-switcher.background.spec.ts`

**Step 1: Create the test file with initial tests**

Create `apps/browser/src/background/container-account-switcher.background.spec.ts`:

```typescript
import { mock, MockProxy } from "jest-mock-extended";
import { BehaviorSubject } from "rxjs";

import { AccountInfo, AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { UserId } from "@bitwarden/common/types/guid";

import { BrowserApi } from "../platform/browser/browser-api";

import { ContainerAccountSwitcherBackground } from "./container-account-switcher.background";
import MainBackground from "./main.background";

describe("ContainerAccountSwitcherBackground", () => {
  let mainBackground: MockProxy<MainBackground>;
  let accountService: MockProxy<AccountService>;
  let sut: ContainerAccountSwitcherBackground;

  const mockUserId1 = "user-1" as UserId;
  const mockUserId2 = "user-2" as UserId;

  beforeEach(() => {
    mainBackground = mock<MainBackground>();
    accountService = mock<AccountService>();

    // Mock activeAccount$
    const activeAccountSubject = new BehaviorSubject<{ id: UserId; email: string } | null>({
      id: mockUserId1,
      email: "user1@test.com",
    });
    accountService.activeAccount$ = activeAccountSubject.asObservable();

    // Mock accounts$
    const accountsSubject = new BehaviorSubject<Record<UserId, AccountInfo>>({
      [mockUserId1]: { email: "user1@test.com", emailVerified: true, name: "User 1" },
      [mockUserId2]: { email: "user2@test.com", emailVerified: true, name: "User 2" },
    });
    accountService.accounts$ = accountsSubject.asObservable();

    sut = new ContainerAccountSwitcherBackground(mainBackground, accountService);
  });

  describe("shouldSkipForBrowser", () => {
    it("should return true for non-Firefox browsers", () => {
      jest.spyOn(BrowserApi, "isFirefoxOnAndroid", "get").mockReturnValue(false);
      jest.spyOn(BrowserApi, "isFirefox", "get").mockReturnValue(false);

      expect(sut.shouldSkipForBrowser()).toBe(true);
    });

    it("should return true for Firefox Android", () => {
      jest.spyOn(BrowserApi, "isFirefoxOnAndroid", "get").mockReturnValue(true);
      jest.spyOn(BrowserApi, "isFirefox", "get").mockReturnValue(true);

      expect(sut.shouldSkipForBrowser()).toBe(true);
    });

    it("should return false for Firefox desktop", () => {
      jest.spyOn(BrowserApi, "isFirefoxOnAndroid", "get").mockReturnValue(false);
      jest.spyOn(BrowserApi, "isFirefox", "get").mockReturnValue(true);

      expect(sut.shouldSkipForBrowser()).toBe(false);
    });
  });

  describe("shouldSwitchForTab", () => {
    it("should return null for tabs with about: URLs", async () => {
      const tab = { url: "about:blank", cookieStoreId: "firefox-container-1" } as chrome.tabs.Tab;

      const result = await sut.shouldSwitchForTab(tab, { "firefox-container-1": mockUserId1 });

      expect(result).toBeNull();
    });

    it("should return null for tabs with moz-extension: URLs", async () => {
      const tab = {
        url: "moz-extension://abc/popup.html",
        cookieStoreId: "firefox-container-1",
      } as chrome.tabs.Tab;

      const result = await sut.shouldSwitchForTab(tab, { "firefox-container-1": mockUserId1 });

      expect(result).toBeNull();
    });

    it("should return null for default container", async () => {
      const tab = {
        url: "https://example.com",
        cookieStoreId: "firefox-default",
      } as chrome.tabs.Tab;

      const result = await sut.shouldSwitchForTab(tab, { "firefox-container-1": mockUserId1 });

      expect(result).toBeNull();
    });

    it("should return null for unmapped container", async () => {
      const tab = {
        url: "https://example.com",
        cookieStoreId: "firefox-container-99",
      } as chrome.tabs.Tab;

      const result = await sut.shouldSwitchForTab(tab, { "firefox-container-1": mockUserId1 });

      expect(result).toBeNull();
    });

    it("should return userId for mapped container", async () => {
      const tab = {
        url: "https://example.com",
        cookieStoreId: "firefox-container-1",
      } as chrome.tabs.Tab;

      const result = await sut.shouldSwitchForTab(tab, { "firefox-container-1": mockUserId1 });

      expect(result).toBe(mockUserId1);
    });
  });
});
```

**Step 2: Run test to verify it fails**

Run: `cd apps/browser && npm test -- --testPathPattern="container-account-switcher" --no-coverage`

Expected: FAIL - module not found.

**Step 3: Create the background service**

Create `apps/browser/src/background/container-account-switcher.background.ts`:

```typescript
import { firstValueFrom, Subject, takeUntil } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { UserId } from "@bitwarden/common/types/guid";

import { BrowserApi } from "../platform/browser/browser-api";

import MainBackground from "./main.background";

export class ContainerAccountSwitcherBackground {
  private enabled = false;
  private mapping: Record<string, UserId> = {};
  private debounceTimeout: ReturnType<typeof setTimeout> | null = null;
  private currentAccountId: UserId | null = null;
  private destroy$ = new Subject<void>();

  private readonly DEBOUNCE_MS = 250;
  private readonly STORAGE_KEY_ENABLED = "containerSwitchingEnabled";
  private readonly STORAGE_KEY_MAPPING = "containerAccountMapping";

  constructor(
    private main: MainBackground,
    private accountService: AccountService,
  ) {}

  /**
   * Check if this feature should be skipped for the current browser.
   * Only enabled on Firefox desktop.
   */
  shouldSkipForBrowser(): boolean {
    return BrowserApi.isFirefoxOnAndroid || !BrowserApi.isFirefox;
  }

  async init(): Promise<void> {
    if (this.shouldSkipForBrowser()) {
      return;
    }

    await this.loadSettings();

    this.accountService.activeAccount$.pipe(takeUntil(this.destroy$)).subscribe((account) => {
      this.currentAccountId = account?.id ?? null;
    });

    if (this.enabled) {
      this.registerListeners();
    }
  }

  /**
   * Determine if we should switch accounts for a given tab.
   * Returns the target UserId or null if no switch needed.
   */
  async shouldSwitchForTab(
    tab: chrome.tabs.Tab,
    mapping: Record<string, UserId>,
  ): Promise<UserId | null> {
    // Ignore internal pages
    if (tab.url?.startsWith("about:") || tab.url?.startsWith("moz-extension:")) {
      return null;
    }

    // Ignore default container or missing cookieStoreId
    if (!tab.cookieStoreId || tab.cookieStoreId === "firefox-default") {
      return null;
    }

    const targetUserId = mapping[tab.cookieStoreId];
    if (!targetUserId) {
      return null;
    }

    return targetUserId;
  }

  private registerListeners(): void {
    chrome.tabs.onActivated.addListener(this.handleTabActivated);
    chrome.windows.onFocusChanged.addListener(this.handleWindowFocusChanged);
  }

  private removeListeners(): void {
    chrome.tabs.onActivated.removeListener(this.handleTabActivated);
    chrome.windows.onFocusChanged.removeListener(this.handleWindowFocusChanged);
  }

  private handleTabActivated = (activeInfo: chrome.tabs.TabActiveInfo): void => {
    this.scheduleContainerCheck(activeInfo.tabId);
  };

  private handleWindowFocusChanged = async (windowId: number): Promise<void> => {
    if (windowId === chrome.windows.WINDOW_ID_NONE) {
      return;
    }
    const tabs = await chrome.tabs.query({ active: true, windowId });
    if (tabs[0]?.id) {
      this.scheduleContainerCheck(tabs[0].id);
    }
  };

  private scheduleContainerCheck(tabId: number): void {
    if (this.debounceTimeout) {
      clearTimeout(this.debounceTimeout);
    }
    this.debounceTimeout = setTimeout(() => {
      void this.checkAndSwitch(tabId);
    }, this.DEBOUNCE_MS);
  }

  private async checkAndSwitch(tabId: number): Promise<void> {
    try {
      const tab = await chrome.tabs.get(tabId);
      const targetUserId = await this.shouldSwitchForTab(tab, this.mapping);

      if (!targetUserId) {
        return;
      }

      if (targetUserId === this.currentAccountId) {
        return;
      }

      // Verify account still exists
      const accounts = await firstValueFrom(this.accountService.accounts$);
      if (!accounts[targetUserId]) {
        // Stale mapping, remove it
        delete this.mapping[tab.cookieStoreId!];
        await this.saveMapping();
        return;
      }

      await this.main.switchAccount(targetUserId);
    } catch (error) {
      // Tab may have been closed, ignore errors silently
    }
  }

  async setEnabled(enabled: boolean): Promise<void> {
    this.enabled = enabled;
    await chrome.storage.local.set({ [this.STORAGE_KEY_ENABLED]: enabled });

    if (enabled) {
      this.registerListeners();
    } else {
      this.removeListeners();
    }
  }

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
    const result = await chrome.storage.local.get([
      this.STORAGE_KEY_ENABLED,
      this.STORAGE_KEY_MAPPING,
    ]);
    this.enabled = result[this.STORAGE_KEY_ENABLED] ?? false;
    this.mapping = result[this.STORAGE_KEY_MAPPING] ?? {};
  }

  private async saveMapping(): Promise<void> {
    await chrome.storage.local.set({ [this.STORAGE_KEY_MAPPING]: this.mapping });
  }

  destroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    this.removeListeners();
    if (this.debounceTimeout) {
      clearTimeout(this.debounceTimeout);
    }
  }
}
```

**Step 4: Run tests to verify they pass**

Run: `cd apps/browser && npm test -- --testPathPattern="container-account-switcher" --no-coverage`

Expected: All tests PASS.

**Step 5: Commit**

```bash
git add apps/browser/src/background/container-account-switcher.background.ts apps/browser/src/background/container-account-switcher.background.spec.ts
git commit -m "feat(browser): add ContainerAccountSwitcherBackground service"
```

---

## Task 3: Integrate Background Service into MainBackground

**Files:**

- Modify: `apps/browser/src/background/main.background.ts`

**Step 1: Add import for ContainerAccountSwitcherBackground**

At the top of `apps/browser/src/background/main.background.ts`, add the import (around line 100 with other local imports):

```typescript
import { ContainerAccountSwitcherBackground } from "./container-account-switcher.background";
```

**Step 2: Add property declaration**

Find the class properties section (around line 300) and add:

```typescript
containerAccountSwitcher: ContainerAccountSwitcherBackground;
```

**Step 3: Instantiate the service**

Find where `runtimeBackground` is instantiated (around line 1330) and add after it:

```typescript
this.containerAccountSwitcher = new ContainerAccountSwitcherBackground(this, this.accountService);
```

**Step 4: Initialize in bootstrap**

Find the `bootstrap()` method where `runtimeBackground.init()` is called (around line 1593) and add after it:

```typescript
await this.containerAccountSwitcher.init();
```

**Step 5: Build and verify no TypeScript errors**

Run: `cd apps/browser && npm run build:firefox`

Expected: Build completes without errors.

**Step 6: Commit**

```bash
git add apps/browser/src/background/main.background.ts
git commit -m "feat(browser): integrate ContainerAccountSwitcherBackground into MainBackground"
```

---

## Task 4: Add Message Handlers in RuntimeBackground

**Files:**

- Modify: `apps/browser/src/background/runtime.background.ts`

**Step 1: Add message handlers for container switching settings**

Find the `processMessage` method's switch statement (around line 250-370) and add new cases before the closing of the switch:

```typescript
case "containerSwitching.getSettings": {
  const mapping = await this.main.containerAccountSwitcher.getMapping();
  const enabled = await this.main.containerAccountSwitcher.isEnabled();
  return { enabled, mapping };
}
case "containerSwitching.setEnabled": {
  await this.main.containerAccountSwitcher.setEnabled(msg.enabled);
  break;
}
case "containerSwitching.setMapping": {
  await this.main.containerAccountSwitcher.setMapping(msg.cookieStoreId, msg.userId);
  break;
}
```

**Step 2: Add to messagesWithResponse array**

Find the `messagesWithResponse` array (around line 76-83) and add:

```typescript
"containerSwitching.getSettings",
```

**Step 3: Build and verify no TypeScript errors**

Run: `cd apps/browser && npm run build:firefox`

Expected: Build completes without errors.

**Step 4: Commit**

```bash
git add apps/browser/src/background/runtime.background.ts
git commit -m "feat(browser): add message handlers for container switching settings"
```

---

## Task 5: Create Container Mapping Settings Component

**Files:**

- Create: `apps/browser/src/tools/popup/settings/container-mapping.component.ts`
- Create: `apps/browser/src/tools/popup/settings/container-mapping.component.html`

**Step 1: Create the component TypeScript file**

Create `apps/browser/src/tools/popup/settings/container-mapping.component.ts`:

```typescript
import { CommonModule } from "@angular/common";
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnInit } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { RouterModule } from "@angular/router";
import { firstValueFrom } from "rxjs";

import { JslibModule } from "@bitwarden/angular/jslib.module";
import { UserId } from "@bitwarden/common/types/guid";
import {
  ButtonModule,
  FormFieldModule,
  IconButtonModule,
  ItemModule,
  SelectModule,
  ToggleGroupModule,
  TypographyModule,
} from "@bitwarden/components";

import { AccountSwitcherService } from "../../../auth/popup/account-switching/services/account-switcher.service";
import { BrowserApi } from "../../../platform/browser/browser-api";
import { PopOutComponent } from "../../../platform/popup/components/pop-out.component";
import { PopupHeaderComponent } from "../../../platform/popup/layout/popup-header.component";
import { PopupPageComponent } from "../../../platform/popup/layout/popup-page.component";

interface ContainerInfo {
  cookieStoreId: string;
  name: string;
  color: string;
  icon: string;
}

interface AccountInfo {
  id: UserId;
  email: string;
}

interface ContainerMapping {
  container: ContainerInfo;
  accountId: UserId | null;
}

@Component({
  selector: "app-container-mapping",
  templateUrl: "container-mapping.component.html",
  imports: [
    CommonModule,
    FormsModule,
    RouterModule,
    JslibModule,
    PopupPageComponent,
    PopupHeaderComponent,
    PopOutComponent,
    ItemModule,
    ButtonModule,
    IconButtonModule,
    FormFieldModule,
    SelectModule,
    ToggleGroupModule,
    TypographyModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ContainerMappingComponent implements OnInit {
  enabled = false;
  containers: ContainerInfo[] = [];
  accounts: AccountInfo[] = [];
  mappings: ContainerMapping[] = [];
  isFirefox = false;
  loading = true;

  constructor(
    private accountSwitcherService: AccountSwitcherService,
    private cdr: ChangeDetectorRef,
  ) {}

  async ngOnInit(): Promise<void> {
    this.isFirefox = BrowserApi.isFirefox && !BrowserApi.isFirefoxOnAndroid;

    if (!this.isFirefox) {
      this.loading = false;
      this.cdr.markForCheck();
      return;
    }

    try {
      // Load containers from Firefox API
      if (typeof browser !== "undefined" && browser.contextualIdentities) {
        const identities = await browser.contextualIdentities.query({});
        this.containers = identities.map((identity) => ({
          cookieStoreId: identity.cookieStoreId,
          name: identity.name,
          color: identity.color,
          icon: identity.icon,
        }));
      }

      // Load accounts from Bitwarden
      const availableAccounts = await firstValueFrom(
        this.accountSwitcherService.availableAccounts$,
      );
      this.accounts = availableAccounts.map((account) => ({
        id: account.id as UserId,
        email: account.email,
      }));

      // Load current settings from background
      await this.loadSettings();
    } catch (error) {
      console.error("Failed to load container mapping settings:", error);
    }

    this.loading = false;
    this.cdr.markForCheck();
  }

  async loadSettings(): Promise<void> {
    const response = await chrome.runtime.sendMessage({
      command: "containerSwitching.getSettings",
    });

    if (response) {
      this.enabled = response.enabled ?? false;
      const savedMapping: Record<string, UserId> = response.mapping ?? {};

      // Build mappings array
      this.mappings = this.containers.map((container) => ({
        container,
        accountId: savedMapping[container.cookieStoreId] ?? null,
      }));
    }
  }

  async onToggleEnabled(): Promise<void> {
    this.enabled = !this.enabled;
    await chrome.runtime.sendMessage({
      command: "containerSwitching.setEnabled",
      enabled: this.enabled,
    });
    this.cdr.markForCheck();
  }

  async onMappingChanged(cookieStoreId: string, event: Event): Promise<void> {
    const select = event.target as HTMLSelectElement;
    const userId = select.value || null;

    await chrome.runtime.sendMessage({
      command: "containerSwitching.setMapping",
      cookieStoreId,
      userId,
    });

    // Update local state
    const mapping = this.mappings.find((m) => m.container.cookieStoreId === cookieStoreId);
    if (mapping) {
      mapping.accountId = userId as UserId | null;
    }
    this.cdr.markForCheck();
  }

  getAccountEmail(accountId: UserId | null): string {
    if (!accountId) {
      return "";
    }
    const account = this.accounts.find((a) => a.id === accountId);
    return account?.email ?? "";
  }
}
```

**Step 2: Create the component HTML template**

Create `apps/browser/src/tools/popup/settings/container-mapping.component.html`:

```html
<popup-page>
  <popup-header slot="header" pageTitle="{{ 'containerAccountSwitching' | i18n }}" showBackButton>
    <ng-container slot="end">
      <app-pop-out></app-pop-out>
    </ng-container>
  </popup-header>

  <ng-container *ngIf="!isFirefox">
    <div class="tw-p-4">
      <p class="tw-text-muted">{{ 'containerSwitchingFirefoxOnly' | i18n }}</p>
    </div>
  </ng-container>

  <ng-container *ngIf="isFirefox && !loading">
    <div class="tw-p-4">
      <div class="tw-flex tw-justify-between tw-items-center tw-mb-4">
        <span class="tw-font-semibold">{{ 'enableContainerSwitching' | i18n }}</span>
        <button
          type="button"
          bitIconButton="bwi-check"
          [ngClass]="enabled ? 'tw-text-primary-600' : 'tw-text-muted'"
          (click)="onToggleEnabled()"
          [attr.aria-pressed]="enabled"
        ></button>
      </div>

      <p class="tw-text-sm tw-text-muted tw-mb-4">{{ 'containerSwitchingDescription' | i18n }}</p>

      <ng-container *ngIf="enabled">
        <h3 class="tw-font-semibold tw-mb-2">{{ 'containerMappings' | i18n }}</h3>

        <div *ngIf="containers.length === 0" class="tw-text-muted tw-text-sm">
          {{ 'noContainersFound' | i18n }}
        </div>

        <bit-item-group *ngIf="containers.length > 0">
          <bit-item *ngFor="let mapping of mappings">
            <div bit-item-content class="tw-flex tw-items-center tw-gap-2 tw-w-full">
              <span class="tw-flex-1 tw-truncate">{{ mapping.container.name }}</span>
              <span class="tw-text-muted">→</span>
              <select
                class="tw-flex-1 tw-bg-background tw-border tw-border-secondary-500 tw-rounded tw-px-2 tw-py-1 tw-text-sm"
                [value]="mapping.accountId || ''"
                (change)="onMappingChanged(mapping.container.cookieStoreId, $event)"
              >
                <option value="">{{ 'notMapped' | i18n }}</option>
                <option *ngFor="let account of accounts" [value]="account.id">
                  {{ account.email }}
                </option>
              </select>
            </div>
          </bit-item>
        </bit-item-group>
      </ng-container>
    </div>
  </ng-container>

  <ng-container *ngIf="isFirefox && loading">
    <div class="tw-p-4 tw-text-center">
      <i class="bwi bwi-spinner bwi-spin"></i>
    </div>
  </ng-container>
</popup-page>
```

**Step 3: Build to check for TypeScript errors**

Run: `cd apps/browser && npm run build:firefox`

Expected: Build may fail due to missing i18n keys - that's expected, we'll add those next.

**Step 4: Commit**

```bash
git add apps/browser/src/tools/popup/settings/container-mapping.component.ts apps/browser/src/tools/popup/settings/container-mapping.component.html
git commit -m "feat(browser): add ContainerMappingComponent for settings UI"
```

---

## Task 6: Add Localization Strings

**Files:**

- Modify: `apps/browser/src/_locales/en/messages.json`

**Step 1: Add the i18n strings**

Find the messages.json file and add the following entries (in alphabetical order within the file, or at the end):

```json
"containerAccountSwitching": {
  "message": "Container Account Switching"
},
"containerMappings": {
  "message": "Container Mappings"
},
"containerSwitchingDescription": {
  "message": "Automatically switch Bitwarden accounts when focusing tabs in Firefox containers."
},
"containerSwitchingFirefoxOnly": {
  "message": "This feature is only available in Firefox desktop."
},
"enableContainerSwitching": {
  "message": "Enable Container Switching"
},
"noContainersFound": {
  "message": "No Firefox containers found. Create containers in Firefox settings."
},
"notMapped": {
  "message": "Not mapped"
},
```

**Step 2: Verify JSON is valid**

Run: `node -e "require('./apps/browser/src/_locales/en/messages.json')"`

Expected: No errors.

**Step 3: Commit**

```bash
git add apps/browser/src/_locales/en/messages.json
git commit -m "feat(browser): add i18n strings for container account switching"
```

---

## Task 7: Add Route and Navigation Link

**Files:**

- Modify: `apps/browser/src/popup/app-routing.module.ts`
- Modify: `apps/browser/src/tools/popup/settings/settings-v2.component.html`
- Modify: `apps/browser/src/tools/popup/settings/settings-v2.component.ts`

**Step 1: Add import and route in app-routing.module.ts**

Add import at the top (around line 78):

```typescript
import { ContainerMappingComponent } from "../tools/popup/settings/container-mapping.component";
```

Add route in the routes array (around line 337, after the "appearance" route):

```typescript
{
  path: "container-switching",
  component: ContainerMappingComponent,
  canActivate: [authGuard],
  data: { elevation: 1 } satisfies RouteDataProperties,
},
```

**Step 2: Add isFirefox property to SettingsV2Component**

In `apps/browser/src/tools/popup/settings/settings-v2.component.ts`, add import:

```typescript
import { BrowserApi } from "../../../platform/browser/browser-api";
```

Add property in the class:

```typescript
protected isFirefoxDesktop = BrowserApi.isFirefox && !BrowserApi.isFirefoxOnAndroid;
```

**Step 3: Add navigation link in settings-v2.component.html**

Add after the "appearance" bit-item (around line 84), inside the bit-item-group:

```html
@if (isFirefoxDesktop) {
<bit-item>
  <a bit-item-content routerLink="/container-switching">
    <i slot="start" class="bwi bwi-collection" aria-hidden="true"></i>
    {{ "containerAccountSwitching" | i18n }}
    <i slot="end" class="bwi bwi-angle-right" aria-hidden="true"></i>
  </a>
</bit-item>
}
```

**Step 4: Build and verify**

Run: `cd apps/browser && npm run build:firefox`

Expected: Build completes without errors.

**Step 5: Commit**

```bash
git add apps/browser/src/popup/app-routing.module.ts apps/browser/src/tools/popup/settings/settings-v2.component.ts apps/browser/src/tools/popup/settings/settings-v2.component.html
git commit -m "feat(browser): add container switching settings route and navigation"
```

---

## Task 8: Manual Testing

**Step 1: Build for Firefox**

Run: `cd apps/browser && npm run build:firefox`

**Step 2: Load in Firefox**

1. Open Firefox
2. Go to `about:debugging#/runtime/this-firefox`
3. Click "Load Temporary Add-on..."
4. Select `apps/browser/build/manifest.json`

**Step 3: Create test containers**

1. In Firefox, right-click on the tab bar
2. Create 2+ containers (e.g., "Work", "Personal")

**Step 4: Log into multiple Bitwarden accounts**

1. Open Bitwarden popup
2. Log into first account
3. Use account switcher to add and log into second account

**Step 5: Configure container mappings**

1. Open Bitwarden popup → Settings
2. Click "Container Account Switching"
3. Enable the feature
4. Map "Work" container to one account
5. Map "Personal" container to another account

**Step 6: Test automatic switching**

1. Open a new tab in "Work" container
2. Verify Bitwarden switches to the work account
3. Open a new tab in "Personal" container
4. Verify Bitwarden switches to the personal account
5. Test switching between windows

**Step 7: Test edge cases**

1. Focus a tab in unmapped container - should not switch
2. Focus a tab in default (no container) - should not switch
3. Rapidly switch tabs (Ctrl+Tab) - should debounce
4. Focus tab mapped to current account - should not trigger switch

---

## Task 9: Final Commit

**Step 1: Verify all tests pass**

Run: `cd apps/browser && npm test -- --no-coverage`

**Step 2: Verify lint passes**

Run: `npm run lint`

**Step 3: Create final commit if any fixes were needed**

```bash
git add -A
git commit -m "fix(browser): address review feedback for container switching"
```

**Step 4: Push to fork**

```bash
git push -u origin feature/firefox-container-account-switching
```
