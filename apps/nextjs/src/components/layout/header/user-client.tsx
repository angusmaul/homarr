"use client";

import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { UnstyledButton } from "@mantine/core";

import { clientApi } from "@homarr/api/client";

import { UserAvatarMenu } from "~/components/user-avatar-menu";
import { UpdateIndicator } from "./update";

interface UserButtonClientProps {
  avatar: ReactNode;
  isAdmin: boolean;
  isDockerEnabled: boolean;
}

export const UserButtonClient = ({ avatar, isAdmin, isDockerEnabled }: UserButtonClientProps) => {
  const [canCheckForUpdates, setCanCheckForUpdates] = useState(false);

  useEffect(() => {
    if (!isAdmin) return;

    const timeout = window.setTimeout(() => setCanCheckForUpdates(true), 2_000);
    return () => window.clearTimeout(timeout);
  }, [isAdmin]);

  const { data: availableUpdates } = clientApi.updateChecker.getAvailableUpdates.useQuery(undefined, {
    enabled: canCheckForUpdates,
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: 60 * 60 * 1_000,
  });

  return (
    <UserAvatarMenu availableUpdates={availableUpdates} isDockerEnabled={isDockerEnabled}>
      <UnstyledButton>
        <UpdateIndicator availableUpdates={availableUpdates} disabled={!isAdmin}>
          {avatar}
        </UpdateIndicator>
      </UnstyledButton>
    </UserAvatarMenu>
  );
};
