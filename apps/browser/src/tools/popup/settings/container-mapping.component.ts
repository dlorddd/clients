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
  standalone: true,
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
  readonly enabled = false;
  readonly containers: ContainerInfo[] = [];
  readonly accounts: AccountInfo[] = [];
  readonly mappings: ContainerMapping[] = [];
  readonly isFirefox = false;
  readonly loading = true;

  constructor(
    private readonly accountSwitcherService: AccountSwitcherService,
    private readonly cdr: ChangeDetectorRef,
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
      this.accounts = availableAccounts
        .filter((account) => account.id !== this.accountSwitcherService.specialAccountAddId)
        .map((account) => ({
          id: account.id as UserId,
          email: account.email ?? "",
        }));

      // Load current settings from background
      await this.loadSettings();
    } catch {
      // Failed to load container settings - use defaults
    }

    this.loading = false;
    this.cdr.markForCheck();
  }

  async loadSettings(): Promise<void> {
    const response = await BrowserApi.sendMessageWithResponse<{
      result: {
        enabled: boolean;
        mapping: Record<string, UserId>;
      };
    }>("containerSwitching.getSettings");

    // eslint-disable-next-line no-console
    console.log("[ContainerMapping UI] loadSettings response:", response);

    if (response?.result) {
      this.enabled = response.result.enabled ?? false;
      const savedMapping: Record<string, UserId> = response.result.mapping ?? {};

      // eslint-disable-next-line no-console
      console.log("[ContainerMapping UI] parsed:", {
        enabled: this.enabled,
        savedMapping,
        containers: this.containers,
      });

      // Build mappings array
      this.mappings = this.containers.map((container) => ({
        container,
        accountId: savedMapping[container.cookieStoreId] ?? null,
      }));

      // eslint-disable-next-line no-console
      console.log("[ContainerMapping UI] built mappings:", this.mappings);
    } else {
      // eslint-disable-next-line no-console
      console.log("[ContainerMapping UI] no result in response");
    }
  }

  async onToggleEnabled(): Promise<void> {
    this.enabled = !this.enabled;
    await BrowserApi.sendMessage("containerSwitching.setEnabled", {
      enabled: this.enabled,
    });
    this.cdr.markForCheck();
  }

  async onMappingChanged(cookieStoreId: string, value: string): Promise<void> {
    const userId = value || null;

    await BrowserApi.sendMessage("containerSwitching.setMapping", {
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
