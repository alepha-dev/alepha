import { useInject, useQuery } from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useEffect } from "react";

import { MemberThemes } from "../services/MemberThemes.ts";

/**
 * Reads the signed-in member's custom themes (#E269), once at the layout's
 * root whatever the page, and again when the tab is looked at: a theme changed
 * on another device is painted here without a reload.
 *
 * It draws nothing, and says nothing when the read fails: the page keeps the
 * theme it has.
 */
const MemberThemesLoader = () => {
  const auth = useAuth();
  const userId = auth.user?.id;
  const themes = useInject(MemberThemes);

  useQuery(
    {
      key: ["member-themes", userId],
      enabled: typeof window !== "undefined" && userId !== undefined,
      staleTime: [10, "seconds"],
      refetchOnFocus: true,
      handler: async () => {
        if (userId) await themes.load(userId);
        return true;
      },
      onError: () => {},
    },
    [userId],
  );

  useEffect(() => {
    if (!userId) themes.forget();
  }, [userId, themes]);

  return null;
};

export default MemberThemesLoader;
