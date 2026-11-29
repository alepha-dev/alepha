import { Segmented } from "@alepha/ui";
import { AdminPage } from "@alepha/ui/admin";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useState } from "react";

import type { OtaAdminController } from "../../ota-api/controllers/OtaAdminController.ts";
import { OtaBundlesTab } from "./OtaBundlesTab.tsx";
import { OtaChannelsTab } from "./OtaChannelsTab.tsx";
import { OtaDevicesTab } from "./OtaDevicesTab.tsx";
import { OtaOverridesTab } from "./OtaOverridesTab.tsx";
import { OtaSettingsTab } from "./OtaSettingsTab.tsx";

export interface OtaAppDetailProps {
  id: string;
}

type OtaTab = "channels" | "bundles" | "devices" | "overrides" | "settings";

/**
 * One app: what its channels serve, its bundles, the devices seen, the
 * operator's device overrides and its settings.
 */
export const OtaAppDetail = (props: OtaAppDetailProps) => {
  const client = useClient<OtaAdminController>();
  const { tr } = useI18n();
  const [tab, setTab] = useState<OtaTab>("channels");
  const app = useQuery(
    {
      key: ["ota-app", props.id],
      handler: () => client.otaGetApp({ params: { id: props.id } }),
    },
    [client, props.id],
  );

  if (!app.data) {
    return <AdminPage>{null}</AdminPage>;
  }

  return (
    <AdminPage className="p-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-lg font-semibold">{app.data.name}</h1>
        <code className="text-muted-foreground text-xs">{app.data.appId}</code>
      </div>
      <Segmented
        className="self-start"
        options={[
          {
            value: "channels",
            label: tr("ota.admin.tab.channels", { default: "Channels" }),
          },
          {
            value: "bundles",
            label: tr("ota.admin.tab.bundles", { default: "Bundles" }),
          },
          {
            value: "devices",
            label: tr("ota.admin.tab.devices", { default: "Devices" }),
          },
          {
            value: "overrides",
            label: tr("ota.admin.tab.overrides", {
              default: "Device overrides",
            }),
          },
          {
            value: "settings",
            label: tr("ota.admin.tab.settings", { default: "Settings" }),
          },
        ]}
        value={tab}
        onChange={(next) => setTab(next as OtaTab)}
      />
      <div className="min-h-0 flex-1">
        {tab === "channels" ? <OtaChannelsTab app={app.data} /> : null}
        {tab === "bundles" ? <OtaBundlesTab app={app.data} /> : null}
        {tab === "devices" ? <OtaDevicesTab app={app.data} /> : null}
        {tab === "overrides" ? <OtaOverridesTab app={app.data} /> : null}
        {tab === "settings" ? <OtaSettingsTab app={app.data} /> : null}
      </div>
    </AdminPage>
  );
};

export default OtaAppDetail;
