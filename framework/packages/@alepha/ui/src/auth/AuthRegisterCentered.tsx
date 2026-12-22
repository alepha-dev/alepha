import * as React from "react";

import { AuthFormColumn } from "./AuthFormColumn.tsx";

void React;

export interface AuthRegisterCenteredProps {
  children: React.ReactNode;
}

export const AuthRegisterCentered = (props: AuthRegisterCenteredProps) => {
  return (
    <div className="flex min-h-svh flex-1 items-center justify-center p-4 md:p-6">
      <AuthFormColumn>{props.children}</AuthFormColumn>
    </div>
  );
};
