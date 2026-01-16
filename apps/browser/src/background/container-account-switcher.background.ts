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
    chrome.tabs.onActivated.addListener(this.handleTabActivated);
    chrome.windows.onFocusChanged.addListener(this.handleWindowFocusChanged);
  }

  private removeListeners(): void {
    chrome.tabs.onActivated.removeListener(this.handleTabActivated);
    chrome.windows.onFocusChanged.removeListener(this.handleWindowFocusChanged);
  }

  private handleTabActivated = (activeInfo: chrome.tabs.OnActivatedInfo): void => {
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
      // Cast to FirefoxTab since we only run on Firefox and need cookieStoreId
      const tab = (await chrome.tabs.get(tabId)) as FirefoxTab;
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
    } catch {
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
