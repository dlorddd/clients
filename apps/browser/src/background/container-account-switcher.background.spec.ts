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

  // Store original values to restore after tests
  let originalIsFirefoxOnAndroid: boolean;
  let originalIsFirefox: boolean;

  beforeEach(() => {
    // Save original values
    originalIsFirefoxOnAndroid = BrowserApi.isFirefoxOnAndroid;
    originalIsFirefox = BrowserApi.isFirefox;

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

  afterEach(() => {
    // Restore original values
    BrowserApi.isFirefoxOnAndroid = originalIsFirefoxOnAndroid;
    BrowserApi.isFirefox = originalIsFirefox;
  });

  describe("shouldSkipForBrowser", () => {
    it("should return true for non-Firefox browsers", () => {
      BrowserApi.isFirefoxOnAndroid = false;
      BrowserApi.isFirefox = false;

      expect(sut.shouldSkipForBrowser()).toBe(true);
    });

    it("should return true for Firefox Android", () => {
      BrowserApi.isFirefoxOnAndroid = true;
      BrowserApi.isFirefox = true;

      expect(sut.shouldSkipForBrowser()).toBe(true);
    });

    it("should return false for Firefox desktop", () => {
      BrowserApi.isFirefoxOnAndroid = false;
      BrowserApi.isFirefox = true;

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
