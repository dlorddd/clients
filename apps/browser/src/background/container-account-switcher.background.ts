import { firstValueFrom, Subject, takeUntil } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { UserId } from "@bitwarden/common/types/guid";

import { BrowserApi } from "../platform/browser/browser-api";

import MainBackground from "./main.background";

/**
 * Firefox-specific extension to chrome.tabs.Tab that includes cookieStoreId.
 * This property is only available in Firefox and is used to identify container tabs.
 */
interface FirefoxTab extends chrome.tabs.Tab {
  cookieStoreId?: string;
}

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
    // eslint-disable-next-line no-console
    console.log("[ContainerSwitcher] init called, shouldSkip:", this.shouldSkipForBrowser());
    if (this.shouldSkipForBrowser()) {
      return;
    }

    await this.loadSettings();
    // eslint-disable-next-line no-console
    console.log("[ContainerSwitcher] after loadSettings, enabled:", this.enabled);

    this.accountService.activeAccount$.pipe(takeUntil(this.destroy$)).subscribe((account) => {
      this.currentAccountId = account?.id ?? null;
    });

    if (this.enabled) {
      this.registerListeners();
    } else {
      // eslint-disable-next-line no-console
      console.log("[ContainerSwitcher] NOT registering listeners because enabled is false");
    }
  }

  /**
   * Determine if we should switch accounts for a given tab.
   * Returns the target UserId or null if no switch needed.
   */
  async shouldSwitchForTab(
    tab: FirefoxTab,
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
    // eslint-disable-next-line no-console
    console.log("[ContainerSwitcher] registerListeners called");
    // Use browser.* API for Firefox
    browser.tabs.onActivated.addListener(this.handleTabActivated);
    browser.windows.onFocusChanged.addListener(this.handleWindowFocusChanged);
  }

  private removeListeners(): void {
    browser.tabs.onActivated.removeListener(this.handleTabActivated);
    browser.windows.onFocusChanged.removeListener(this.handleWindowFocusChanged);
  }

  private handleTabActivated = (activeInfo: chrome.tabs.OnActivatedInfo): void => {
    // eslint-disable-next-line no-console
    console.log("[ContainerSwitcher] handleTabActivated:", activeInfo);
    this.scheduleContainerCheck(activeInfo.tabId);
  };

  private handleWindowFocusChanged = async (windowId: number): Promise<void> => {
    if (windowId === browser.windows.WINDOW_ID_NONE) {
      return;
    }
    const tabs = await browser.tabs.query({ active: true, windowId });
    if (tabs[0]?.id) {
      this.scheduleContainerCheck(tabs[0].id);
    }
  };

  private scheduleContainerCheck(tabId: number): void {
    // eslint-disable-next-line no-console
    console.log("[ContainerSwitcher] scheduleContainerCheck for tab:", tabId);
    if (this.debounceTimeout) {
      clearTimeout(this.debounceTimeout);
    }
    this.debounceTimeout = setTimeout(() => {
      void this.checkAndSwitch(tabId);
    }, this.DEBOUNCE_MS);
  }

  private async checkAndSwitch(tabId: number): Promise<void> {
    // eslint-disable-next-line no-console
    console.log("[ContainerSwitcher] checkAndSwitch for tab:", tabId);
    try {
      // Cast to FirefoxTab since we only run on Firefox and need cookieStoreId
      const tab = (await browser.tabs.get(tabId)) as FirefoxTab;
      // eslint-disable-next-line no-console
      console.log("[ContainerSwitcher] tab info:", {
        url: tab.url,
        cookieStoreId: tab.cookieStoreId,
      });
      const targetUserId = await this.shouldSwitchForTab(tab, this.mapping);
      // eslint-disable-next-line no-console
      console.log(
        "[ContainerSwitcher] targetUserId:",
        targetUserId,
        "currentAccountId:",
        this.currentAccountId,
      );

      if (!targetUserId) {
        // eslint-disable-next-line no-console
        console.log("[ContainerSwitcher] no target user, skipping");
        return;
      }

      if (targetUserId === this.currentAccountId) {
        // eslint-disable-next-line no-console
        console.log("[ContainerSwitcher] already on correct account, skipping");
        return;
      }

      // Verify account still exists
      const accounts = await firstValueFrom(this.accountService.accounts$);
      if (!accounts[targetUserId]) {
        // eslint-disable-next-line no-console
        console.log("[ContainerSwitcher] target account no longer exists, removing mapping");
        // Stale mapping, remove it
        delete this.mapping[tab.cookieStoreId!];
        await this.saveMapping();
        return;
      }

      // eslint-disable-next-line no-console
      console.log("[ContainerSwitcher] SWITCHING to account:", targetUserId);
      await this.main.switchAccount(targetUserId);
    } catch (error) {
      // eslint-disable-next-line no-console
      console.log("[ContainerSwitcher] checkAndSwitch error:", error);
    }
  }

  async setEnabled(enabled: boolean): Promise<void> {
    this.enabled = enabled;
    await browser.storage.local.set({ [this.STORAGE_KEY_ENABLED]: enabled });

    if (enabled) {
      this.registerListeners();
    } else {
      this.removeListeners();
    }
  }

  async setMapping(cookieStoreId: string, userId: UserId | null): Promise<void> {
    // eslint-disable-next-line no-console
    console.log("[ContainerSwitcher] setMapping called:", { cookieStoreId, userId });
    if (userId) {
      this.mapping[cookieStoreId] = userId;
    } else {
      delete this.mapping[cookieStoreId];
    }
    // eslint-disable-next-line no-console
    console.log("[ContainerSwitcher] mapping after update:", this.mapping);
    await this.saveMapping();
    // eslint-disable-next-line no-console
    console.log("[ContainerSwitcher] saveMapping completed");
  }

  async getMapping(): Promise<Record<string, UserId>> {
    // eslint-disable-next-line no-console
    console.log("[ContainerSwitcher] getMapping called, returning:", this.mapping);
    return { ...this.mapping };
  }

  async isEnabled(): Promise<boolean> {
    return this.enabled;
  }

  private async loadSettings(): Promise<void> {
    const result = await browser.storage.local.get([
      this.STORAGE_KEY_ENABLED,
      this.STORAGE_KEY_MAPPING,
    ]);
    // eslint-disable-next-line no-console
    console.log("[ContainerSwitcher] loadSettings raw result:", result);
    this.enabled = result[this.STORAGE_KEY_ENABLED] ?? false;
    this.mapping = result[this.STORAGE_KEY_MAPPING] ?? {};
    // eslint-disable-next-line no-console
    console.log("[ContainerSwitcher] loadSettings parsed:", {
      enabled: this.enabled,
      mapping: this.mapping,
    });
  }

  private async saveMapping(): Promise<void> {
    // eslint-disable-next-line no-console
    console.log("[ContainerSwitcher] saveMapping writing:", {
      key: this.STORAGE_KEY_MAPPING,
      value: this.mapping,
    });
    await browser.storage.local.set({ [this.STORAGE_KEY_MAPPING]: this.mapping });
    // Verify it was saved
    const verify = await browser.storage.local.get([this.STORAGE_KEY_MAPPING]);
    // eslint-disable-next-line no-console
    console.log("[ContainerSwitcher] saveMapping verified in storage:", verify);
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
