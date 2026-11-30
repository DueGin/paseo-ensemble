// "Use from other agents" on the Agent teams screen: installs the paseo-ensemble command (server/client-install.ts), with
// which other agents and scripts drive teams from any shell.
import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { View } from "react-native";
import { teamClientInstallRpc } from "../shared/rpc";
import { messages } from "./i18n";
import { Button, Callout, Card, SectionHeader, T, type Kit } from "./kit";

export function ClientCommandCard({ k }: { k: Kit }) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const install = useRpc(teamClientInstallRpc);
  const [done, setDone] = useState<{ command: string; onPath: boolean } | null>(null);
  const installed = useMutation({
    mutationFn: () => install({}),
    onSuccess: (result) => {
      setDone(result);
      toast.show(t("cli.installed", { command: result.command }), { variant: "success" });
    },
    onError: (error) => toast.error(t("cli.failed", { error: String(error) })),
  });
  const dir = done ? done.command.slice(0, done.command.lastIndexOf("/")) : "";
  return (
    <View style={{ gap: 12 }}>
      <SectionHeader
        k={k}
        icon="Terminal"
        title={t("cli.title")}
        subtitle={t("cli.hint")}
        right={<Button k={k} icon="Download" label={t("cli.install")} size="sm" busy={installed.isPending} onPress={() => installed.mutate()} />}
      />
      <Card k={k} inset>
        <T k={k} v="mono" selectable>{t("cli.example")}</T>
      </Card>
      {done ? (
        <Callout k={k} tone={done.onPath ? k.c.ok : k.c.warn} icon={done.onPath ? "CircleCheck" : "TriangleAlert"}>
          <T k={k} v="small" selectable>{done.onPath ? t("cli.installed", { command: done.command }) : t("cli.notOnPath", { dir, command: done.command })}</T>
        </Callout>
      ) : null}
    </View>
  );
}
