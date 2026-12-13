import { AuthResetPassword } from "@alepha/ui/auth";
import type { RealmConfig } from "alepha/api/users";

import LegalLinks from "../legal/LegalLinks.tsx";
import PageHeader from "../shared/header/PageHeader.tsx";
import AuthBrand from "./AuthBrand.tsx";
import AuthFrame from "./AuthFrame.tsx";

export interface AuthResetPasswordPageProps {
  realmConfig: RealmConfig;
}

const AuthResetPasswordPage = (props: AuthResetPasswordPageProps) => {
  return (
    <>
      <PageHeader />
      <AuthFrame footer={<LegalLinks className="justify-center pb-6" />}>
        <AuthResetPassword
          realmConfig={props.realmConfig}
          logo={<AuthBrand />}
        />
      </AuthFrame>
    </>
  );
};

export default AuthResetPasswordPage;
